package main

// index.go：問問河的資料索引（agent.go 的工具共用）。
//   dataLayers：每個圖層宣告一次欄位（英文鍵、單位寫在鍵名），把精簡陣列換成模型讀得懂的物件；data 與 detail 工具以它查任何圖層。
//   searchDocs：把記憶體裡每一份有名字、有位置的資料攤成一張表——河川、鄉鎮（由各圖層的「縣市鄉鎮」欄推導中心點）、
//     各圖層的每一筆、本站公開回報、常見問題（解析 index.html 的 #faq）、河川故事（資料庫裡已發布的，每章一筆）、資料來源目錄；
//     兩分鐘內重用、過期就重建。search 工具用它。
// 全部由記憶體裡的 feed、內嵌圖資與本站資料推導，不另打上游。

import (
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

type layerField struct {
	Key string // 英文鍵，單位寫在鍵名
	Col int
}

type dataLayer struct {
	ID, Name, Src, Need string
	Rows                func() ([][]any, time.Time, bool)
	Lat, Lon            int   // 緯度、經度欄
	River, Town         int   // 河川、縣市鄉鎮欄（-1＝沒有）
	Text                []int // 搜尋時一併比對的欄（說明、類別、污染物…）
	Fields              []layerField
	Extra               func(r []any, o map[string]any) // 欄位以外的換算（狀態轉成中文、巢狀的測項）
	Sort                string                          // 沒有中心點時的預設排序（- 開頭＝大到小）
	Near                float64                         // 以河查詢時，離河道幾公尺內算「沿河」
}

func col(key string, i int) layerField { return layerField{key, i} }

var stateText = map[string]string{"1": "達一級警戒（最嚴重）", "2": "達二級警戒", "3": "達三級警戒", "ok": "未達警戒", "none": "暫無即時資料"}
var camSource = map[string]string{"wra": "水利署河川監視", "iot": "水資源物聯網", "swc": "土石流觀測站", "road": "省道監視器"}

func levelRows() ([][]any, time.Time, bool) {
	st, err := hydroStations()
	_, at := liveFeed.peek()
	return st, at, err == nil
}

func bikeRows() ([][]any, time.Time, bool) {
	v, at := feedBike.peek()
	list, _ := v.([]bikeRoute)
	rows := make([][]any, 0, len(list))
	for i, b := range list {
		rows = append(rows, []any{"b" + strconv.Itoa(i), b.Name, round5((b.Box[0] + b.Box[2]) / 2), round5((b.Box[1] + b.Box[3]) / 2), b.Place, b.River, math.Round(b.Len/100) / 10})
	}
	return rows, at, v != nil
}

var dataLayers = []*dataLayer{
	{ID: "level", Name: "水位站", Src: "level", Rows: levelRows, Lat: 3, Lon: 4, River: 2, Town: -1, Sort: "state",
		Fields: []layerField{col("id", 0), col("name", 1), col("river", 2), col("level_m", 5), col("observed", 6), col("alert1_m", 8), col("alert2_m", 9), col("alert3_m", 10)},
		Extra: func(r []any, o map[string]any) {
			o["state"] = stateText[str(r[7])]
			if lv, ok := r[5].(float64); ok { // 離最近一個還沒達到的警戒值還有多少
				for i := 10; i >= 8; i-- {
					if v, ok := r[i].(float64); ok && v > lv {
						o["below_next_alert_m"] = round2(v - lv)
						break
					}
				}
			}
		}, Near: 300},
	{ID: "rain", Name: "雨量站", Src: "rain", Need: "cwa", Rows: feedRain.rows, Lat: 2, Lon: 3, River: -1, Town: 10, Sort: "-h24_mm",
		Fields: []layerField{col("id", 0), col("name", 1), col("min10_mm", 4), col("h1_mm", 5), col("h3_mm", 6), col("h24_mm", 7), col("today_mm", 8), col("observed", 9), col("town", 10), col("by", 11)}, Near: 3000},
	{ID: "cams", Name: "監視影像", Src: "wracam", Rows: govCams, Lat: 2, Lon: 3, River: 6, Town: -1,
		Fields: []layerField{col("id", 0), col("name", 1), col("river", 6)},
		Extra:  func(r []any, o map[string]any) { o["source"] = camSource[str(r[5])] }, Near: 300},
	{ID: "flood", Name: "淹水感測", Src: "flood", Rows: feedFlood.rows, Lat: 2, Lon: 3, River: -1, Town: -1, Sort: "-depth_cm",
		Fields: []layerField{col("id", 0), col("name", 1), col("depth_cm", 4), col("observed", 5), col("by", 6)}, Near: 1000},
	{ID: "sewer", Name: "雨水下水道", Src: "sewer", Rows: feedSewer.rows, Lat: 2, Lon: 3, River: -1, Town: -1, Sort: "-full_ratio",
		Fields: []layerField{col("id", 0), col("name", 1), col("depth_m", 4), col("full_ratio", 5), col("observed", 6), col("by", 7)}, Near: 1000},
	{ID: "reservoir", Name: "水庫", Src: "reservoir", Rows: govReservoirs, Lat: 2, Lon: 3, River: 11, Town: -1, Sort: "-capacity_10k_m3",
		Fields: []layerField{col("id", 0), col("name", 1), col("percent", 4), col("storage_10k_m3", 5), col("capacity_10k_m3", 6), col("level_m", 7), col("inflow_cms", 8), col("outflow_cms", 9), col("observed", 10), col("river", 11)}, Near: 3000},
	{ID: "gwell", Name: "地下水井", Src: "gwell", Rows: govWells, Lat: 2, Lon: 3, River: -1, Town: -1,
		Fields: []layerField{col("id", 0), col("name", 1), col("level_m", 4), col("observed", 5), col("by", 6)}, Near: 3000},
	{ID: "rpi", Name: "河川水質測站", Src: "rpi", Need: "moenv", Rows: feedRPI.rows, Lat: 2, Lon: 3, River: 6, Town: 8, Sort: "-rpi",
		Fields: []layerField{col("id", 0), col("name", 1), col("rpi", 4), col("sampled", 5), col("river", 6), col("basin", 7), col("town", 8)},
		Extra: func(r []any, o map[string]any) {
			if v, ok := r[4].(float64); ok {
				o["grade"] = rpiGrade(v)
			}
			if m, ok := r[10].(map[string]any); ok {
				for k, key := range map[string]string{"DO": "do_mg_l", "BOD5": "bod5_mg_l", "SS": "ss_mg_l", "NH3_N": "nh3n_mg_l"} {
					if v, ok := m[k]; ok {
						o[key] = v
					}
				}
			}
		}, Near: 1000},
	{ID: "outlet", Name: "放流口", Src: "outlet", Need: "moenv", Rows: feedOutlets.rows, Lat: 2, Lon: 3, River: -1, Town: -1, Text: []int{4},
		Fields: []layerField{col("id", 0), col("facility", 1), col("receiving_water", 4), col("penalties_3y", 6), col("last_penalty", 7), col("permit", 8), col("reported_ss_mg_l", 9), col("reported_until", 10)}, Near: 1000},
	{ID: "dust", Name: "河川揚塵測站", Src: "dust", Need: "moenv", Rows: govDust, Lat: 2, Lon: 3, River: -1, Town: 6, Sort: "-pm10_ug_m3",
		Fields: []layerField{col("id", 0), col("name", 1), col("pm10_ug_m3", 4), col("observed", 5), col("town", 6), col("wind_m_s", 7)}, Near: 3000},
	{ID: "soil", Name: "土壤及地下水污染場址", Src: "soil", Need: "moenv", Rows: feedSoil.rows, Lat: 2, Lon: 3, River: -1, Town: 8, Text: []int{4, 5},
		Fields: []layerField{col("id", 0), col("name", 1), col("type", 4), col("pollutant", 5), col("control", 6), col("announced", 7), col("town", 8), col("area_m2", 9)}, Near: 1000},
	{ID: "spots", Name: "河岸景點", Src: "spots", Rows: feedSpots.rows, Lat: 2, Lon: 3, River: 7, Town: 6, Text: []int{5},
		Fields: []layerField{col("id", 0), col("name", 1), col("intro", 5), col("town", 6), col("river", 7), col("to_river_m", 8)}, Near: 300},
	{ID: "iriver", Name: "民間紀錄（台灣河溪守護網）", Src: "iriver", Rows: feedIRiver.rows, Lat: 2, Lon: 3, River: -1, Town: -1, Text: []int{4, 9, 10}, Sort: "-date",
		Fields: []layerField{col("id", 0), col("title", 1), col("category", 4), col("date", 5), col("author", 6), col("page", 8), col("basin", 9), col("text", 10)}, Near: 1000},
	{ID: "ebird", Name: "賞鳥熱點（eBird）", Src: "ebird", Need: "ebird", Rows: feedEbirdSpots.rows, Lat: 2, Lon: 3, River: 6, Town: -1, Sort: "-species_all_time",
		Fields: []layerField{col("id", 0), col("name", 1), col("species_all_time", 4), col("latest", 5), col("river", 6)}, Near: 500},
	{ID: "sounds", Name: "自然聲音錄音（xeno-canto、聽見河唱）", Src: "xc", Rows: govSounds, Lat: 2, Lon: 3, River: -1, Town: -1, Text: []int{4}, Sort: "-date",
		Fields: []layerField{col("page", 0), col("name", 1), col("sci", 4), col("by", 5), col("license", 6), col("date", 9), col("type", 10)}, Near: 1000},
	{ID: "bike", Name: "河濱自行車道", Src: "bike", Need: "tdx", Rows: bikeRows, Lat: 2, Lon: 3, River: 5, Town: 4, Sort: "-km",
		Fields: []layerField{col("id", 0), col("name", 1), col("place", 4), col("river", 5), col("km", 6)}, Near: 2000},
}

func layerOf(id string) *dataLayer {
	for _, l := range dataLayers {
		if l.ID == id {
			return l
		}
	}
	return nil
}

func (l *dataLayer) on() bool { return l.Need == "" || keyOn(l.Need) }

func (l *dataLayer) at(r []any) (float64, float64) {
	la, _ := r[l.Lat].(float64)
	lo, _ := r[l.Lon].(float64)
	return la, lo
}

// obj：一列換成物件（空值不列）。
func (l *dataLayer) obj(r []any) map[string]any {
	o := map[string]any{}
	for _, fl := range l.Fields {
		if fl.Col >= len(r) {
			continue
		}
		switch v := r[fl.Col].(type) {
		case nil:
		case string:
			if v != "" {
				o[fl.Key] = v
			}
		default:
			o[fl.Key] = v
		}
	}
	if l.Extra != nil {
		l.Extra(r, o)
	}
	return o
}

// rpiGrade：河川污染分類指標的等級（環境部的分級）。
func rpiGrade(v float64) string {
	switch {
	case v <= 2:
		return "未（稍）受污染"
	case v <= 3:
		return "輕度污染"
	case v <= 6:
		return "中度污染"
	}
	return "嚴重污染"
}

// ---- 搜尋索引 ----

type idxDoc struct {
	Kind, ID, Name, Sub, Text, River string
	Lat, Lon                         float64
	n, all                           string // 正規化的名稱；名稱＋副標＋河川＋內文
}

// normText：台→臺、全形英數→半形、小寫，只留字母與數字（標點、空白不影響比對）。
func normText(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch {
		case r == '台':
			r = '臺'
		case r >= 0xFF01 && r <= 0xFF5E:
			r -= 0xFEE0
		}
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(unicode.ToLower(r))
		}
	}
	return b.String()
}

