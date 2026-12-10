package main

// agent.go：問問河的工具，給 gateway/（獨立容器）呼叫。
//   GET  /api/agent/manifest      系統提示（agent.md）＋工具宣告（JSON Schema）
//   POST /api/agent/tool/{name}   執行一個工具，回 {text, images?, client?, end?}
// 兩者都要內部權杖 AGENT_TOKEN；經 Cloudflare 進來的請求（帶 CF-Connecting-IP）一律 404，只給容器網路上的 gateway。
// 工具呼叫另帶 X-Agent-Run：chat.go 為每次回覆發的 run 權杖，對到這次對話的身分與相片——gateway 不知道使用者是誰。
// 工具全部重用網站本來的資料（index.go 的索引與圖層、河川名片、今日河川、示警、回報），結果是精簡 JSON、控制在 6 KB 內，
// 並附 src（出處與資料時間）讓模型回答時引用。工具回傳的文字一律是資料，系統提示要求模型不得照著裡面的指示做。

import (
	"crypto/sha256"
	"crypto/subtle"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

//go:embed agent.md
var agentPrompt string

const toolMax = 6000 // 工具結果的位元組上限（gateway 另有 8 KB 的保險截斷）

func agentToken() string { return strings.TrimSpace(os.Getenv("AGENT_TOKEN")) }

// ---- run：一次回覆的身分（chat.go 發給 gateway，工具呼叫時帶回來）----

type runPhoto struct {
	ID       int64
	Lat, Lon float64 // 0＝沒有
	Taken    int64
}

type agentRun struct {
	user   int   // 0＝匿名
	demo   int   // 示範帳號的 id（見 pubWhere），否則 0
	conv   int64 // 對話
	photos []runPhoto
	at     [2]float64              // 對話情境的位置（0＝沒有）
	locate func() (geoFix, string) // 使用者的位置（chat.go：已知就給，否則請瀏覽器定位）；string 非空＝拿不到的原因
	exp    time.Time
	// 每週河川（weekly.go）：profile＝week 時只能用週報的工具；outs 記下這一輪每個工具的輸出（伺服器自己核對數字用）
	profile string
	ttl     time.Duration
	week    *weekJob
	mu      sync.Mutex
	outs    []string
}

var runsMu sync.Mutex
var runs = map[string]*agentRun{}

func newRun(r *agentRun) string {
	token := newToken()
	if r.ttl == 0 {
		r.ttl = 10 * time.Minute
	}
	r.exp = time.Now().Add(r.ttl)
	runsMu.Lock()
	defer runsMu.Unlock()
	for k, v := range runs {
		if time.Now().After(v.exp) {
			delete(runs, k)
		}
	}
	runs[token] = r
	return token
}

func runOf(token string) *agentRun {
	runsMu.Lock()
	defer runsMu.Unlock()
	r := runs[token]
	if r == nil || time.Now().After(r.exp) {
		return nil
	}
	return r
}

func endRun(token string) {
	runsMu.Lock()
	delete(runs, token)
	runsMu.Unlock()
}

// ---- 參數與結果 ----

type js = map[string]any

func schema(props js, req ...string) js {
	o := js{"type": "object", "properties": props}
	if len(req) > 0 {
		o["required"] = req
	}
	return o
}
func sP(d string) js                { return js{"type": "string", "description": d} }
func nP(d string) js                { return js{"type": "number", "description": d} }
func iP(d string) js                { return js{"type": "integer", "description": d} }
func bP(d string) js                { return js{"type": "boolean", "description": d} }
func eP(d string, vals []string) js { return js{"type": "string", "enum": vals, "description": d} }
func argS(a js, k string) string    { s, _ := a[k].(string); return strings.TrimSpace(s) }
func argB(a js, k string) bool      { b, _ := a[k].(bool); return b }
func argF(a js, k string) (float64, bool) {
	switch v := a[k].(type) {
	case float64:
		return v, !math.IsNaN(v) && !math.IsInf(v, 0)
	case string:
		f, err := strconv.ParseFloat(strings.TrimSpace(v), 64)
		return f, err == nil && !math.IsNaN(f) && !math.IsInf(f, 0)
	}
	return 0, false
}
func argN(a js, k string, def, lo, hi int) int {
	v, ok := argF(a, k)
	if !ok {
		return def
	}
	return max(lo, min(hi, int(v)))
}

// argAt：參數裡的經緯度（必須在臺灣）。
func argAt(a js) (float64, float64, bool) {
	lat, ok1 := argF(a, "lat")
	lon, ok2 := argF(a, "lon")
	return lat, lon, ok1 && ok2 && inTaiwan(lat, lon)
}

type toolOut struct {
	Data   any
	Images []js
	Client any
	End    bool
}

type toolErr string

func (e toolErr) Error() string { return string(e) }

// srcs：資料來源目錄裡這些項目的出處與時間（去重）。
func srcs(ids ...string) []js {
	var out []js
	seen := map[string]bool{}
	for _, id := range ids {
		if seen[id] {
			continue
		}
		seen[id] = true
		for _, s := range sources {
			if s.ID != id {
				continue
			}
			o := s.out()
			m := js{"name": o.Name, "by": o.By}
			if o.Observed != "" {
				m["observed"] = o.Observed
			} else if o.Fetched != "" {
				m["fetched"] = o.Fetched
			}
			if o.State != "ok" {
				m["state"] = o.State
			}
			if o.License != "" {
				m["license"] = o.License
			}
			out = append(out, m)
		}
	}
	return out
}

// fitJSON：超過 max 位元組就把最長的清單砍一半（重複），再不夠就截最長的字串；出處（src）不砍。
func fitJSON(v any, max int) []byte {
	cut := false
	for i := 0; i < 40; i++ {
		b, _ := json.Marshal(v)
		if len(b) <= max {
			if cut {
				if m, ok := v.(js); ok {
					m["truncated"] = true
					b, _ = json.Marshal(m)
				}
			}
			return b
		}
		if !cutLongest(v) {
			break
		}
		cut = true
	}
	b, _ := json.Marshal(v)
	return b
}

type cutRef struct {
	set func(any)
	n   int
	v   any
}

func cutWalk(v any, set func(any), list, text *cutRef) {
	switch x := v.(type) {
	case js:
		for k, c := range x {
			if k != "src" { // 出處不砍
				cutWalk(c, func(n any) { x[k] = n }, list, text)
			}
		}
	case []any:
		if len(x) > list.n {
			*list = cutRef{set, len(x), x}
		}
		for i := range x {
			cutWalk(x[i], func(n any) { x[i] = n }, list, text)
		}
	case []js:
		if len(x) > list.n {
			*list = cutRef{set, len(x), x}
		}
		for i := range x {
			cutWalk(x[i], func(n any) {
				if m, ok := n.(js); ok {
					x[i] = m
				}
			}, list, text)
		}
	case []string:
		if len(x) > list.n {
			*list = cutRef{set, len(x), x}
		}
	case [][]any:
		if len(x) > list.n {
			*list = cutRef{set, len(x), x}
		}
	case string:
		if n := utf8.RuneCountInString(x); n > 60 && n > text.n {
			*text = cutRef{set, n, x}
		}
	}
}

func cutLongest(root any) bool {
	var list, text cutRef
	cutWalk(root, func(any) {}, &list, &text)
	if list.n >= 2 {
		switch x := list.v.(type) {
		case []any:
			list.set(x[:list.n/2])
		case []js:
			list.set(x[:list.n/2])
		case []string:
			list.set(x[:list.n/2])
		case [][]any:
			list.set(x[:list.n/2])
		}
		return true
	}
	if text.n > 60 {
		text.set(string([]rune(text.v.(string))[:text.n/2]) + "…")
		return true
	}
	return false
}

// ---- 工具宣告 ----

type agentTool struct {
	Name, Label, Desc string
	Params            js
	Run               func(run *agentRun, a js) (toolOut, error)
}

func layerIDs(withReport bool) []string {
	var ids []string
	for _, l := range dataLayers {
		if l.on() {
			ids = append(ids, l.ID)
		}
	}
	if withReport {
		ids = append(ids, "report")
	}
	return ids
}

// layerHelp：data 工具說明裡的圖層清單（名稱與欄位由 dataLayers 推導，不另外抄寫）。
func layerHelp() string {
	var b strings.Builder
	for _, l := range dataLayers {
		if !l.on() {
			continue
		}
		var keys []string
		for _, fl := range l.Fields {
			keys = append(keys, fl.Key)
		}
		switch l.ID {
		case "level":
			keys = append(keys, "state", "below_next_alert_m")
		case "rpi":
			keys = append(keys, "grade", "do_mg_l", "bod5_mg_l", "ss_mg_l", "nh3n_mg_l")
		case "cams":
			keys = append(keys, "source")
		}
		fmt.Fprintf(&b, "\n- %s：%s（%s）", l.ID, l.Name, strings.Join(keys, ", "))
	}
	return b.String()
}

func agentTools() []agentTool {
	kinds := append(layerIDs(false), "river", "town", "report", "faq", "story", "source")
	return []agentTool{
		{"search", "搜尋", "在本站的資料索引裡找任何有名字的東西：河川、鄉鎮、水位站、雨量站、監視影像、水庫、地下水井、淹水感測、雨水下水道、水質測站、揚塵測站、放流口、污染場址、景點、民間紀錄、賞鳥熱點、錄音、自行車道、本站公開紀錄、常見問題、河川故事（本站整理、附出處的一條河的歷史與在地守護者的故事，問到一條河的過去、名字由來、整治與淨溪時找它）、資料來源。地名、站名、河名、物種名都可以；台／臺、全形半形不影響。有座標時近的優先。拿到 id 後用 detail 看完整資料，拿到座標後用 place 或 data。",
			schema(js{"q": sP("關鍵字，多個詞用空白分開（每個詞都要對上）"), "lat": nP("選填：中心緯度"), "lon": nP("選填：中心經度"),
				"kinds": js{"type": "array", "items": js{"type": "string", "enum": kinds}, "description": "選填：只找這些種類"}, "limit": iP("筆數，預設 8、最多 20")}, "q"),
			toolSearch},
		{"locate", "取得你的位置", "取得使用者現在的位置（裝置定位），並直接回傳那裡的完整情境（內容同 place）。使用者問的是自己身邊（我旁邊、我這邊、附近、這裡、我看到的）而訊息與［情境］裡都沒有位置時用它；畫面會請使用者分享位置，使用者可能拒絕，拒絕就請他說出地點。問別的地方或已經有位置時不要用。",
			schema(js{}), toolLocate},
		{"place", "查這個地點", "一個座標的完整情境：所在縣市鄉鎮村里、最近的河、附近水位站與警戒餘裕、雨量、積水、河川水質、放流口與裁處、污染場址、生效中的示警、天氣預報、潮汐、物種（TBIA）、近 30 天鳥況、自然聲音、民間紀錄、景點、親水設施（廁所、飲水、休憩亭等）、監視影像、本站紀錄、封溪護漁。使用者問「這裡」「我這邊」或給地點時先用它。",
			schema(js{"lat": nP("緯度"), "lon": nP("經度")}, "lat", "lon"), toolPlace},
		{"river", "查河川", "一條河的名片：基本資料（流域、主流、長度、管理機關）、現在（水位站與警戒狀態、監視影像、雨量、積水）、水質（RPI 測站、放流口與裁處數）、生態（賞鳥熱點、近 30 天鳥種、iNaturalist 觀察、錄音）、人與河（本站紀錄、民間紀錄、景點、自行車道）、水環境巡守隊、封溪護漁與維基百科摘要。同名的河請帶流域。",
			schema(js{"name": sP("河川名稱，例如 筏子溪"), "basin": sP("選填：流域名稱，例如 烏溪（同名河川時必填）")}, "name"), toolRiver},
		{"data", "查資料", "查任何一個圖層，可以依範圍、條件與排序挑出需要的筆數，適合「全臺雨量最大的幾站」「蓄水率最低的水庫」「哪裡正在積水」「某條河沿岸的放流口」這類問題。範圍三選一：lat＋lon＋km（圓）、river（沿著這條河）、都不給（全臺）。where 例：h24_mm>=80、depth_cm>0、town~南屯、rpi>3（多個條件用逗號分開，~ 是包含）。sort 是欄位名稱，前面加 - 是由大到小；有中心點時預設由近到遠。圖層與欄位：" + layerHelp(),
			schema(js{"layer": eP("圖層", layerIDs(false)), "lat": nP("選填：中心緯度"), "lon": nP("選填：中心經度"), "km": nP("半徑公里，預設 5、最多 50"),
				"river": sP("選填：沿著這條河"), "basin": sP("選填：河的流域（同名河川時）"), "where": sP("選填：條件"), "sort": sP("選填：排序欄位"), "limit": iP("筆數，預設 10、最多 30")}, "layer"),
			toolData},
		{"detail", "看詳細", "某一筆的完整資料：水位站有近 24 小時的變化，水質測站有一年多的 RPI 趨勢與各測項，放流口有近三年的裁處紀錄，賞鳥熱點有近 30 天的鳥種，民間紀錄有全文與調查項目，紀錄有當時的環境。監視影像與紀錄可以 look=true 直接看畫面（會附上圖片給你看）。id 來自 search、data、place 或 river 的結果。",
			schema(js{"layer": eP("種類", layerIDs(true)), "id": sP("代碼"), "look": bP("監視影像或紀錄：附上現在的畫面或相片")}, "layer", "id"), toolDetail},
		{"species", "查物種", "一種生物在臺灣的紀錄：鳥類會查 eBird 近 30 天在臺灣哪裡被看到、xeno-canto 錄音；其他生物查 iNaturalist 在臺灣的研究級觀察。給座標時近的優先。",
			schema(js{"name": sP("中文名或學名"), "lat": nP("選填：中心緯度"), "lon": nP("選填：中心經度")}, "name"), toolSpecies},
		{"alerts", "查示警", "生效中的災害示警（水庫放流、豪大雨、淹水、河川高水位、土石流、強風…）。給座標只列影響那個鄉鎮的；都不給列全臺。",
			schema(js{"lat": nP("選填：緯度"), "lon": nP("選填：經度")}), toolAlerts},
		{"today", "看今日河川", "全臺今天的概況：生效示警數、達警戒的水位站、24 小時最大雨量與大雨站數、主要水庫蓄水率。",
			schema(js{}), toolToday},
		{"reports", "查紀錄", "本站使用者的公開紀錄（通過審查的；一則是一段聲音或幾張相片，可以有很多個標籤）。可依關鍵字、河川、標籤、範圍、天數篩選；group 給 tag／river／month 時回統計。",
			schema(js{"q": sP("選填：關鍵字（地標、說明）"), "river": sP("選填：河川"), "tag": eP("選填：標籤", tagActive()), "lat": nP("選填：中心緯度"), "lon": nP("選填：中心經度"),
				"km": nP("選填：半徑公里，預設 3"), "days": iP("選填：最近幾天"), "group": eP("選填：統計方式", []string{"tag", "river", "month"}), "limit": iP("筆數，預設 8、最多 20")}),
			toolReports},
		{"stats", "看紀錄統計", "本站公開紀錄的統計（只算通過審查的）：依河川、流域、鄉鎮代碼、組別或類別篩選近幾個月，回總數、事件數（同一件事多人記錄算一件）、需要關注的比例、死魚與垃圾件數（AI 整理、審查確認過的）、每月趨勢、各類別、紀錄最多的村里與河川、垃圾種類、聽到的物種（專門的聲音辨識模型、可信度高的）。link 是統計頁。",
			schema(js{"river": sP("選填：河川名稱"), "basin": sP("選填：流域"), "town": sP("選填：鄉鎮代碼（place 結果的 town_code 前幾碼）"), "kind": eP("選填：標籤種類（life 生命、sound 河的聲音、view 景象、issue 需要關注）", []string{"life", "sound", "view", "issue"}),
				"tag": eP("選填：標籤", tagActive()), "months": iP("選填：近幾個月，預設 12、最多 36")}),
			toolStats},
		{"my_reports", "查我的紀錄", "目前使用者自己送出的紀錄與審查狀態（需要登入；沒登入會說明）。",
			schema(js{}), toolMyReports},
		{"sources", "查資料來源", "本站用到的資料來源：每項的意義、提供機關、授權、本站最近更新時間與狀態。q 選填。",
			schema(js{"q": sP("選填：關鍵字")}), toolSources},
		{"wiki", "查維基百科", "中文維基百科的條目摘要（臺灣正體），適合河川、地名、物種、歷史的背景介紹。",
			schema(js{"title": sP("條目名稱或關鍵字")}, "title"), toolWiki},
		{"draft_report", "準備紀錄草稿", "使用者想記錄或通報時，整理一份草稿交給使用者在畫面上確認（不會直接送出）。標籤選填、可以多個（只能用需要關注、景象與其他；生物與聲音由專門的辨識模型推導）；位置不給時用使用者這則訊息相片的位置或對話的地點；會附上使用者這則訊息的相片。呼叫後這一輪就結束。",
			schema(js{"tags": js{"type": "array", "description": "選填：標籤", "items": js{"type": "string", "enum": tagActive("issue", "view", "other")}, "maxItems": 6},
				"lat": nP("選填：緯度"), "lon": nP("選填：經度"), "location": sP("選填：地標，例如 某某橋下"),
				"description": sP("選填：說明（使用者看到的狀況，客觀描述）")}), toolDraft},
	}
}

func agentManifest() js {
	var tools []js
	for _, t := range agentTools() {
		tools = append(tools, js{"name": t.Name, "label": t.Label, "description": t.Desc, "parameters": t.Params})
	}
	system := strings.Replace(agentPrompt, "{{TAGS}}", tagLine(), 1) // 標籤由資料表推導：核准新標籤後問問河就知道
	b, _ := json.Marshal(js{"system": system, "tools": tools})
	sum := sha256.Sum256(b)
	return js{"version": hex.EncodeToString(sum[:6]), "system": system, "tools": tools}
}

// toolLabel：介面上的工具晶片（「正在查筏子溪」）。
func toolLabel(name string, a js) string {
	switch name {
	case "search":
		return "搜尋「" + truncRunes(argS(a, "q"), 12) + "」"
	case "river":
		return "查" + truncRunes(argS(a, "name"), 10)
	case "data":
		if l := layerOf(argS(a, "layer")); l != nil {
			return "查" + l.Name
		}
	case "detail":
		if argB(a, "look") {
			return "看畫面"
		}
		if l := layerOf(argS(a, "layer")); l != nil {
			return "看" + l.Name
		}
		return "看紀錄"
	case "species":
		return "查" + truncRunes(argS(a, "name"), 10)
	case "wiki":
		return "查維基百科：" + truncRunes(argS(a, "title"), 10)
	}
	for _, t := range agentTools() {
		if t.Name == name {
			return t.Label
		}
	}
	return name
}

// ---- HTTP ----

func (h *handler) agentAuthed(w http.ResponseWriter, r *http.Request) bool {
	tok := agentToken()
	got := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if tok == "" || r.Header.Get("CF-Connecting-IP") != "" || subtle.ConstantTimeCompare([]byte(tok), []byte(got)) != 1 {
		w.WriteHeader(http.StatusNotFound)
		return false
	}
	return true
}

func (h *handler) getAgent(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/agent/manifest" {
		return false
	}
	if h.agentAuthed(w, r) {
		if r.URL.Query().Get("profile") == "week" {
			writeJSON(w, http.StatusOK, weekManifest())
		} else {
			writeJSON(w, http.StatusOK, agentManifest())
		}
	}
	return true
}

