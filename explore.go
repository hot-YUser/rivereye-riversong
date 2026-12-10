package main

// explore.go：把資料依「地點」與「河」整理，讓資料主動被看見。
//   GET /api/area?bbox=s,w,n,e          畫面裡有什麼：各類資料的筆數、離畫面中心最近的一筆、最嚴重的狀態（地圖底部的摘要列）
//   GET /api/river/profile?name=&basin=  河川名片：一條河的現在、水質、生態、聽見、人與河（快取十分鐘）
//   GET /api/gov/sounds                  聲音圖層：xeno-canto 在臺灣的錄音（每週更新）
// 全部取記憶體裡已有的資料（各來源的 feed）與本站回報，不另打上游；鳥況與河邊的 iNaturalist 錄音例外（有快取）。

import (
	"fmt"
	"math"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

type areaItem struct {
	ID    string  `json:"id"`
	N     int     `json:"n"`
	Ref   string  `json:"ref,omitempty"`   // 離畫面中心最近的一筆
	State string  `json:"state,omitempty"` // 最嚴重的狀態（水位警戒、RPI 等級…）
	Value float64 `json:"value,omitempty"`
}

func parseBox(s string, maxSpan float64) ([4]float64, bool) {
	var v [4]float64
	b := strings.Split(s, ",")
	if len(b) != 4 {
		return v, false
	}
	for i := range b {
		f, err := strconv.ParseFloat(b[i], 64)
		if err != nil || math.IsNaN(f) {
			return v, false
		}
		v[i] = f
	}
	return v, v[2] > v[0] && v[3] > v[1] && v[2]-v[0] <= maxSpan && v[3]-v[1] <= maxSpan
}

// countIn：rows 裡落在框內的筆數與離 (lat, lon) 最近的一筆；keep 可再篩（nil＝全部）。
func countIn(rows [][]any, box [4]float64, lat, lon float64, keep func([]any) bool) (int, []any) {
	n, best, bd := 0, []any(nil), math.MaxFloat64
	for _, r := range rows {
		la, _ := r[2].(float64)
		lo, _ := r[3].(float64)
		if la < box[0] || la > box[2] || lo < box[1] || lo > box[3] || (keep != nil && !keep(r)) {
			continue
		}
		n++
		if d := haversineM(lat, lon, la, lo); d < bd {
			best, bd = r, d
		}
	}
	return n, best
}

func refOf(r []any) string {
	if r == nil {
		return ""
	}
	return str(r[0])
}

// 水位站的狀態由嚴重到輕：1／2／3 級警戒、ok、none。
var stateOrder = map[string]int{"1": 0, "2": 1, "3": 2, "ok": 3, "none": 4}

func (h *handler) getArea(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/area" {
		return false
	}
	box, ok := parseBox(r.URL.Query().Get("bbox"), 1.5)
	if !ok {
		writeErr(w, http.StatusBadRequest, "範圍不合法", nil)
		return true
	}
	lat, lon := (box[0]+box[2])/2, (box[1]+box[3])/2
	items := []areaItem{}
	add := func(id string, rows [][]any, keep func([]any) bool) (int, []any) {
		n, best := countIn(rows, box, lat, lon, keep)
		if n > 0 {
			items = append(items, areaItem{ID: id, N: n, Ref: refOf(best)})
		}
		return n, best
	}

	if st, err := hydroStations(); err == nil { // 水位站：最嚴重的狀態
		worst := "none"
		n, best := countIn(st, box, lat, lon, func(s []any) bool {
			if stateOrder[str(s[7])] < stateOrder[worst] {
				worst = str(s[7])
			}
			return true
		})
		if n > 0 {
			items = append(items, areaItem{ID: "stations", N: n, Ref: refOf(best), State: worst})
		}
	}
	flood, _, _ := feedFlood.rows()
	add("wet", flood, func(f []any) bool { v, _ := f[4].(float64); return v > 0 })
	cams, _, _ := govCams()
	add("cams", cams, nil)
	civic, _, _ := feedIRiver.rows()
	add("iriver", civic, nil)
	spots, _, _ := feedSpots.rows()
	add("spots", spots, nil)
	if keyOn("ebird") {
		spotsB, _, _ := feedEbirdSpots.rows()
		add("ebird", spotsB, nil)
	}
	if keyOn("xc") {
		add("sounds", xcRows(), nil)
	}
	if keyOn("moenv") {
		rpi, _, _ := feedRPI.rows()
		worst := 0.0
		n, best := countIn(rpi, box, lat, lon, func(q []any) bool {
			if v, ok := q[4].(float64); ok && v > worst {
				worst = v
			}
			return true
		})
		if n > 0 {
			items = append(items, areaItem{ID: "rpi", N: n, Ref: refOf(best), Value: worst})
		}
		out, _, _ := feedOutlets.rows()
		bad := 0
		if n, best := countIn(out, box, lat, lon, func(o []any) bool {
			if k, _ := o[6].(int); k > 0 {
				bad++
			}
			return true
		}); n > 0 {
			items = append(items, areaItem{ID: "outlet", N: n, Ref: refOf(best), Value: float64(bad)})
		}
		soil, _, _ := feedSoil.rows()
		add("soil", soil, nil)
	}
	res, _, _ := govReservoirs()
	add("reservoir", res, nil)
	if keyOn("tdx") {
		if v, _ := feedBike.peek(); v != nil {
			n := 0
			for _, rt := range v.([]bikeRoute) {
				if rt.Box[0] <= box[2] && rt.Box[2] >= box[0] && rt.Box[1] <= box[3] && rt.Box[3] >= box[1] {
					n++
				}
			}
			if n > 0 {
				items = append(items, areaItem{ID: "bike", N: n})
			}
		}
	}
	// 本站的公開回報
	var nRep int
	var near int64
	pub := pubWhere("", demoOf(r))
	if appDB.QueryRow(`SELECT COUNT(*) FROM reports WHERE `+pub+` AND photo_lat BETWEEN ? AND ? AND photo_lon BETWEEN ? AND ?`,
		box[0], box[2], box[1], box[3]).Scan(&nRep) == nil && nRep > 0 {
		_ = appDB.QueryRow(`SELECT id FROM reports WHERE `+pub+` AND photo_lat BETWEEN ? AND ? AND photo_lon BETWEEN ? AND ?
			ORDER BY (photo_lat-?)*(photo_lat-?)+(photo_lon-?)*(photo_lon-?) LIMIT 1`, box[0], box[2], box[1], box[3], lat, lat, lon, lon).Scan(&near)
		items = append(items, areaItem{ID: "reports", N: nRep, Ref: strconv.FormatInt(near, 10)})
	}
	out := map[string]any{"items": items}
	gisLoad()
	if gisErr == "" { // 畫面中心最近的河（兩公里內）
		x, y := gisTo3826(lat, lon)
		if name, d := nearestRiver(x, y); name != "" && d >= 0 && d <= 2000 {
			basin := ""
			if b := containingKind(3, x, y); len(b) > 0 {
				basin = b[0]
			}
			out["river"] = map[string]any{"name": name, "basin": basin, "dist": math.Round(d)}
		}
	}
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Vary", "Authorization")
	writeJSON(w, http.StatusOK, out)
	return true
}