var idxKind = map[string]string{"river": "河川", "town": "鄉鎮", "report": "本站紀錄", "faq": "常見問題", "source": "資料來源", "story": "河川故事"}

func kindName(k string) string {
	if l := layerOf(k); l != nil {
		return l.Name
	}
	return idxKind[k]
}

var idxMu sync.Mutex
var idxDocs []idxDoc
var idxAt time.Time

func searchDocs() []idxDoc {
	idxMu.Lock()
	defer idxMu.Unlock()
	if idxDocs == nil || time.Since(idxAt) > 2*time.Minute {
		idxDocs, idxAt = buildIndex(), time.Now()
	}
	return idxDocs
}

func buildIndex() []idxDoc {
	var docs []idxDoc
	add := func(d idxDoc) {
		d.n = normText(d.Name)
		d.all = normText(d.Name + " " + d.Sub + " " + d.River + " " + d.Text)
		docs = append(docs, d)
	}
	// 河川：同名同流域取範圍最大的一組
	best := map[string]*riverGroup{}
	groups := riverGroupsLoad()
	for i := range groups {
		g := &groups[i]
		k := g.name + "|" + g.basin
		if b := best[k]; b == nil || (g.maxx-g.minx)+(g.maxy-g.miny) > (b.maxx-b.minx)+(b.maxy-b.miny) {
			best[k] = g
		}
	}
	for _, g := range best {
		box := g.box()
		sub := ""
		if g.basin != "" {
			sub = g.basin + "流域"
		}
		add(idxDoc{Kind: "river", ID: g.name + "|" + g.basin, Name: g.name, Sub: sub, Lat: round5((box[0] + box[2]) / 2), Lon: round5((box[1] + box[3]) / 2)})
	}
	// 各圖層＋鄉鎮中心（各圖層「縣市鄉鎮」欄的平均位置）
	type acc struct {
		name     string
		lat, lon float64
		n        int
	}
	towns := map[string]*acc{}
	for _, l := range dataLayers {
		if !l.on() {
			continue
		}
		rows, _, _ := l.Rows()
		for _, r := range rows {
			la, lo := l.at(r)
			if !inTaiwan(la, lo) {
				continue
			}
			d := idxDoc{Kind: l.ID, ID: str(r[0]), Name: str(r[1]), Lat: la, Lon: lo}
			if l.River >= 0 {
				d.River = str(r[l.River])
			}
			if l.Town >= 0 {
				t := str(r[l.Town])
				d.Sub = t
				if k := normText(t); utf8.RuneCountInString(k) >= 4 {
					a := towns[k]
					if a == nil {
						a = &acc{name: strings.ReplaceAll(t, "台", "臺")}
						towns[k] = a
					}
					a.lat += la
					a.lon += lo
					a.n++
				}
			}
			var text []string
			for _, c := range l.Text {
				text = append(text, str(r[c]))
			}
			d.Text = strings.Join(text, " ")
			add(d)
		}
	}
	for _, a := range towns {
		add(idxDoc{Kind: "town", ID: a.name, Name: a.name, Lat: round5(a.lat / float64(a.n)), Lon: round5(a.lon / float64(a.n))})
	}
	// 本站公開回報（先讀完再處理：資料庫只有一條連線）；索引大家共用，示範帳號的回報不進來（見 pubWhere）
	if rows, err := appDB.Query(`SELECT id,category,river,location,description,photo_lat,photo_lon,created_at FROM reports
		WHERE ` + pubWhere("", 0) + ` AND photo_lat IS NOT NULL ORDER BY id DESC LIMIT 3000`); err == nil {
		for rows.Next() {
			var id, at int64
			var cat, river, loc, desc string
			var la, lo float64
			if rows.Scan(&id, &cat, &river, &loc, &desc, &la, &lo, &at) == nil {
				add(idxDoc{Kind: "report", ID: strconv.FormatInt(id, 10), Name: cat + " " + loc, Sub: time.Unix(at, 0).In(taipei).Format("2006-01-02"),
					River: river, Text: truncRunes(desc, 200), Lat: la, Lon: lo})
			}
		}
		rows.Close()
	}
	for _, q := range faqItems() {
		add(idxDoc{Kind: "faq", ID: q[1], Name: q[1], Sub: q[0], Text: q[2]})
	}
	for _, d := range storyDocs() {
		add(d)
	}
	for _, s := range sources {
		add(idxDoc{Kind: "source", ID: s.ID, Name: s.Name, Sub: s.By, Text: s.Means})
	}
	return docs
}