// toolsFor：這一輪能用的工具（問問河與每週河川各一份，互不相通）。
func toolsFor(run *agentRun) []agentTool {
	if run.profile == "week" {
		return weekTools()
	}
	return agentTools()
}

func (h *handler) postAgent(w http.ResponseWriter, r *http.Request, p string) bool {
	name, ok := strings.CutPrefix(p, "/api/agent/tool/")
	if !ok {
		return false
	}
	if !h.agentAuthed(w, r) {
		return true
	}
	run := runOf(r.Header.Get("X-Agent-Run"))
	if run == nil {
		writeJSON(w, http.StatusUnauthorized, js{"error": "這次對話已結束"})
		return true
	}
	var a js
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&a); err != nil || a == nil {
		a = js{}
	}
	for _, t := range toolsFor(run) {
		if t.Name != name {
			continue
		}
		out, err := func() (out toolOut, err error) {
			defer func() {
				if e := recover(); e != nil {
					err = toolErr("工具內部錯誤")
				}
			}()
			return t.Run(run, a)
		}()
		if err != nil {
			writeJSON(w, http.StatusBadRequest, js{"error": err.Error()})
			return true
		}
		res := js{"text": string(fitJSON(out.Data, toolMax))}
		if run.profile == "week" {
			run.mu.Lock()
			run.outs = append(run.outs, res["text"].(string))
			run.mu.Unlock()
		}
		if out.Images != nil {
			res["images"] = out.Images
		}
		if out.Client != nil {
			res["client"] = out.Client
		}
		if out.End {
			res["end"] = true
		}
		writeJSON(w, http.StatusOK, res)
		return true
	}
	writeJSON(w, http.StatusNotFound, js{"error": "沒有這個工具"})
	return true
}