// ---- 聲音圖層：[頁面, 名稱, 緯度, 經度, 學名, 錄音者, 授權, 音檔, 聲譜圖, 日期, 類型] ----

func xcRows() [][]any {
	v, _ := feedXC.peek()
	list, _ := v.([]natSound)
	taxa, _ := feedEbirdTaxa.value().(map[string]string)
	rows := make([][]any, 0, len(list))
	for _, s := range list {
		name := s.Name
		if zh := taxa[s.Sci]; zh != "" {
			name = zh
		}
		rows = append(rows, []any{s.Page, name, round5(s.lat), round5(s.lon), s.Sci, s.By, s.Lic, s.Audio, s.Sono, s.Date, s.Type})
	}
	return rows
}

func govSounds() ([][]any, time.Time, bool) {
	v, at := feedXC.peek()
	return append(xcRows(), rivereyeSoundRows()...), at, v != nil || xcKey() == "" // 沒有 xeno-canto 金鑰時只有本站的錄音，不必等
}

// rivereyeSoundRows：本站的公開錄音（審查通過、錄音公開〔audioPublic〕、聽出物種的；示範帳號的不列，見 pubWhere）併進聲音圖層，一則一列：
// [/r/編號, 中文名, 緯度, 經度, 學名, "", "", 錄音, 聲譜縮圖, 日期, "", "rivereye", 那一秒, 等級, 另外幾種]。
// 欄位前十一個與 xeno-canto 的列相同（map-info.js 的 xcCard 共用）；物種只算很可能、確認與可能的，可信度高的在前。
func rivereyeSoundRows() [][]any {
	rows, err := appDB.Query(`SELECT r.id,COALESCE(r.photo_lat,0),COALESCE(r.photo_lon,0),CASE WHEN r.taken_at>0 THEN r.taken_at ELSE r.created_at END,s.zh,s.sci,s.t0,s.tier
		FROM reports r JOIN report_audio a ON a.report_id=r.id JOIN report_species s ON s.report_id=r.id
		WHERE s.src='sound' AND s.tier IN ('confirmed','likely','maybe') AND ` + audioPubSQL("a") + ` AND r.photo_lat IS NOT NULL AND ` + pubWhere("r.", 0) + `
		ORDER BY r.id DESC, CASE s.tier WHEN 'confirmed' THEN 0 WHEN 'likely' THEN 1 ELSE 2 END, MAX(s.birdnet,s.perch) DESC LIMIT 3000`)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var out [][]any
	idx := map[int64]int{}
	for rows.Next() {
		var id, at int64
		var lat, lon, t0 float64
		var zh, sci, tier string
		if rows.Scan(&id, &lat, &lon, &at, &zh, &sci, &t0, &tier) != nil || (lat == 0 && lon == 0) {
			continue
		}
		if i, ok := idx[id]; ok {
			out[i][14] = out[i][14].(int) + 1
			continue
		}
		idx[id] = len(out)
		ids := strconv.FormatInt(id, 10)
		out = append(out, []any{"/r/" + ids, zh, round5(lat), round5(lon), sci, "", "", "/api/reports/" + ids + "/audio", "/api/reports/" + ids + "/thumb",
			time.Unix(at, 0).In(taipei).Format("2006-01-02"), "", "rivereye", t0, tier, 0})
	}
	return out
}

