package main

// reportai.go：回報送出之後的整理（背景 worker，不擋送件與審查）。一次一則、最舊的先，每則：
//   1. 地點：國土測繪中心的鄉鎮村里（agent.go:townAt，有快取）存成 town_code／town／village——統計的地點單位是「河川＋村里」
//      （河川線沒有順序與里程，做不了沿河每公里；村里由座標推導、人人看得懂）。
//   2. 結構化：相片縮圖（最多四張、短邊 768、重新編碼去掉 EXIF；WebP 原檔小就直接給）＋使用者勾的標籤與說明交給 gateway 的
//      /v1/complete（背景專案 rivereyebg，與問問河的預算分開），依 report-ai.md 輸出固定詞彙的 JSON；伺服器白名單重建、
//      數字夾在範圍內（物種是提示裡的軟性規範，不在程式裡替換）。座標、帳號與聯絡方式不送給模型。
//      整理出來的垃圾、油污、泡沫、死魚、生物大類與模型提的標籤，只寫成「建議」（tags.go:tagSuggest），蓋不過使用者的選擇。
//      只有聲音、又沒有說明的紀錄沒有東西可整理：不呼叫模型（ai_state＝none，村里照樣查）。
// 事件歸併在送件當下就決定（eventAssign，同一個寫入交易）：主要標籤同一種、離錨點 300 公尺內、48 小時內，event_id＝錨點回報的編號。
// 審查與 AI 的先後：AI 的欄位要 ai_ok＝1 才進公開統計——審查時 AI 已經做完（卡片上看得到）就隨通過一起確認；
// 通過之後才做完的要在後台另外確認。示範帳號的回報直接確認（只有它自己看得到）。
// 失敗：預算用完（429 budget）暫停十分鐘；連不上、模型出錯或輸出不是 JSON 就退避重試（1、5、30 分鐘），三次後標 failed；
// 沒設 gateway 標 off（之後設了，重啟時重新排隊）。每天最多整理 aiDailyMax 則，超過的留到隔天。

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

//go:embed report-ai.md
var reportAIPrompt string

const aiDailyMax = 400

var (
	aiScenes  = []string{"水面", "河岸", "橋下", "河濱公園", "堤防道路", "排水口", "其他"}
	aiObjects = []string{"寶特瓶", "塑膠袋", "塑膠容器", "保麗龍", "菸蒂", "鐵鋁罐", "玻璃瓶", "漁具", "輪胎", "大型廢棄物", "營建廢棄物", "紙類", "衣物布料", "口罩", "外帶餐具", "排水口", "其他垃圾"}
	lifeWords = []string{"魚", "鳥", "兩棲爬蟲", "哺乳動物", "昆蟲", "植物", "其他生物"}
	aiColors  = []string{"清澈", "綠色", "褐色", "灰色", "黑色", "紅色", "白濁", "其他", "看不出"}
)

type aiCount struct {
	What string `json:"what"`
	N    int    `json:"n"`
}

type aiWater struct {
	Color string `json:"color"`
	Foam  bool   `json:"foam"`
	Oil   bool   `json:"oil"`
}

type aiPrivacy struct {
	Faces  bool `json:"faces"`
	Plates bool `json:"plates"`
}

// aiDoc：存在 reports.ai 的整理結果（審查時可以改）。
type aiDoc struct {
	Summary   string    `json:"summary"`
	Scene     string    `json:"scene"`
	Objects   []aiCount `json:"objects"`
	Life      []aiCount `json:"life"`
	DeadFish  int       `json:"dead_fish"`
	Trash     int       `json:"trash_level"`
	Water     aiWater   `json:"water"`
	Severity  int       `json:"severity"`
	Privacy   aiPrivacy `json:"privacy"`
	Mismatch  bool      `json:"mismatch,omitempty"`
	Tags      []string  `json:"tags,omitempty"` // 模型建議、使用者沒勾的標籤（需要關注、景象）
	OtherNorm string    `json:"other_norm,omitempty"`
	At        int64     `json:"at"`
	By        string    `json:"by,omitempty"` // 審查時改過：誰
}

func clampInt(v any, lo, hi int) int {
	f, _ := num(v)
	if math.IsNaN(f) {
		return lo
	}
	return max(lo, min(hi, int(math.Round(f))))
}

