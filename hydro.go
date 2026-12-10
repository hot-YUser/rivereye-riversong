package main

// hydro.go：動態水情（Phase 2）。後端 proxy＋短 TTL 快取，前端絕不直打 WRA。
// 參照：水位站（857，現存 382）／雨量站（243，現存 212）／流量站（188）／
//   警戒值（200，中文鍵）／影像（131，已有 4326）→ seedWaterHydro 入 wr_*。啟動時用內嵌快照，
//   之後每天從水利署開放資料重抓、整批替換（feedHydroRef），內嵌快照只是開機與上游失敗時的底。
// 動態：即時水位（373 筆，10 分鐘一筆）→ gov.go 的 feed（TTL 5 分鐘，失敗用舊值＋標 staleness）＋近 24 小時紀錄。
// 紅線（指南 §23、§57）：測站水位≠使用者位置水深；一律標原始值未品管；
//   不輸出水深／流速／流量／可下水判斷。

import (
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

//go:embed seed/wl_stations.json
var seedWlStations []byte

//go:embed seed/rain_stations.json
var seedRainStations []byte

//go:embed seed/flow_stations.json
var seedFlowStations []byte

//go:embed seed/alert_levels.json
var seedAlertLevels []byte

//go:embed seed/cameras.json
var seedCameras []byte

const wraLiveURL = "https://opendata.wra.gov.tw/api/v2/73c4c3de-4045-4765-abeb-89f9f9cd5ff0"
const hydroTTL = 5 * time.Minute

// wrXY：站況 locationbytwd97_xy 是 "x y" 字串（TWD97），拆成兩數。
func wrXY(s string) (float64, float64, bool) {
	f := strings.Fields(s)
	if len(f) != 2 {
		return 0, 0, false
	}
	x, err1 := strconv.ParseFloat(f[0], 64)
	y, err2 := strconv.ParseFloat(f[1], 64)
	if err1 != nil || err2 != nil {
		return 0, 0, false
	}
	return x, y, true
}

// wrWQ：水質監測站常量表（GIC rivqusta_wratb，23 站，TWD97）。seed 無此 JSON，直接凍結。
var wrWQ = [][4]any{
	{"思源橋", "北勢溪", 327648.759, 2761763.191},
	{"坪林堰", "北勢溪", 321991.909, 2758879.961},
	{"碧湖", "四堵溪", 325077.0, 2754144.0},
	{"大林橋", "逮魚堀溪", 321210.033, 2758450.309},
	{"水源橋", "北勢溪", 320747.705, 2758899.644},
	{"金瓜寮溪", "金瓜寮溪", 319866.128, 2758154.46},
	{"黃櫸皮寮", "北勢溪", 319706.0, 2758508.0},
	{"灣潭(坪林鄉)", "北勢溪", 318179.194, 2758243.698},
	{"後寮溪(雙溪鄉)", "後寮溪", 333519.22, 2763024.969},
	{"灣潭(雙溪鄉)", "灣潭溪", 331969.0, 2758128.0},
	{"福山", "南勢溪", 300905.0, 2741596.0},
	{"攬勝橋", "南勢溪", 305713.999, 2750575.999},
	{"桶後溪上游", "桶後溪", 307386.0, 2749818.0},
	{"桶後溪", "桶後溪", 305895.0, 2750822.0},
	{"烏來堰", "南勢溪", 305263.0, 2751684.0},
	{"日月光下游", "南勢溪", 305259.0, 2754012.0},
	{"平廣", "平廣溪", 304088.989, 2756163.57},
	{"屈尺堰", "新店溪", 305301.501, 2756484.877},
	{"直潭壩", "新店溪", 303722.666, 2757745.639},
	{"青潭堰", "新店溪", 305013.907, 2759607.425},
	{"碧潭", "新店溪", 304110.0, 2761042.0},
	{"虎寮潭", "北勢溪", 324792.212, 2760418.306},
	{"金瓜寮溪(新)", "北勢溪", 319605.178, 2757997.505},
}

// hydroRef：水情參照資料的五份原始清單（欄位與水利署開放資料相同）與資料日期。
type hydroRef struct {
	wl, rain, flow, alert, cams []map[string]any
	date                        string
}

// 水利署開放資料的 UUID（data.gov.tw 22227、32729、22223、36692、36687）。
var hydroRefUUID = [5]string{"c4acc691-7416-40ca-9464-292c0c00da92", "15c166e9-800f-4a81-ba60-0ba61b6c9975",
	"9332bd66-0213-4380-a5d5-a43e7be49255", "39ad439a-f7aa-4fd4-b1a7-e4622852cc69", "f71b74eb-cbe5-42c6-8be5-7500450e7db0"}

func (r *hydroRef) lists() [5]*[]map[string]any {
	return [5]*[]map[string]any{&r.wl, &r.rain, &r.flow, &r.alert, &r.cams}
}

// embeddedHydroRef：內嵌快照（git 裡的 seed/*.json）。
var embeddedHydroRef = sync.OnceValues(func() (hydroRef, error) {
	ref := hydroRef{date: wrSourceDate}
	for i, b := range [5][]byte{seedWlStations, seedRainStations, seedFlowStations, seedAlertLevels, seedCameras} {
		if err := json.Unmarshal(b, ref.lists()[i]); err != nil {
			return ref, err
		}
	}
	return ref, nil
})

// feedHydroRef：每天從水利署重抓參照資料，在一個交易內整批替換 wr_station／wr_alert／wr_camera。
// 任一份抓不到、或筆數少於內嵌快照的八成（上游出錯時常回空或半份）就不動，沿用現有的表。
var feedHydroRef = &feed{name: "HydroRef", ttl: 24 * time.Hour, load: func() (any, error) {
	base, err := embeddedHydroRef()
	if err != nil {
		return nil, err
	}
	ref := hydroRef{date: time.Now().In(taipei).Format("2006-01-02")}
	for i, uuid := range hydroRefUUID {
		rows, err := wraAll(uuid)
		if err != nil {
			return nil, err
		}
		if len(rows)*5 < len(*base.lists()[i])*4 {
			return nil, fmt.Errorf("水情參照資料筆數異常（%s：%d 筆）", uuid, len(rows))
		}
		*ref.lists()[i] = rows
	}
	tx, err := appDB.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	for _, table := range []string{"wr_station", "wr_alert", "wr_camera"} {
		if _, err = tx.Exec("DELETE FROM " + table); err != nil {
			return nil, err
		}
	}
	if err = seedWaterHydro(&seedWriter{tx: tx, statements: map[string]*sql.Stmt{}}, ref); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return ref.date, nil
}}

// seedWaterHydro：站牌＋警戒＋影像寫入 wr_*（INSERT OR IGNORE 逐筆；呼叫端先清空這幾張表）。
func seedWaterHydro(db *seedWriter, ref hydroRef) error {
	for _, q := range wrWQ {
		if _, err := db.Exec(`INSERT OR IGNORE INTO wr_station(sid,name,river,st_x,st_y,stype,source_date)
			VALUES(?,?,?,?,?,?,?)`, "WQ_"+q[0].(string), q[0].(string), q[1].(string),
			q[2].(float64), q[3].(float64), "wq", wrSourceDate); err != nil {
			return err
		}
	}
	for _, s := range ref.wl {
		if wrStr(s, "observationstatus") != "現存" {
			continue
		}
		id := wrStr(s, "observatoryidentifier")
		if id == "" {
			continue
		}
		x, y, ok := wrXY(wrStr(s, "locationbytwd97_xy"))
		if !ok {
			continue
		}
		if _, err := db.Exec(`INSERT OR IGNORE INTO wr_station(sid,name,river,st_x,st_y,stype,source_date)
				VALUES(?,?,?,?,?,?,?)`, id, wrStr(s, "observatoryname"), wrStr(s, "rivername"),
			x, y, "wl", ref.date); err != nil {
			return err
		}
	}

	for _, s := range ref.rain {
		if wrStr(s, "disusestatus") != "現存" {
			continue
		}
		id := wrStr(s, "observatoryidentifier")
		if id == "" {
			continue
		}
		if _, err := db.Exec(`INSERT OR IGNORE INTO wr_station(sid,name,river,st_x,st_y,stype,source_date)
				VALUES(?,?,?,?,?,?,?)`, id, wrStr(s, "observatoryname"), "",
			wrNum(s, "x_3826"), wrNum(s, "y_3826"), "rain", ref.date); err != nil {
			return err
		}
	}

	for _, s := range ref.flow {
		if wrStr(s, "observationstatus") != "現存" {
			continue
		}
		id := wrStr(s, "observatoryidentifier")
		if id == "" {
			continue
		}
		x, y, ok := wrXY(wrStr(s, "locationbytwd97_xy"))
		if !ok {
			continue
		}
		if _, err := db.Exec(`INSERT OR IGNORE INTO wr_station(sid,name,river,st_x,st_y,stype,source_date)
				VALUES(?,?,?,?,?,?,?)`, id, wrStr(s, "observatoryname"), wrStr(s, "rivername"),
			x, y, "flow", ref.date); err != nil {
			return err
		}
	}

	for _, a := range ref.alert {
		nm := wrStr(a, "水位站名")
		if nm == "" {
			continue
		}
		if _, err := db.Exec(`INSERT OR IGNORE INTO wr_alert(station_name,river,basin,l1,l2,l3,source_date)
				VALUES(?,?,?,?,?,?,?)`, nm, wrStr(a, "河川名稱"), wrStr(a, "流域名稱"),
			wrNum(a, "一級警戒水位"), wrNum(a, "二級警戒水位"), wrNum(a, "三級警戒水位"), ref.date); err != nil {
			return err
		}
	}

	for _, c := range ref.cams {
		if wrStr(c, "status") != "1" {
			continue
		}
		id := wrStr(c, "cameraid")
		if id == "" {
			continue
		}
		if _, err := db.Exec(`INSERT OR IGNORE INTO wr_camera(cid,name,lat,lon,river,image_url,source_date)
				VALUES(?,?,?,?,?,?,?)`, id, wrStr(c, "cameraname"),
			wrNum(c, "latitude_4326"), wrNum(c, "longitude_4326"), wrStr(c, "tributary"),
			wrStr(c, "imageurl"), ref.date); err != nil {
			return err
		}
	}

	return nil
}

/// ---- 即時水位（gov.go 的 feed：TTL 5 分鐘，失敗沿用舊值、退避一分鐘）＋近 24 小時紀錄 ----

type liveLevel struct {
	Level   float64
	At      string
	Checked string
}

// 每次成功都換一份新表：來源不再提供的測站不能沿用舊值卻標成最新。
var liveFeed = &feed{name: "LiveLevel", ttl: hydroTTL, load: func() (any, error) {
	b, err := govGet(wraLiveURL, 4<<20)
	if err != nil {
		return nil, err
	}
	var rows []map[string]any
	if err := json.Unmarshal(b, &rows); err != nil {
		return nil, err
	}
	fresh := make(map[string]liveLevel, len(rows))
	for _, r := range rows {
		sid, _ := r["stationid"].(string)
		level, ok := liveNumber(r["waterlevel"])
		if sid == "" || !ok {
			continue // 沒有有效讀數的測站不記錄，前端顯示「暫無即時資料」，不捏造 0 m
		}
		at, _ := r["datetime"].(string)
		chk, _ := r["checkresult"].(string)
		fresh[sid] = liveLevel{Level: level, At: at, Checked: chk}
	}
	if len(fresh) == 0 {
		return nil, errors.New("水位來源暫時沒有資料")
	}
	liveRecord(fresh)
	return fresh, nil
}}

// liveNumber：即時數值只接受可解析的有限數字；空值、null、無法解析都視為沒有讀數。
func liveNumber(v any) (float64, bool) {
	var f float64
	switch x := v.(type) {
	case float64:
		f = x
	case string:
		var err error
		if f, err = strconv.ParseFloat(strings.TrimSpace(x), 64); err != nil {
			return 0, false
		}
	default:
		return 0, false
	}
	return f, !math.IsNaN(f) && !math.IsInf(f, 0)
}

// liveLevels：目前的即時水位、抓到的時間，以及來源出錯時給使用者看的說明（沿用舊值時）。
func liveLevels() (map[string]liveLevel, time.Time, string) {
	v, at, err := liveFeed.get()
	m, _ := v.(map[string]liveLevel)
	msg := ""
	if err != nil {
		msg = "水位來源暫時無法提供資料（沿用快取）"
	}
	return m, at, msg
}

// 近 24 小時的水位：每次抓到新的觀測時間就記一筆，只放記憶體（重啟後重新累積），給水位站卡片畫曲線。
type livePoint struct {
	At    string
	Level float64
}

var liveHistMu sync.Mutex
var liveHist = map[string][]livePoint{}

func liveRecord(fresh map[string]liveLevel) {
	cut := time.Now().In(taipei).Add(-24 * time.Hour).Format("2006-01-02T15:04:05")
	liveHistMu.Lock()
	defer liveHistMu.Unlock()
	for sid, lv := range fresh {
		h := liveHist[sid]
		if n := len(h); n == 0 || h[n-1].At < lv.At {
			h = append(h, livePoint{lv.At, lv.Level})
		}
		i := 0
		for i < len(h) && h[i].At < cut {
			i++
		}
		liveHist[sid] = h[i:]
	}
}

// getHydroHistory：GET /api/hydro/history?sid= 水位站近 24 小時的水位 [[觀測時間, 水位], …]。
func (h *handler) getHydroHistory(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/hydro/history" {
		return false
	}
	sid := shortID(r.URL.Query().Get("sid"))
	liveLevels() // 觸發更新
	liveHistMu.Lock()
	pts := make([][]any, 0, len(liveHist[sid]))
	for _, pt := range liveHist[sid] {
		pts = append(pts, []any{pt.At, pt.Level})
	}
	liveHistMu.Unlock()
	w.Header().Set("Cache-Control", "no-cache")
	writeJSON(w, http.StatusOK, map[string]any{"sid": sid, "points": pts})
	return true
}