// ---- 河川名片 ----

var profileCache = &civicCache{ttl: 10 * time.Minute}

// 河川名片裡的 iNaturalist 結果（觀察、錄音），依河分開存六小時。
var inatCache = &civicCache{ttl: 6 * time.Hour}

type inatObsCached struct {
	n    int
	rows [][]any
}

// profileWarm：展示區（首頁「探索」、第一次開地圖與新手教學的那一帶）的名片一直備好：啟動一分鐘後算一次，之後每九分鐘重算，
// 點「導覽筏子溪」不必等外部服務。
func profileWarm() {
	time.Sleep(time.Minute)
	for {
		profileCache.drop("筏子溪|烏溪|0") // 讓下一行一定重算（iNaturalist 有自己的快取，重算很快）
		riverProfile("筏子溪", "烏溪", 0)
		time.Sleep(9 * time.Minute)
	}
}

type riverInfo struct {
	Basin     string  `json:"basin"`
	Parent    string  `json:"parent"`
	Length    float64 `json:"length"`
	Estuary   string  `json:"estuary"`
	Authority string  `json:"authority"`
}

// riverBasic：河川代碼表裡的基本資料（同名多筆時取流域相同的）。
func riverBasic(name, basin string) riverInfo {
	var out riverInfo
	rows, err := appDB.Query(`SELECT COALESCE(b.name,''), COALESCE(v.name,''), COALESCE(rv.main_length,0), COALESCE(rv.estuary,''),
		COALESCE(rv.authority, pr.authority, bv.authority, '')
		FROM wr_watername n
		LEFT JOIN wr_basin b ON b.code=n.basin_code
		LEFT JOIN wr_watername v ON v.code=n.parent_code
		LEFT JOIN wr_river rv ON rv.code=n.code
		LEFT JOIN wr_river pr ON pr.code=n.parent_code
		LEFT JOIN wr_river bv ON bv.code=n.basin_code
		WHERE n.name=? ORDER BY n.level`, name)
	if err != nil {
		return out
	}
	defer rows.Close()
	first := true
	for rows.Next() {
		var x riverInfo
		if rows.Scan(&x.Basin, &x.Parent, &x.Length, &x.Estuary, &x.Authority) != nil {
			continue
		}
		if first || strings.TrimSuffix(x.Basin, "流域") == basin {
			out = x
		}
		if strings.TrimSuffix(x.Basin, "流域") == basin {
			break
		}
		first = false
	}
	out.Basin = strings.TrimSuffix(out.Basin, "流域")
	return out
}