func pickWord(v any, list []string) string {
	s, _ := v.(string)
	s = strings.TrimSpace(s)
	if inList(s, list) {
		return s
	}
	return ""
}

func aiCounts(v any, vocab []string, maxN int) []aiCount {
	list, _ := v.([]any)
	seen := map[string]int{}
	out := []aiCount{}
	for _, it := range list {
		m, _ := it.(map[string]any)
		w := pickWord(m["what"], vocab)
		if w == "" {
			continue
		}
		n := clampInt(m["n"], 0, maxN)
		if i, ok := seen[w]; ok {
			out[i].N = min(maxN, out[i].N+n)
			continue
		}
		seen[w] = len(out)
		out = append(out, aiCount{w, n})
		if len(out) == 12 {
			break
		}
	}
	return out
}

func boolOf(v any) bool { b, _ := v.(bool); return b }

// aiClean：模型或後台給的整理結果，照白名單重建（未知的鍵丟掉、字詞只收固定詞彙、數字夾在範圍內）。chosen＝使用者勾的標籤。
func aiClean(m map[string]any, chosen []string) aiDoc {
	d := aiDoc{
		Summary:  aiLine(strOf(m, "summary"), 80),
		Scene:    pickWord(m["scene"], aiScenes),
		Objects:  aiCounts(m["objects"], aiObjects, 999),
		Life:     aiCounts(m["life"], lifeWords, 999),
		DeadFish: clampInt(m["dead_fish"], 0, 99999),
		Trash:    clampInt(m["trash_level"], 0, 3),
		Severity: clampInt(m["severity"], 0, 3),
		At:       time.Now().Unix(),
	}
	if w, ok := m["water"].(map[string]any); ok {
		d.Water = aiWater{Color: pickWord(w["color"], aiColors), Foam: boolOf(w["foam"]), Oil: boolOf(w["oil"])}
	}
	if p, ok := m["privacy"].(map[string]any); ok {
		d.Privacy = aiPrivacy{Faces: boolOf(p["faces"]), Plates: boolOf(p["plates"])}
	}
	d.Mismatch = boolOf(m["mismatch"])
	if list, ok := m["tags"].([]any); ok {
		allowed := tagActive("issue", "view")
		for _, v := range list {
			if s, _ := v.(string); inList(s, allowed) && !inList(s, chosen) && !inList(s, d.Tags) && len(d.Tags) < 4 {
				d.Tags = append(d.Tags, s)
			}
		}
	}
	if inList(tagOther, chosen) {
		if n := strings.TrimSpace(strOf(m, "other_norm")); tagNameOK(truncRunes(n, 8)) && !isSpeciesName(n) {
			d.OtherNorm = truncRunes(n, 8)
		}
	}
	return d
}

// aiLife：整理裡的生物大類 → 生命標籤（只有大類，模型不認物種）。
var aiLife = map[string]string{"魚": "魚類", "鳥": "鳥類", "昆蟲": "昆蟲", "植物": "植物", "哺乳動物": "哺乳類"}

// aiTags：一份整理推導出的建議標籤（垃圾量、油污、泡沫、死魚、生物大類，加上模型提的）。
func aiTags(d aiDoc) []string {
	out := append([]string{}, d.Tags...)
	add := func(t string) {
		if !inList(t, out) {
			out = append(out, t)
		}
	}
	if d.Trash > 0 {
		add("垃圾")
	}
	if d.Water.Oil {
		add("油污")
	}
	if d.Water.Foam {
		add("泡沫")
	}
	if d.DeadFish > 0 {
		add("死魚")
	}
	for _, l := range d.Life {
		if t := aiLife[l.What]; t != "" {
			add(t)
		}
	}
	return out
}

// ---- gateway ----

func bgProject() string {
	if p := strings.TrimSpace(os.Getenv("AGENT_BG_PROJECT")); p != "" {
		return p
	}
	return "rivereyebg"
}

var (
	errBudget = errors.New("預算用完")
	errBusy   = errors.New("AI 忙線中")
)