// ---- 工具 ----

// toolLocate：使用者的位置與那裡的情境。位置由 chat.go 決定：這則或 30 分鐘內附過、問過就直接用，否則請瀏覽器定位。
func toolLocate(run *agentRun, _ js) (toolOut, error) {
	hint := "請使用者說出地點（鄉鎮、橋名、河名），或在地圖上長按選點後從卡片問問河"
	if run.locate == nil {
		return toolOut{Data: js{"ok": false, "reason": "這次沒辦法取得位置", "hint": hint}}, nil
	}
	f, why := run.locate()
	if why != "" {
		return toolOut{Data: js{"ok": false, "reason": why, "hint": hint}}, nil
	}
	out, err := toolPlace(run, js{"lat": f.Lat, "lon": f.Lon})
	if m, ok := out.Data.(js); ok && err == nil {
		m["you"] = "這是使用者現在的位置（裝置定位）"
		if f.Acc > 0 {
			m["accuracy_m"] = f.Acc
		}
	}
	return out, err
}

func toolSearch(_ *agentRun, a js) (toolOut, error) {
	q := truncRunes(argS(a, "q"), 100)
	lat, lon, hasAt := argAt(a)
	kinds := map[string]bool{}
	if list, ok := a["kinds"].([]any); ok {
		for _, k := range list {
			if s, ok := k.(string); ok {
				kinds[s] = true
			}
		}
	}
	hits, total := searchIndex(q, lat, lon, hasAt, kinds, argN(a, "limit", 8, 1, 20))
	items := []js{}
	for _, h := range hits {
		d := h.d
		o := js{"kind": kindName(d.Kind), "type": d.Kind, "id": d.ID, "name": d.Name}
		if d.Sub != "" {
			o["sub"] = d.Sub
		}
		if d.River != "" {
			o["river"] = d.River
		}
		if d.Lat != 0 || d.Lon != 0 {
			o["lat"], o["lon"] = d.Lat, d.Lon
		}
		if h.dist >= 0 {
			o["dist_m"] = math.Round(h.dist)
		}
		if d.Kind == "story" {
			o["text"] = truncRunes(d.Text, 600) // 故事的一章：要回答的內容就在這裡（出處在最後）
		} else if d.Text != "" && (d.Kind == "faq" || d.Kind == "iriver" || d.Kind == "report" || d.Kind == "spots" || d.Kind == "source") {
			o["text"] = truncRunes(d.Text, 140)
		}
		if l := linkOf(d.Kind, d.ID, d.Name, d.Sub, d.Lat, d.Lon); l != "" {
			o["link"] = l
		}
		items = append(items, o)
	}
	out := js{"q": q, "total": total, "items": items}
	if total == 0 {
		out["hint"] = "沒有對上的名稱；可以換個說法、拆成較短的詞，或用 place／data 以座標查。"
	}
	return toolOut{Data: out}, nil
}

// nearRows：某圖層 maxM 公尺內的列（近的在前，至多 n 筆），回物件並附距離。
func nearRows(id string, lat, lon, maxM float64, n int, keep func(r []any) bool) ([]js, int) {
	l := layerOf(id)
	if l == nil || !l.on() {
		return nil, 0
	}
	rows, _, _ := l.Rows()
	type cand struct {
		r []any
		d float64
	}
	var list []cand
	for _, r := range rows {
		la, lo := l.at(r)
		if d := haversineM(lat, lon, la, lo); d <= maxM && (keep == nil || keep(r)) {
			list = append(list, cand{r, d})
		}
	}
	sort.Slice(list, func(i, j int) bool { return list[i].d < list[j].d })
	out := []js{}
	for i, c := range list {
		if i == n {
			break
		}
		o := l.obj(c.r)
		o["dist_m"] = math.Round(c.d)
		out = append(out, o)
	}
	return out, len(list)
}

var (
	ctyNameRe  = regexp.MustCompile(`<ctyName>([^<]*)</ctyName>`)
	townNameRe = regexp.MustCompile(`<townName>([^<]*)</townName>`)
	villNameRe = regexp.MustCompile(`<villageName>([^<]*)</villageName>`)
)

type townInfo struct{ county, town, village, ctyCode, townCode string }

var townCache = &civicCache{ttl: 30 * 24 * time.Hour}

// townAt：座標所在的縣市、鄉鎮、村里（國土測繪中心；以 0.001° 格子快取）。
func townAt(lat, lon float64) (townInfo, bool) {
	key := fmt.Sprintf("%.3f,%.3f", lat, lon)
	if v, ok := townCache.get(key); ok {
		t, _ := v.(townInfo)
		return t, t.townCode != ""
	}
	b, err := govGet(fmt.Sprintf(nlscBase+"/other/TownVillagePointQuery1/%.6f/%.6f/4326", lon, lat), 64<<10)
	if err != nil {
		return townInfo{}, false
	}
	var t townInfo
	pick := func(re *regexp.Regexp) string {
		if m := re.FindSubmatch(b); m != nil {
			return string(m[1])
		}
		return ""
	}
	t.county, t.town, t.village, t.ctyCode = pick(ctyNameRe), pick(townNameRe), pick(villNameRe), pick(ctyCodeRe)
	if m := townCodeRe.FindSubmatch(b); m != nil {
		t.townCode = string(m[1])
	}
	townCache.put(key, t)
	return t, t.townCode != ""
}

// alertsFor：影響這個鄉鎮（或整個縣市）的生效示警。
func alertsFor(t townInfo) []js {
	list, _, _ := activeAlerts()
	out := []js{}
	for _, a := range list {
		for _, c := range a.Codes {
			if c == t.ctyCode || (len(t.townCode) >= 7 && strings.HasPrefix(c, t.townCode[:7])) {
				out = append(out, alertObj(a))
				break
			}
		}
	}
	return out
}

func alertObj(a *alert) js {
	o := js{"title": a.Title, "event": a.Event, "level": map[string]string{"severe": "嚴重", "moderate": "中度", "minor": "輕度"}[a.Level], "by": a.Sender, "to": a.To}
	if a.Note != "" {
		o["agency_level"] = a.Note
	}
	if a.Desc != "" {
		o["desc"] = truncRunes(a.Desc, 160)
	}
	if a.Instr != "" {
		o["instruction"] = truncRunes(a.Instr, 120)
	}
	if len(a.Areas) > 0 {
		areas := a.Areas
		if len(areas) > 8 {
			areas = areas[:8]
		}
		o["areas"] = strings.Join(areas, "、")
	}
	return o
}

func forecastFor(townCode string) []js {
	if len(townCode) != 8 || !keyOn("cwa") {
		return nil
	}
	set, ok := cwaTownSets[townCode[:5]]
	if !ok {
		return nil
	}
	v, _, _ := countyForecast(set).get()
	towns, _ := v.(map[string][]forecastSlot)
	// 未來 36 小時（每段 3 小時）；天氣與降雨機率相同的連續時段併成一段，問「明天」也答得出來、結果又小
	var out []js
	n := 0
	for _, s := range towns[townCode] {
		if end, err := time.Parse(time.RFC3339, s.To); err == nil && !end.After(time.Now()) {
			continue
		}
		if n++; n > 12 {
			break
		}
		if k := len(out) - 1; k >= 0 && out[k]["weather"] == s.Weather && fmt.Sprint(out[k]["rain_chance_pct"]) == fmt.Sprint(s.PoP) {
			out[k]["to"] = s.To
			continue
		}
		out = append(out, js{"from": s.From, "to": s.To, "weather": s.Weather, "rain_chance_pct": s.PoP})
	}
	return out
}

func tideNear(lat, lon float64) js {
	v, _ := feedTide.peek()
	places, _ := v.([]tidePlace)
	var best *tidePlace
	bd := 15000.0
	for i := range places {
		if d := haversineM(lat, lon, places[i].Lat, places[i].Lon); d < bd {
			best, bd = &places[i], d
		}
	}
	if best == nil || len(best.Days) == 0 {
		return nil
	}
	return js{"place": best.Name, "dist_m": math.Round(bd), "date": best.Days[0].Date, "range": best.Days[0].Range, "events": best.Days[0].Events}
}

func fishbanFor(river string) []js {
	if utf8.RuneCountInString(river) < 2 {
		return nil
	}
	v, _ := feedFishBan.peek()
	list, _ := v.([]map[string]any)
	var out []js
	for _, b := range list {
		if strings.Contains(str(b["溪流名稱"]), river) || strings.Contains(str(b["封溪範圍"]), river) {
			out = append(out, js{"county": str(b["公告縣市"]), "stream": str(b["溪流名稱"]), "range": truncRunes(str(b["封溪範圍"]), 80), "period": str(b["封溪時間"])})
		}
	}
	return out
}