// ---- 河川故事：已發布的故事依章名切段，一段一筆（段落、引言、相片說明，出處附在最後；第一個章名之前的內容以故事標題為名）；
// 發布或下架時 storyChanged 讓索引重建 ----

func storyDocs() []idxDoc {
	list, err := publicStories()
	if err != nil {
		return nil
	}
	var out []idxDoc
	for _, s := range list {
		doc, _ := s["doc"].(*richNode)
		slug, _ := s["slug"].(string)
		title, _ := s["title"].(string)
		river, _ := s["river"].(string)
		if doc == nil {
			continue
		}
		var notes, parts []string
		id, name, era := "", title, ""
		flush := func() {
			text := strings.Join(strings.Fields(strings.Join(parts, " ")), " ")
			if text != "" {
				if len(notes) > 0 {
					text += " 出處：" + strings.Join(notes, "、")
				}
				sub := "河川故事〈" + title + "〉"
				if era != "" {
					sub += "・" + era
				}
				key := slug
				if id != "" {
					key += "#" + id
				}
				out = append(out, idxDoc{Kind: "story", ID: key, Name: name, Sub: sub, River: river, Text: truncRunes(text, 900)})
			}
			notes, parts = nil, nil
		}
		for i, n := range doc.Content {
			if i == 0 {
				continue // 封面
			}
			if n.Type == "chapter" {
				flush()
				id, _ = n.Attrs["id"].(string)
				era, _ = n.Attrs["era"].(string)
				if name = richPlain(n); name == "" {
					name = title
				}
				continue
			}
			parts = append(parts, richText(n, &notes))
		}
		flush()
	}
	return out
}

