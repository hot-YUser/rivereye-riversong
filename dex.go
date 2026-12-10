package main

// dex.go：圖鑑 v2 的規則（API 在 docs/api.md；取捨在 docs/agent/collect.md）。
//   POST /api/dex/mark：鉛筆章的判斷（登入的本人，或這台裝置的送件編號）；「不是」順便寫一筆物種回報。
//   河段 dexSections、稀有度 twCounts／dexRarity、敏感物種 dexQuiet、季節與變體、這條河的線索與這個月（dexRiverInfo）。
// 「已收集」照舊不存，從紀錄推導；只有本人的判斷存在 dex_marks（report_species 的可能、很可能在 bio 重跑時會換掉）。

import (
	"bufio"
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const dexDefaultRiver = "筏子溪" // 還沒有紀錄的人，圖鑑的主場河

/* ---------- 河段：河道外框沿長軸切三等份 ---------- */

type dexSec struct {
	names      []string
	ns, ok     bool
	s, w, n, e float64
}

var dexSecCache sync.Map

func dexSections(river string) dexSec {
	if v, ok := dexSecCache.Load(river); ok {
		return v.(dexSec)
	}
	out := dexSec{names: []string{}}
	var g *riverGroup
	groups := riverGroupsLoad()
	for i := range groups {
		if groups[i].name == river && (g == nil || (groups[i].maxx-groups[i].minx)+(groups[i].maxy-groups[i].miny) > (g.maxx-g.minx)+(g.maxy-g.miny)) {
			g = &groups[i]
		}
	}
	if g != nil {
		b := g.box() // [南, 西, 北, 東]
		out.s, out.w, out.n, out.e = b[0], b[1], b[2], b[3]
		latM := (out.n - out.s) * 111320
		lonM := (out.e - out.w) * 111320 * math.Cos((out.s+out.n)/2*math.Pi/180)
		if latM > 0 || lonM > 0 {
			out.ok, out.ns = true, latM >= lonM
			if out.ns {
				out.names = []string{"北段", "中段", "南段"}
			} else {
				out.names = []string{"西段", "中段", "東段"}
			}
		}
	}
	if gisErr == "" {
		dexSecCache.Store(river, out)
	}
	return out
}

// pos：沿長軸的位置（0＝北端或西端）與第幾段；不在這條河的外框裡也照樣夾到 0–1。
func (x dexSec) pos(lat, lon float64) (float64, int, bool) {
	if !x.ok || lat == 0 && lon == 0 {
		return 0, 0, false
	}
	var p float64
	if x.ns {
		if x.n == x.s {
			return 0, 0, false
		}
		p = (x.n - lat) / (x.n - x.s)
	} else {
		if x.e == x.w {
			return 0, 0, false
		}
		p = (lon - x.w) / (x.e - x.w)
	}
	p = math.Max(0, math.Min(1, p))
	sec := int(p * 3)
	if sec > 2 {
		sec = 2
	}
	return math.Round(p*1000) / 1000, sec, true
}

/* ---------- 季節、時段、變體 ---------- */

// dexSeason：0 起算的月份 → 春 0（3–5 月）、夏 1、秋 2、冬 3（12–2 月）。
func dexSeason(month int) int {
	switch {
	case month >= 2 && month <= 4:
		return 0
	case month >= 5 && month <= 7:
		return 1
	case month >= 8 && month <= 10:
		return 2
	}
	return 3
}

// dexTime：臺北時間的 0 起算月份與時段。
func dexTime(at int64) (int, int) {
	t := time.Unix(at+8*3600, 0).UTC()
	return int(t.Month() - 1), collectPeriod(t.Hour())
}

// dexVariant：季節 × 時段 = 0–15。
func dexVariant(at int64) int {
	m, p := dexTime(at)
	return dexSeason(m)*4 + p
}

// dexMonth：臺北時間本月的起訖 [from, to) 與鍵 2026-12。
func dexMonth(now time.Time) (string, int64, int64) {
	t := now.In(taipei)
	from := time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, taipei)
	return from.Format("2006-01"), from.Unix(), from.AddDate(0, 1, 0).Unix()
}

/* ---------- 稀有度：臺灣研究級觀察數在同類群裡的百分位 ---------- */

type twCount struct {
	group string
	n     int
	pct   float64 // 同類群裡比牠少見的比例（0＝最少見）
	big   bool    // 類群至少 20 種才標稀有度
}

