package main

// weekly.go：每週河川——每週一早上，AI 替上一週寫一頁給大眾看的週報（/week、/week/2026-W42）。
// 內容由 AI 決定（week.md 只給基本規範），跑在 gateway 的背景專案 rivereyebg（manifest 帶 ?profile=week）：
//   - 工具只有彙整型的：week_stats（這週與上週，增減與百分比已經算好；每天的天氣水情來自 daily.go）、stats、data、today、alerts、
//     sources、species，最後 publish_week。看不到任何回報的內文、地標或民間紀錄的文字（使用者寫的字不會進到自動發布的頁面）。
//   - publish_week 由伺服器核對：文中每個數字都要出現在這一輪的工具輸出裡（全形與千分位先正規化；日期只收這一週的），
//     不收中文數字、不收連結；物種名稱要出現在工具輸出裡；相片只能用候選清單（通過審查、不是示範、AI 確認過、沒有人臉車牌）。
//     不過就把問題當成工具錯誤回給模型，讓它在同一輪改，最多四次；發布的內容轉成 rich 文件（根節點 week）再過 richClean。
//   - 每週一 06:00（臺北，避開 gateway 04:30 的更新）之後還沒有上週的就寫；啟動時也補。失敗最多再試兩次，後台可以重跑或下架。

import (
	"bufio"
	"cmp"
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

//go:embed week.md
var weekPrompt string

type weekJob struct {
	code      string
	from, to  time.Time
	photos    map[int64]string // 候選相片：回報編號 → 說明（類別・地點・日期，伺服器寫的）
	tries     int
	title     string
	doc       []byte
	published bool
}

// weekOf：t 所在的 ISO 週（臺北時間，週一到週日）。
func weekOf(t time.Time) (string, time.Time, time.Time) {
	t = t.In(taipei)
	y, w := t.ISOWeek()
	day := time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, taipei)
	from := day.AddDate(0, 0, -((int(day.Weekday()) + 6) % 7))
	return fmt.Sprintf("%d-W%02d", y, w), from, from.AddDate(0, 0, 7)
}

var reWeekCode = regexp.MustCompile(`^(\d{4})-W(\d{2})$`)

// weekFrom：週代碼的範圍。
func weekFrom(code string) (time.Time, time.Time, bool) {
	m := reWeekCode.FindStringSubmatch(code)
	if m == nil {
		return time.Time{}, time.Time{}, false
	}
	y, _ := strconv.Atoi(m[1])
	w, _ := strconv.Atoi(m[2])
	jan4 := time.Date(y, 1, 4, 0, 0, 0, 0, taipei)
	mon := jan4.AddDate(0, 0, -((int(jan4.Weekday())+6)%7)).AddDate(0, 0, (w-1)*7)
	if c, _, _ := weekOf(mon); c != code {
		return time.Time{}, time.Time{}, false
	}
	return mon, mon.AddDate(0, 0, 7), true
}

func weekLabel(from, to time.Time) string {
	end := to.AddDate(0, 0, -1)
	return fmt.Sprintf("%d/%d–%d/%d", int(from.Month()), from.Day(), int(end.Month()), end.Day())
}

// ---- 工具 ----

