package main

// collect.go：圖鑑。全部從一個人自己的紀錄即時推導，不另外存「已收集」：物種被否定那一格就消失，紀錄撤銷就跟著不見。
// 四類：物種（實章與鉛筆章、季節 × 時段的變體、稀有度）、河的聲音、時段與季節、地方（沿河的位置與河段）。
//   POST /api/dex {reports:[{id,key}]}：登入的本人（user_id）＋這台裝置匿名送出的（送件編號比對，同 reportMine）。
//   POST /api/dex/mark：鉛筆章的判斷（dex.go）；/api/dex/team、/api/dex/teams：隊伍接力（team.go）。
//   GET /api/dex/river?name=河名：這條河有人聽過的物種與線索、附近最近有人看到的鳥、公開的時光點、這個月（沒有個人資料）。
// 每一格都帶第一次收到的時間與紀錄編號，成就由前端從這裡推導。與前端同步的規則見 docs/agent/collect.md。

import (
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
)

const collectKeys = 200 // 一次最多比對幾則裝置上的送件編號

// collectSounds：河的聲音六格，鍵同 report_audio.share（bio/infer.py 的 SOUNDS）。
var collectSounds = []string{"stream", "rain", "wind", "thunder", "engine", "dog"}

var collectTier = map[string]int{"maybe": 1, "likely": 2, "confirmed": 3}

// collectPeriod：臺北時間的時段，同 public/time.js 的 PERIODS（清晨 4–8、白天 8–16、傍晚 16–19、夜晚 19–隔天 4）。
func collectPeriod(hour int) int {
	switch {
	case hour >= 4 && hour < 8:
		return 0
	case hour >= 8 && hour < 16:
		return 1
	case hour >= 16 && hour < 19:
		return 2
	}
	return 3
}

type collectRec struct {
	id, at           int64
	lat, lon         sql.NullFloat64
	river, loc, vill string
	ok               bool // 通過審查
}

// collectSlot：一格第一次收到的時間、那一則，與收到幾次。
type collectSlot struct {
	first, report int64
	n             int
}

func (s *collectSlot) add(at, id int64) {
	if s.n == 0 || at < s.first || at == s.first && id < s.report {
		s.first, s.report = at, id
	}
	s.n++
}

func idList(ids []int64) string {
	b := make([]string, len(ids))
	for i, id := range ids {
		b[i] = strconv.FormatInt(id, 10)
	}
	return strings.Join(b, ",")
}

// collectRecs：算進圖鑑的紀錄（不通過的不算；審查中的自己先算）。
func collectRecs(r *http.Request, keys []struct {
	ID  int64  `json:"id"`
	Key string `json:"key"`
}) ([]collectRec, error) {
	want := map[int64]string{}
	ask := []int64{}
	for _, k := range keys {
		if k.ID > 0 && len(k.Key) >= 32 && want[k.ID] == "" {
			want[k.ID] = k.Key
			ask = append(ask, k.ID)
		}
	}
	uid := int64(-1)
	if me := currentUser(r); me != nil {
		uid = int64(me.id)
	}
	if uid < 0 && len(ask) == 0 {
		return nil, nil
	}
	in := "0"
	if len(ask) > 0 {
		in = idList(ask)
	}
	rows, err := appDB.Query(`SELECT id,CASE WHEN taken_at>0 THEN taken_at ELSE created_at END,photo_lat,photo_lon,river,location,village,COALESCE(user_id,0),request_id,status
		FROM reports WHERE status<>'不通過' AND (user_id=? OR id IN (`+in+`)) ORDER BY id DESC LIMIT 2000`, uid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []collectRec{}
	for rows.Next() {
		var c collectRec
		var owner int64
		var rid, status string
		if err := rows.Scan(&c.id, &c.at, &c.lat, &c.lon, &c.river, &c.loc, &c.vill, &owner, &rid, &status); err != nil {
			return nil, err
		}
		c.ok = status == "通過"
		key := want[c.id]
		if owner == uid || len(rid) >= 32 && subtle.ConstantTimeCompare([]byte(key), []byte(rid)) == 1 {
			out = append(out, c)
		}
	}
	return out, rows.Err()
}

// dexCtx：圖鑑 v2 每則紀錄要的資料（有沒有錄音、通過審查、公開時光點）與主場河的公開紀錄（降稀有度、誰第一個錄到）。
type dexCtx struct {
	audio, ok         map[int64]bool
	place             map[int64]int64
	home              string
	sec               dexSec
	riverN            map[string]int   // 主場河公開紀錄（很可能以上）幾則
	homeFirst, others map[string]int64 // 本人、別人在主場河公開紀錄最早的時間
}

func dexContext(recs []collectRec, pub *placeIndex, home string, demo int) (*dexCtx, error) {
	x := &dexCtx{audio: map[int64]bool{}, ok: map[int64]bool{}, place: map[int64]int64{}, home: home, sec: dexSections(home),
		riverN: map[string]int{}, homeFirst: map[string]int64{}, others: map[string]int64{}}
	ids := make([]int64, len(recs))
	mine := map[int64]bool{}
	for i, c := range recs {
		ids[i], mine[c.id], x.ok[c.id] = c.id, true, c.ok
		if pub != nil {
			if q := pub.of[c.id]; q != nil {
				x.place[c.id] = q.id
			}
		}
	}
	if len(ids) > 0 {
		rows, err := appDB.Query("SELECT report_id FROM report_audio WHERE report_id IN (" + idList(ids) + ")") // 只讀 rowid，不碰錄音
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id int64
			if rows.Scan(&id) == nil {
				x.audio[id] = true
			}
		}
		rows.Close()
	}
	tw := twSpecies()
	rows, err := appDB.Query(`SELECT s.sci,r.id,CASE WHEN r.taken_at>0 THEN r.taken_at ELSE r.created_at END FROM report_species s JOIN reports r ON r.id=s.report_id
		WHERE `+pubWhere("r.", demo)+` AND r.river=? AND s.tier IN ('likely','confirmed')`, home)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	seen := map[string]map[int64]bool{}
	for rows.Next() {
		var sci string
		var id, at int64
		if rows.Scan(&sci, &id, &at) != nil {
			continue
		}
		k, _, _ := dexCanon(tw, sci, "")
		if seen[k] == nil {
			seen[k] = map[int64]bool{}
		}
		if !seen[k][id] {
			seen[k][id] = true
			x.riverN[k]++
		}
		first := x.others
		if mine[id] {
			first = x.homeFirst
		}
		if f, ok := first[k]; !ok || at < f {
			first[k] = at
		}
	}
	return x, rows.Err()
}