var twCnt struct {
	sync.Mutex
	sig string
	m   map[string]twCount
}

// twCounts：tw_species.tsv（同 twSpecies 的那份）第 6 欄與類群；以檔案大小與時間快取。沒有清單回 nil。
func twCounts() map[string]twCount {
	dir := modelsDir()
	if dir == "" {
		return nil
	}
	path := filepath.Join(dir, "tw_species.tsv")
	st, err := os.Stat(path)
	if err != nil {
		return nil
	}
	sig := fmt.Sprintf("%d:%d", st.Size(), st.ModTime().UnixNano())
	twCnt.Lock()
	defer twCnt.Unlock()
	if twCnt.m != nil && twCnt.sig == sig {
		return twCnt.m
	}
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	type row struct {
		sci, group string
		n          int
	}
	var rows []row
	byGroup := map[string][]int{}
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	for sc.Scan() {
		p := strings.Split(strings.TrimRight(sc.Text(), "\r"), "\t")
		if len(p) < 6 {
			continue
		}
		n, err := strconv.Atoi(p[5])
		if err != nil {
			continue
		}
		rows = append(rows, row{p[1], p[3], n})
		byGroup[p[3]] = append(byGroup[p[3]], n)
	}
	for _, list := range byGroup {
		sort.Ints(list)
	}
	m := make(map[string]twCount, len(rows))
	for _, r := range rows {
		list := byGroup[r.group]
		m[r.sci] = twCount{group: r.group, n: r.n, pct: float64(sort.SearchInts(list, r.n)) / float64(len(list)), big: len(list) >= 20}
	}
	twCnt.sig, twCnt.m = sig, m
	return m
}

// dexRarity：0 不標、1 常見、2 少見、3 稀有、4 珍稀；這條河的公開紀錄（很可能以上）有 5 則以上的降一級。
func dexRarity(sci string, riverN int) int {
	c, ok := twCounts()[sci]
	if !ok || !c.big {
		return 0
	}
	r := 1
	switch {
	case c.pct < 0.10:
		r = 4
	case c.pct < 0.30:
		r = 3
	case c.pct < 0.60:
		r = 2
	}
	if riverN >= 5 && r > 1 {
		r--
	}
	return r
}

/* ---------- 敏感物種：謎題只給月份與時段，不給河段與叫聲，也不進本月與小套 ---------- */

// 精選名單用正式學名（中文名在 tw_species.tsv 裡有異體字與別稱，例如柴棺龜是黃喉擬水龜）。
var dexQuietSci = map[string]bool{
	"Platalea minor": true, "Tyto longimembris": true, "Rostratula benghalensis": true, "Hydrophasianus chirurgus": true, "Glareola maldivarum": true,
	"Oriolus chinensis": true, "Acridotheres cristatellus": true, "Phasianus colchicus": true, "Garrulax taewanus": true, "Sternula albifrons": true,
	"Pitta nympha": true, "Zhangixalus arvalis": true, "Hylarana taipehensis": true, "Pelophylax fukienensis": true, "Zhangixalus taipeianus": true,
	"Cuora flavomarginata": true, "Mauremys mutica": true, "Prionailurus bengalensis": true,
}
var dexRaptor = regexp.MustCompile(`鷹|鵰|鷲|鵟|鳶|隼|鴞|鵂鶹|鶚`)

// dexQuiet：sci 是正式學名（canon 之後），zh 是顯示用的中文名。
func dexQuiet(sci, zh string) bool {
	if dexQuietSci[sci] || dexRaptor.MatchString(zh) {
		return true
	}
	if t, ok := twSpecies()[sci]; ok && dexRaptor.MatchString(t[0]) {
		return true
	}
	c, ok := twCounts()[sci]
	return ok && c.big && c.pct < 0.25
}

// dexCanon：學名換成臺灣物種清單上的正式學名（別名也對得到），回 (學名, 中文名, 類群)。
func dexCanon(tw map[string][3]string, sci, zh string) (string, string, string) {
	if t, ok := tw[sci]; ok {
		if zh == "" {
			zh = t[0]
		}
		return t[2], zh, t[1]
	}
	return sci, zh, ""
}

/* ---------- 鉛筆章的判斷 ---------- */