// agentComplete：gateway 的 /v1/complete（單次、不帶工具）。status 是 gateway 的 HTTP 狀態（0＝連不上）。
func agentComplete(project, system string, content any, maxTokens int, timeout time.Duration) (string, int, error) {
	body, _ := json.Marshal(js{"system": system, "maxTokens": maxTokens, "messages": []js{{"role": "user", "content": content}}})
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	resp, err := agentDo(ctx, agentHTTP, http.MethodPost, "/v1/complete?project="+url.QueryEscape(project), body, 10*time.Second)
	if err != nil {
		return "", 0, err
	}
	defer resp.Body.Close()
	var d struct {
		Text  string `json:"text"`
		Error string `json:"error"`
		Stop  string `json:"stop"`
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 256<<10)).Decode(&d)
	switch {
	case resp.StatusCode == http.StatusTooManyRequests && d.Error == "budget":
		return "", resp.StatusCode, errBudget
	case resp.StatusCode == http.StatusTooManyRequests:
		return "", resp.StatusCode, errBusy
	case resp.StatusCode != http.StatusOK:
		return "", resp.StatusCode, fmt.Errorf("gateway %d %s", resp.StatusCode, d.Error)
	case d.Stop != "" && d.Stop != "stop":
		return "", 502, fmt.Errorf("輸出沒有完成（%s）", d.Stop)
	}
	return d.Text, resp.StatusCode, nil
}

// photoParts：回報的相片（最多 n 張）轉成給模型看的圖片。一次只讀一張的原檔。
func photoParts(reportID int64, n int) []js {
	var ids []int64
	rows, err := appDB.Query("SELECT id FROM report_photos WHERE report_id=? ORDER BY id LIMIT ?", reportID, n)
	if err != nil {
		return nil
	}
	for rows.Next() {
		var id int64
		if rows.Scan(&id) == nil {
			ids = append(ids, id)
		}
	}
	rows.Close()
	var out []js
	for _, id := range ids {
		var blob []byte
		if appDB.QueryRow("SELECT photo_blob FROM report_photos WHERE id=?", id).Scan(&blob) != nil {
			continue
		}
		if p := imagePart(blob); p != nil {
			out = append(out, p)
		}
	}
	return out
}

// imagePart：一張相片給模型看的形式：標準庫解得開的縮成短邊 768 的 JPEG（重新編碼，EXIF 與位置一併去掉）；
// WebP 解不開，1.5 MB 以內原檔直接給（瀏覽器轉出來的 WebP 本來就沒有 EXIF）；其他格式略過。
func imagePart(blob []byte) js {
	thumbSlots <- struct{}{}
	b, err := makeThumbEdge(blob, 768)
	<-thumbSlots
	if err == nil {
		return js{"type": "image", "mime": "image/jpeg", "data": base64.StdEncoding.EncodeToString(b)}
	}
	if sniffImageKind(blob) == "webp" && len(blob) <= 1500<<10 {
		return js{"type": "image", "mime": "image/webp", "data": base64.StdEncoding.EncodeToString(blob)}
	}
	return nil
}

// ---- worker ----

var aiWake = make(chan struct{}, 1)

// aiKick：有新回報或被要求重做時叫醒 worker。
func aiKick() {
	select {
	case aiWake <- struct{}{}:
	default:
	}
}

var aiRun struct {
	sync.Mutex
	pause time.Time
	day   string
	calls int
	last  string // 最近一次的錯誤（後台總覽看）
}

func aiNote(e string) {
	aiRun.Lock()
	aiRun.last = e
	aiRun.Unlock()
}

// aiTake：今天還能不能再呼叫模型（預算暫停中或達每天上限就不行）；可以就記一次。
func aiTake() bool {
	aiRun.Lock()
	defer aiRun.Unlock()
	if time.Now().Before(aiRun.pause) {
		return false
	}
	if d := chatDay(); d != aiRun.day {
		aiRun.day, aiRun.calls = d, 0
	}
	if aiRun.calls >= aiDailyMax {
		return false
	}
	aiRun.calls++
	return true
}

