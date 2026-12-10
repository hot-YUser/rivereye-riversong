package main

// stats.go：公開統計（教授說回報之後的下一步：依地點、月份統計）。誰都能看，一律只算公開的紀錄（pubWhere）。
//   GET /api/report-stats      依河川、流域、鄉鎮、標籤種類（kind）、標籤篩選，近 N 個月：總數、事件數、需要關注的比例、死魚與垃圾、
//                        每月的筆數與事件、各標籤、村里（河川＋村里是地點單位，附每月的筆數畫熱度表）、河川、垃圾種類、聽到的物種，
//                        以及「聽見」：錄音數、物種數、類群、聲景（流水、雨、風、引擎…出現在幾段錄音裡）、NDSI 與引擎聲（河邊有多吵）
//   GET /api/report-stats.csv  同樣的篩選，一則一列（給民間與政府單位自己分析；= + - @ 開頭的文字加單引號防公式注入）
// 時間以拍攝時間為準（沒有才用送出時間），臺北時間分月。AI 整理的欄位（死魚、垃圾、水色）只算審查確認過的（ai_ok）。
// 標籤只算使用者採用的（on）；一則可以有很多個標籤，各標籤的筆數加起來會比總數多。「需要關注」＝有任一個需要關注的標籤。
// 「事件」是送件時歸併的同一件事（reportai.go:eventAssign），三個人回報同一片油污算一件。
// 整份在記憶體算好再送出（單一資料庫連線不被慢速的下載卡住），五分鐘快取，有新紀錄、審查或修改就清掉。

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"math"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type statFilter struct {
	River, Basin, Town, Kind, Tag string
	Months                        int
	From, To                      int64 // unix 秒；From＝0 表示依 Months
}

func statFilterOf(q url.Values) statFilter {
	f := statFilter{
		River: truncRunes(strings.TrimSpace(q.Get("river")), 40), Basin: truncRunes(strings.TrimSpace(q.Get("basin")), 40),
		Town: truncRunes(strings.TrimSpace(q.Get("town")), 12), Kind: q.Get("kind"), Tag: strings.TrimSpace(q.Get("tag")),
		Months: 12,
	}
	// v117 以前的網址：group＝bad 就是需要關注、category＝某個類別就是同名標籤
	if f.Kind == "" && q.Get("group") == "bad" {
		f.Kind = "issue"
	}
	if f.Tag == "" {
		f.Tag = strings.TrimSpace(q.Get("category"))
	}
	if n, err := strconv.Atoi(q.Get("months")); err == nil {
		f.Months = max(1, min(36, n))
	}
	if !inList(f.Kind, tagKinds) {
		f.Kind = ""
	}
	if _, ok := tagKnown(f.Tag); !ok {
		f.Tag = ""
	}
	return f
}

func (f statFilter) key() string {
	return strings.Join([]string{f.River, f.Basin, f.Town, f.Kind, f.Tag, strconv.Itoa(f.Months), strconv.FormatInt(f.From, 10), strconv.FormatInt(f.To, 10)}, "|")
}

// since：統計期間的起點（臺北時間那個月的一號）。
func (f statFilter) since() int64 {
	if f.From > 0 {
		return f.From
	}
	now := time.Now().In(taipei)
	start := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, taipei).AddDate(0, -(f.Months - 1), 0)
	return start.Unix()
}

type statRep struct {
	ID, When, Event             int64
	River, Basin, Town, Village string
	TownCode                    string
	Tags                        []string
	Issue                       bool // 有需要關注的標籤
	Lat, Lon                    float64
	AI                          *aiDoc
	Audio                       *statAudio
}

type statAudio struct {
	Secs   float64
	Sounds map[string]float64
	NDSI   *float64
}