// riverINatSounds：河道一公里內有錄音的 iNaturalist 觀察（範圍框查詢再依距離篩）。
func riverINatSounds(name string, box []float64, onRiver func(lat, lon, maxM float64) bool) []natSound {
	q := url.Values{"swlat": {fmt.Sprintf("%.4f", box[0])}, "swlng": {fmt.Sprintf("%.4f", box[1])}, "nelat": {fmt.Sprintf("%.4f", box[2])},
		"nelng": {fmt.Sprintf("%.4f", box[3])}, "sounds": {"true"}, "per_page": {"100"}, "locale": {"zh-TW"}, "order_by": {"observed_on"},
		"fields": {"(id:!t,uri:!t,observed_on:!t,location:!t,user:(login:!t,name:!t),taxon:(name:!t,preferred_common_name:!t),sounds:(file_url:!t,license_code:!t))"}}
	var d struct {
		Results []struct {
			URI      string `json:"uri"`
			Observed string `json:"observed_on"`
			Location string `json:"location"`
			User     struct{ Login, Name string }
			Taxon    struct {
				Name   string `json:"name"`
				Common string `json:"preferred_common_name"`
			} `json:"taxon"`
			Sounds []struct {
				File string `json:"file_url"`
				Lic  string `json:"license_code"`
			} `json:"sounds"`
		} `json:"results"`
	}
	if govJSON("https://api.inaturalist.org/v2/observations?"+q.Encode(), 8<<20, &d) != nil {
		return nil
	}
	out := []natSound{} // 查到但沒有＝空清單（nil 留給失敗）
	for _, o := range d.Results {
		ll := strings.Split(o.Location, ",")
		if len(ll) != 2 || len(o.Sounds) == 0 {
			continue
		}
		la, ok1 := num(ll[0])
		lo, ok2 := num(ll[1])
		if !ok1 || !ok2 || !onRiver(la, lo, 1000) {
			continue
		}
		s := natSound{Src: "inat", Name: o.Taxon.Common, Sci: o.Taxon.Name, By: o.User.Name, Lic: ccName(o.Sounds[0].Lic), Page: o.URI, Date: o.Observed, lat: la, lon: lo}
		if s.By == "" {
			s.By = o.User.Login
		}
		if s.Name == "" {
			s.Name = s.Sci
		}
		if s.Lic != "" {
			s.Audio = o.Sounds[0].File
		}
		out = append(out, s)
	}
	return out
}