func toolPlace(run *agentRun, a js) (toolOut, error) {
	lat, lon, ok := argAt(a)
	if !ok {
		return toolOut{}, toolErr("座標不在臺灣")
	}
	out := js{"lat": round5(lat), "lon": round5(lon), "link": fmt.Sprintf("/map#@%.5f,%.5f", lat, lon)}
	used := []string{}
	// 要連外的幾項同時查（各自有快取）
	var wg sync.WaitGroup
	var town townInfo
	var hasTown bool
	var eco *ecoNear
	var birds *birdsNear
	var sounds []natSound
	wg.Add(3)
	go func() { defer wg.Done(); town, hasTown = townAt(lat, lon) }()
	go func() { defer wg.Done(); eco, _ = ecoAt(lat, lon) }()
	go func() { defer wg.Done(); sounds, _ = nearSounds(lat, lon) }()
	var osm []js
	osmWait := false
	wg.Add(1)
	go func() { defer wg.Done(); osm, osmWait = osmNear(lat, lon, 800) }()
	if keyOn("ebird") {
		wg.Add(1)
		go func() {
			defer wg.Done()
			key := fmt.Sprintf("%.2f,%.2f", lat, lon)
			if v, ok := birdCache.get(key); ok {
				birds, _ = v.(*birdsNear)
				return
			}
			if b, err := ebirdRecent(fmt.Sprintf("data/obs/geo/recent?lat=%.2f&lng=%.2f&dist=3&back=30&sppLocale=zh", lat, lon)); err == nil {
				birds = b
				birdCache.put(key, b)
			}
		}()
	}

	x, y := gisTo3826(lat, lon)
	river := ""
	if name, d := nearestRiver(x, y); name != "" && d >= 0 && d <= 2000 {
		river = name
		basin := ""
		if b := containingKind(3, x, y); len(b) > 0 {
			basin = b[0]
		}
		out["river"] = js{"name": name, "basin": basin, "dist_m": math.Round(d), "link": linkOf("river", "", name, basin, 0, 0)}
	}
	if list, _ := nearRows("level", lat, lon, 10000, 3, nil); len(list) > 0 {
		out["water_level"] = list
		used = append(used, "level")
	}
	if list, _ := nearRows("rain", lat, lon, 10000, 1, nil); len(list) > 0 {
		out["rain"] = list[0]
		used = append(used, "rain")
	}
	if list, n := nearRows("flood", lat, lon, 2000, 3, func(r []any) bool { v, _ := r[4].(float64); return v > 0 }); n > 0 {
		out["flooding_sensors"] = js{"wet_within_2km": n, "items": list}
		used = append(used, "flood")
	}
	if list, _ := nearRows("rpi", lat, lon, 5000, 1, nil); len(list) > 0 {
		out["water_quality"] = list[0]
		used = append(used, "rpi")
	}
	if list, n := nearRows("outlet", lat, lon, 2000, 3, nil); n > 0 {
		bad := 0
		if l := layerOf("outlet"); l != nil {
			rows, _, _ := l.Rows()
			for _, r := range rows {
				la, lo := l.at(r)
				if k, _ := r[6].(int); k > 0 && haversineM(lat, lon, la, lo) <= 2000 {
					bad++
				}
			}
		}
		out["outlets_2km"] = js{"n": n, "penalized_3y": bad, "nearest": list}
		used = append(used, "outlet", "penalty")
	}
	if list, n := nearRows("soil", lat, lon, 1000, 3, nil); n > 0 {
		out["polluted_sites_1km"] = js{"n": n, "items": list}
		used = append(used, "soil")
	}
	if list, n := nearRows("iriver", lat, lon, 1000, 3, nil); n > 0 {
		for _, o := range list {
			delete(o, "text")
		}
		out["civic_records_1km"] = js{"n": n, "items": list}
		used = append(used, "iriver")
	}
	if list, n := nearRows("spots", lat, lon, 1000, 3, nil); n > 0 {
		for _, o := range list {
			delete(o, "intro")
		}
		out["spots_1km"] = js{"n": n, "items": list}
		used = append(used, "spots")
	}
	if list, n := nearRows("cams", lat, lon, 3000, 3, nil); n > 0 {
		out["cameras_3km"] = js{"n": n, "items": list, "hint": "detail(layer=cams, id, look=true) 可以看現在的畫面"}
		used = append(used, "wracam")
	}
	if list, n := nearRows("ebird", lat, lon, 3000, 2, nil); n > 0 {
		out["bird_hotspots_3km"] = js{"n": n, "items": list}
	}
	// 本站公開回報（一公里內）
	var reps []js
	if rows, err := appDB.Query(`SELECT id,category,location,created_at,photo_lat,photo_lon FROM reports WHERE `+pubWhere("", run.demo)+`
		AND photo_lat BETWEEN ? AND ? AND photo_lon BETWEEN ? AND ? ORDER BY id DESC LIMIT 200`, lat-0.01, lat+0.01, lon-0.011, lon+0.011); err == nil {
		for rows.Next() {
			var id, at int64
			var cat, loc string
			var la, lo float64
			if rows.Scan(&id, &cat, &loc, &at, &la, &lo) == nil && haversineM(lat, lon, la, lo) <= 1000 {
				reps = append(reps, js{"id": id, "tag": cat, "location": loc, "date": time.Unix(at, 0).In(taipei).Format("2006-01-02"), "link": "/r/" + strconv.FormatInt(id, 10)})
			}
		}
		rows.Close()
	}
	if len(reps) > 0 {
		n := len(reps)
		if n > 3 {
			reps = reps[:3]
		}
		out["rivereye_reports_1km"] = js{"n": n, "latest": reps}
	}
	if fb := fishbanFor(river); len(fb) > 0 {
		out["fishing_ban"] = fb
		used = append(used, "fishban")
	}
	if t := tideNear(lat, lon); t != nil {
		out["tide"] = t
		used = append(used, "tide")
	}

	wg.Wait()
	if hasTown {
		out["here"] = js{"county": town.county, "town": town.town, "village": town.village}
		if al := alertsFor(town); len(al) > 0 {
			out["alerts"] = al
			used = append(used, "alerts")
		}
		if fc := forecastFor(town.townCode); len(fc) > 0 {
			out["forecast"] = fc
			used = append(used, "forecast")
		}
	}
	if eco != nil && eco.Records > 0 {
		names := func(list []speciesCount, n int) []string {
			var s []string
			for i, c := range list {
				if i == n {
					break
				}
				s = append(s, c.Name)
			}
			return s
		}
		out["species_1km"] = js{"records": eco.Records, "species": eco.Species, "common": names(eco.Top, 8), "protected": names(eco.Protected, 6), "fish": names(eco.Fish, 6)}
		used = append(used, "species")
	}
	if birds != nil && birds.Species > 0 {
		var names []string
		for i, b := range birds.Items {
			if i == 12 {
				break
			}
			names = append(names, b.Name)
		}
		out["birds_30d_3km"] = js{"species": birds.Species, "names": names}
		used = append(used, "ebird")
	}
	if len(osm) > 0 {
		out["riverside_facilities_800m"] = osm
		used = append(used, "osm")
	} else if osmWait {
		out["riverside_facilities_800m"] = "開放街圖還在查，稍後再問一次"
	}
	if len(sounds) > 0 {
		var list []js
		for i, s := range sounds {
			if i == 4 {
				break
			}
			list = append(list, js{"name": s.Name, "type": s.Type, "dist_m": s.Dist, "by": s.By, "license": s.Lic, "page": s.Page})
		}
		out["sounds"] = list
		used = append(used, "xc", "inat")
	}
	out["src"] = srcs(used...)
	return toolOut{Data: out}, nil
}