// statReports：符合條件的公開紀錄（AI 欄位只帶確認過的；標籤只帶採用的；有錄音的帶聲景）。
func statReports(f statFilter, demo int) ([]statRep, error) {
	conds := []string{pubWhere("", demo), "(CASE WHEN taken_at>0 THEN taken_at ELSE created_at END)>=?"}
	args := []any{f.since()}
	if f.To > 0 {
		conds = append(conds, "(CASE WHEN taken_at>0 THEN taken_at ELSE created_at END)<?")
		args = append(args, f.To)
	}
	if f.River != "" {
		conds, args = append(conds, "river=?"), append(args, f.River)
	}
	if f.Basin != "" {
		conds, args = append(conds, "basin=?"), append(args, f.Basin)
	}
	if f.Town != "" {
		conds, args = append(conds, "town_code LIKE ?"), append(args, likeEsc(f.Town)+"%")
	}
	if f.Tag != "" {
		conds, args = append(conds, "id IN (SELECT report_id FROM report_tags WHERE tag=? AND state='on')"), append(args, f.Tag)
	}
	rows, err := appDB.Query(`SELECT id,CASE WHEN taken_at>0 THEN taken_at ELSE created_at END,CASE WHEN event_id>0 THEN event_id ELSE id END,
		river,basin,town,village,town_code,COALESCE(photo_lat,0),COALESCE(photo_lon,0),CASE WHEN ai_ok=1 THEN ai ELSE '' END
		FROM reports WHERE `+strings.Join(conds, " AND ")+" ORDER BY id DESC LIMIT 20000", args...)
	if err != nil {
		return nil, err
	}
	var out []statRep
	for rows.Next() {
		var x statRep
		var ai string
		if err := rows.Scan(&x.ID, &x.When, &x.Event, &x.River, &x.Basin, &x.Town, &x.Village, &x.TownCode, &x.Lat, &x.Lon, &ai); err != nil {
			rows.Close()
			return nil, err
		}
		if ai != "" {
			var d aiDoc
			if json.Unmarshal([]byte(ai), &d) == nil {
				x.AI = &d
			}
		}
		out = append(out, x)
	}
	rows.Close()
	if err := rows.Err(); err != nil || len(out) == 0 {
		return out, err
	}
	// 先讀完再查（appDB 只有一條連線）：標籤與錄音一次查完，以編號對回去
	at := map[int64]int{}
	for i, x := range out {
		at[x.ID] = i
	}
	if rows, err = appDB.Query("SELECT report_id,tag FROM report_tags WHERE state='on'"); err != nil {
		return nil, err
	}
	for rows.Next() {
		var id int64
		var t string
		if rows.Scan(&id, &t) == nil {
			if i, ok := at[id]; ok {
				out[i].Tags = append(out[i].Tags, t)
			}
		}
	}
	rows.Close()
	if rows, err = appDB.Query("SELECT report_id,secs,sounds,ndsi FROM report_audio"); err != nil {
		return nil, err
	}
	for rows.Next() {
		var id int64
		var a statAudio
		var sounds string
		var ndsi *float64
		if rows.Scan(&id, &a.Secs, &sounds, &ndsi) == nil {
			if i, ok := at[id]; ok {
				_ = json.Unmarshal([]byte(sounds), &a.Sounds)
				a.NDSI = ndsi
				out[i].Audio = &a
			}
		}
	}
	rows.Close()
	keep := out[:0]
	for _, x := range out {
		x.Tags = tagOrder(x.Tags)
		for _, t := range x.Tags {
			if tagKind(t) == "issue" {
				x.Issue = true
			}
		}
		if f.Kind != "" {
			has := false
			for _, t := range x.Tags {
				has = has || tagKind(t) == f.Kind
			}
			if !has {
				continue
			}
		}
		keep = append(keep, x)
	}
	return keep, nil
}

func monthOf(t int64) string { return time.Unix(t, 0).In(taipei).Format("2006-01") }

func trashN(d *aiDoc) int {
	n := 0
	for _, o := range d.Objects {
		if o.What != "排水口" {
			n += o.N
		}
	}
	return n
}

type kv struct {
	K string `json:"name"`
	N int    `json:"n"`
}

func topKV(m map[string]int, n int) []kv {
	out := []kv{}
	for k, v := range m {
		if k != "" {
			out = append(out, kv{k, v})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].N != out[j].N {
			return out[i].N > out[j].N
		}
		return out[i].K < out[j].K
	})
	if len(out) > n {
		out = out[:n]
	}
	return out
}