func weekTools() []agentTool {
	keep := map[string]bool{"stats": true, "data": true, "today": true, "alerts": true, "sources": true, "species": true}
	out := []agentTool{{"week_stats", "看這週的統計", "這一週與上一週的本站公開紀錄（只算通過審查的）：紀錄、事件、需要關注、死魚、垃圾、村里、河川（每項附 last、diff、pct＝上週的值、增減、增減百分比，都已經算好），" +
		"這週紀錄最多的河川、村里與標籤、聽到的物種與聲景（hear：錄音數、類群、流水與引擎聲出現幾段、NDSI）；每天的天氣與水情（最大雨量與那一站、示警數、達警戒的水位站）；主要水庫週初與週末的蓄水率；可以放進週報的公開回報相片（photo_candidates）。先呼叫這個。",
		schema(js{}), toolWeekStats}}
	for _, t := range agentTools() {
		if keep[t.Name] {
			out = append(out, t)
		}
	}
	out = append(out, agentTool{"publish_week", "發布每週河川", "發布這一週的週報（呼叫後這一輪就結束）。伺服器會核對：每個數字都要出現在這一輪的工具輸出裡、數字用阿拉伯數字、不放連結、相片只能用 photo_candidates 的編號；不通過會回錯誤，照著修正再呼叫。",
		schema(js{
			"title": sP("標題，8 到 20 個字"),
			"lead":  sP("導言，一兩句、80 字內"),
			"sections": js{"type": "array", "description": "2 到 5 段", "items": schema(js{
				"h":      sP("小標，16 字內"),
				"p":      js{"type": "array", "items": sP("段落，150 字內"), "description": "1 到 3 段文字"},
				"stats":  js{"type": "array", "description": "選填：最多 4 個重點數字", "items": schema(js{"v": sP("數字（照抄工具輸出）"), "unit": sP("單位"), "label": sP("說明，12 字內")}, "v", "label")},
				"src":    sP("這一段重點數字與圖的出處：照工具結果 src 裡的 name 寫，幾個就用「、」隔開，例如「雨量站」「水庫水情」；本站的紀錄寫「" + weekSiteSrc + "」"),
				"chart":  schema(js{"title": sP("圖名"), "kind": eP("bar 比較、line 隨時間", []string{"bar", "line"}), "unit": sP("單位"), "rows": js{"type": "array", "items": js{"type": "array", "items": js{}}, "description": "［名稱, 數字］，最多 12 列"}, "src": sP("圖的出處，與這一段的 src 不同時才寫")}),
				"photos": js{"type": "array", "items": iP("photo_candidates 的紀錄編號"), "description": "選填：最多 6 張"},
				"ask":    js{"type": "array", "items": sP("讀者可以接著問問河的問題，30 字內"), "description": "選填：最多 3 個"},
			}, "h", "p")},
		}, "title", "lead", "sections"),
		toolPublishWeek})
	return out
}

func weekManifest() js {
	var tools []js
	for _, t := range weekTools() {
		tools = append(tools, js{"name": t.Name, "label": t.Label, "description": t.Desc, "parameters": t.Params})
	}
	b, _ := json.Marshal(js{"system": weekPrompt, "tools": tools})
	sum := sha256.Sum256(b)
	return js{"version": hex.EncodeToString(sum[:6]), "system": weekPrompt, "tools": tools}
}

func pctChange(cur, last float64) any {
	if last == 0 {
		return nil
	}
	return math.Round((cur - last) / last * 100)
}