// riverINatObs：河道 500 公尺內的 iNaturalist 研究級觀察（最新兩百筆裡篩），回筆數與至多 12 筆有 CC 相片的。
// 列：[代碼, 中文名, 緯度, 經度, 學名, 觀察日, 觀察者, 相片, 授權, 頁面]（與前端 inatRow 相同）。
func riverINatObs(box []float64, onRiver func(lat, lon, maxM float64) bool) (int, [][]any) {
	q := url.Values{"swlat": {fmt.Sprintf("%.4f", box[0])}, "swlng": {fmt.Sprintf("%.4f", box[1])}, "nelat": {fmt.Sprintf("%.4f", box[2])},
		"nelng": {fmt.Sprintf("%.4f", box[3])}, "quality_grade": {"research"}, "photos": {"true"}, "per_page": {"200"}, "locale": {"zh-TW"},
		"order_by": {"observed_on"}, "fields": {"(id:!t,uri:!t,observed_on:!t,location:!t,user:(login:!t,name:!t),taxon:(name:!t,preferred_common_name:!t),photos:(url:!t,license_code:!t))"}}
	var d struct {
		Results []struct {
			ID       int64  `json:"id"`
			URI      string `json:"uri"`
			Observed string `json:"observed_on"`
			Location string `json:"location"`
			User     struct{ Login, Name string }
			Taxon    struct {
				Name   string `json:"name"`
				Common string `json:"preferred_common_name"`
			} `json:"taxon"`
			Photos []struct {
				URL string `json:"url"`
				Lic string `json:"license_code"`
			} `json:"photos"`
		} `json:"results"`
	}
	if govJSON("https://api.inaturalist.org/v2/observations?"+q.Encode(), 16<<20, &d) != nil {
		return 0, nil
	}
	n, rows := 0, [][]any{}
	for _, o := range d.Results {
		ll := strings.Split(o.Location, ",")
		if len(ll) != 2 || len(o.Photos) == 0 {
			continue
		}
		la, ok1 := num(ll[0])
		lo, ok2 := num(ll[1])
		if !ok1 || !ok2 || !onRiver(la, lo, 500) {
			continue
		}
		n++
		if o.Photos[0].Lic == "" || len(rows) >= 12 {
			continue
		}
		by := o.User.Name
		if by == "" {
			by = o.User.Login
		}
		rows = append(rows, []any{"in:" + strconv.FormatInt(o.ID, 10), o.Taxon.Common, la, lo, o.Taxon.Name, o.Observed, by,
			strings.Replace(o.Photos[0].URL, "/square.", "/medium.", 1), o.Photos[0].Lic, o.URI})
	}
	return n, rows
}

func (h *handler) getRiverProfile(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/river/profile" {
		return false
	}
	out, ok := riverProfile(strings.TrimSpace(r.URL.Query().Get("name")), strings.TrimSpace(r.URL.Query().Get("basin")), demoOf(r))
	if !ok {
		writeErr(w, http.StatusNotFound, "找不到這條河", nil)
		return true
	}
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Vary", "Authorization")
	writeJSON(w, http.StatusOK, out)
	return true
}