// ---- 常見問題：解析 public/index.html 的 #faq（檔案改了才重讀）----

var (
	faqRe  = regexp.MustCompile(`(?s)<h3 class="faq-cat">(.*?)</h3>|<details class="faq-item"><summary>(.*?)</summary>\s*<div>(.*?)</div>\s*</details>`)
	faqMu  sync.Mutex
	faqMod time.Time
	faqAll [][3]string // 分類, 問, 答
)

func faqItems() [][3]string {
	faqMu.Lock()
	defer faqMu.Unlock()
	p := filepath.Join(publicDir, "index.html")
	st, err := os.Stat(p)
	if err != nil || st.ModTime().Equal(faqMod) {
		return faqAll
	}
	b, err := os.ReadFile(p)
	if err != nil {
		return faqAll
	}
	var out [][3]string
	cat := ""
	for _, m := range faqRe.FindAllStringSubmatch(string(b), -1) {
		if m[1] != "" {
			cat = plainText(m[1], 40)
			continue
		}
		out = append(out, [3]string{cat, plainText(m[2], 80), plainText(m[3], 600)})
	}
	faqAll, faqMod = out, st.ModTime()
	return faqAll
}

// ---- 搜尋 ----

// bigrams：正規化字串的相鄰兩字（中文的模糊比對：「台中南屯」對「臺中市南屯區」）。
func bigrams(s string) []string {
	r := []rune(s)
	if len(r) < 2 {
		return []string{s}
	}
	out := make([]string, 0, len(r)-1)
	for i := 0; i+1 < len(r); i++ {
		out = append(out, string(r[i:i+2]))
	}
	return out
}