func reportKeep() {
	defer func() {
		if e := recover(); e != nil {
			log.Printf("回報整理停止：%v", e)
		}
	}()
	time.Sleep(reportKeepDelay)
	eventBackfill()
	if chatOn() { // 之前沒設 gateway 的，現在設了就重新排隊
		_, _ = appDB.Exec("UPDATE reports SET ai_state='queued',ai_tries=0,ai_next=0 WHERE ai_state='off'")
	}
	if bioOn() { // 物種辨識也一樣
		_, _ = appDB.Exec("UPDATE reports SET bio_state='queued' WHERE bio_state='off'")
		_, _ = appDB.Exec("UPDATE reports SET photo_bio='queued' WHERE photo_bio='off'")
	}
	for {
		if reportStep() || bioStep() || bioPhotoStep() {
			time.Sleep(reportGap) // 單一資料庫連線與 gateway 都不擠
			continue
		}
		select {
		case <-aiWake:
		case <-time.After(reportIdle):
		}
	}
}

type aiRow struct {
	id                  int64
	desc, other         string
	tags                []string // 使用者勾的（on）
	photos              int
	river, ai, townCode string
	lat, lon            sql.NullFloat64
	taken, reviewed     int64
	tries               int
	demo                bool
}

// reportStep：整理一則；沒有可做的回 false。
func reportStep() bool {
	now := time.Now().Unix()
	var x aiRow
	err := appDB.QueryRow(`SELECT id,description,other_what,river,ai,town_code,photo_lat,photo_lon,taken_at,reviewed_at,ai_tries,
		COALESCE((SELECT demo FROM users WHERE id=reports.user_id),0),(SELECT COUNT(*) FROM report_photos WHERE report_id=reports.id)
		FROM reports WHERE ai_state IN ('queued','retry') AND ai_next<=? ORDER BY id LIMIT 1`, now).
		Scan(&x.id, &x.desc, &x.other, &x.river, &x.ai, &x.townCode, &x.lat, &x.lon, &x.taken, &x.reviewed, &x.tries, &x.demo, &x.photos)
	if err != nil {
		return false
	}
	x.tags, _ = tagsOf(appDB, x.id, "on")
	placeOK := true
	if x.townCode == "" && x.lat.Valid && x.lon.Valid && inTaiwan(x.lat.Float64, x.lon.Float64) {
		if t, ok := townAt(x.lat.Float64, x.lon.Float64); ok {
			_, _ = appDB.Exec("UPDATE reports SET town_code=?,town=?,village=? WHERE id=?", t.townCode, t.county+t.town, t.village, x.id)
		} else {
			placeOK = false
		}
	}
	state, transient := "done", false
	if x.ai == "" {
		switch {
		case x.photos == 0 && strings.TrimSpace(x.desc) == "":
			state = "none" // 只有聲音、沒有說明：沒有東西給模型整理
		case !chatOn():
			state = "off"
		case !aiTake():
			// 預算暫停或今天的量用完：這則留著，晚點再來（地點已經存好）
			_, _ = appDB.Exec("UPDATE reports SET ai_next=? WHERE id=?", now+600, x.id)
			return true
		default:
			doc, err := aiStructure(x)
			switch {
			case errors.Is(err, errBudget):
				aiRun.Lock()
				aiRun.pause = time.Now().Add(10 * time.Minute)
				aiRun.Unlock()
				aiNote("背景整理的預算用完，暫停十分鐘")
				_, _ = appDB.Exec("UPDATE reports SET ai_next=? WHERE id=?", now+600, x.id)
				return true
			case errors.Is(err, errBusy):
				_, _ = appDB.Exec("UPDATE reports SET ai_next=? WHERE id=?", now+60, x.id)
				return true
			case err != nil:
				aiNote(err.Error())
				log.Printf("回報 %d 的 AI 整理失敗：%v", x.id, err)
				transient = true
			default:
				b, _ := json.Marshal(doc)
				ok := 0
				if x.demo {
					ok = 1
				}
				_, _ = appDB.Exec("UPDATE reports SET ai=?,ai_ok=? WHERE id=?", string(b), ok, x.id)
				_ = tagSuggest(appDB, x.id, aiTags(doc), "ai")
				aiNote("")
			}
		}
	}
	if !transient && placeOK {
		_, _ = appDB.Exec("UPDATE reports SET ai_state=?,ai_next=0 WHERE id=?", state, x.id)
		return true
	}
	if x.tries+1 >= len(aiBackoff) {
		var has string
		_ = appDB.QueryRow("SELECT ai FROM reports WHERE id=?", x.id).Scan(&has)
		final := "failed"
		if has != "" {
			final = "done" // AI 有結果、只是村里查不到
		}
		_, _ = appDB.Exec("UPDATE reports SET ai_state=?,ai_tries=ai_tries+1,ai_next=0 WHERE id=?", final, x.id)
		return true
	}
	_, _ = appDB.Exec("UPDATE reports SET ai_state='retry',ai_tries=ai_tries+1,ai_next=? WHERE id=?", now+aiBackoff[x.tries], x.id)
	return true
}