func toolWeekStats(run *agentRun, _ js) (toolOut, error) {
	job := run.week
	if job == nil {
		return toolOut{}, toolErr("這一輪沒有週報")
	}
	cur, err := statBuild(statFilter{From: job.from.Unix(), To: job.to.Unix()}, 0)
	if err != nil {
		return toolOut{}, toolErr("統計暫時算不出來")
	}
	prev, err := statBuild(statFilter{From: job.from.AddDate(0, 0, -7).Unix(), To: job.from.Unix()}, 0)
	if err != nil {
		return toolOut{}, toolErr("統計暫時算不出來")
	}
	ct, pt := cur["total"].(js), prev["total"].(js)
	reports := js{}
	for _, k := range []string{"reports", "events", "issue", "recordings", "species", "dead_fish", "trash", "places", "rivers"} {
		c, _ := num(ct[k])
		l, _ := num(pt[k])
		reports[k] = js{"this": c, "last": l, "diff": c - l, "pct": pctChange(c, l)}
	}
	bs, _ := num(ct["issue_share"])
	lbs, _ := num(pt["issue_share"])
	reports["issue_share_pct"] = js{"this": math.Round(bs * 100), "last": math.Round(lbs * 100)}
	// 每天的天氣與水情
	days := dailyRange(job.from.Format("2006-01-02"), job.to.AddDate(0, 0, -1).Format("2006-01-02"))
	var dayList []js
	maxRain, maxDay, maxSt, alertDays, heavyDays := 0.0, "", "", 0, 0
	var keys []string
	for d := range days {
		keys = append(keys, d)
	}
	sort.Strings(keys)
	var firstRes, lastRes map[string]float64
	for _, d := range keys {
		x := days[d]
		dayList = append(dayList, js{"day": d, "rain_max_mm": x.RainH24, "rain_station": x.RainName, "rain_place": x.RainPlace, "heavy_rain_stations": x.Heavy, "alerts": x.Alerts, "stations_at_alert": x.Stations})
		if x.RainH24 > maxRain {
			maxRain, maxDay, maxSt = x.RainH24, d, x.RainName+"（"+x.RainPlace+"）"
		}
		if x.Alerts > 0 {
			alertDays++
		}
		if x.Heavy > 0 {
			heavyDays++
		}
		if len(x.Reservoirs) > 0 {
			if firstRes == nil {
				firstRes = x.Reservoirs
			}
			lastRes = x.Reservoirs
		}
	}
	env := js{"days": dayList, "days_recorded": len(keys), "rain_max_mm": maxRain, "rain_max_day": maxDay, "rain_max_station": maxSt, "days_with_alerts": alertDays, "days_with_heavy_rain": heavyDays}
	if len(keys) == 0 {
		env["note"] = "這一週沒有天氣與水情的每日紀錄"
	}
	var res []js
	for name, end := range lastRes {
		o := js{"name": name, "pct_end": end}
		if start, ok := firstRes[name]; ok {
			o["pct_start"], o["pct_diff"] = start, math.Round((end-start)*10)/10
		}
		res = append(res, o)
	}
	env["reservoirs"] = res
	env["src"] = srcs("rain", "alerts", "level", "reservoir")
	// 候選相片
	job.photos = map[int64]string{}
	var cands []js
	rows, err := appDB.Query(`SELECT id,category,river,town,village,CASE WHEN taken_at>0 THEN taken_at ELSE created_at END FROM reports WHERE `+pubWhere("", 0)+
		` AND ai_ok=1 AND COALESCE(json_extract(ai,'$.privacy.faces'),0)=0 AND COALESCE(json_extract(ai,'$.privacy.plates'),0)=0
		AND EXISTS (SELECT 1 FROM report_photos p WHERE p.report_id=reports.id)
		AND (CASE WHEN taken_at>0 THEN taken_at ELSE created_at END)>=? AND (CASE WHEN taken_at>0 THEN taken_at ELSE created_at END)<? ORDER BY id DESC LIMIT 12`, job.from.Unix(), job.to.Unix())
	if err == nil {
		for rows.Next() {
			var id, at int64
			var cat, river, town, village string
			if rows.Scan(&id, &cat, &river, &town, &village, &at) == nil {
				if cat == "" {
					cat = "紀錄"
				}
				place := village
				if place == "" {
					place = river
				}
				cap := cat + "・" + place + "・" + time.Unix(at, 0).In(taipei).Format("1/2")
				job.photos[id] = cap
				cands = append(cands, js{"id": id, "category": cat, "river": river, "place": town + village})
			}
		}
		rows.Close()
	}
	return toolOut{Data: js{
		"week":    js{"code": job.code, "from": job.from.Format("2006-01-02"), "to": job.to.AddDate(0, 0, -1).Format("2006-01-02"), "label": weekLabel(job.from, job.to)},
		"reports": reports, "rivers": cur["rivers"], "places": cur["places"], "tags": cur["tags"], "objects": cur["objects"], "species_heard": cur["species"], "hear": cur["hear"],
		"environment": env, "photo_candidates": cands, "src": []js{{"name": weekSiteSrc, "by": "聽見河唱"}},
		"note": "紀錄只含通過審查的公開紀錄；紀錄是民眾的現場觀察，不代表污染判定。死魚與垃圾只算 AI 整理後經審查確認的。紀錄很少時就照實說。",
	}}, nil
}

// ---- 核對與發布 ----

// 重點數字與圖的出處：模型照工具結果 src 裡的 name 寫，伺服器只收這一輪工具真的給過的名字；
// 本站的紀錄（week_stats 的頂層）連到統計頁，其他連到資料來源頁。沒寫或對不上時用通用的出處（數字本身已經核對過）。
const weekSiteSrc = "聽見河唱紀錄統計"

func weekAnySrc() map[string]any {
	return map[string]any{"t": "聽見河唱整理的資料", "u": "/data"}
}