// collectHome：主場河＝自己紀錄最多的那條河；還沒有紀錄就是 dexDefaultRiver。
func collectHome(recs []collectRec) string {
	n := map[string]int{}
	best := ""
	for _, c := range recs {
		if c.river != "" {
			n[c.river]++
			if best == "" || n[c.river] > n[best] {
				best = c.river
			}
		}
	}
	if best == "" {
		return dexDefaultRiver
	}
	return best
}

// collectSpecies：同一物種（以臺灣物種名錄的正式學名合併）。否定的不算，本人判「不是」的那一則也不算；
// 實章＝很可能以上，或本人說「是牠」（辨識前先按也算）；鉛筆章＝只有可能、本人還沒判斷。v 是收到的季節 × 時段，
// m 是最近 8 次 [紀錄, 時間, 等級（1 可能、2 很可能、3 確認、4 本人說是）, 秒數（相片 -1）, 有錄音, 公開時光點, 通過審查]。
func collectSpecies(recs []collectRec, at map[int64]int64, x *dexCtx) ([]js, error) {
	if len(recs) == 0 {
		return []js{}, nil
	}
	ids := make([]int64, len(recs))
	for i, c := range recs {
		ids[i] = c.id
	}
	marks, err := dexMarksOf(ids)
	if err != nil {
		return nil, err
	}
	rows, err := appDB.Query("SELECT report_id,sci,zh,tier,t0,photo_id FROM report_species WHERE tier<>'rejected' AND report_id IN (" + idList(ids) + ") ORDER BY report_id")
	if err != nil {
		return nil, err
	}
	type hit struct {
		id, at int64
		k      int
		t0     float64
	}
	type sp struct {
		sci, zh, group, tier string
		slot                 collectSlot
		hits                 map[int64]*hit
	}
	tw := twSpecies()
	m := map[string]*sp{}
	order := []string{}
	add := func(id int64, sci, zh, tier string, t0 float64, photo int64) {
		key, zh, group := dexCanon(tw, sci, zh)
		yes, marked := marks[[2]string{strconv.FormatInt(id, 10), key}]
		if marked && !yes {
			return // 本人說不是：這一則的這一種只對本人隱藏
		}
		s := m[key]
		if s == nil {
			s = &sp{sci: key, zh: zh, group: group, hits: map[int64]*hit{}}
			m[key] = s
			order = append(order, key)
		}
		if collectTier[tier] > collectTier[s.tier] {
			s.tier = tier
		}
		if photo > 0 || !x.audio[id] {
			t0 = -1
		}
		h := s.hits[id]
		if h == nil {
			h = &hit{id: id, at: at[id], t0: -1}
			s.hits[id] = h
			s.slot.add(at[id], id)
		}
		if k := collectTier[tier]; k > h.k {
			h.k = k // 同一則有聲音也有相片：取模型最好的等級
		}
		if h.t0 < 0 && t0 >= 0 {
			h.t0 = t0
		}
	}
	for rows.Next() {
		var id, photo int64
		var sci, zh, tier string
		var t0 float64
		if rows.Scan(&id, &sci, &zh, &tier, &t0, &photo) != nil {
			continue
		}
		add(id, sci, zh, tier, t0, photo)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()
	// 本人先說「是牠」、模型還沒辨識出來（或後來重跑換掉了）的那一則也算
	for k, yes := range marks {
		if !yes {
			continue
		}
		id, _ := strconv.ParseInt(k[0], 10, 64)
		if s := m[k[1]]; s != nil && s.hits[id] != nil {
			continue
		}
		zh := ""
		if t, ok := tw[k[1]]; ok {
			zh = t[0]
		}
		add(id, k[1], zh, "", 0, 0)
	}
	for key, s := range m { // 模型只說可能（或還沒辨識）、本人說是：等級 4
		for id, h := range s.hits {
			if h.k <= 1 && marks[[2]string{strconv.FormatInt(id, 10), key}] {
				h.k = 4
			}
		}
		if s.tier == "" {
			s.tier = "maybe"
		}
	}
	sort.SliceStable(order, func(i, j int) bool { return m[order[i]].slot.first > m[order[j]].slot.first })
	out := []js{}
	for _, key := range order {
		s := m[key]
		list := make([]*hit, 0, len(s.hits))
		for _, h := range s.hits {
			list = append(list, h)
		}
		sort.Slice(list, func(i, j int) bool { return list[i].at > list[j].at || list[i].at == list[j].at && list[i].id > list[j].id })
		solid, model, ask := false, false, int64(0)
		vs := map[int]bool{}
		for _, h := range list {
			if h.k >= 2 {
				solid = true
			}
			if h.k == 2 || h.k == 3 {
				model = true
			}
			vs[dexVariant(h.at)] = true
		}
		if !solid {
			for _, h := range list { // 最新那則、本人還沒判斷的「可能」
				if _, marked := marks[[2]string{strconv.FormatInt(h.id, 10), key}]; !marked {
					ask = h.id
					break
				}
			}
		}
		v := []int{}
		for k := range vs {
			v = append(v, k)
		}
		sort.Ints(v)
		mm := [][]any{}
		for i, h := range list {
			if i == 8 {
				break
			}
			ap, ok := 0, 0
			if x.audio[h.id] {
				ap = 1
			}
			if x.ok[h.id] {
				ok = 1
			}
			mm = append(mm, []any{h.id, h.at, h.k, math.Round(h.t0*10) / 10, ap, x.place[h.id], ok})
		}
		first := false
		if f, mine := x.homeFirst[key]; mine && (x.others[key] == 0 || f < x.others[key]) {
			first = true
		}
		out = append(out, js{"sci": s.sci, "zh": s.zh, "group": s.group, "tier": s.tier, "n": s.slot.n, "first": s.slot.first, "report": s.slot.report,
			"solid": solid, "you": solid && !model, "ask": ask, "rar": dexRarity(key, x.riverN[key]), "rfirst": first, "v": v, "m": mm})
	}
	return out, nil
}

// collectAudio：河的聲音。聆聽結果卡顯示的同一套（public/listen.js：比例大於 0，或分數至少 0.5）。
func collectAudio(recs []collectRec, at map[int64]int64) ([]js, error) {
	out := []js{}
	if len(recs) == 0 {
		return out, nil
	}
	ids := make([]int64, len(recs))
	for i, c := range recs {
		ids[i] = c.id
	}
	rows, err := appDB.Query("SELECT report_id,sounds,share FROM report_audio WHERE report_id IN (" + idList(ids) + ")")
	if err != nil {
		return nil, err
	}
	got := map[string]*collectSlot{}
	for rows.Next() {
		var id int64
		var sounds, share string
		if rows.Scan(&id, &sounds, &share) != nil {
			continue
		}
		var sm, hm map[string]float64
		json.Unmarshal([]byte(sounds), &sm)
		json.Unmarshal([]byte(share), &hm)
		for _, k := range collectSounds {
			if hm[k] > 0 || sm[k] >= 0.5 {
				if got[k] == nil {
					got[k] = &collectSlot{}
				}
				got[k].add(at[id], id)
			}
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()
	for _, k := range collectSounds {
		if s := got[k]; s != nil {
			out = append(out, js{"k": k, "n": s.n, "first": s.first, "report": s.report})
		}
	}
	return out, nil
}

// collectCells：時段與季節（12 個月 × 4 個時段，相片與聲音都算）。
func collectCells(recs []collectRec) []js {
	got := map[int]*collectSlot{}
	for _, c := range recs {
		t := time.Unix(c.at+8*3600, 0).UTC()
		k := int(t.Month()-1)*4 + collectPeriod(t.Hour())
		if got[k] == nil {
			got[k] = &collectSlot{}
		}
		got[k].add(c.at, c.id)
	}
	keys := []int{}
	for k := range got {
		keys = append(keys, k)
	}
	sort.Ints(keys)
	out := []js{}
	for _, k := range keys {
		s := got[k]
		out = append(out, js{"m": k / 4, "p": k % 4, "n": s.n, "first": s.first, "report": s.report})
	}
	return out
}

// collectPlaces：自己的紀錄 40 公尺內併成一個地方（審查中的也算），再配上最近的公開時光點（place，沒有是 0）；
// v 是在那裡收到的季節 × 時段，在主場河上的加 pos（沿河的位置）與 sec（河段）。
func collectPlaces(recs []collectRec, pub *placeIndex, x *dexCtx) []js {
	own := &placeIndex{of: map[int64]*place{}, grid: map[[2]int][]*place{}}
	sorted := append([]collectRec(nil), recs...)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].at < sorted[j].at })
	for _, c := range sorted {
		if !c.lat.Valid || !c.lon.Valid || c.lat.Float64 == 0 && c.lon.Float64 == 0 {
			continue
		}
		rec := &placeRec{id: c.id, at: c.at, lat: c.lat.Float64, lon: c.lon.Float64, river: c.river, location: c.loc, village: c.vill}
		p := own.near(rec.lat, rec.lon, placeRadius)
		if p == nil {
			p = &place{id: c.id, lat: rec.lat, lon: rec.lon}
			own.list = append(own.list, p)
			cell := placeCell(p.lat, p.lon)
			own.grid[cell] = append(own.grid[cell], p)
		}
		p.recs = append(p.recs, rec)
	}
	out := []js{}
	for _, p := range own.list {
		s := p.summary()
		var at int64
		if pub != nil {
			for _, r := range p.recs { // 自己的紀錄已經在某個公開的地方，就是那裡；否則找最近的
				if q := pub.of[r.id]; q != nil {
					at = q.id
					break
				}
			}
			if at == 0 {
				if q := pub.near(p.lat, p.lon, placeRadius); q != nil {
					at = q.id
				}
			}
		}
		vs := map[int]bool{}
		for _, r := range p.recs {
			vs[dexVariant(r.at)] = true
		}
		v := []int{}
		for k := range vs {
			v = append(v, k)
		}
		sort.Ints(v)
		o := js{"id": p.id, "name": s["name"], "river": s["river"], "n": s["n"], "first": s["first"], "report": p.recs[0].id, "place": at, "v": v}
		if s["river"] == x.home {
			if pos, sec, ok := x.sec.pos(p.lat, p.lon); ok {
				o["pos"], o["sec"] = pos, sec
			}
		}
		out = append(out, o)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i]["first"].(int64) > out[j]["first"].(int64) })
	return out
}