// dexMarksOf：這些紀錄上本人的判斷，(紀錄, 正式學名) → yes。
func dexMarksOf(ids []int64) (map[[2]string]bool, error) {
	out := map[[2]string]bool{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := appDB.Query("SELECT report_id,sci,yes FROM dex_marks WHERE report_id IN (" + idList(ids) + ")")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var sci string
		var yes int
		if rows.Scan(&id, &sci, &yes) == nil {
			out[[2]string{strconv.FormatInt(id, 10), sci}] = yes == 1
		}
	}
	return out, rows.Err()
}

func (h *handler) postDexMark(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Report int64  `json:"report"`
		Key    string `json:"key"`
		Sci    string `json:"sci"`
		Yes    bool   `json:"yes"`
		Text   string `json:"text"`
		Ver    string `json:"ver"`
	}
	if !readBody(r, 8<<10, &in) || in.Report <= 0 {
		writeErr(w, 400, "格式不對", nil)
		return
	}
	sci := strings.TrimSpace(in.Sci)
	if !reSci.MatchString(sci) {
		writeErr(w, 400, "學名不對", nil)
		return
	}
	tw := twSpecies()
	t, ok := tw[sci]
	if !ok {
		writeErr(w, 400, "不是臺灣有紀錄的物種", nil)
		return
	}
	sci = t[2]
	// 權限同 collectRecs：登入的本人，或常數時間比對送件編號；不通過的不算
	var owner sql.NullInt64
	var rid, status string
	err := appDB.QueryRow("SELECT user_id,request_id,status FROM reports WHERE id=?", in.Report).Scan(&owner, &rid, &status)
	me := currentUser(r)
	mine := err == nil && status != "不通過" && (me != nil && owner.Valid && owner.Int64 == int64(me.id) ||
		len(in.Key) >= 32 && len(rid) >= 32 && subtle.ConstantTimeCompare([]byte(in.Key), []byte(rid)) == 1)
	if !mine {
		writeErr(w, 404, "找不到這則紀錄", nil)
		return
	}
	if msg := usageAllow(chatIdentity(r), "dexmark:", 20, 400, 200, 800, "確認物種"); msg != "" {
		writeErr(w, 429, msg, nil)
		return
	}
	var was sql.NullInt64
	_ = appDB.QueryRow("SELECT yes FROM dex_marks WHERE report_id=? AND sci=?", in.Report, sci).Scan(&was)
	yes := 0
	if in.Yes {
		yes = 1
	}
	var uid any
	if me != nil {
		uid = me.id
	}
	now := time.Now().Unix()
	if _, err := appDB.Exec("INSERT INTO dex_marks(report_id,sci,yes,user_id,at) VALUES(?,?,?,?,?) ON CONFLICT(report_id,sci) DO UPDATE SET yes=excluded.yes,user_id=excluded.user_id,at=excluded.at", in.Report, sci, yes, uid, now); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return
	}
	// 「不是」：第一次轉成不是才寫一筆物種回報給後台（不走 /api/feedback：匿名、審查中的紀錄過不了 reportVisible）
	if !in.Yes && !(was.Valid && was.Int64 == 0) && (me == nil || !me.demo) && feedbackAllow(r) { // 示範帳號演示時說不是，不打擾後台
		text := strings.TrimSpace(in.Text)
		if text == "" {
			text = "圖鑑：本人說不是"
		}
		if n := []rune(text); len(n) > 120 {
			text = string(n[:120])
		}
		ver := in.Ver
		if len(ver) > 40 {
			ver = ver[:40]
		}
		ua := r.UserAgent()
		if len(ua) > 200 {
			ua = ua[:200]
		}
		_, _ = appDB.Exec("INSERT INTO feedback(kind,report_id,sci,zh,text,page,ver,ua,user_id,created_at) VALUES('species',?,?,?,?,'/collect',?,?,?,?)", in.Report, sci, t[0], text, ver, ua, uid, now)
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, js{"ok": true, "sci": sci, "yes": in.Yes})
}