// weekSrcNames：這一輪工具輸出裡所有 src 的 name。
func weekSrcNames(outs []string) map[string]bool {
	names := map[string]bool{}
	var walk func(v any)
	walk = func(v any) {
		switch x := v.(type) {
		case map[string]any:
			if list, ok := x["src"].([]any); ok {
				for _, s := range list {
					if m, ok := s.(map[string]any); ok {
						if n, _ := m["name"].(string); n != "" {
							names[n] = true
						}
					}
				}
			}
			for _, y := range x {
				walk(y)
			}
		case []any:
			for _, y := range x {
				walk(y)
			}
		}
	}
	for _, o := range outs {
		var v any
		if json.Unmarshal([]byte(o), &v) == nil {
			walk(v)
		}
	}
	return names
}

func weekSrcOf(s string, names map[string]bool) map[string]any {
	var keep []string
	site := true
	for _, n := range strings.FieldsFunc(s, func(r rune) bool { return r == '、' || r == '，' || r == ',' }) {
		n = strings.TrimSpace(n)
		if !names[n] {
			return weekAnySrc()
		}
		if !slices.Contains(keep, n) {
			keep = append(keep, n)
			site = site && n == weekSiteSrc
		}
	}
	if len(keep) == 0 || len(keep) > 4 {
		return weekAnySrc()
	}
	if site {
		return map[string]any{"t": weekSiteSrc, "u": "/stats"}
	}
	return map[string]any{"t": strings.Join(keep, "、"), "u": "/data"}
}

var (
	reNum      = regexp.MustCompile(`\d+(?:\.\d+)?`)
	reGroupSep = regexp.MustCompile(`(\d),(\d{3})`)
	reHanNum   = regexp.MustCompile(`[二兩三四五六七八九十百千萬]+[多餘幾]?(則|件|條|隻|起|次|種|個|處|站|天|成|倍|座|位|人|公尺|公里|毫米|釐米|公分|週|年|月|日)`)
	reLinkish  = regexp.MustCompile(`(?i)https?:|www\.|://|\.(com|tw|org|net)\b`)
)

func normDigits(s string) string {
	s = strings.Map(func(r rune) rune {
		if r >= '０' && r <= '９' {
			return '0' + (r - '０')
		}
		if r == '．' {
			return '.'
		}
		return r
	}, s)
	for prev := ""; prev != s; {
		prev, s = s, reGroupSep.ReplaceAllString(s, "$1$2")
	}
	return s
}

func numKey(f float64) string { return strconv.FormatFloat(f, 'f', -1, 64) }

// allowedNumbers：這一輪工具輸出裡的數字（也收常見的寫法：四捨五入到整數或一位小數、比例換成百分比）與這一週的日期。
func allowedNumbers(outs []string, job *weekJob) map[string]bool {
	ok := map[string]bool{}
	add := func(f float64) {
		ok[numKey(f)] = true
		ok[numKey(math.Round(f))] = true
		ok[numKey(math.Round(f*10)/10)] = true
	}
	for _, o := range outs {
		for _, m := range reNum.FindAllString(o, -1) {
			f, err := strconv.ParseFloat(m, 64)
			if err != nil {
				continue
			}
			add(f)
			if f > 0 && f <= 1 {
				add(f * 100)
			}
		}
	}
	y, w := job.from.ISOWeek()
	ok[strconv.Itoa(y)], ok[strconv.Itoa(w)] = true, true
	for d := job.from; d.Before(job.to); d = d.AddDate(0, 0, 1) {
		ok[strconv.Itoa(int(d.Month()))], ok[strconv.Itoa(d.Day())] = true, true
	}
	return ok
}

// weekLine：模型寫的一段文字（去控制字元與換行、截斷；物種名稱另外核對，不換掉）。
func weekLine(s string, n int) string {
	s = strings.Map(func(r rune) rune {
		if r == '\n' || r == '\r' || r == '\t' {
			return ' '
		}
		if r < 0x20 || r == 0x7f || r == 0x200b || r == 0xfeff || (r >= 0x202a && r <= 0x202e) || (r >= 0x2066 && r <= 0x2069) {
			return -1
		}
		return r
	}, s)
	return truncRunes(strings.Join(strings.Fields(s), " "), n)
}