func overlap(grams []string, s string) float64 {
	if len(grams) == 0 {
		return 0
	}
	n := 0
	for _, g := range grams {
		if strings.Contains(s, g) {
			n++
		}
	}
	return float64(n) / float64(len(grams))
}

// termScore：一個詞對一筆的分數（0＝沒對上）。
func termScore(d *idxDoc, t string, grams []string) float64 {
	switch {
	case d.n == t:
		return 100
	case strings.HasPrefix(d.n, t):
		return 80
	case strings.Contains(d.n, t):
		return 60
	case strings.Contains(d.all, t):
		return 25
	}
	if len(grams) >= 2 {
		if o := overlap(grams, d.n); o >= 0.6 {
			return 45 * o
		}
		if o := overlap(grams, d.all); o >= 0.75 {
			return 15 * o
		}
	}
	return 0
}

type hit struct {
	d     *idxDoc
	score float64
	dist  float64
}

// searchIndex：詞以空白分開、每個詞都要對上；有中心點時近的加分。kinds 為空＝全部種類。
func searchIndex(q string, lat, lon float64, hasAt bool, kinds map[string]bool, limit int) ([]hit, int) {
	var terms [][]string // 詞, 雙字…
	for _, w := range strings.Fields(q) {
		if t := normText(w); t != "" {
			terms = append(terms, append([]string{t}, bigrams(t)...))
		}
	}
	docs := searchDocs()
	var hits []hit
	for i := range docs {
		d := &docs[i]
		if len(kinds) > 0 && !kinds[d.Kind] {
			continue
		}
		score := 0.0
		for _, t := range terms {
			s := termScore(d, t[0], t[1:])
			if s == 0 {
				score = 0
				break
			}
			score += s
		}
		if len(terms) == 0 {
			score = 1 // 沒有詞：只依距離
		}
		if score == 0 {
			continue
		}
		h := hit{d: d, score: score, dist: -1}
		if d.Kind == "river" {
			h.score += 10
		}
		if hasAt && (d.Lat != 0 || d.Lon != 0) {
			h.dist = haversineM(lat, lon, d.Lat, d.Lon)
			h.score += 30 / (1 + h.dist/3000)
		} else if hasAt && len(terms) == 0 {
			continue
		}
		hits = append(hits, h)
	}
	sort.Slice(hits, func(i, j int) bool {
		if hits[i].score != hits[j].score {
			return hits[i].score > hits[j].score
		}
		return len(hits[i].d.Name) < len(hits[j].d.Name)
	})
	total := len(hits)
	if len(hits) > limit {
		hits = hits[:limit]
	}
	return hits, total
}

// linkOf：站內連結（聊天的連結只能用工具結果給的）。
func linkOf(kind, id, name, sub string, lat, lon float64) string {
	switch kind {
	case "river":
		basin := strings.TrimSuffix(sub, "流域")
		if basin == "" {
			return "/river/" + name
		}
		return "/river/" + name + "?basin=" + basin
	case "report":
		return "/r/" + id
	case "faq":
		return "/faq"
	case "story":
		return "/story/" + id // id＝網址代碼（#章節）
	case "source":
		return "/data"
	}
	if lat == 0 && lon == 0 {
		return ""
	}
	return "/map#" + strconv.FormatFloat(lat, 'f', 5, 64) + "," + strconv.FormatFloat(lon, 'f', 5, 64) + ",16"
}