// collectRiver：紀錄最多的那條河；還沒有紀錄就用公開紀錄最多的河（圖鑑的「這條河還有」從它算）。
func collectRiver(recs []collectRec, demo int) string {
	n := map[string]int{}
	best := ""
	for _, c := range recs {
		if c.river != "" {
			n[c.river]++
			if n[c.river] > n[best] || best == "" {
				best = c.river
			}
		}
	}
	if best == "" {
		appDB.QueryRow("SELECT river FROM reports WHERE " + pubWhere("", demo) + " AND river<>'' GROUP BY river ORDER BY COUNT(*) DESC LIMIT 1").Scan(&best)
	}
	return best
}

func (h *handler) postCollect(w http.ResponseWriter, r *http.Request, p string) bool {
	switch p {
	case "/api/dex/mark":
		h.postDexMark(w, r)
		return true
	case "/api/dex/reset":
		h.postDexReset(w, r)
		return true
	case "/api/dex/team":
		h.postDexTeam(w, r)
		return true
	case "/api/dex":
	default:
		return false
	}
	var in struct {
		Reports []struct {
			ID  int64  `json:"id"`
			Key string `json:"key"`
		} `json:"reports"`
	}
	if !readBody(r, 64<<10, &in) {
		writeErr(w, 400, "格式不對", nil)
		return true
	}
	if len(in.Reports) > collectKeys {
		writeErr(w, 400, "最多 "+strconv.Itoa(collectKeys)+" 則", nil)
		return true
	}
	recs, err := collectRecs(r, in.Reports)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	at := map[int64]int64{}
	ids := make([]int64, len(recs))
	for i, c := range recs {
		at[c.id], ids[i] = c.at, c.id
	}
	demo := demoOf(r)
	pub, _ := placesOf(demo)
	home := collectHome(recs)
	x, err := dexContext(recs, pub, home, demo)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	species, err := collectSpecies(recs, at, x)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	sounds, err := collectAudio(recs, at)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	marks, err := dexMarksOf(ids)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	yes, no, solid := 0, 0, 0
	for _, v := range marks {
		if v {
			yes++
		} else {
			no++
		}
	}
	for _, s := range species {
		if s["solid"] == true {
			solid++
		}
	}
	cells, places := collectCells(recs), collectPlaces(recs, pub, x)
	out := js{
		"n":       js{"species": len(species), "solid": solid, "sounds": len(sounds), "cells": len(cells), "places": len(places)},
		"reports": len(recs), "species": species, "sounds": sounds, "cells": cells, "places": places,
		"river": collectRiver(recs, demo), "home": js{"name": home, "secs": x.sec.names}, "marks": js{"yes": yes, "no": no},
	}
	if demo != 0 {
		out["demo"] = true // 前端每次開網站先 POST /api/dex/reset，讓示範帳號從頭演示
	}
	w.Header().Set("Vary", "Authorization")
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, out)
	return true
}