// hydroNear：TWD97 平面最近站（全掃；站牌 <1000 筆，ms 級）。
func hydroNear(db *sql.DB, stype string, x, y float64) (sid, name, river string, dist float64) {
	rows, err := db.Query("SELECT sid,name,river,st_x,st_y FROM wr_station WHERE stype=?", stype)
	if err != nil {
		return "", "", "", -1
	}
	defer rows.Close()
	best := -1.0
	for rows.Next() {
		var id, nm, rv string
		var sx, sy float64
		if err := rows.Scan(&id, &nm, &rv, &sx, &sy); err != nil {
			continue
		}
		d := math.Hypot(x-sx, y-sy)
		if best < 0 || d < best {
			best = d
			sid, name, river = id, nm, rv
		}
	}
	return sid, name, river, best
}

// shortID：站況長碼尾段（3132020RV1010H006 → 1010H006）對即時短碼。
func shortID(long string) string {
	if i := strings.LastIndex(long, "RV"); i >= 0 {
		return long[i+2:]
	}
	return long
}

// getHydro：GET /api/hydro?lat=&lon= 附近水情（水位站＋即時＋警戒比較＋雨量＋影像）。
func (h *handler) getHydro(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/hydro" {
		return false
	}
	lat, err1 := strconv.ParseFloat(r.URL.Query().Get("lat"), 64)
	lon, err2 := strconv.ParseFloat(r.URL.Query().Get("lon"), 64)
	// NaN 比較永遠 false，必須顯式擋，否則 haversine 產 NaN 污染 JSON（encode error 500）
	if err1 != nil || err2 != nil || math.IsNaN(lat) || math.IsNaN(lon) ||
		math.IsInf(lat, 0) || math.IsInf(lon, 0) || lat < -90 || lat > 90 || lon < -180 || lon > 180 {
		writeErr(w, 400, "經緯度不合法", nil)
		return true
	}
	db := appDB
	x, y := gisTo3826(lat, lon)
	levels, fetched, errMsg := liveLevels()

	// 最近水位站＋即時＋警戒
	wlID, wlName, wlRiver, wlDist := hydroNear(db, "wl", x, y)
	// 無站牌時 station_distance_m 寫 -1（非 NaN，避免污染 JSON；前端 Math.round(-1) 照樣顯示）
	wlDistR := -1.0
	if wlDist >= 0 {
		wlDistR = math.Round(wlDist*10) / 10
	}
	wl := map[string]any{"station": wlName, "station_distance_m": wlDistR}
	if wlID != "" {
		if lv, ok := levels[shortID(wlID)]; ok {
			wl["water_level_m"] = lv.Level
			wl["observed_at"] = lv.At
			wl["raw"] = true // 原始值未品管（指南 §23）
			wl["stale"] = time.Since(fetched) >= hydroTTL
			// 快取時間來源標註（無捏造 fallback：失敗就沿用舊值＋標 staleness）
			wl["fetched_at"] = fetched.Format(time.RFC3339)
			if errMsg != "" {
				wl["notice"] = errMsg
			}
			l := alertLevels(db, wlName, wlRiver)
			if l[2] != 0 {
				wl["alert_level_3_m"] = l[2]
				wl["margin_to_level_3_m"] = math.Round((l[2]-lv.Level)*100) / 100
			} else if l[1] != 0 {
				wl["alert_level_2_m"] = l[1]
				wl["margin_to_level_2_m"] = math.Round((l[1]-lv.Level)*100) / 100
			}
			if l[0] != 0 {
				wl["alert_level_1_m"] = l[0]
			}
		} else {
			wl["notice"] = "本站暫無即時資料"
		}
	}

	// 最近雨量站（只給站牌，不給即時雨量——部分由氣象署發布，指南 §26）
	rainID, rainName, _, rainDist := hydroNear(db, "rain", x, y)
	rainDistR := -1.0
	if rainDist >= 0 {
		rainDistR = math.Round(rainDist*10) / 10
	}
	rain := map[string]any{"station": rainName, "station_id": rainID,
		"station_distance_m": rainDistR}

	// 最近影像（4326 直算 haversine km→m）
	var camName, camURL, camRiver, camDate string
	var camDist = -1.0
	rows, err := db.Query("SELECT name,lat,lon,river,image_url,source_date FROM wr_camera")
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var nm, url, rv, sd string
			var la, lo float64
			if err := rows.Scan(&nm, &la, &lo, &rv, &url, &sd); err != nil {
				continue
			}
			// 影像經緯度異常（0/NaN/Inf）跳過，不污染最近站選擇
			if math.IsNaN(la) || math.IsNaN(lo) || math.IsInf(la, 0) || math.IsInf(lo, 0) {
				continue
			}
			if la < -90 || la > 90 || lo < -180 || lo > 180 || (la == 0 && lo == 0) {
				continue
			}
			d := haversineM(lat, lon, la, lo)
			if camDist < 0 || d < camDist {
				camDist = d
				camName, camURL, camRiver, camDate = nm, url, rv, sd
			}
		}
	}
	camDistR := -1.0
	if camDist >= 0 {
		camDistR = math.Round(camDist*10) / 10
	}
	cam := map[string]any{"name": camName, "river": camRiver,
		"distance_m": camDistR, "image_url": camURL, "source": "WRA", "source_date": camDate,
		"value_type": "station", "note": "影像為站牌位置，非紀錄位置實景"}

	writeJSON(w, 200, map[string]any{
		"query":         map[string]any{"lat": lat, "lon": lon, "crs": "EPSG:4326"},
		"water_level":   wl,
		"rain_station":  rain,
		"camera":        cam,
		"_note":         "測站水位≠紀錄位置水深；水位為原始值未品管，僅供參考",
		"station_river": wlRiver,
	})
	return true
}