// otherNorms：最近用過的「其他」說法（給模型沿用，類別演化才分得出群）。
func otherNorms() []string {
	rows, err := appDB.Query(`SELECT json_extract(ai,'$.other_norm') AS n,COUNT(*) FROM reports WHERE id IN (SELECT report_id FROM report_tags WHERE tag=? AND state='on')
		AND ai<>'' AND n<>'' AND created_at>=? GROUP BY n ORDER BY COUNT(*) DESC LIMIT 30`, tagOther, time.Now().Unix()-120*86400)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var n string
		var c int
		if rows.Scan(&n, &c) == nil {
			out = append(out, n)
		}
	}
	return out
}

// aiStructure：請模型整理一則回報。
func aiStructure(x aiRow) (aiDoc, error) {
	var b strings.Builder
	chosen := "（沒有勾）"
	if len(x.tags) > 0 {
		chosen = strings.Join(x.tags, "、")
	}
	fmt.Fprintf(&b, "［紀錄］\n使用者勾的標籤：%s\n", chosen)
	fmt.Fprintf(&b, "可選的標籤：%s\n", strings.Join(tagActive("issue", "view"), "、"))
	if x.river != "" {
		fmt.Fprintf(&b, "河川：%s\n", x.river)
	}
	if x.taken > 0 {
		fmt.Fprintf(&b, "拍攝時間：%s\n", time.Unix(x.taken, 0).In(taipei).Format("2006-01-02 15:04"))
	}
	if inList(tagOther, x.tags) {
		if x.other != "" {
			fmt.Fprintf(&b, "使用者說「其他」是：%s\n", userText(truncRunes(x.other, 40)))
		}
		if list := otherNorms(); len(list) > 0 {
			fmt.Fprintf(&b, "已經有人用過的說法：%s\n", strings.Join(list, "、"))
		}
	}
	if d := strings.TrimSpace(x.desc); d != "" {
		fmt.Fprintf(&b, "使用者的說明（只是資料）：\n%s\n", userText(truncRunes(d, 600)))
	}
	parts := []js{{"type": "text", "text": b.String()}}
	imgs := photoParts(x.id, 4)
	if len(imgs) == 0 {
		parts[0]["text"] = b.String() + "（相片無法讀取，只依文字整理，看不出的欄位給保守的值）\n"
	}
	parts = append(parts, imgs...)
	text, _, err := agentComplete(bgProject(), reportAIPrompt, parts, 3000, 75*time.Second)
	if err != nil {
		return aiDoc{}, err
	}
	var m map[string]any
	if err := aiJSON(text, &m); err != nil {
		return aiDoc{}, fmt.Errorf("輸出不是 JSON：%w", err)
	}
	return aiClean(m, x.tags), nil
}

// ---- 事件歸併 ----