type weekCheck struct {
	ok       map[string]bool
	outs     string
	problems []string
}

func (c *weekCheck) text(where, s string) {
	if s == "" {
		return
	}
	if reLinkish.MatchString(s) {
		c.problems = append(c.problems, where+"：不要放網址或連結")
	}
	if m := reHanNum.FindString(s); m != "" {
		c.problems = append(c.problems, where+"：「"+m+"」請改用阿拉伯數字（而且要是工具輸出裡的數字）")
	}
	for _, m := range reNum.FindAllString(normDigits(s), -1) {
		f, err := strconv.ParseFloat(m, 64)
		if err == nil && !c.ok[numKey(f)] {
			c.problems = append(c.problems, where+"：數字 "+m+" 不在這一輪工具的輸出裡（不要自己計算或估計）")
		}
	}
	// 物種名稱：只能照抄工具結果
	names, longest := guardNames()
	key := []rune(normTW(s))
	for i := 0; i < len(key); i++ {
		for n := min(longest, len(key)-i); n >= 2; n-- {
			name := string(key[i : i+n])
			if _, hit := names[name]; hit {
				if !strings.Contains(c.outs, name) {
					c.problems = append(c.problems, where+"：物種「"+name+"」不在工具的結果裡，不要自己判斷物種")
				}
				i += n - 1
				break
			}
		}
	}
}

func para(text string) *richNode {
	return &richNode{Type: "paragraph", Content: []*richNode{{Type: "text", Text: text}}}
}