// haversineM 經緯度大圓距離（m）。photo-exif.js 同公式後端版。
func haversineM(lat1, lon1, lat2, lon2 float64) float64 {
	const R = 6371000.0
	const rad = math.Pi / 180
	s1 := math.Sin((lat2 - lat1) / 2 * rad)
	s2 := math.Sin((lon2 - lon1) / 2 * rad)
	h := s1*s1 + math.Cos(lat1*rad)*math.Cos(lat2*rad)*s2*s2
	if h > 1 {
		h = 1
	}
	return 2 * R * math.Asin(math.Sqrt(h))
}

// alertLevels：測站的一、二、三級警戒水位（0＝沒有）。警戒表以站名為鍵，但各地有同名的橋（例如新店溪與
// 曾文溪都有中正橋），測站的河川要對得上警戒表的河川或流域才算同一站，對不上就當作沒有警戒值。
func alertLevels(db *sql.DB, name, river string) (l [3]float64) {
	var ar, ab string
	if db.QueryRow("SELECT river,basin,l1,l2,l3 FROM wr_alert WHERE station_name=?", name).Scan(&ar, &ab, &l[0], &l[1], &l[2]) != nil ||
		(river != ar && river != ab) {
		return [3]float64{}
	}
	return l
}

// getHydroMap：GET /api/hydro/map 地圖的水位站圖層。
// stations：[代碼, 名稱, 河川, 緯度, 經度, 水位|null, 觀測時間, 狀態, 一級, 二級, 三級警戒|null]，
// 狀態 1／2／3＝達到該級警戒（一級最嚴重）、ok＝未達警戒、none＝暫無即時資料；水位是原始值未品管。
// 監視影像改由 /api/gov/cams 提供（含水利物聯網與土石流觀測站）。
func (h *handler) getHydroMap(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/hydro/map" {
		return false
	}
	stations, err := hydroStations()
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	w.Header().Set("Cache-Control", "no-cache")
	writeJSON(w, 200, map[string]any{"stations": stations})
	return true
}