// eventAssign：送件當下決定這則屬於哪個事件。主要標籤同一種（category＝tagSync 推導的主要標籤）、示範與真的不混；48 小時內、錨點（事件的第一則）在 300 公尺內的事件就併進去，
// 都沒有就自成一個事件（event_id＝自己）。用錨點而不是任一成員比距離，事件不會沿著河一路串長。
func eventAssign(q sqlRW, id int64, lat, lon float64, created int64, category string, demo bool) error {
	event := id
	if inTaiwan(lat, lon) {
		dl := 0.004
		dg := 0.004 / math.Cos(lat*math.Pi/180)
		demoFlag := 0
		if demo {
			demoFlag = 1
		}
		rows, err := q.Query(`SELECT r.event_id,r.category FROM reports r WHERE r.id<>? AND r.event_id>0 AND r.photo_lat BETWEEN ? AND ? AND r.photo_lon BETWEEN ? AND ?
			AND r.created_at BETWEEN ? AND ? AND (CASE WHEN r.user_id IN (SELECT id FROM users WHERE demo=1) THEN 1 ELSE 0 END)=?`,
			id, lat-dl, lat+dl, lon-dg, lon+dg, created-48*3600, created+48*3600, demoFlag)
		if err != nil {
			return err
		}
		group := tagKind(category)
		cand := map[int64]bool{}
		for rows.Next() {
			var e int64
			var c string
			if rows.Scan(&e, &c) == nil && tagKind(c) == group {
				cand[e] = true
			}
		}
		rows.Close()
		for e := range cand {
			if e >= event {
				continue
			}
			var la, lo sql.NullFloat64
			if q.QueryRow("SELECT photo_lat,photo_lon FROM reports WHERE id=?", e).Scan(&la, &lo) == nil && la.Valid && lo.Valid && haversineM(lat, lon, la.Float64, lo.Float64) <= 300 {
				event = e
			}
		}
	}
	_, err := q.Exec("UPDATE reports SET event_id=? WHERE id=?", event, id)
	return err
}

// eventBackfill：v112 以前的回報補上事件（依建立時間的先後，跟當時送件的順序一樣）。
func eventBackfill() {
	type rec struct {
		id, created int64
		cat         string
		lat, lon    sql.NullFloat64
		demo        bool
	}
	rows, err := appDB.Query("SELECT id,created_at,category,photo_lat,photo_lon,COALESCE((SELECT demo FROM users WHERE id=reports.user_id),0) FROM reports WHERE event_id=0 ORDER BY created_at,id")
	if err != nil {
		return
	}
	var list []rec
	for rows.Next() {
		var x rec
		if rows.Scan(&x.id, &x.created, &x.cat, &x.lat, &x.lon, &x.demo) == nil {
			list = append(list, x)
		}
	}
	rows.Close()
	for _, x := range list {
		if err := eventAssign(appDB, x.id, x.lat.Float64, x.lon.Float64, x.created, x.cat, x.demo); err != nil {
			log.Printf("回報 %d 的事件歸併失敗：%v", x.id, err)
			return
		}
	}
	if len(list) > 0 {
		log.Printf("事件歸併：補了 %d 則", len(list))
	}
}

// ---- 後台 ----

var (
	reAdminRepAI   = regexp.MustCompile(`^/api/admin/reports/(\d+)/ai$`)
	reAdminSpecies = regexp.MustCompile(`^/api/admin/species/(\d+)$`)
)

// aiCounts：後台總覽的整理佇列。
func aiQueue() js {
	out := js{}
	rows, err := appDB.Query("SELECT ai_state,COUNT(*) FROM reports GROUP BY ai_state")
	if err == nil {
		for rows.Next() {
			var s string
			var n int
			if rows.Scan(&s, &n) == nil {
				out[s] = n
			}
		}
		rows.Close()
	}
	var unconfirmed int
	_ = appDB.QueryRow("SELECT COUNT(*) FROM reports WHERE status='通過' AND ai<>'' AND ai_ok=0").Scan(&unconfirmed)
	aiRun.Lock()
	o := js{"states": out, "unconfirmed": unconfirmed, "today": aiRun.calls, "daily_max": aiDailyMax, "on": chatOn()}
	if aiRun.last != "" {
		o["last_error"] = aiRun.last
	}
	if time.Now().Before(aiRun.pause) {
		o["paused_until"] = aiRun.pause.Unix()
	}
	aiRun.Unlock()
	return o
}

func (h *handler) getReportAI(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/admin/ai" {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	writeJSON(w, 200, aiQueue())
	return true
}