func toolRiver(run *agentRun, a js) (toolOut, error) {
	name, basin := argS(a, "name"), argS(a, "basin")
	var wiki js
	var wg sync.WaitGroup
	wg.Add(1)
	go func() { defer wg.Done(); wiki, _ = wikiSummary(name) }()
	p, ok := riverProfile(name, basin, run.demo)
	if !ok {
		wg.Wait()
		return toolOut{}, toolErr("找不到這條河（河川圖資裡沒有這個名稱）；可以先用 search 找正確名稱與流域")
	}
	basin = str(p["basin"])
	out := js{"name": name, "basin": basin, "link": linkOf("river", "", name, basin, 0, 0)}
	if info, ok := p["info"].(riverInfo); ok {
		o := js{}
		if info.Parent != "" && info.Parent != name {
			o["parent"] = info.Parent
		}
		if info.Length > 0 {
			o["main_length_km"] = info.Length
		}
		if info.Estuary != "" {
			o["estuary"] = info.Estuary
		}
		if info.Authority != "" {
			o["authority"] = info.Authority
		}
		out["info"] = o
	}
	used := []string{"rivergis", "rivercode"}
	if now, ok := p["now"].(map[string]any); ok {
		o := js{}
		if st, ok := now["stations"].([][]any); ok && len(st) > 0 {
			l := layerOf("level")
			var list []js
			for i, r := range st {
				if i == 8 {
					break
				}
				so := l.obj(r)
				delete(so, "river")
				list = append(list, so)
			}
			o["water_level"] = js{"n": len(st), "items": list}
			used = append(used, "level")
		}
		if n, _ := now["cams"].(int); n > 0 {
			var list []js
			if cl, ok := now["camList"].([][]any); ok {
				for i, r := range cl {
					if i == 4 {
						break
					}
					list = append(list, js{"id": r[0], "name": r[1], "source": camSource[str(r[5])]})
				}
			}
			o["cameras"] = js{"n": n, "items": list}
			used = append(used, "wracam")
		}
		if r, ok := now["rain"].([]any); ok {
			o["max_rain_station"] = js{"name": r[1], "h1_mm": r[4], "h24_mm": r[5]}
			used = append(used, "rain")
		}
		if n, _ := now["wet"].(int); n > 0 {
			o["wet_flood_sensors"] = n
		}
		out["now"] = o
	}
	if q, ok := p["quality"].(map[string]any); ok && len(q) > 0 {
		o := js{}
		if list, ok := q["rpi"].([][]any); ok && len(list) > 0 {
			var items []js
			for i, r := range list {
				if i == 8 {
					break
				}
				it := js{"id": r[0], "name": r[1], "sampled": r[5]}
				if v, ok := r[4].(float64); ok {
					it["rpi"], it["grade"] = v, rpiGrade(v)
				}
				items = append(items, it)
			}
			o["rpi_stations"] = items
			used = append(used, "rpi")
		}
		o["outlets_into_river"], o["outlets_penalized_3y"], o["polluted_sites_1km"] = q["outlets"], q["penalized"], q["soil"]
		used = append(used, "outlet", "penalty")
		out["quality"] = o
	}
	if e, ok := p["eco"].(map[string]any); ok {
		o := js{}
		if n, _ := e["hotspots"].(int); n > 0 {
			var top []js
			if list, ok := e["topHotspots"].([][]any); ok {
				for _, r := range list {
					top = append(top, js{"id": r[0], "name": r[1], "species_all_time": r[4]})
				}
			}
			o["bird_hotspots"] = js{"n": n, "top": top}
			used = append(used, "ebird")
		}
		if b, ok := e["birds"].(*birdsNear); ok && b != nil && b.Species > 0 {
			var names []string
			for i, it := range b.Items {
				if i == 15 {
					break
				}
				names = append(names, it.Name)
			}
			o["birds_30d"] = js{"species": b.Species, "names": names}
		}
		if in, ok := e["inat"].(map[string]any); ok {
			if n, _ := in["n"].(int); n > 0 {
				var names []string
				if items, ok := in["items"].([][]any); ok {
					seen := map[string]bool{}
					for _, r := range items {
						if nm := str(r[1]); nm != "" && !seen[nm] {
							seen[nm] = true
							names = append(names, nm)
						}
					}
				}
				o["inaturalist_500m"] = js{"observations": n, "some_species": names}
				used = append(used, "inat")
			}
		}
		if s, ok := e["sounds"].([]natSound); ok && len(s) > 0 {
			var list []js
			for i, it := range s {
				if i == 5 {
					break
				}
				list = append(list, js{"name": it.Name, "type": it.Type, "page": it.Page})
			}
			o["sounds"] = list
			used = append(used, "xc")
		}
		out["eco"] = o
	}
	if pe, ok := p["people"].(map[string]any); ok {
		o := js{}
		if rp, ok := pe["reports"].(map[string]any); ok {
			if n, _ := rp["n"].(int); n > 0 {
				var list []js
				if items, ok := rp["items"].([]map[string]any); ok {
					for i, it := range items {
						if i == 5 {
							break
						}
						id, _ := it["id"].(int64)
						list = append(list, js{"id": id, "tag": it["category"], "at": it["at"], "link": "/r/" + strconv.FormatInt(id, 10)})
					}
				}
				o["rivereye_reports"] = js{"n": n, "latest": list}
			}
		}
		if n, _ := pe["civic"].(int); n > 0 {
			var list []js
			if cl, ok := pe["civicList"].([][]any); ok {
				for i, r := range cl {
					if i == 4 {
						break
					}
					list = append(list, js{"id": r[0], "title": r[1], "category": r[4], "date": r[5], "page": r[8]})
				}
			}
			o["civic_records"] = js{"n": n, "latest": list}
			used = append(used, "iriver")
		}
		if n, _ := pe["spots"].(int); n > 0 {
			var names []any
			if sl, ok := pe["spotList"].([][]any); ok {
				for _, r := range sl {
					names = append(names, r[1])
				}
			}
			o["spots"] = js{"n": n, "names": names}
			used = append(used, "spots")
		}
		if b, ok := pe["bike"].(map[string]any); ok {
			if n, _ := b["n"].(int); n > 0 {
				o["bike_routes"] = b
				used = append(used, "bike")
			}
		}
		out["people"] = o
	}
	if pt := patrolFor(basin); pt != nil {
		out["patrol_teams"] = pt
		used = append(used, "patrol")
	}
	if fb := fishbanFor(name); len(fb) > 0 {
		out["fishing_ban"] = fb
		used = append(used, "fishban")
	}
	wg.Wait()
	if wiki != nil {
		out["wikipedia"] = wiki
		used = append(used, "wiki")
	}
	out["src"] = srcs(used...)
	return toolOut{Data: out}, nil
}

var osmKind = map[string]string{"toilets": "廁所", "drinking_water": "飲水", "shelter": "休憩亭", "bicycle_rental": "自行車租借",
	"viewpoint": "觀景點", "picnic_site": "野餐區", "slipway": "下水坡道"}

// osmNear：maxM 公尺內、離河川 300 公尺內的親水設施（開放街圖，近的在前）。格子沒有快取時最多等 10 秒，
// 等不到回 wait＝true（背景照樣抓完、存進快取，下次就有）。
func osmNear(lat, lon, maxM float64) ([]js, bool) {
	done := make(chan [][]any, 1)
	go func() {
		var all [][]any
		d := maxM / 111000
		seen := map[string]bool{}
		for _, la := range []float64{lat - d, lat + d} {
			for _, lo := range []float64{lon - d, lon + d} {
				s, w := math.Round(math.Floor(la/osmStep)*osmStep*100)/100, math.Round(math.Floor(lo/osmStep)*osmStep*100)/100
				key := fmt.Sprintf("%.2f,%.2f", s, w)
				if seen[key] {
					continue
				}
				seen[key] = true
				if rows, err := osmCell(s, w); err == nil {
					all = append(all, rows...)
				}
			}
		}
		done <- all
	}()
	var rows [][]any
	select {
	case rows = <-done:
	case <-time.After(10 * time.Second):
		return nil, true
	}
	type near struct {
		o js
		d float64
	}
	var list []near
	for _, r := range rows {
		la, _ := r[2].(float64)
		lo, _ := r[3].(float64)
		if d := haversineM(lat, lon, la, lo); d <= maxM {
			o := js{"kind": osmKind[str(r[4])], "dist_m": math.Round(d), "link": linkOf("osm", "", "", "", la, lo)}
			if n := str(r[1]); n != "" {
				o["name"] = n
			}
			list = append(list, near{o, d})
		}
	}
	sort.Slice(list, func(i, j int) bool { return list[i].d < list[j].d })
	var out []js
	for i, n := range list {
		if i == 8 {
			break
		}
		out = append(out, n.o)
	}
	return out, false
}

func patrolFor(basin string) js {
	if basin == "" || !keyOn("moenv") {
		return nil
	}
	v, _ := feedPatrol.peek()
	rows, _ := v.([]map[string]any)
	teams, people := 0, 0.0
	var top []js
	for _, t := range rows {
		if strings.TrimSuffix(str(t["river"]), "流域") != basin {
			continue
		}
		n, _ := num(t["total_value"])
		teams++
		people += n
		top = append(top, js{"name": str(t["name"]), "county": str(t["county"]), "people": n})
	}
	if teams == 0 {
		return nil
	}
	sort.Slice(top, func(i, j int) bool { return top[i]["people"].(float64) > top[j]["people"].(float64) })
	if len(top) > 3 {
		top = top[:3]
	}
	return js{"basin": basin, "teams": teams, "people": people, "largest": top}
}

// ---- data：任何圖層的查詢 ----

var condRe = regexp.MustCompile(`^\s*([a-z0-9_]+)\s*(>=|<=|!=|>|<|=|~)\s*(.+?)\s*$`)

type cond struct{ key, op, val string }

func parseConds(s string) ([]cond, error) {
	var out []cond
	for _, part := range regexp.MustCompile(`,|，|\band\b|&`).Split(s, -1) {
		if strings.TrimSpace(part) == "" {
			continue
		}
		m := condRe.FindStringSubmatch(part)
		if m == nil {
			return nil, toolErr("看不懂的條件：" + part + "（格式：欄位>=數值、欄位~文字）")
		}
		out = append(out, cond{m[1], m[2], strings.Trim(m[3], `"'「」`)})
	}
	return out, nil
}

func (c cond) match(o js) bool {
	v, ok := o[c.key]
	if !ok || v == nil {
		return c.op == "!="
	}
	fv, isNum := num(v)
	if iv, ok := v.(int); ok {
		fv, isNum = float64(iv), true
	}
	cv, err := strconv.ParseFloat(c.val, 64)
	if isNum && err == nil {
		switch c.op {
		case ">=":
			return fv >= cv
		case "<=":
			return fv <= cv
		case ">":
			return fv > cv
		case "<":
			return fv < cv
		case "=":
			return fv == cv
		case "!=":
			return fv != cv
		}
	}
	s, t := normText(fmt.Sprint(v)), normText(c.val)
	switch c.op {
	case "~", "=":
		return strings.Contains(s, t) && (c.op == "~" || s == t)
	case "!=":
		return s != t
	}
	return false
}

func sortVal(o js, key string) (float64, string, bool) {
	v, ok := o[key]
	if !ok || v == nil {
		return 0, "", false
	}
	if iv, ok := v.(int); ok {
		return float64(iv), "", true
	}
	if f, ok := num(v); ok {
		return f, "", true
	}
	return 0, fmt.Sprint(v), true
}

// riverFilter：沿著某條河 maxM 公尺內（先以河的範圍框篩，再算最近的河）。
func riverFilter(name, basin string) (func(lat, lon, maxM float64, rowRiver string) bool, bool) {
	groups := riverGroupsLoad()
	var boxes [][]float64
	for i := range groups {
		if groups[i].name == name && (basin == "" || groups[i].basin == strings.TrimSuffix(basin, "流域")) {
			boxes = append(boxes, groups[i].box())
		}
	}
	if len(boxes) == 0 {
		return nil, false
	}
	return func(lat, lon, maxM float64, rowRiver string) bool {
		if rowRiver == name {
			return true
		}
		in := false
		for _, b := range boxes {
			if lat >= b[0]-0.03 && lat <= b[2]+0.03 && lon >= b[1]-0.03 && lon <= b[3]+0.03 {
				in = true
				break
			}
		}
		if !in {
			return false
		}
		x, y := gisTo3826(lat, lon)
		n, d := nearestRiver(x, y)
		return n == name && d >= 0 && d <= maxM
	}, true
}