// statSpecies：這些紀錄聽到（或拍到、審查確認過）的物種：likely 與 confirmed 才算。group＝類群（給「聽見」的類群分布）。
func statSpecies(reps []statRep, n int) []js {
	if len(reps) == 0 {
		return []js{}
	}
	ids := map[int64]bool{}
	for _, x := range reps {
		ids[x.ID] = true
	}
	rows, err := appDB.Query("SELECT report_id,sci,zh,src FROM report_species WHERE tier IN ('likely','confirmed')")
	if err != nil {
		return []js{}
	}
	defer rows.Close()
	type sp struct {
		zh    string
		sound bool
		reps  map[int64]bool
	}
	by := map[string]*sp{}
	for rows.Next() {
		var id int64
		var sci, zh, src string
		if rows.Scan(&id, &sci, &zh, &src) != nil || !ids[id] {
			continue
		}
		if by[sci] == nil {
			by[sci] = &sp{zh: zh, reps: map[int64]bool{}}
		}
		by[sci].reps[id] = true
		by[sci].sound = by[sci].sound || src == "sound"
	}
	out := []js{}
	for sci, s := range by {
		o := js{"sci": sci, "zh": s.zh, "n": len(s.reps)}
		if s.sound {
			o["heard"] = true
		}
		out = append(out, o)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i]["n"].(int) != out[j]["n"].(int) {
			return out[i]["n"].(int) > out[j]["n"].(int)
		}
		return out[i]["sci"].(string) < out[j]["sci"].(string)
	})
	if n > 0 && len(out) > n {
		out = out[:n]
	}
	return out
}

func round3(v float64) float64 { return math.Round(v*1000) / 1000 }