func (h *handler) postReportAI(w http.ResponseWriter, r *http.Request, p string) bool {
	switch {
	case p == "/api/reports/assist":
		postAssist(w, r)
		return true
	case p == "/api/admin/ai/requeue":
		// 重新整理：失敗或沒設 gateway 的（或指定的幾則）重新排隊
		if !requireAdmin(w, r) {
			return true
		}
		var in struct{ IDs []int64 }
		_ = readBody(r, 64<<10, &in)
		var res sql.Result
		var err error
		if len(in.IDs) > 0 && len(in.IDs) <= 500 {
			ids := make([]string, 0, len(in.IDs))
			for _, id := range in.IDs {
				ids = append(ids, strconv.FormatInt(id, 10))
			}
			res, err = appDB.Exec("UPDATE reports SET ai='',ai_ok=0,ai_state='queued',ai_tries=0,ai_next=0 WHERE id IN (" + strings.Join(ids, ",") + ")")
		} else {
			res, err = appDB.Exec("UPDATE reports SET ai_state='queued',ai_tries=0,ai_next=0 WHERE ai_state IN ('failed','off')")
		}
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		n, _ := res.RowsAffected()
		aiRun.Lock()
		aiRun.pause = time.Time{}
		aiRun.Unlock()
		aiKick()
		writeJSON(w, 200, js{"ok": true, "n": n})
		return true
	case reAdminSpecies.MatchString(p):
		// 審查時確認（confirmed）或否定（rejected）一筆物種候選
		if !requireAdmin(w, r) {
			return true
		}
		id, _ := strconv.ParseInt(reAdminSpecies.FindStringSubmatch(p)[1], 10, 64)
		var in struct{ Tier string }
		if !readBody(r, 4<<10, &in) || (in.Tier != "confirmed" && in.Tier != "rejected") {
			writeErr(w, 400, "只能確認或否定", nil)
			return true
		}
		var rid int64
		var sci string
		if err := appDB.QueryRow("SELECT report_id,sci FROM report_species WHERE id=?", id).Scan(&rid, &sci); err != nil {
			writeErr(w, 404, "找不到這筆物種", nil)
			return true
		}
		tx, err := appDB.BeginTx(r.Context(), nil)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		defer tx.Rollback()
		if _, err = tx.Exec("UPDATE report_species SET tier=? WHERE id=?", in.Tier, id); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if err = logAudit(tx, currentUser(r), "report.species", strconv.FormatInt(rid, 10), in.Tier+" "+sci); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if err = tx.Commit(); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		statsDrop()
		writeJSON(w, 200, js{"ok": true, "tier": in.Tier})
		return true
	case reAdminRepAI.MatchString(p):
		// 審查時確認或修改 AI 的整理：body 是 aiDoc 的欄位（沒給 ai 只確認）
		if !requireAdmin(w, r) {
			return true
		}
		id, _ := strconv.ParseInt(reAdminRepAI.FindStringSubmatch(p)[1], 10, 64)
		m, ok := readJSON(r, 64<<10)
		if !ok {
			writeErr(w, 400, "JSON 解析失敗", nil)
			return true
		}
		var cur string
		if err := appDB.QueryRow("SELECT ai FROM reports WHERE id=?", id).Scan(&cur); err != nil {
			writeErr(w, 404, "找不到該筆資料", nil)
			return true
		}
		chosen, _ := tagsOf(appDB, id, "on")
		doc := cur
		detail := "確認"
		if a, ok := m["ai"].(map[string]any); ok {
			d := aiClean(a, chosen)
			if s := strOf(a, "summary"); s != "" {
				d.Summary = truncRunes(strings.Join(strings.Fields(s), " "), 80) // 管理員寫的摘要不過物種過濾（審查確認過）
			}
			d.By = currentUser(r).username
			b, _ := json.Marshal(d)
			doc, detail = string(b), "修改"
		}
		if doc == "" {
			writeErr(w, 400, "這則還沒有 AI 整理", nil)
			return true
		}
		tx, err := appDB.BeginTx(r.Context(), nil)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		defer tx.Rollback()
		if _, err = tx.Exec("UPDATE reports SET ai=?,ai_ok=1,ai_state=CASE WHEN ai_state IN ('queued','retry') THEN 'done' ELSE ai_state END WHERE id=?", doc, id); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if err = logAudit(tx, currentUser(r), "report.ai", strconv.FormatInt(id, 10), detail); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if err = tx.Commit(); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		statsDrop()
		writeJSON(w, 200, js{"ok": true, "ai": json.RawMessage(doc)})
		return true
	}
	return false
}