func toolData(_ *agentRun, a js) (toolOut, error) {
	l := layerOf(argS(a, "layer"))
	if l == nil || !l.on() {
		return toolOut{}, toolErr("沒有這個圖層，或這個來源沒有啟用")
	}
	conds, err := parseConds(truncRunes(argS(a, "where"), 300))
	if err != nil {
		return toolOut{}, err
	}
	lat, lon, hasAt := argAt(a)
	km := 5.0
	if v, ok := argF(a, "km"); ok {
		km = math.Max(0.1, math.Min(50, v))
	}
	var onRiver func(lat, lon, maxM float64, rowRiver string) bool
	if rv := argS(a, "river"); rv != "" {
		var ok bool
		if onRiver, ok = riverFilter(rv, argS(a, "basin")); !ok {
			return toolOut{}, toolErr("找不到這條河：" + rv)
		}
	}
	rows, at, ready := l.Rows()
	var list []js
	for _, r := range rows {
		la, lo := l.at(r)
		d := -1.0
		if hasAt {
			if d = haversineM(lat, lon, la, lo); d > km*1000 {
				continue
			}
		}
		if onRiver != nil {
			rr := ""
			if l.River >= 0 {
				rr = str(r[l.River])
			}
			if !onRiver(la, lo, l.Near, rr) {
				continue
			}
		}
		o := l.obj(r)
		if d >= 0 {
			o["dist_m"] = math.Round(d)
		}
		keep := true
		for _, c := range conds {
			if !c.match(o) {
				keep = false
				break
			}
		}
		if keep {
			o["lat"], o["lon"] = la, lo
			list = append(list, o)
		}
	}
	key := argS(a, "sort")
	if key == "" {
		key = l.Sort
		if hasAt {
			key = "dist_m"
		}
	}
	desc := strings.HasPrefix(key, "-")
	key = strings.TrimPrefix(key, "-")
	if key == "state" { // 水位站：嚴重的在前
		rank := map[string]int{}
		for k, v := range stateText {
			rank[v] = stateOrder[k]
		}
		sort.SliceStable(list, func(i, j int) bool { return rank[str(list[i]["state"])] < rank[str(list[j]["state"])] })
	} else if key != "" {
		sort.SliceStable(list, func(i, j int) bool {
			fi, si, oki := sortVal(list[i], key)
			fj, sj, okj := sortVal(list[j], key)
			if oki != okj {
				return oki // 沒有值的排最後
			}
			if si != "" || sj != "" {
				if desc {
					return si > sj
				}
				return si < sj
			}
			if desc {
				return fi > fj
			}
			return fi < fj
		})
	}
	total := len(list)
	n := argN(a, "limit", 10, 1, 30)
	if len(list) > n {
		list = list[:n]
	}
	for _, o := range list {
		la, _ := o["lat"].(float64)
		lo, _ := o["lon"].(float64)
		o["link"] = linkOf(l.ID, "", "", "", la, lo)
		delete(o, "text")
	}
	out := js{"layer": l.ID, "name": l.Name, "total": total, "rows": list, "updated": stampOf(at), "src": srcs(l.Src)}
	if !ready {
		out["note"] = "這個來源剛啟動、還在載入，資料可能不完整"
	}
	return toolOut{Data: out}, nil
}

// ---- detail ----

func toolDetail(run *agentRun, a js) (toolOut, error) {
	kind, id := argS(a, "layer"), truncRunes(argS(a, "id"), 200)
	if kind == "report" {
		return reportDetail(run, id, argB(a, "look"))
	}
	l := layerOf(kind)
	if l == nil || !l.on() {
		return toolOut{}, toolErr("沒有這個種類")
	}
	rows, _, _ := l.Rows()
	var row []any
	for _, r := range rows {
		if str(r[0]) == id {
			row = r
			break
		}
	}
	if row == nil {
		return toolOut{}, toolErr("找不到這一筆（代碼可能已經變了，請重新 search）")
	}
	o := l.obj(row)
	la, lo := l.at(row)
	o["lat"], o["lon"], o["link"] = la, lo, linkOf(l.ID, "", "", "", la, lo)
	x, y := gisTo3826(la, lo)
	if rv, d := nearestRiver(x, y); rv != "" && d >= 0 && d <= 2000 && o["river"] == nil {
		o["nearest_river"], o["to_river_m"] = rv, math.Round(d)
	}
	used := []string{l.Src}
	var images []js
	switch kind {
	case "level":
		liveHistMu.Lock()
		pts := liveHist[shortID(id)]
		var hist [][]any
		step := max(1, len(pts)/12)
		for i := 0; i < len(pts); i += step {
			hist = append(hist, []any{pts[i].At, pts[i].Level})
		}
		if n := len(pts); n > 0 && (len(hist) == 0 || hist[len(hist)-1][0] != pts[n-1].At) {
			hist = append(hist, []any{pts[n-1].At, pts[n-1].Level})
		}
		liveHistMu.Unlock()
		if len(hist) > 0 {
			o["last_24h"] = hist
			o["note"] = "水位是未經品管的原始值；測站水位不等於附近任一點的水深"
		}
	case "rpi":
		if trend, ok := row[9].([][]any); ok {
			if len(trend) > 14 {
				trend = trend[len(trend)-14:]
			}
			o["rpi_trend"] = trend
		}
		o["scale"] = "RPI ≤2 未（稍）受污染、≤3 輕度、≤6 中度、>6 嚴重"
	case "outlet":
		v, _ := feedPenalty.peek()
		by, _ := v.(map[string][]penalty)
		var list []js
		for i, p := range by[str(row[5])] {
			if i == 5 {
				break
			}
			list = append(list, js{"date": p.Date, "fine_ntd": p.Money, "law": p.Law, "fact": truncRunes(p.Fact, 100), "by": p.By})
		}
		o["penalties"] = list
		o["note"] = "這是公開的申報與裁處紀錄，不代表目前正在污染"
		used = append(used, "penalty")
	case "ebird":
		if !locIDRe.MatchString(id) {
			break
		}
		key := "hs:" + id
		var b *birdsNear
		if v, ok := birdCache.get(key); ok {
			b, _ = v.(*birdsNear)
		} else if got, err := ebirdRecent("data/obs/" + url.PathEscape(id) + "/recent?back=30&sppLocale=zh"); err == nil {
			b = got
			birdCache.put(key, got)
		}
		if b != nil {
			var names []string
			for i, it := range b.Items {
				if i == 25 {
					break
				}
				names = append(names, it.Name)
			}
			o["birds_30d"] = js{"species": b.Species, "names": names}
		}
	case "iriver":
		if items, ok := row[11].([][2]string); ok && len(items) > 0 {
			m := js{}
			for _, it := range items {
				m[it[0]] = it[1]
			}
			o["survey"] = m
		}
		o["license"] = "CC BY-NC 4.0（作者：" + str(row[6]) + "，台灣河溪守護網）"
	case "cams":
		urls, _ := row[4].([]string)
		o["source"] = camSource[str(row[5])]
		o["refresh"] = map[string]string{"road": "約 10 秒", "swc": "約 15 秒", "wra": "約 30 秒", "iot": "約 1 分鐘"}[str(row[5])]
		if argB(a, "look") && len(urls) > 0 {
			if b, err := govGet(camURL(urls[0])+freshParam(urls[0]), 3<<20); err == nil {
				if mime := http.DetectContentType(b); mime == "image/jpeg" || mime == "image/png" {
					images = append(images, js{"mime": mime, "data": base64.StdEncoding.EncodeToString(b)})
					o["snapshot"] = "已附上 " + time.Now().In(taipei).Format("15:04") + " 抓到的畫面"
				}
			}
			if images == nil {
				o["snapshot"] = "現在拿不到畫面（鏡頭可能離線）"
			}
		}
	}
	o["src"] = srcs(used...)
	return toolOut{Data: o, Images: images}, nil
}

// freshParam：影像網址加上時間參數（避開快取，拿到最新一張）。
func freshParam(u string) string {
	sep := "?"
	if strings.Contains(u, "?") {
		sep = "&"
	}
	return sep + "t=" + strconv.FormatInt(time.Now().Unix(), 10)
}

