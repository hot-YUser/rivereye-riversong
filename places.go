package main

// places.go：時光——同一個地方的長期追蹤與回放。不需要事先設好地點：想拍就拍，有座標就接得起來。
// 地方不存資料庫，由公開紀錄推導：依編號一則一則看，對準拍的（align_to）跟著對準的那一則；否則併進 40 公尺內最近的錨點；
// 都沒有就成為新的地方（編號取它自己）。網址的編號可以是那個地方裡任何一則，分群變動也打得開。
//   GET /api/places                 回來最多次的地方（兩則以上）
//   GET /api/places?ids=1,2         這幾則紀錄所在的地方（裝置記得的追蹤清單）
//   GET /api/places?mine=1          登入者自己的紀錄所在的地方
//   GET /api/places?pins=1          全部有相片或聲音的地方的座標（走到附近時由手機自己比對，位置不送到伺服器）
//   GET /api/places/at?lat=&lon=    這個座標屬於哪個地方；沒有就回空的時間軸
//   GET /api/places/{紀錄編號}       完整的時間軸；本人剛送出、還在審查的那則也看得到（登入或 X-Report-Key），別人 404
//   GET /api/places/remind.ics?lat=&lon= 三個月後回到這裡的行事曆提醒（iPhone 點了就能加入行事曆，其他平台用 Google 日曆連結）
//   GET /api/reports/near?lat=&lon= 60 公尺內的公開紀錄（對準舊相片拍：表單有了位置就問）
// 公開端不顯示是誰記錄的（重複記錄會曝露生活規律），只有本人看得到自己的那幾格（mine）。
// 給未來的話在開啟時間之前不給內容。AI 標了人臉或車牌的相片不進時間軸。

import (
	"database/sql"
	"encoding/json"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	placeRadius = 40.0 // 公尺：併進同一個地方的距離
	placeFrames = 200  // 一個地方最多回傳幾格（最新的）
	placeTTL    = 5 * time.Minute
)

var rePlace = regexp.MustCompile(`^/api/places/(\d+)$`)

type placeRec struct {
	id, at, align, owner, capsuleAt int64
	lat, lon                        float64
	river, location, village        string
	bearing                         sql.NullFloat64
	photo, audio                    bool
}

type place struct {
	id       int64 // 第一則的編號
	lat, lon float64
	recs     []*placeRec
}

type placeIndex struct {
	at   time.Time
	list []*place
	of   map[int64]*place    // 紀錄編號 → 地方
	grid map[[2]int][]*place // 0.001 度一格
}

var placeCache struct {
	sync.Mutex
	m map[int]*placeIndex
}

// placesDrop：紀錄變動（送件、審查、刪除、改座標）時清掉，statsDrop 會呼叫。
func placesDrop() {
	placeCache.Lock()
	placeCache.m = nil
	placeCache.Unlock()
	dexDrop() // 圖鑑的這條河與隊伍排行也從紀錄推導
}

func placeCell(lat, lon float64) [2]int {
	return [2]int{int(math.Floor(lat * 1000)), int(math.Floor(lon * 1000))}
}

// near：座標 maxM 公尺內最近的地方；0.001 度約 100 公尺，看相鄰的九格就夠。
func (x *placeIndex) near(lat, lon, maxM float64) *place {
	c := placeCell(lat, lon)
	var best *place
	for i := -1; i <= 1; i++ {
		for j := -1; j <= 1; j++ {
			for _, p := range x.grid[[2]int{c[0] + i, c[1] + j}] {
				if d := haversineM(lat, lon, p.lat, p.lon); d <= maxM {
					best, maxM = p, d
				}
			}
		}
	}
	return best
}