func (h *handler) getCollect(w http.ResponseWriter, r *http.Request, p string) bool {
	switch p {
	case "/api/dex/team":
		h.getDexTeam(w, r)
		return true
	case "/api/dex/teams":
		h.getDexTeams(w, r)
		return true
	case "/api/dex/river":
	default:
		return false
	}
	name := strings.TrimSpace(r.URL.Query().Get("name"))
	if name == "" || len([]rune(name)) > 40 {
		writeErr(w, 400, "要給河名", nil)
		return true
	}
	demo := demoOf(r)
	tw := twSpecies()
	canon := func(sci, zh string) (string, string, string) {
		if t, ok := tw[sci]; ok {
			if zh == "" {
				zh = t[0]
			}
			return t[2], zh, t[1]
		}
		return sci, zh, ""
	}
	// 有人在這條河聽過（公開紀錄、很可能以上），附月份、時段、河段與一段叫聲（dex.go）
	info, err := dexRiverInfo(name, demo)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	heard := info["heard"].([]js)
	got := map[string]bool{}
	for _, x := range heard {
		got[x["sci"].(string)] = true
	}
	// 附近最近 30 天有人看到的鳥（eBird，河川名片同一份快取）
	near := []js{}
	if prof, ok := riverProfile(name, "", demo); ok {
		if eco, _ := prof["eco"].(map[string]any); eco != nil {
			if b, _ := eco["birds"].(*birdsNear); b != nil {
				for _, it := range b.Items {
					key, zh, group := canon(it.Sci, it.Name)
					if group == "" {
						group = "Aves"
					}
					if !got[key] {
						got[key] = true
						near = append(near, js{"sci": key, "zh": zh, "group": group, "when": it.When})
					}
				}
			}
		}
	}
	// 這條河公開的時光點（有相片或聲音的），附位置與河段（路線圖上的站）
	spots := []js{}
	sec := dexSections(name)
	if x, err := placesOf(demo); err == nil {
		for _, pl := range x.list {
			s := pl.summary()
			if s["river"] != name {
				continue
			}
			for _, rec := range pl.recs {
				if rec.photo || rec.audio {
					o := js{"id": s["id"], "name": s["name"], "n": s["n"], "lat": s["lat"], "lon": s["lon"], "cover": s["cover"]}
					if pos, n, ok := sec.pos(pl.lat, pl.lon); ok {
						o["pos"], o["sec"] = pos, n
					}
					spots = append(spots, o)
					break
				}
			}
			if len(spots) == 60 {
				break
			}
		}
	}
	w.Header().Set("Vary", "Authorization")
	if demo != 0 {
		w.Header().Set("Cache-Control", "no-store")
	} else {
		w.Header().Set("Cache-Control", "public, max-age=300")
	}
	writeJSON(w, 200, js{"river": name, "secs": info["secs"], "heard": heard, "near": near, "places": spots, "month": info["month"]})
	return true
}