// riverProfile：河川名片的資料（快取十分鐘；問問河的 river 工具也用它）。ok＝找得到這條河。demo 見 pubWhere（快取分開）。
func riverProfile(name, basin string, demo int) (map[string]any, bool) {
	basin = strings.TrimSuffix(basin, "流域")
	key := name + "|" + basin + "|" + strconv.Itoa(demo)
	if v, ok := profileCache.get(key); ok {
		return v.(map[string]any), true
	}
	groups := riverGroupsLoad()
	var g *riverGroup
	for i := range groups {
		if groups[i].name == name && (basin == "" || groups[i].basin == basin) {
			if g == nil || (groups[i].maxx-groups[i].minx)+(groups[i].maxy-groups[i].miny) > (g.maxx-g.minx)+(g.maxy-g.miny) {
				g = &groups[i]
			}
		}
	}
	if g == nil {
		return nil, false
	}
	box := g.box()
	lat, lon := (box[0]+box[2])/2, (box[1]+box[3])/2
	pad := [4]float64{box[0] - 0.03, box[1] - 0.03, box[2] + 0.03, box[3] + 0.03}
	// onRiver：離這條河 maxM 公尺內（最近的河就是它）
	onRiver := func(la, lo, maxM float64) bool {
		if la < pad[0] || la > pad[2] || lo < pad[1] || lo > pad[3] {
			return false
		}
		x, y := gisTo3826(la, lo)
		n, d := nearestRiver(x, y)
		return n == name && d >= 0 && d <= maxM
	}
	near := func(rows [][]any, maxM float64) [][]any {
		var out [][]any
		for _, r := range rows {
			la, _ := r[2].(float64)
			lo, _ := r[3].(float64)
			if onRiver(la, lo, maxM) {
				out = append(out, r)
			}
		}
		return out
	}
	info := riverBasic(name, g.basin)
	if info.Basin == "" {
		info.Basin = g.basin
	}

	// 現在：水位站、監視影像、雨量、積水
	now := map[string]any{}
	if st, err := hydroStations(); err == nil {
		list := [][]any{}
		for _, s := range st {
			la, _ := s[3].(float64)
			lo, _ := s[4].(float64)
			if str(s[2]) == name || onRiver(la, lo, 300) {
				list = append(list, s)
			}
		}
		sort.SliceStable(list, func(i, j int) bool { return stateOrder[str(list[i][7])] < stateOrder[str(list[j][7])] })
		now["stations"] = list
	}
	cams, _, _ := govCams()
	camsOn := near(cams, 300)
	now["cams"] = len(camsOn)
	if len(camsOn) > 8 {
		camsOn = camsOn[:8]
	}
	now["camList"] = camsOn
	if keyOn("cwa") {
		rain, _, _ := feedRain.rows()
		var best []any
		bestV := -1.0
		for _, rr := range near(rain, 3000) {
			if v, ok := rr[7].(float64); ok && v > bestV {
				best, bestV = rr, v
			}
		}
		if best != nil {
			now["rain"] = []any{best[0], best[1], best[2], best[3], best[5], best[7]}
		}
	}
	flood, _, _ := feedFlood.rows()
	wet := 0
	for _, f := range near(flood, 1000) {
		if v, _ := f[4].(float64); v > 0 {
			wet++
		}
	}
	now["wet"] = wet

	// 水質：測站（嚴重的在前）、排進這條河的放流口、附近的污染場址
	quality := map[string]any{}
	if keyOn("moenv") {
		rpi, _, _ := feedRPI.rows()
		list := [][]any{}
		for _, q := range rpi {
			if str(q[6]) == name {
				list = append(list, []any{q[0], q[1], q[2], q[3], q[4], q[5]})
			}
		}
		sort.SliceStable(list, func(i, j int) bool { a, _ := num(list[i][4]); b, _ := num(list[j][4]); return a > b })
		quality["rpi"] = list
		outs, _, _ := feedOutlets.rows()
		n, bad := 0, 0
		for _, o := range outs {
			if strings.Contains(str(o[4]), name) {
				n++
				if k, _ := o[6].(int); k > 0 {
					bad++
				}
			}
		}
		quality["outlets"], quality["penalized"] = n, bad
		soil, _, _ := feedSoil.rows()
		quality["soil"] = len(near(soil, 1000))
	}

	// 生態：賞鳥熱點、近 30 天鳥種、聽見（iNaturalist 的兩個查詢與 eBird 同時進行）
	eco := map[string]any{}
	var nObs int
	var obs [][]any
	var inatSounds []natSound
	// iNaturalist 很慢（境外伺服器到它要一到數秒，忙的時候更久）又變動得慢：六小時內同一條河重用（失敗不留）。
	// 最多等三秒：沒等到就先回其他資料、這份名片不快取，背景查完照樣進快取，下一次重算就有。
	obsCh, sndCh := make(chan inatObsCached, 1), make(chan []natSound, 1)
	go func() {
		k := "obs|" + name + "|" + basin
		if v, ok := inatCache.get(k); ok {
			obsCh <- v.(inatObsCached)
			return
		}
		n, rows := riverINatObs(box, onRiver)
		if rows != nil {
			inatCache.put(k, inatObsCached{n, rows})
		}
		obsCh <- inatObsCached{n, rows}
	}()
	go func() {
		k := "snd|" + name + "|" + basin
		if v, ok := inatCache.get(k); ok {
			sndCh <- v.([]natSound)
			return
		}
		list := riverINatSounds(name, box, onRiver)
		if list != nil {
			inatCache.put(k, list)
		}
		sndCh <- list
	}()
	if keyOn("ebird") {
		hs, _, _ := feedEbirdSpots.rows()
		list := [][]any{}
		for _, hh := range hs {
			if str(hh[6]) == name {
				list = append(list, hh)
			}
		}
		sort.SliceStable(list, func(i, j int) bool { a, _ := num(list[i][4]); b, _ := num(list[j][4]); return a > b })
		eco["hotspots"] = len(list)
		if len(list) > 5 {
			list = list[:5]
		}
		eco["topHotspots"] = list
		// 河的範圍對角線的一半當半徑（3–25 公里）
		radius := math.Max(3, math.Min(25, haversineM(box[0], box[1], box[2], box[3])/2000))
		path := fmt.Sprintf("data/obs/geo/recent?lat=%.3f&lng=%.3f&dist=%.0f&back=30&sppLocale=zh", lat, lon, radius)
		if v, ok := birdCache.get("recent:" + path); ok {
			eco["birds"] = v
		} else if b, err := ebirdRecent(path); err == nil {
			birdCache.put("recent:"+path, b)
			eco["birds"] = b
		}
	}
	var sounds []natSound
	if v, _ := feedXC.peek(); v != nil {
		taxa, _ := feedEbirdTaxa.value().(map[string]string)
		for _, s := range v.([]natSound) {
			if s.river == name {
				if zh := taxa[s.Sci]; zh != "" {
					s.Name = zh
				}
				sounds = append(sounds, s)
			}
		}
	}
	partial := false
	for wait, got := time.After(3*time.Second), 0; got < 2; got++ {
		select {
		case c := <-obsCh:
			nObs, obs = c.n, c.rows
		case inatSounds = <-sndCh:
		case <-wait:
			partial, got = true, 2
		}
	}
	eco["inat"] = map[string]any{"n": nObs, "items": obs}
	sounds = append(inatSounds, sounds...)
	sort.SliceStable(sounds, func(i, j int) bool { return sounds[i].Audio != "" && sounds[j].Audio == "" })
	if len(sounds) > 8 {
		sounds = sounds[:8]
	}
	if sounds == nil {
		sounds = []natSound{}
	}
	eco["sounds"] = sounds

	// 人與河：本站回報、民間紀錄、景點、自行車道
	people := map[string]any{}
	var nRep int
	_ = appDB.QueryRow(`SELECT COUNT(*) FROM reports WHERE `+pubWhere("", demo)+` AND river=?`, name).Scan(&nRep)
	reps := []map[string]any{}
	if rows, err := appDB.Query(`SELECT id,category,created_at,COALESCE(photo_lat,0),COALESCE(photo_lon,0) FROM reports
		WHERE `+pubWhere("", demo)+` AND river=? ORDER BY id DESC LIMIT 12`, name); err == nil {
		for rows.Next() {
			var id, at int64
			var cat string
			var la, lo float64
			if rows.Scan(&id, &cat, &at, &la, &lo) == nil {
				reps = append(reps, map[string]any{"id": id, "category": cat, "at": stampOf(time.Unix(at, 0)), "lat": la, "lon": lo})
			}
		}
		rows.Close()
	}
	people["reports"] = map[string]any{"n": nRep, "items": reps}
	civic, _, _ := feedIRiver.rows()
	cv := near(civic, 1000)
	sort.SliceStable(cv, func(i, j int) bool { return str(cv[i][5]) > str(cv[j][5]) })
	people["civic"] = len(cv)
	if len(cv) > 10 {
		cv = cv[:10]
	}
	people["civicList"] = cv
	spots, _, _ := feedSpots.rows()
	sp := [][]any{}
	for _, s := range spots {
		if str(s[7]) == name {
			sp = append(sp, s)
		}
	}
	people["spots"] = len(sp)
	if len(sp) > 6 {
		sp = sp[:6]
	}
	people["spotList"] = sp
	if keyOn("tdx") {
		if v, _ := feedBike.peek(); v != nil {
			n, m := 0, 0.0
			for _, rt := range v.([]bikeRoute) {
				if rt.River == name {
					n++
					m += rt.Len
				}
			}
			people["bike"] = map[string]any{"n": n, "km": math.Round(m/100) / 10}
		}
	}

	out := map[string]any{"name": name, "basin": info.Basin, "box": box, "center": []float64{round5(lat), round5(lon)}, "info": info,
		"now": now, "quality": quality, "eco": eco, "people": people, "at": stampOf(time.Now())}
	if !partial {
		profileCache.put(key, out)
	}
	return out, true
}