// statBuild：統計本體（/api/report-stats、問問河的 stats 工具、首頁與每週河川共用）。
func statBuild(f statFilter, demo int) (js, error) {
	reps, err := statReports(f, demo)
	if err != nil {
		return nil, err
	}
	since := f.since()
	// 每個月都列出來（沒有紀錄的月份是 0，圖才連續）
	type month struct {
		N, Issue, Sound, DeadFish, Trash int
		events                           map[int64]bool
	}
	var order []string
	idx := map[string]*month{}
	end := time.Now()
	if f.To > 0 {
		end = time.Unix(f.To-1, 0)
	}
	for t := time.Unix(since, 0).In(taipei); !t.After(end); t = t.AddDate(0, 1, 0) {
		m := t.Format("2006-01")
		order = append(order, m)
		idx[m] = &month{events: map[int64]bool{}}
		if len(order) > 40 {
			break
		}
	}
	events := map[int64]bool{}
	tags := map[string]int{}
	type river struct {
		River, Basin          string
		N, Issue, Rec, Engine int
		ndsi                  []float64
	}
	rivers := map[string]*river{}
	type place struct {
		Town, Village, River, Code string
		N, Issue                   int
		Months                     map[string]int
		events                     map[int64]bool
		lat, lon                   float64
	}
	places := map[string]*place{}
	objects := map[string]int{}
	colors := map[string]int{}
	sounds := map[string]int{}
	var issue, dead, trash, aiN, recs, engine int
	var ndsiAll []float64
	for _, x := range reps {
		events[x.Event] = true
		for _, t := range x.Tags {
			tags[t]++
		}
		if x.Issue {
			issue++
		}
		mo := idx[monthOf(x.When)]
		if mo != nil {
			mo.N++
			if x.Issue {
				mo.Issue++
			}
			if x.Audio != nil {
				mo.Sound++
			}
			mo.events[x.Event] = true
		}
		if x.AI != nil {
			aiN++
			dead += x.AI.DeadFish
			t := trashN(x.AI)
			trash += t
			if mo != nil {
				mo.DeadFish += x.AI.DeadFish
				mo.Trash += t
			}
			for _, o := range x.AI.Objects {
				if o.What != "排水口" {
					objects[o.What] += max(1, o.N)
				}
			}
			if c := x.AI.Water.Color; c != "" && c != "看不出" {
				colors[c]++
			}
		}
		noisy := false
		if x.Audio != nil {
			recs++
			for k, v := range x.Audio.Sounds {
				if t := soundTags[k]; t != "" && v >= 0.5 {
					sounds[t]++
					noisy = noisy || k == "engine"
				}
			}
			if noisy {
				engine++
			}
			if x.Audio.NDSI != nil {
				ndsiAll = append(ndsiAll, *x.Audio.NDSI)
			}
		}
		if x.River != "" {
			rk := x.River + "|" + x.Basin
			r := rivers[rk]
			if r == nil {
				r = &river{River: x.River, Basin: x.Basin}
				rivers[rk] = r
			}
			r.N++
			if x.Issue {
				r.Issue++
			}
			if x.Audio != nil {
				r.Rec++
				if noisy {
					r.Engine++
				}
				if x.Audio.NDSI != nil {
					r.ndsi = append(r.ndsi, *x.Audio.NDSI)
				}
			}
		}
		if x.Village != "" || x.Town != "" {
			pk := x.TownCode + ":" + x.Village
			p := places[pk]
			if p == nil {
				p = &place{Town: x.Town, Village: x.Village, River: x.River, Code: x.TownCode, Months: map[string]int{}, events: map[int64]bool{}, lat: x.Lat, lon: x.Lon}
				places[pk] = p
			}
			p.N++
			if x.Issue {
				p.Issue++
			}
			p.Months[monthOf(x.When)]++
			p.events[x.Event] = true
		}
	}
	avg := func(v []float64) any {
		if len(v) == 0 {
			return nil
		}
		s := 0.0
		for _, x := range v {
			s += x
		}
		return round3(s / float64(len(v)))
	}
	monthOut := []js{}
	for _, k := range order {
		m := idx[k]
		monthOut = append(monthOut, js{"m": k, "n": m.N, "issue": m.Issue, "sound": m.Sound, "events": len(m.events), "dead_fish": m.DeadFish, "trash": m.Trash})
	}
	tagOut := []js{}
	for _, t := range topKV(tags, 60) {
		tagOut = append(tagOut, js{"name": t.K, "kind": tagKind(t.K), "n": t.N})
	}
	riverOut := []js{}
	for _, r := range rivers {
		o := js{"river": r.River, "basin": r.Basin, "n": r.N, "issue": r.Issue, "recordings": r.Rec}
		if r.Rec > 0 {
			o["engine_share"] = round3(float64(r.Engine) / float64(r.Rec))
			o["ndsi"] = avg(r.ndsi)
		}
		riverOut = append(riverOut, o)
	}
	sort.Slice(riverOut, func(i, j int) bool {
		if riverOut[i]["n"].(int) != riverOut[j]["n"].(int) {
			return riverOut[i]["n"].(int) > riverOut[j]["n"].(int)
		}
		return riverOut[i]["river"].(string) < riverOut[j]["river"].(string)
	})
	if len(riverOut) > 20 {
		riverOut = riverOut[:20]
	}
	placeOut := []js{}
	for _, p := range places {
		placeOut = append(placeOut, js{"town": p.Town, "village": p.Village, "river": p.River, "code": p.Code, "n": p.N, "issue": p.Issue,
			"events": len(p.events), "months": p.Months, "lat": round5(p.lat), "lon": round5(p.lon)})
	}
	sort.Slice(placeOut, func(i, j int) bool {
		if placeOut[i]["n"].(int) != placeOut[j]["n"].(int) {
			return placeOut[i]["n"].(int) > placeOut[j]["n"].(int)
		}
		return placeOut[i]["village"].(string) < placeOut[j]["village"].(string)
	})
	if len(placeOut) > 30 {
		placeOut = placeOut[:30]
	}
	share := 0.0
	if len(reps) > 0 {
		share = float64(issue) / float64(len(reps))
	}
	species := statSpecies(reps, 0)
	groups := map[string]int{}
	heard := 0
	for _, s := range species {
		if s["heard"] == true {
			heard++
		}
	}
	for _, x := range reps {
		for _, t := range x.Tags {
			if tagKind(t) == "life" {
				groups[t]++
			}
		}
	}
	hear := js{"recordings": recs, "species": heard, "groups": topKV(groups, 10), "sounds": topKV(sounds, 10), "ndsi": avg(ndsiAll)}
	if recs > 0 {
		hear["engine_share"] = round3(float64(engine) / float64(recs))
	}
	nSpecies := len(species)
	if len(species) > 20 {
		species = species[:20]
	}
	return js{
		"at": time.Now().Unix(), "from": monthOf(since), "months": monthOut,
		"total": js{"reports": len(reps), "events": len(events), "issue": issue, "issue_share": round3(share), "recordings": recs, "species": nSpecies,
			"dead_fish": dead, "trash": trash, "rivers": len(rivers), "places": len(places), "ai_checked": aiN},
		"tags": tagOut, "rivers": riverOut, "places": placeOut, "objects": topKV(objects, 12), "water": topKV(colors, 9),
		"species": species, "hear": hear,
	}, nil
}