func toolPublishWeek(run *agentRun, a js) (toolOut, error) {
	job := run.week
	if job == nil {
		return toolOut{}, toolErr("這一輪沒有週報")
	}
	job.tries++
	if job.tries > 4 {
		return toolOut{Data: js{"ok": false, "message": "已經試了四次，這一輪結束"}, End: true}, nil
	}
	run.mu.Lock()
	outs := append([]string(nil), run.outs...)
	run.mu.Unlock()
	joined := normTW(strings.Join(outs, "\n"))
	names := weekSrcNames(outs)
	c := &weekCheck{ok: allowedNumbers(outs, job), outs: joined}
	title, lead := weekLine(argS(a, "title"), 24), weekLine(argS(a, "lead"), 120)
	if utf8.RuneCountInString(title) < 4 {
		c.problems = append(c.problems, "標題太短")
	}
	c.text("標題", title)
	c.text("導言", lead)
	doc := &richNode{Type: "week"}
	if lead != "" {
		doc.Content = append(doc.Content, para(lead))
	}
	secs, _ := a["sections"].([]any)
	if len(secs) < 1 || len(secs) > 6 {
		c.problems = append(c.problems, "要有 2 到 5 段")
	}
	for i, x := range secs {
		if i == 6 {
			break
		}
		m, _ := x.(map[string]any)
		where := fmt.Sprintf("第 %d 段", i+1)
		h := weekLine(strOf(m, "h"), 20)
		c.text(where+"的小標", h)
		if h != "" {
			doc.Content = append(doc.Content, &richNode{Type: "heading", Attrs: map[string]any{"level": 2}, Content: []*richNode{{Type: "text", Text: h}}})
		}
		ps, _ := m["p"].([]any)
		for j, p := range ps {
			if j == 3 {
				break
			}
			s, _ := p.(string)
			s = weekLine(s, 220)
			c.text(where, s)
			if s != "" {
				doc.Content = append(doc.Content, para(s))
			}
		}
		if list, ok := m["stats"].([]any); ok && len(list) > 0 {
			var items []any
			for k, it := range list {
				if k == 4 {
					break
				}
				o, _ := it.(map[string]any)
				v, unit, label := weekLine(scalar(o, "v"), 16), weekLine(strOf(o, "unit"), 8), weekLine(strOf(o, "label"), 16)
				c.text(where+"的重點數字", v+" "+label)
				items = append(items, map[string]any{"v": v, "unit": unit, "label": label})
			}
			doc.Content = append(doc.Content, &richNode{Type: "stats", Attrs: map[string]any{"items": items, "src": weekSrcOf(strOf(m, "src"), names)}})
		}
		if ch, ok := m["chart"].(map[string]any); ok {
			rows, _ := ch["rows"].([]any)
			var out []any
			for k, r := range rows {
				if k == 12 {
					break
				}
				pair, _ := r.([]any)
				if len(pair) != 2 {
					c.problems = append(c.problems, where+"的圖：每一列要是［名稱, 數字］")
					break
				}
				label, _ := pair[0].(string)
				label = weekLine(label, 12)
				f, okNum := num(pair[1])
				if !okNum {
					c.problems = append(c.problems, where+"的圖：數值要是數字")
					break
				}
				c.text(where+"的圖", label)
				if !c.ok[numKey(f)] {
					c.problems = append(c.problems, where+"的圖：數字 "+numKey(f)+" 不在這一輪工具的輸出裡")
				}
				out = append(out, []any{label, f})
			}
			if len(out) > 0 {
				t := weekLine(strOf(ch, "title"), 30)
				c.text(where+"的圖名", t)
				doc.Content = append(doc.Content, &richNode{Type: "chart", Attrs: map[string]any{"title": t, "unit": weekLine(strOf(ch, "unit"), 8), "kind": strOf(ch, "kind"), "rows": out,
					"src": weekSrcOf(cmp.Or(strOf(ch, "src"), strOf(m, "src")), names)}})
			}
		}
		if ids, ok := m["photos"].([]any); ok && len(ids) > 0 {
			var items []any
			for k, v := range ids {
				if k == 6 {
					break
				}
				f, _ := num(v)
				id := int64(f)
				capText, okID := job.photos[id]
				if !okID {
					c.problems = append(c.problems, fmt.Sprintf("%s的相片 %v 不在 photo_candidates 裡", where, v))
					continue
				}
				items = append(items, map[string]any{"id": id, "t": capText})
			}
			if len(items) > 0 {
				doc.Content = append(doc.Content, &richNode{Type: "rphoto", Attrs: map[string]any{"items": items}})
			}
		}
		if qs, ok := m["ask"].([]any); ok && len(qs) > 0 {
			var list []any
			for k, q := range qs {
				if k == 3 {
					break
				}
				s, _ := q.(string)
				s = weekLine(s, 30)
				c.text(where+"的問題", s)
				if s != "" {
					list = append(list, s)
				}
			}
			if len(list) > 0 {
				doc.Content = append(doc.Content, &richNode{Type: "ask", Attrs: map[string]any{"q": list}})
			}
		}
	}
	if len(c.problems) > 0 {
		if len(c.problems) > 12 {
			c.problems = c.problems[:12]
		}
		return toolOut{}, toolErr("還不能發布，請修正後再呼叫 publish_week：" + strings.Join(c.problems, "；"))
	}
	raw, _ := json.Marshal(doc)
	clean, err := richClean(raw, "week")
	if err != nil {
		return toolOut{}, toolErr("內容格式不對：" + err.Error())
	}
	job.doc, _ = json.Marshal(clean)
	job.title, job.published = title, true
	return toolOut{Data: js{"ok": true, "message": "已發布"}, End: true}, nil
}

// ---- 執行與排程 ----

var weekBusy sync.Mutex