// postDexReset：示範帳號每次打開網站，圖鑑都從頭開始（供示範演示）：清掉自己的鉛筆章判斷、離開隊伍（沒人的示範隊一起刪）。
// 只有示範帳號能用；收集與紀念章本身由紀錄推導，不動紀錄。前端還沒拆的包、慶祝過的在手機上另外清（dex.js）。
func (h *handler) postDexReset(w http.ResponseWriter, r *http.Request) {
	me := currentUser(r)
	if me == nil || !me.demo {
		writeErr(w, 403, "只有示範帳號能重置圖鑑", nil)
		return
	}
	tx, err := appDB.BeginTx(r.Context(), nil)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return
	}
	defer tx.Rollback()
	steps := []struct {
		q    string
		args []any
	}{
		{"DELETE FROM dex_marks WHERE user_id=? OR report_id IN (SELECT id FROM reports WHERE user_id=?)", []any{me.id, me.id}},
		{"DELETE FROM team_members WHERE user_id=?", []any{me.id}},
		{"DELETE FROM teams WHERE NOT EXISTS (SELECT 1 FROM team_members m WHERE m.team_id=teams.id) AND COALESCE((SELECT demo FROM users u WHERE u.id=teams.created_by),0)=1", nil},
	}
	for _, x := range steps {
		if _, err := tx.Exec(x.q, x.args...); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return
		}
	}
	if err := tx.Commit(); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return
	}
	teamsDrop()
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, js{"ok": true})
}

/* ---------- 這條河：謎題的線索、時光點的位置、這個月大家錄到的 ---------- */

type dexRiverHit struct {
	key, zh, group string
	reports        map[int64]bool
	mm, pp, ss     int
	call           js
	score          float64
}

var dexRiverCache struct {
	sync.Mutex
	m map[string]dexRiverCached
}

type dexRiverCached struct {
	at   time.Time
	data js
}

// dexDrop：紀錄變動時（placesDrop 呼叫）清掉這條河的快取與隊伍排行。
func dexDrop() {
	dexRiverCache.Lock()
	dexRiverCache.m = nil
	dexRiverCache.Unlock()
	teamsDrop()
}

// dexAudioOf：這些紀錄的錄音公開與否、河的聲音（每則只讀一次：wav 在前面，讀後面的欄位要走過整串溢位頁）。
func dexAudioOf(ids []int64) (map[int64]int, map[int64][]string, error) {
	pub, snd := map[int64]int{}, map[int64][]string{}
	if len(ids) == 0 {
		return pub, snd, nil
	}
	rows, err := appDB.Query("SELECT report_id,public,sounds,share FROM report_audio WHERE report_id IN (" + idList(ids) + ")")
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var p int
		var s1, s2 string
		if rows.Scan(&id, &p, &s1, &s2) != nil {
			continue
		}
		pub[id] = p
		var sm, hm map[string]float64
		json.Unmarshal([]byte(s1), &sm)
		json.Unmarshal([]byte(s2), &hm)
		for _, k := range collectSounds {
			if hm[k] > 0 || sm[k] >= 0.5 {
				snd[id] = append(snd[id], k)
			}
		}
	}
	return pub, snd, rows.Err()
}