var statCache struct {
	sync.Mutex
	m map[string]statEntry
}

type statEntry struct {
	at   time.Time
	body []byte
}

// statsDrop：紀錄有變動就清掉統計快取。
func statsDrop() {
	statCache.Lock()
	statCache.m = nil
	statCache.Unlock()
	homeCache.Lock()
	homeCache.m = nil
	homeCache.Unlock()
	placesDrop()
}

func (h *handler) getStats(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/report-stats" && p != "/api/report-stats.csv" {
		return false
	}
	f := statFilterOf(r.URL.Query())
	demo := demoOf(r)
	w.Header().Set("Vary", "Authorization")
	if demo != 0 {
		w.Header().Set("Cache-Control", "no-store")
	} else {
		w.Header().Set("Cache-Control", "public, max-age=60")
	}
	if p == "/api/report-stats.csv" {
		statCSV(w, f, demo, reqOrigin(r))
		return true
	}
	key := strconv.Itoa(demo) + "|" + f.key()
	statCache.Lock()
	e, ok := statCache.m[key]
	statCache.Unlock()
	if !ok || time.Since(e.at) > 5*time.Minute {
		out, err := statBuild(f, demo)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		b, _ := json.Marshal(out)
		e = statEntry{time.Now(), b}
		statCache.Lock()
		if statCache.m == nil || len(statCache.m) > 500 {
			statCache.m = map[string]statEntry{}
		}
		statCache.m[key] = e
		statCache.Unlock()
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = w.Write(e.body)
	return true
}

func statCSV(w http.ResponseWriter, f statFilter, demo int, origin string) {
	reps, err := statReports(f, demo)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return
	}
	var buf bytes.Buffer
	buf.WriteString(string(rune(0xfeff))) // UTF-8 BOM：Excel 才認得中文
	cw := csv.NewWriter(&buf)
	_ = cw.Write([]string{"編號", "時間", "河川", "流域", "鄉鎮", "村里", "標籤", "需要關注", "事件", "錄音秒數", "NDSI", "死魚", "垃圾量", "需要處理", "水色", "垃圾種類", "緯度", "經度", "網址"})
	for _, x := range reps {
		dead, trash, sev, color, objs, secs, ndsi := "", "", "", "", "", "", ""
		if x.AI != nil {
			dead, trash, sev, color = strconv.Itoa(x.AI.DeadFish), strconv.Itoa(x.AI.Trash), strconv.Itoa(x.AI.Severity), x.AI.Water.Color
			var list []string
			for _, o := range x.AI.Objects {
				list = append(list, o.What+"×"+strconv.Itoa(o.N))
			}
			objs = strings.Join(list, "；")
		}
		if x.Audio != nil {
			secs = strconv.FormatFloat(x.Audio.Secs, 'f', 1, 64)
			if x.Audio.NDSI != nil {
				ndsi = strconv.FormatFloat(*x.Audio.NDSI, 'f', 3, 64)
			}
		}
		issue := ""
		if x.Issue {
			issue = "是"
		}
		id := strconv.FormatInt(x.ID, 10)
		_ = cw.Write([]string{id, time.Unix(x.When, 0).In(taipei).Format("2006-01-02 15:04"), csvCell(x.River), csvCell(x.Basin), csvCell(x.Town), csvCell(x.Village),
			csvCell(strings.Join(x.Tags, "、")), issue, strconv.FormatInt(x.Event, 10), secs, ndsi, dead, trash, sev, csvCell(color), csvCell(objs),
			strconv.FormatFloat(x.Lat, 'f', 5, 64), strconv.FormatFloat(x.Lon, 'f', 5, 64), origin + "/r/" + id})
	}
	cw.Flush()
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="rivereye-stats.csv"; filename*=UTF-8''`+urlPathEscape("聽見河唱紀錄統計.csv"))
	_, _ = w.Write(buf.Bytes())
}