// weekRun：寫一週的週報（同時只跑一份）。
func weekRun(code string) error {
	if !weekBusy.TryLock() {
		return fmt.Errorf("另一份週報正在寫")
	}
	defer weekBusy.Unlock()
	from, to, ok := weekFrom(code)
	if !ok {
		return fmt.Errorf("週代碼不對")
	}
	now := time.Now().Unix()
	// 已經發布的那一份在重寫期間照樣公開；重寫失敗也保留它
	if _, err := appDB.Exec(`INSERT INTO weekly(week,status,tries,created_at) VALUES(?,'running',1,?)
		ON CONFLICT(week) DO UPDATE SET status=CASE WHEN status IN ('published','hidden') THEN status ELSE 'running' END,tries=tries+1,note='撰寫中'`, code, now); err != nil {
		return err
	}
	job := &weekJob{code: code, from: from, to: to}
	run := &agentRun{profile: "week", ttl: 30 * time.Minute, week: job}
	token := newRun(run)
	defer endRun(token)
	ask := fmt.Sprintf("請寫 %s（%s）的每週河川。現在是 %s。", code, weekLabel(from, to), time.Now().In(taipei).Format("2006-01-02 15:04"))
	body, _ := json.Marshal(js{"session": "rivereye-week-" + code + "-" + strconv.FormatInt(now, 36), "run": token, "manifest": weekManifest()["version"],
		"messages": []js{{"role": "user", "content": ask}}})
	ctx, cancel := context.WithTimeout(context.Background(), 28*time.Minute)
	defer cancel()
	resp, err := agentDo(ctx, &http.Client{}, http.MethodPost, "/v1/run?project="+bgProject(), body, 20*time.Second)
	note, cost := "", 0.0
	if err != nil {
		note = "連不上 AI 服務"
	} else {
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			note = fmt.Sprintf("AI 服務回 %d", resp.StatusCode)
		} else {
			sc := bufio.NewScanner(resp.Body)
			sc.Buffer(make([]byte, 64<<10), 1<<20)
			event := ""
			for sc.Scan() {
				line := sc.Text()
				if v, ok := strings.CutPrefix(line, "event: "); ok {
					event = v
					continue
				}
				data, ok := strings.CutPrefix(line, "data: ")
				if !ok {
					continue
				}
				switch event {
				case "done":
					var d struct{ Cost float64 }
					_ = json.Unmarshal([]byte(data), &d)
					cost = d.Cost
				case "error":
					var d struct{ Code string }
					_ = json.Unmarshal([]byte(data), &d)
					note = "AI 服務出錯（" + d.Code + "）"
				}
			}
		}
	}
	if job.published {
		_, err = appDB.Exec("UPDATE weekly SET status=CASE WHEN status='hidden' THEN 'hidden' ELSE 'published' END,title=?,doc=?,note='',cost=cost+?,published_at=? WHERE week=?", job.title, string(job.doc), cost, time.Now().Unix(), code)
		log.Printf("每週河川 %s 發布：%s", code, job.title)
		return err
	}
	if note == "" {
		note = fmt.Sprintf("沒有發布（試了 %d 次）", job.tries)
	}
	_, _ = appDB.Exec("UPDATE weekly SET status=CASE WHEN status IN ('published','hidden') THEN status ELSE 'failed' END,note=?,cost=cost+? WHERE week=?", note, cost, code)
	log.Printf("每週河川 %s 沒有發布：%s", code, note)
	return fmt.Errorf("%s", note)
}

// weekKeep：週一 06:00 之後寫上一週；失敗兩小時後再試，最多三次。
func weekKeep() {
	defer func() {
		if e := recover(); e != nil {
			log.Printf("每週河川停止：%v", e)
		}
	}()
	time.Sleep(weekKeepDelay)
	for {
		if chatOn() {
			now := time.Now().In(taipei)
			_, thisMon, _ := weekOf(now)
			code, _, _ := weekOf(thisMon.AddDate(0, 0, -1))
			var status string
			var tries int
			var created, published int64
			err := appDB.QueryRow("SELECT status,tries,created_at,published_at FROM weekly WHERE week=?", code).Scan(&status, &tries, &created, &published)
			due := now.After(thisMon.Add(6 * time.Hour))
			retry := err == nil && status == "failed" && tries < 3 && time.Since(time.Unix(created, 0)) > 2*time.Hour*time.Duration(tries)
			early := err == nil && status == "published" && published < thisMon.Unix() && tries < 4 // 那一週還沒結束就先寫的：結束後重寫
			if due && (err != nil || retry || early) {
				_ = weekRun(code)
			}
			var n int
			_ = appDB.QueryRow("SELECT COUNT(*) FROM weekly").Scan(&n)
			if n == 0 { // 還沒有任何一份（網站剛開始）：先寫這一週到目前為止的，週結束後會重寫
				cur, _, _ := weekOf(now)
				_ = weekRun(cur)
			}
			if due {
				catCheck()
			}
		}
		time.Sleep(10 * time.Minute)
	}
}

// ---- HTTP ----