// dexRiverInfo：GET /api/dex/river 新增的部分（heard 換成有線索的版本、secs、month），120 秒記憶體快取（示範帳號分開）。
func dexRiverInfo(name string, demo int) (js, error) {
	ck := name + "|" + strconv.Itoa(demo)
	dexRiverCache.Lock()
	if c, ok := dexRiverCache.m[ck]; ok && time.Since(c.at) < 120*time.Second {
		dexRiverCache.Unlock()
		return c.data, nil
	}
	dexRiverCache.Unlock()
	sec := dexSections(name)
	tw := twSpecies()
	key, from, to := dexMonth(time.Now())
	type hitRow struct {
		k, zh, group  string
		id, photo, at int64
		t0, score     float64
		lat, lon      sql.NullFloat64
	}
	rows, err := appDB.Query(`SELECT s.sci,s.zh,s.report_id,s.t0,MAX(s.birdnet,s.perch),s.photo_id,CASE WHEN r.taken_at>0 THEN r.taken_at ELSE r.created_at END,r.photo_lat,r.photo_lon
		FROM report_species s JOIN reports r ON r.id=s.report_id
		WHERE `+pubWhere("r.", demo)+` AND r.river=? AND s.tier IN ('likely','confirmed')`, name)
	if err != nil {
		return nil, err
	}
	var list []hitRow
	ids := map[int64]bool{}
	for rows.Next() {
		var x hitRow
		var sci string
		if rows.Scan(&sci, &x.zh, &x.id, &x.t0, &x.score, &x.photo, &x.at, &x.lat, &x.lon) != nil {
			continue
		}
		x.k, x.zh, x.group = dexCanon(tw, sci, x.zh)
		list = append(list, x)
		ids[x.id] = true
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()
	// 這個月這條河的公開紀錄
	type monRow struct {
		id, at   int64
		lat, lon sql.NullFloat64
	}
	var mon []monRow
	mrows, err := appDB.Query(`SELECT r.id,CASE WHEN r.taken_at>0 THEN r.taken_at ELSE r.created_at END AS t,r.photo_lat,r.photo_lon
		FROM reports r WHERE `+pubWhere("r.", demo)+` AND r.river=? AND t>=? AND t<?`, name, from, to)
	if err != nil {
		return nil, err
	}
	for mrows.Next() {
		var x monRow
		if mrows.Scan(&x.id, &x.at, &x.lat, &x.lon) == nil {
			mon = append(mon, x)
			ids[x.id] = true
		}
	}
	if err := mrows.Err(); err != nil {
		mrows.Close()
		return nil, err
	}
	mrows.Close()
	all := make([]int64, 0, len(ids))
	for id := range ids {
		all = append(all, id)
	}
	pub, snd, err := dexAudioOf(all)
	if err != nil {
		return nil, err
	}
	hits := map[string]*dexRiverHit{}
	order := []string{}
	monthSp := map[string]bool{}
	for _, x := range list {
		h := hits[x.k]
		if h == nil {
			h = &dexRiverHit{key: x.k, zh: x.zh, group: x.group, reports: map[int64]bool{}}
			hits[x.k] = h
			order = append(order, x.k)
		}
		h.reports[x.id] = true
		m, p := dexTime(x.at)
		h.mm |= 1 << m
		h.pp |= 1 << p
		if x.lat.Valid && x.lon.Valid {
			if _, s, ok := sec.pos(x.lat.Float64, x.lon.Float64); ok {
				h.ss |= 1 << s
			}
		}
		if p, ok := pub[x.id]; ok && audioPublic(p) && x.photo == 0 && x.score > h.score {
			h.score, h.call = x.score, js{"report": x.id, "t0": math.Round(x.t0*10) / 10}
		}
		if x.at >= from && x.at < to {
			monthSp[x.k] = true
		}
	}
	sort.SliceStable(order, func(i, j int) bool { return len(hits[order[i]].reports) > len(hits[order[j]].reports) })
	heard := []js{}
	sp := []string{}
	for _, k := range order {
		h := hits[k]
		x := js{"sci": k, "zh": h.zh, "group": h.group, "n": len(h.reports), "mm": h.mm, "pp": h.pp}
		if dexQuiet(k, h.zh) {
			x["quiet"] = true
		} else {
			x["ss"] = h.ss
			if h.call != nil {
				x["call"] = h.call
			}
			if monthSp[k] {
				sp = append(sp, k)
			}
		}
		heard = append(heard, x)
	}
	cells := map[[2]int]bool{}
	got := map[string]bool{}
	for _, x := range mon {
		p, ok := pub[x.id]
		if !ok || !audioPublic(p) {
			continue
		}
		for _, k := range snd[x.id] {
			got[k] = true
		}
		if x.lat.Valid && x.lon.Valid {
			if _, s, ok := sec.pos(x.lat.Float64, x.lon.Float64); ok {
				_, per := dexTime(x.at)
				cells[[2]int{s, per}] = true
			}
		}
	}
	cl := [][2]int{}
	for c := range cells {
		cl = append(cl, c)
	}
	sort.Slice(cl, func(i, j int) bool { return cl[i][0]*4+cl[i][1] < cl[j][0]*4+cl[j][1] })
	sounds := []string{}
	for _, k := range collectSounds {
		if got[k] {
			sounds = append(sounds, k)
		}
	}
	data := js{"secs": sec.names, "heard": heard, "month": js{"key": key, "cells": cl, "species": sp, "sounds": sounds, "records": len(mon)}}
	dexRiverCache.Lock()
	if dexRiverCache.m == nil || len(dexRiverCache.m) > 200 {
		dexRiverCache.m = map[string]dexRiverCached{}
	}
	dexRiverCache.m[ck] = dexRiverCached{time.Now(), data}
	dexRiverCache.Unlock()
	return data, nil
}