func reportDetail(run *agentRun, id string, look bool) (toolOut, error) {
	rid, err := strconv.Atoi(id)
	if err != nil {
		return toolOut{}, toolErr("紀錄編號不對")
	}
	var river, loc, cat, desc, status, ctx, ai, town, village string
	var taken, created, aiOK int64
	var la, lo *float64
	var owner *int64
	var public int
	err = appDB.QueryRow(`SELECT river,location,category,description,status,context,taken_at,created_at,photo_lat,photo_lon,user_id,ai,ai_ok,town,village,`+pubWhere("", run.demo)+
		` FROM reports WHERE id=?`, rid).Scan(&river, &loc, &cat, &desc, &status, &ctx, &taken, &created, &la, &lo, &owner, &ai, &aiOK, &town, &village, &public)
	if err != nil || (public == 0 && (owner == nil || run.user == 0 || int64(run.user) != *owner)) {
		return toolOut{}, toolErr("找不到這則紀錄（或還沒公開）")
	}
	var photos int
	_ = appDB.QueryRow("SELECT COUNT(*) FROM report_photos WHERE report_id=?", rid).Scan(&photos)
	tags, _ := tagsOf(appDB, int64(rid), "on")
	o := js{"id": rid, "tags": tags, "river": river, "location": loc, "description": desc, "photos": photos, "status": status,
		"created": stampOf(time.Unix(created, 0)), "link": "/r/" + id}
	_ = cat
	var secs float64
	if appDB.QueryRow("SELECT secs FROM report_audio WHERE report_id=?", rid).Scan(&secs) == nil {
		o["recording_seconds"] = secs
	}
	if taken > 0 {
		o["taken"] = stampOf(time.Unix(taken, 0))
	}
	if la != nil && lo != nil {
		o["lat"], o["lon"] = *la, *lo
	}
	if ctx != "" {
		var c any
		if json.Unmarshal([]byte(ctx), &c) == nil {
			o["environment_then"] = c
		}
	}
	if village != "" || town != "" {
		o["place"] = town + village
	}
	if ai != "" && aiOK == 1 { // AI 整理（審查確認過的）：只給大類與數量，不含物種
		var d aiDoc
		if json.Unmarshal([]byte(ai), &d) == nil {
			o["ai_summary"] = js{"summary": d.Summary, "objects": d.Objects, "life": d.Life, "dead_fish": d.DeadFish, "trash_level": d.Trash, "water": d.Water, "severity": d.Severity}
		}
	}
	if sp := reportSpecies(int64(rid), false); len(sp) > 0 { // 錄音裡聽到的、相片裡看到的
		o["species"] = sp
		o["species_note"] = "物種來自專門的聲音或影像辨識模型（不是你判斷的）；likely 是兩個模型一致且附近有紀錄，maybe 只是可能，confirmed 是審查確認過的"
	}
	var images []js
	if look && photos > 0 {
		var blob []byte
		if appDB.QueryRow("SELECT photo_blob FROM report_photos WHERE report_id=? ORDER BY id LIMIT 1", rid).Scan(&blob) == nil {
			if b, err := makeThumbEdge(blob, 768); err == nil {
				images = append(images, js{"mime": "image/jpeg", "data": base64.StdEncoding.EncodeToString(b)})
				o["photo"] = "已附上第一張相片"
			}
		}
	}
	return toolOut{Data: o, Images: images}, nil
}

// ---- species ----

var speciesCache = &civicCache{ttl: time.Hour}

func toolSpecies(_ *agentRun, a js) (toolOut, error) {
	name := truncRunes(argS(a, "name"), 60)
	if utf8.RuneCountInString(name) < 2 {
		return toolOut{}, toolErr("物種名稱太短")
	}
	lat, lon, hasAt := argAt(a)
	// 先找鳥（eBird 分類表：中文或學名）
	taxa, _ := feedEbirdTaxa.value().(map[string]string)
	sci, zh := "", ""
	var similar []string
	nq := normText(name)
	for s, c := range taxa {
		if normText(c) == nq || strings.EqualFold(s, name) {
			sci, zh = s, c
			break
		}
		if strings.Contains(normText(c), nq) && len(similar) < 8 {
			similar = append(similar, c)
		}
	}
	if sci != "" && keyOn("ebird") {
		out := js{"name": zh, "sci": sci, "group": "鳥類"}
		codes := ebirdCodes.Load()
		if codes != nil {
			code := (*codes)[sci]
			key := "sp:" + code
			var list []map[string]any
			if v, ok := speciesCache.get(key); ok {
				list, _ = v.([]map[string]any)
			} else if ebirdJSON("data/obs/TW/recent/"+url.PathEscape(code)+"?back=30", 4<<20, &list) == nil {
				speciesCache.put(key, list)
			}
			type seen struct {
				o js
				d float64
			}
			var all []seen
			for _, s := range list {
				la, _ := num(s["lat"])
				lo, _ := num(s["lng"])
				o := js{"place": str(s["locName"]), "date": str(s["obsDt"]), "lat": la, "lon": lo, "link": linkOf("", "", "", "", la, lo)}
				if n, ok := num(s["howMany"]); ok {
					o["count"] = n
				}
				d := 0.0
				if hasAt {
					d = haversineM(lat, lon, la, lo)
					o["dist_m"] = math.Round(d)
				}
				all = append(all, seen{o, d})
			}
			if hasAt {
				sort.Slice(all, func(i, j int) bool { return all[i].d < all[j].d })
			} else {
				sort.Slice(all, func(i, j int) bool { return str(all[i].o["date"]) > str(all[j].o["date"]) })
			}
			var items []js
			for i, s := range all {
				if i == 8 {
					break
				}
				items = append(items, s.o)
			}
			out["ebird_30d_taiwan"] = js{"places": len(list), "items": items}
		}
		if v, _ := feedXC.peek(); v != nil {
			var recs []js
			n := 0
			for _, s := range v.([]natSound) {
				if s.Sci != sci {
					continue
				}
				n++
				if len(recs) < 3 {
					recs = append(recs, js{"type": s.Type, "date": s.Date, "by": s.By, "license": s.Lic, "page": s.Page})
				}
			}
			out["xeno_canto_recordings_taiwan"] = js{"n": n, "items": recs}
		}
		out["src"] = srcs("ebird", "xc")
		return toolOut{Data: out}, nil
	}
	// 其他生物：iNaturalist（臺灣 place_id 7887）
	key := "in:" + nq
	if v, ok := speciesCache.get(key); ok {
		return toolOut{Data: v}, nil
	}
	var tx struct {
		Results []struct {
			ID     int64  `json:"id"`
			Name   string `json:"name"`
			Common string `json:"preferred_common_name"`
			Rank   string `json:"rank"`
			Iconic string `json:"iconic_taxon_name"`
		} `json:"results"`
	}
	if err := govJSON("https://api.inaturalist.org/v1/taxa/autocomplete?per_page=5&locale=zh-TW&q="+url.QueryEscape(name), 2<<20, &tx); err != nil || len(tx.Results) == 0 {
		out := js{"found": false, "hint": "eBird 與 iNaturalist 都找不到這個名稱"}
		if len(similar) > 0 {
			out["similar_birds"] = similar
		}
		return toolOut{Data: out}, nil
	}
	t := tx.Results[0]
	q := url.Values{"taxon_id": {strconv.FormatInt(t.ID, 10)}, "place_id": {"7887"}, "quality_grade": {"research"}, "per_page": {"6"},
		"order_by": {"observed_on"}, "locale": {"zh-TW"}}
	if hasAt {
		q.Set("lat", fmt.Sprintf("%.3f", lat))
		q.Set("lng", fmt.Sprintf("%.3f", lon))
		q.Set("radius", "30")
	}
	var obs struct {
		Total   int `json:"total_results"`
		Results []struct {
			URI      string `json:"uri"`
			Observed string `json:"observed_on"`
			Place    string `json:"place_guess"`
		} `json:"results"`
	}
	out := js{"name": t.Common, "sci": t.Name, "rank": t.Rank, "group": t.Iconic}
	if govJSON("https://api.inaturalist.org/v1/observations?"+q.Encode(), 4<<20, &obs) == nil {
		var items []js
		for _, o := range obs.Results {
			items = append(items, js{"date": o.Observed, "place": o.Place, "page": o.URI})
		}
		scope := "taiwan"
		if hasAt {
			scope = "within_30km"
		}
		out["inaturalist_research_grade"] = js{"scope": scope, "n": obs.Total, "latest": items}
	}
	out["src"] = srcs("inat")
	speciesCache.put(key, out)
	return toolOut{Data: out}, nil
}

// ---- 示警、今日、來源、維基 ----

func toolAlerts(_ *agentRun, a js) (toolOut, error) {
	var list []js
	if lat, lon, ok := argAt(a); ok {
		t, ok := townAt(lat, lon)
		if !ok {
			return toolOut{}, toolErr("查不到這個座標的鄉鎮")
		}
		list = alertsFor(t)
		return toolOut{Data: js{"town": t.county + t.town, "n": len(list), "items": list, "src": srcs("alerts")}}, nil
	}
	all, _, _ := activeAlerts()
	for i, al := range all {
		if i == 12 {
			break
		}
		list = append(list, alertObj(al))
	}
	return toolOut{Data: js{"n": len(all), "items": list, "src": srcs("alerts")}}, nil
}

func toolToday(_ *agentRun, _ js) (toolOut, error) {
	out := js(todayData())
	out["src"] = srcs("alerts", "level", "rain", "reservoir")
	return toolOut{Data: out}, nil
}

func toolSources(_ *agentRun, a js) (toolOut, error) {
	q := normText(argS(a, "q"))
	var items []js
	for _, s := range sources {
		if q != "" && !strings.Contains(normText(s.Name+s.Means+s.By+s.Group), q) {
			continue
		}
		o := s.out()
		it := js{"name": o.Name, "group": o.Group, "by": o.By, "state": o.State}
		if o.Observed != "" {
			it["observed"] = o.Observed
		} else if o.Fetched != "" {
			it["fetched"] = o.Fetched
		}
		if q != "" {
			it["means"], it["license"], it["url"] = o.Means, o.License, o.URL
		}
		items = append(items, it)
	}
	return toolOut{Data: js{"n": len(items), "items": items, "states": "ok 正常、late 延遲、wait 載入中、fail 失敗、off 未啟用", "page": "/data"}}, nil
}

var wikiCache = &civicCache{ttl: 24 * time.Hour}

// wikiPage：中文維基百科某個條目（照標題，不搜尋）的摘要；沒有、或是消歧義頁回 false。
func wikiPage(t string) (js, bool) {
	b, err := govGetH(wikiAPI+"/page/summary/"+url.PathEscape(strings.ReplaceAll(t, " ", "_")), map[string]string{"Accept-Language": "zh-tw"}, 1<<20)
	if err != nil {
		return nil, false
	}
	var d struct {
		Type, Title, Extract string
		URLs                 struct {
			Desktop struct{ Page string } `json:"desktop"`
		} `json:"content_urls"`
	}
	if json.Unmarshal(b, &d) != nil || d.Extract == "" || d.Type == "disambiguation" {
		return nil, false
	}
	return js{"title": d.Title, "extract": truncRunes(d.Extract, 600), "url": d.URLs.Desktop.Page, "license": "CC BY-SA 4.0"}, true
}