func placesBuild(demo int) (*placeIndex, error) {
	rows, err := appDB.Query(`SELECT r.id,CASE WHEN r.taken_at>0 THEN r.taken_at ELSE r.created_at END,r.align_to,COALESCE(r.user_id,0),r.capsule_at,r.photo_lat,r.photo_lon,r.river,r.location,r.village,r.bearing,
		EXISTS(SELECT 1 FROM report_photos p WHERE p.report_id=r.id) AND CASE WHEN json_valid(r.ai) THEN COALESCE(json_extract(r.ai,'$.privacy.faces'),0)+COALESCE(json_extract(r.ai,'$.privacy.plates'),0) ELSE 0 END=0,
		EXISTS(SELECT 1 FROM report_audio a WHERE a.report_id=r.id AND ` + audioPubSQL("a") + `)
		FROM reports r WHERE ` + pubWhere("r.", demo) + ` AND r.photo_lat IS NOT NULL AND r.photo_lon IS NOT NULL ORDER BY r.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	x := &placeIndex{at: time.Now(), of: map[int64]*place{}, grid: map[[2]int][]*place{}}
	for rows.Next() {
		rec := &placeRec{}
		if err := rows.Scan(&rec.id, &rec.at, &rec.align, &rec.owner, &rec.capsuleAt, &rec.lat, &rec.lon, &rec.river, &rec.location, &rec.village, &rec.bearing, &rec.photo, &rec.audio); err != nil {
			return nil, err
		}
		if rec.lat == 0 && rec.lon == 0 {
			continue
		}
		p := x.of[rec.align]
		if p == nil {
			p = x.near(rec.lat, rec.lon, placeRadius)
		}
		if p == nil {
			p = &place{id: rec.id, lat: rec.lat, lon: rec.lon}
			x.list = append(x.list, p)
			c := placeCell(p.lat, p.lon)
			x.grid[c] = append(x.grid[c], p)
		}
		p.recs = append(p.recs, rec)
		x.of[rec.id] = p
	}
	return x, rows.Err()
}

func placesOf(demo int) (*placeIndex, error) {
	placeCache.Lock()
	x := placeCache.m[demo]
	placeCache.Unlock()
	if x != nil && time.Since(x.at) < placeTTL {
		return x, nil
	}
	x, err := placesBuild(demo)
	if err != nil {
		return nil, err
	}
	placeCache.Lock()
	if placeCache.m == nil || len(placeCache.m) > 100 {
		placeCache.m = map[int]*placeIndex{}
	}
	placeCache.m[demo] = x
	placeCache.Unlock()
	return x, nil
}

// summary：地方的名字取最常被寫的地標，沒有就用河川加村里；封面是最新的相片，沒有相片就是最新的聲譜。
func (p *place) summary() js {
	seen := map[string]int{}
	name, river, village := "", "", ""
	var first, last, coverAt, cover int64
	coverPhoto := false
	for _, r := range p.recs {
		if r.location != "" {
			seen[r.location]++
			if seen[r.location] > seen[name] {
				name = r.location
			}
		}
		if r.river != "" {
			river = r.river
		}
		if r.village != "" {
			village = r.village
		}
		if first == 0 || r.at < first {
			first = r.at
		}
		if r.at > last {
			last = r.at
		}
		if (r.photo || r.audio) && (r.photo && !coverPhoto || r.photo == coverPhoto && r.at >= coverAt) {
			cover, coverAt, coverPhoto = r.id, r.at, r.photo
		}
	}
	if name == "" {
		name = river + village
	}
	return js{"id": p.id, "lat": round5(p.lat), "lon": round5(p.lon), "name": name, "river": river, "n": len(p.recs), "first": first, "last": last, "cover": cover}
}

// frameAudio：一格的錄音長度，以及引擎聲佔整段的比例（辨識完才有；送出後卡片拿來和上次比，只列數字、不說變多變少）。
func frameAudio(f js, id int64) {
	var secs float64
	var share string
	if appDB.QueryRow("SELECT secs,share FROM report_audio WHERE report_id=?", id).Scan(&secs, &share) != nil {
		return
	}
	f["audio"] = secs
	var m map[string]float64
	if share != "" && json.Unmarshal([]byte(share), &m) == nil {
		f["engine"] = math.Round(m["engine"]*100) / 100
	}
}

// placeFrame：時間軸上的一格。沒有相片、錄音，也沒有給未來的話的不算一格。
func placeFrame(rec *placeRec, tags []string, me *sessionUser) js {
	if !rec.photo && !rec.audio && rec.capsuleAt == 0 {
		return nil
	}
	f := js{"id": rec.id, "at": rec.at}
	if rec.photo {
		f["photo"] = true
	}
	if rec.audio {
		frameAudio(f, rec.id)
	}
	if sp := reportSpecies(rec.id, false); len(sp) > 0 {
		for _, s := range sp {
			delete(s, "near")
			delete(s, "photo")
		}
		f["species"] = sp
	}
	if len(tags) > 0 {
		f["tags"] = tags
	}
	if rec.align > 0 {
		f["aligned"] = true
	}
	if rec.bearing.Valid {
		f["bearing"] = rec.bearing.Float64
	}
	if rec.capsuleAt > 0 {
		f["capsule_at"] = rec.capsuleAt
		if rec.capsuleAt <= time.Now().Unix() {
			var text string
			if appDB.QueryRow("SELECT capsule FROM reports WHERE id=?", rec.id).Scan(&text) == nil && text != "" {
				f["capsule"] = text
			}
		}
	}
	if me != nil && rec.owner == int64(me.id) {
		f["mine"] = true
	}
	return f
}

// detail：地方的摘要加上依時間排的每一格。
func (p *place) detail(r *http.Request) js {
	out := p.summary()
	recs := append([]*placeRec{}, p.recs...)
	sort.SliceStable(recs, func(i, j int) bool { return recs[i].at < recs[j].at })
	if len(recs) > placeFrames {
		recs = recs[len(recs)-placeFrames:]
	}
	ids := make([]int64, len(recs))
	for i, rec := range recs {
		ids[i] = rec.id
	}
	tags := tagsPublic(ids)
	me := currentUser(r)
	frames := []js{}
	for _, rec := range recs {
		if f := placeFrame(rec, tags[rec.id], me); f != nil {
			frames = append(frames, f)
		}
	}
	out["frames"] = frames
	return out
}

// placeOfPending：還沒公開的那則（本人或管理員才看得到）接在哪個地方後面，連同它自己那一格。
func placeOfPending(r *http.Request, x *placeIndex, id int64) (js, bool) {
	var owner sql.NullInt64
	var rid, status string
	var rec placeRec
	var lat, lon sql.NullFloat64
	var photos int
	err := appDB.QueryRow(`SELECT user_id,COALESCE(request_id,''),status,CASE WHEN taken_at>0 THEN taken_at ELSE created_at END,align_to,capsule_at,photo_lat,photo_lon,river,location,village,
		(SELECT COUNT(*) FROM report_photos p WHERE p.report_id=reports.id) FROM reports WHERE id=?`, id).
		Scan(&owner, &rid, &status, &rec.at, &rec.align, &rec.capsuleAt, &lat, &lon, &rec.river, &rec.location, &rec.village, &photos)
	if err != nil {
		return nil, false
	}
	if _, isAdmin := adminOf(r); !isAdmin && !reportMine(r, owner, rid) {
		return nil, false
	}
	self := js{"id": id, "at": rec.at, "pending": status != "通過", "mine": true}
	if photos > 0 {
		self["photo"] = true
	}
	frameAudio(self, id)
	if sp := reportSpecies(id, false); len(sp) > 0 {
		self["species"] = sp
	}
	p := x.of[rec.align]
	if p == nil && lat.Valid && lon.Valid {
		p = x.near(lat.Float64, lon.Float64, placeRadius)
	}
	var out js
	if p != nil {
		out = p.detail(r)
	} else {
		out = js{"id": id, "name": strings.TrimSpace(rec.location), "river": rec.river, "n": 0, "frames": []js{}}
		if lat.Valid && lon.Valid {
			out["lat"], out["lon"] = round5(lat.Float64), round5(lon.Float64)
		}
	}
	out["self"] = self
	return out, true
}

func (h *handler) getPlaces(w http.ResponseWriter, r *http.Request, p string) bool {
	demo := demoOf(r)
	q := r.URL.Query()
	send := func(v any) bool {
		w.Header().Set("Vary", "Authorization")
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, 200, v)
		return true
	}
	coords := func() (float64, float64, bool) {
		lat, err1 := strconv.ParseFloat(q.Get("lat"), 64)
		lon, err2 := strconv.ParseFloat(q.Get("lon"), 64)
		if err1 != nil || err2 != nil || !inTaiwan(lat, lon) {
			writeErr(w, 400, "座標不對", nil)
			return 0, 0, false
		}
		return lat, lon, true
	}
	switch {
	case p == "/api/reports/near":
		lat, lon, ok := coords()
		if !ok {
			return true
		}
		return send(js{"items": nearReports(lat, lon, demo)})
	case p == "/api/places" || p == "/api/places/at" || p == "/api/places/remind.ics" || rePlace.MatchString(p):
	default:
		return false
	}
	x, err := placesOf(demo)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	switch {
	case p == "/api/places/at":
		lat, lon, ok := coords()
		if !ok {
			return true
		}
		if pl := x.near(lat, lon, placeRadius); pl != nil {
			return send(pl.detail(r))
		}
		river, _, _ := riverAt(appDB, lat, lon)
		return send(js{"lat": round5(lat), "lon": round5(lon), "name": "", "river": river, "n": 0, "frames": []js{}})
	case p == "/api/places" && q.Get("pins") == "1":
		return send(js{"items": placePins(x)})
	case p == "/api/places":
		return send(js{"items": placeList(r, x)})
	case p == "/api/places/remind.ics":
		lat, lon, ok := coords()
		if !ok {
			return true
		}
		name := ""
		if pl := x.near(lat, lon, placeRadius); pl != nil {
			name, _ = pl.summary()["name"].(string)
		} else {
			name, _, _ = riverAt(appDB, lat, lon)
		}
		placeRemind(w, r, lat, lon, name)
		return true
	}
	id, _ := strconv.ParseInt(rePlace.FindStringSubmatch(p)[1], 10, 64)
	if pl := x.of[id]; pl != nil {
		return send(pl.detail(r))
	}
	if out, ok := placeOfPending(r, x, id); ok {
		return send(out)
	}
	writeErr(w, 404, "找不到這個地方", nil)
	return true
}

// placeList：?ids= 只回問的那幾則所在的地方（asked 是問的編號，前端對得回自己的清單）；?mine=1 是登入者自己的；都沒有就是回來最多次的。
func placeList(r *http.Request, x *placeIndex) []js {
	q := r.URL.Query()
	out := []js{}
	asked := map[*place][]int64{}
	order := []*place{}
	ask := func(id int64) {
		if p := x.of[id]; p != nil {
			if asked[p] == nil {
				order = append(order, p)
			}
			asked[p] = append(asked[p], id)
		}
	}
	if s := q.Get("ids"); s != "" {
		for i, v := range strings.Split(s, ",") {
			if i == 60 {
				break
			}
			if id, err := strconv.ParseInt(v, 10, 64); err == nil {
				ask(id)
			}
		}
	}
	if me := currentUser(r); me != nil && q.Get("mine") == "1" {
		rows, err := appDB.Query("SELECT id FROM reports WHERE user_id=? ORDER BY id DESC LIMIT 500", me.id)
		if err == nil {
			ids := []int64{}
			for rows.Next() {
				var id int64
				if rows.Scan(&id) == nil {
					ids = append(ids, id)
				}
			}
			rows.Close()
			for _, id := range ids {
				ask(id)
			}
		}
	}
	if q.Get("ids") != "" || q.Get("mine") != "" {
		for _, p := range order {
			s := p.summary()
			s["asked"] = asked[p]
			out = append(out, s)
		}
		return out
	}
	return placeTop(x, 30)
}

// placeTop：回來最多次的地方，一樣多時最近有紀錄的在前。
func placeTop(x *placeIndex, limit int) []js {
	list := []*place{}
	for _, p := range x.list {
		if len(p.recs) >= 2 {
			list = append(list, p)
		}
	}
	last := func(p *place) int64 {
		var t int64
		for _, r := range p.recs {
			if r.at > t {
				t = r.at
			}
		}
		return t
	}
	sort.SliceStable(list, func(i, j int) bool {
		if len(list[i].recs) != len(list[j].recs) {
			return len(list[i].recs) > len(list[j].recs)
		}
		return last(list[i]) > last(list[j])
	})
	if len(list) > limit {
		list = list[:limit]
	}
	out := []js{}
	for _, p := range list {
		out = append(out, p.summary())
	}
	return out
}

// placePins：每個地方一個點（編號、座標、名字、次數、最近一次、封面）；只有文字的不算，走到附近也沒有可以回放的。
func placePins(x *placeIndex) []js {
	out := []js{}
	for _, p := range x.list {
		for _, r := range p.recs {
			if r.photo || r.audio {
				s := p.summary()
				out = append(out, js{"id": s["id"], "lat": s["lat"], "lon": s["lon"], "name": s["name"], "n": s["n"], "last": s["last"], "cover": s["cover"]})
				break
			}
		}
	}
	return out
}

// nearReports：60 公尺內的公開紀錄，近的在前，最多 12 則（對準舊相片拍用）。
func nearReports(lat, lon float64, demo int) []js {
	const maxM = 60.0
	dl := maxM / 111000 * 1.2
	dg := dl / math.Cos(lat*math.Pi/180)
	rows, err := appDB.Query(`SELECT id,CASE WHEN taken_at>0 THEN taken_at ELSE created_at END,category,photo_lat,photo_lon,bearing FROM reports
		WHERE `+pubWhere("", demo)+` AND photo_lat BETWEEN ? AND ? AND photo_lon BETWEEN ? AND ?`, lat-dl, lat+dl, lon-dg, lon+dg)
	if err != nil {
		return []js{}
	}
	defer rows.Close()
	out := []js{}
	for rows.Next() {
		var id, at int64
		var cat string
		var la, lo float64
		var bearing sql.NullFloat64
		if rows.Scan(&id, &at, &cat, &la, &lo, &bearing) != nil {
			continue
		}
		d := haversineM(lat, lon, la, lo)
		if d > maxM {
			continue
		}
		o := js{"id": id, "at": at, "category": cat, "dist_m": math.Round(d)}
		if bearing.Valid {
			o["bearing"] = bearing.Float64
		}
		out = append(out, o)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i]["dist_m"].(float64) < out[j]["dist_m"].(float64) })
	if len(out) > 12 {
		out = out[:12]
	}
	return out
}

// placeRemind：三個月後回到這裡的行事曆提醒（全天事件）。沒有推播與郵件，這是最小的「提醒回來」。
func placeRemind(w http.ResponseWriter, r *http.Request, lat, lon float64, name string) {
	scheme := "https"
	if strings.HasPrefix(r.Host, "127.") || strings.HasPrefix(r.Host, "localhost") {
		scheme = "http"
	}
	if name == "" {
		name = "這裡"
	}
	esc := strings.NewReplacer(`\`, `\\`, ";", `\;`, ",", `\,`, "\n", `\n`, "\r", "")
	link := scheme + "://" + r.Host + "/time/@" + strconv.FormatFloat(lat, 'f', 5, 64) + "," + strconv.FormatFloat(lon, 'f', 5, 64)
	now := time.Now().In(taipei)
	at := now.AddDate(0, 3, 0)
	body := "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//RiverEye//Time//ZH\r\nBEGIN:VEVENT\r\n" +
		"UID:" + at.Format("20060102") + "-" + strconv.FormatFloat(lat, 'f', 4, 64) + "-" + strconv.FormatFloat(lon, 'f', 4, 64) + "@" + r.Host + "\r\n" +
		"DTSTAMP:" + now.UTC().Format("20060102T150405Z") + "\r\nDTSTART;VALUE=DATE:" + at.Format("20060102") + "\r\n" +
		"SUMMARY:" + esc.Replace("回到"+name+"記錄") + "\r\nDESCRIPTION:" + esc.Replace(link) + "\r\nURL:" + link + "\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
	w.Header().Set("Content-Type", "text/calendar; charset=utf-8")
	w.Header().Set("Content-Disposition", `inline; filename="remind.ics"`)
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write([]byte(body))
}