var reWeekAPI = regexp.MustCompile(`^/api/weekly/(\d{4}-W\d{2})$`)
var reWeekAdmin = regexp.MustCompile(`^/api/admin/weekly/(\d{4}-W\d{2})(/run)?$`)

func weekList(all bool) []js {
	cond := "status='published'"
	if all {
		cond = "1=1"
	}
	rows, err := appDB.Query("SELECT week,title,status,note,tries,cost,created_at,published_at FROM weekly WHERE " + cond + " ORDER BY week DESC LIMIT 60")
	if err != nil {
		return []js{}
	}
	defer rows.Close()
	out := []js{}
	for rows.Next() {
		var week, title, status, note string
		var tries int
		var cost float64
		var created, published int64
		if rows.Scan(&week, &title, &status, &note, &tries, &cost, &created, &published) != nil {
			continue
		}
		from, to, _ := weekFrom(week)
		o := js{"week": week, "title": title, "range": weekLabel(from, to), "published_at": published}
		if all {
			o["status"], o["note"], o["tries"], o["cost"], o["created_at"] = status, note, tries, math.Round(cost*1e4)/1e4, created
		}
		out = append(out, o)
	}
	return out
}

func weekDoc(code string) (js, bool) {
	var title, doc string
	if appDB.QueryRow("SELECT title,doc FROM weekly WHERE week=? AND status='published'", code).Scan(&title, &doc) != nil {
		return nil, false
	}
	from, to, _ := weekFrom(code)
	return js{"week": code, "title": title, "range": weekLabel(from, to), "doc": json.RawMessage(doc)}, true
}

func (h *handler) getWeekly(w http.ResponseWriter, r *http.Request, p string) bool {
	switch {
	case p == "/api/weekly":
		list := weekList(false)
		out := js{"items": list}
		if len(list) > 0 {
			if d, ok := weekDoc(list[0]["week"].(string)); ok {
				out["latest"] = d
			}
		}
		w.Header().Set("Cache-Control", "public, max-age=300")
		writeJSON(w, 200, out)
		return true
	case reWeekAPI.MatchString(p):
		d, ok := weekDoc(reWeekAPI.FindStringSubmatch(p)[1])
		if !ok {
			writeErr(w, 404, "找不到這一週", nil)
			return true
		}
		d["others"] = weekList(false)
		w.Header().Set("Cache-Control", "public, max-age=300")
		writeJSON(w, 200, d)
		return true
	case p == "/api/admin/weekly":
		if !requireAdmin(w, r) {
			return true
		}
		code, _, _ := weekOf(time.Now().AddDate(0, 0, -7))
		writeJSON(w, 200, js{"items": weekList(true), "last_week": code, "on": chatOn()})
		return true
	}
	return false
}

func (h *handler) postWeekly(w http.ResponseWriter, r *http.Request, p string) bool {
	m := reWeekAdmin.FindStringSubmatch(p)
	if m == nil {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	code := m[1]
	if _, _, ok := weekFrom(code); !ok {
		writeErr(w, 400, "週代碼不對", nil)
		return true
	}
	if m[2] == "/run" { // 重寫這一週（背景跑，幾分鐘後看狀態）
		if !chatOn() {
			writeErr(w, 503, "沒有設定 AI 服務", nil)
			return true
		}
		go func() { _ = weekRun(code) }()
		_ = logAudit(appDB, currentUser(r), "weekly.run", code, "")
		writeJSON(w, 200, js{"ok": true})
		return true
	}
	var in struct{ Hidden *bool }
	if !readBody(r, 4<<10, &in) || in.Hidden == nil {
		writeErr(w, 400, "要給 hidden", nil)
		return true
	}
	status := "published"
	if *in.Hidden {
		status = "hidden"
	}
	res, err := appDB.Exec("UPDATE weekly SET status=? WHERE week=? AND status IN ('published','hidden')", status, code)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if n, _ := res.RowsAffected(); n == 0 {
		writeErr(w, 404, "這一週沒有可以上下架的週報", nil)
		return true
	}
	_ = logAudit(appDB, currentUser(r), "weekly."+status, code, "")
	writeJSON(w, 200, js{"ok": true, "status": status})
	return true
}