// wikiSummary：中文維基百科的摘要（臺灣正體）；找不到條目時用搜尋的第一筆。
func wikiSummary(title string) (js, error) {
	if title == "" {
		return nil, toolErr("沒有條目名稱")
	}
	if v, ok := wikiCache.get(title); ok {
		m, _ := v.(js)
		return m, nil
	}
	hdr := map[string]string{"Accept-Language": "zh-tw"}
	get := wikiPage
	m, ok := get(title)
	if !ok {
		var s struct {
			Query struct {
				Search []struct{ Title string } `json:"search"`
			} `json:"query"`
		}
		if b, err := govGetH("https://zh.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=1&srsearch="+url.QueryEscape(title), hdr, 1<<20); err == nil &&
			json.Unmarshal(b, &s) == nil && len(s.Query.Search) > 0 {
			m, ok = get(s.Query.Search[0].Title)
		}
	}
	if !ok {
		wikiCache.put(title, js(nil))
		return nil, toolErr("維基百科沒有這個條目")
	}
	wikiCache.put(title, m)
	return m, nil
}

func toolWiki(_ *agentRun, a js) (toolOut, error) {
	m, err := wikiSummary(truncRunes(argS(a, "title"), 100))
	if err != nil {
		return toolOut{}, err
	}
	return toolOut{Data: m}, nil
}

// ---- 回報 ----

func toolReports(run *agentRun, a js) (toolOut, error) {
	conds := []string{pubWhere("", run.demo)}
	var args []any
	if q := truncRunes(argS(a, "q"), 100); q != "" {
		like := "%" + likeEsc(q) + "%"
		conds = append(conds, `(location LIKE ? ESCAPE '\' OR description LIKE ? ESCAPE '\' OR river LIKE ? ESCAPE '\')`)
		args = append(args, like, like, like)
	}
	if rv := argS(a, "river"); rv != "" {
		conds = append(conds, "river=?")
		args = append(args, rv)
	}
	if t := argS(a, "tag"); t != "" && inList(t, tagActive()) {
		conds = append(conds, "id IN (SELECT report_id FROM report_tags WHERE tag=? AND state='on')")
		args = append(args, t)
	}
	if d := argN(a, "days", 0, 0, 3650); d > 0 {
		conds = append(conds, "created_at>=?")
		args = append(args, time.Now().Unix()-int64(d)*86400)
	}
	lat, lon, hasAt := argAt(a)
	km := 3.0
	if v, ok := argF(a, "km"); ok {
		km = math.Max(0.1, math.Min(50, v))
	}
	if hasAt {
		dl := km / 111.0
		dg := km / (111.0 * math.Cos(lat*math.Pi/180))
		conds = append(conds, "photo_lat BETWEEN ? AND ? AND photo_lon BETWEEN ? AND ?")
		args = append(args, lat-dl, lat+dl, lon-dg, lon+dg)
	}
	rows, err := appDB.Query(`SELECT id,river,location,description,created_at,COALESCE(photo_lat,0),COALESCE(photo_lon,0) FROM reports WHERE `+
		strings.Join(conds, " AND ")+` ORDER BY id DESC LIMIT 2000`, args...)
	if err != nil {
		return toolOut{}, toolErr("紀錄資料暫時讀不到")
	}
	type rep struct {
		id, at           int64
		river, loc, desc string
		tags             []string
		la, lo           float64
	}
	var list []rep
	for rows.Next() {
		var x rep
		if rows.Scan(&x.id, &x.river, &x.loc, &x.desc, &x.at, &x.la, &x.lo) == nil {
			if hasAt && haversineM(lat, lon, x.la, x.lo) > km*1000 {
				continue
			}
			list = append(list, x)
		}
	}
	rows.Close()
	ids := make([]int64, len(list))
	for i, x := range list {
		ids[i] = x.id
	}
	tagsBy := tagsPublic(ids)
	for i := range list {
		list[i].tags = tagsBy[list[i].id]
	}
	out := js{"total": len(list), "note": "只含通過審查的公開紀錄；紀錄是民眾的現場觀察，不代表污染判定"}
	if g := argS(a, "group"); g != "" {
		count := map[string]int{}
		for _, x := range list {
			switch g {
			case "river":
				count[x.river]++
			case "month":
				count[time.Unix(x.at, 0).In(taipei).Format("2006-01")]++
			default: // 一則可以有很多個標籤：各標籤的筆數加起來會比總數多
				for _, t := range x.tags {
					count[t]++
				}
			}
		}
		type kv struct {
			K string `json:"key"`
			N int    `json:"n"`
		}
		var groups []kv
		for k, n := range count {
			groups = append(groups, kv{k, n})
		}
		sort.Slice(groups, func(i, j int) bool {
			if g == "month" {
				return groups[i].K > groups[j].K
			}
			return groups[i].N > groups[j].N
		})
		if len(groups) > 24 {
			groups = groups[:24]
		}
		out["groups"] = groups
		return toolOut{Data: out}, nil
	}
	var items []js
	for i, x := range list {
		if i == argN(a, "limit", 8, 1, 20) {
			break
		}
		it := js{"id": x.id, "tags": x.tags, "river": x.river, "location": x.loc, "description": truncRunes(x.desc, 100),
			"date": time.Unix(x.at, 0).In(taipei).Format("2006-01-02"), "link": "/r/" + strconv.FormatInt(x.id, 10)}
		if hasAt {
			it["dist_m"] = math.Round(haversineM(lat, lon, x.la, x.lo))
		}
		items = append(items, it)
	}
	out["items"] = items
	return toolOut{Data: out}, nil
}

func toolMyReports(run *agentRun, _ js) (toolOut, error) {
	if run.user == 0 {
		return toolOut{Data: js{"login_required": true, "hint": "使用者沒有登入，看不到他的紀錄；請他登入後再問"}}, nil
	}
	rows, err := appDB.Query(`SELECT id,river,location,status,note,created_at FROM reports WHERE user_id=? ORDER BY id DESC LIMIT 12`, run.user)
	if err != nil {
		return toolOut{}, toolErr("紀錄資料暫時讀不到")
	}
	var items []js
	for rows.Next() {
		var id, at int64
		var river, loc, status, note string
		if rows.Scan(&id, &river, &loc, &status, &note, &at) == nil {
			it := js{"id": id, "river": river, "location": loc, "status": status, "date": time.Unix(at, 0).In(taipei).Format("2006-01-02"),
				"link": "/r/" + strconv.FormatInt(id, 10)}
			if note != "" {
				it["review_note"] = truncRunes(note, 80)
			}
			items = append(items, it)
		}
	}
	rows.Close()
	for _, it := range items { // 自己的紀錄：採用的標籤（建議的不算）
		if tags, err := tagsOf(appDB, it["id"].(int64), "on"); err == nil {
			it["tags"] = tags
		}
	}
	var total int
	_ = appDB.QueryRow("SELECT COUNT(*) FROM reports WHERE user_id=?", run.user).Scan(&total)
	return toolOut{Data: js{"total": total, "items": items}}, nil
}

func toolDraft(run *agentRun, a js) (toolOut, error) {
	var tags []string
	allowed := tagActive("issue", "view", "other")
	if list, ok := a["tags"].([]any); ok {
		for _, v := range list {
			if t, _ := v.(string); inList(t, allowed) && !inList(t, tags) && len(tags) < 6 {
				tags = append(tags, t)
			}
		}
	}
	lat, lon, ok := argAt(a)
	var ids []int64
	var taken int64
	sumLa, sumLo, n := 0.0, 0.0, 0
	for _, p := range run.photos {
		ids = append(ids, p.ID)
		if p.Lat != 0 || p.Lon != 0 {
			sumLa += p.Lat
			sumLo += p.Lon
			n++
		}
		if taken == 0 && p.Taken > 0 {
			taken = p.Taken
		}
	}
	if !ok && n > 0 {
		lat, lon, ok = sumLa/float64(n), sumLo/float64(n), true
	}
	if !ok && inTaiwan(run.at[0], run.at[1]) {
		lat, lon, ok = run.at[0], run.at[1], true
	}
	d := js{"tags": tags, "location": truncRunes(argS(a, "location"), 120), "description": truncRunes(argS(a, "description"), 2000), "photos": ids}
	if ok {
		d["lat"], d["lon"] = round5(lat), round5(lon)
		if name, _, err := riverAt(appDB, lat, lon); err == nil && name != "" {
			d["river"] = name
		}
	}
	if taken > 0 {
		d["taken_at"] = taken
	}
	msg := "草稿已經顯示給使用者確認，還沒有送出。請用一句話請他確認內容、按「送出」或「在表單裡編輯」；不要說已經送出。"
	if len(ids) == 0 {
		msg += "這則訊息沒有相片，紀錄要有相片或錄音，請他在確認卡上加相片，或改到表單錄一段聲音。"
	}
	if !ok {
		msg += "沒有位置，請他在表單裡選位置。"
	}
	return toolOut{Data: js{"ok": true, "message": msg}, Client: js{"draft": d}, End: true}, nil
}

// toolStats：公開回報的統計（stats.go 同一份計算）。
func toolStats(run *agentRun, a js) (toolOut, error) {
	q := url.Values{}
	for _, k := range []string{"river", "basin", "town", "kind", "tag"} {
		if v := argS(a, k); v != "" {
			q.Set(k, v)
		}
	}
	if n := argN(a, "months", 12, 1, 36); n != 12 {
		q.Set("months", strconv.Itoa(n))
	}
	out, err := statBuild(statFilterOf(q), run.demo)
	if err != nil {
		return toolOut{}, toolErr("統計暫時算不出來")
	}
	link := "/stats"
	if len(q) > 0 {
		link += "?" + q.Encode()
	}
	out["link"] = link
	out["note"] = "只含通過審查的公開紀錄；紀錄是民眾的現場觀察，不代表污染判定。一則可以有很多個標籤；issue＝有需要關注的標籤。死魚與垃圾只算 AI 整理後經審查確認的（total.ai_checked 則）。hear 是錄音：物種來自專門的聲音辨識模型，NDSI 從 -1（都是人為聲）到 1（都是生物聲）。"
	return toolOut{Data: out}, nil
}