// hydroStations：水位站與即時水位、警戒狀態（格式見 getHydroMap）。地圖圖層、這一帶摘要與河川名片共用。
func hydroStations() ([][]any, error) {
	db := appDB
	levels, _, _ := liveLevels()
	rows, err := db.Query("SELECT sid,name,river,st_x,st_y FROM wr_station WHERE stype='wl'")
	if err != nil {
		return nil, err
	}
	type station struct {
		sid, name, river string
		x, y             float64
	}
	var list []station
	for rows.Next() {
		var s station
		if rows.Scan(&s.sid, &s.name, &s.river, &s.x, &s.y) == nil && s.x != 0 && s.y != 0 {
			list = append(list, s)
		}
	}
	rows.Close()
	stations := [][]any{}
	for _, s := range list {
		sid, name, river := s.sid, s.name, s.river
		lat, lon := gisTo4326(s.x, s.y)
		l := alertLevels(db, name, river)
		lv, live := levels[shortID(sid)]
		var level any
		at, state := "", "none"
		if live {
			level, at, state = lv.Level, lv.At, "ok"
		}
		limits := make([]any, 3)
		for i, v := range l {
			if v != 0 {
				limits[i] = v
			}
		}
		if f, ok := level.(float64); ok {
			for i, v := range l { // 一級最高：由嚴重往下比
				if v != 0 && f >= v {
					state = strconv.Itoa(i + 1)
					break
				}
			}
		}
		stations = append(stations, []any{sid, name, river, round5(lat), round5(lon), level, at, state, limits[0], limits[1], limits[2]})
	}
	return stations, nil
}
