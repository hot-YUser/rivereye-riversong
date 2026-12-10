package main

// moenv.go：環境部環境資料開放平臺（金鑰 MOENV_KEY；沒有金鑰時這些圖層與列不出現）。
//   /api/gov/rpi      河川水質測站：最新的河川污染分類指標（RPI）、近一年的趨勢、主要測項（每月採樣）
//   /api/gov/outlet   水污染源放流口（許可與申報，近一年申報過的）＋近三年的水污染裁處次數；量大，前端依畫面範圍要（bbox）
//   /api/gov/dust     河川揚塵監測站（每小時 PM10）
//   /api/gov/soil     列管中的土壤及地下水污染場址
//   /api/moenv/penalty?ems=  某事業近三年的水污染裁處
//   /api/moenv/patrol?basin= 某流域的水環境巡守隊
//   /api/moenv/routes        河川巡守路線（KML 轉成線）
// 資料全在記憶體（一天抓一次，揚塵一小時）；查詢條件用平台的 filters（欄位,運算,值，| 是而且）。

import (
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

const moenvAPI = "https://data.moenv.gov.tw/api/v2/"

// moenvAll：分頁讀完（每頁一千筆，最多 maxPages 頁）。
func moenvAll(ds, filters, sortBy string, maxPages int) ([]map[string]any, error) {
	k := moenvKey()
	if k == "" {
		return nil, errNoKey
	}
	var all []map[string]any
	for page := 0; page < maxPages; page++ {
		q := url.Values{"api_key": {k}, "format": {"JSON"}, "limit": {"1000"}, "offset": {strconv.Itoa(page * 1000)}}
		if filters != "" {
			q.Set("filters", filters)
		}
		if sortBy != "" {
			q.Set("sort", sortBy)
		}
		var rows []map[string]any
		if err := govJSON(moenvAPI+ds+"?"+q.Encode(), 16<<20, &rows); err != nil {
			return nil, err
		}
		all = append(all, rows...)
		if len(rows) < 1000 {
			break
		}
	}
	return all, nil
}

func ago(d time.Duration) string { return time.Now().In(taipei).Add(-d).Format("2006-01-02") }

// ---- 河川水質（wqx_p_01）：[測站代碼, 測站名稱, 緯度, 經度, RPI|null, 採樣日期, 河川, 流域, 縣市鄉鎮, [[日期, RPI]…], {DO, BOD5, SS, NH3_N}] ----

var rpiItems = []string{"DO", "BOD5", "SS", "NH3_N"}

var feedRPI = &feed{name: "MoenvRPI", ttl: 12 * time.Hour, load: func() (any, error) {
	rows, err := moenvAll("wqx_p_01", "itemengabbreviation,EQ,RPI|sampledate,GR,"+ago(400*24*time.Hour), "", 10)
	if err != nil {
		return nil, err
	}
	type site struct {
		row  []any
		days map[string]float64 // 同一天有好幾筆採樣時留最後匯入的一筆
		last string
		val  any
	}
	sites := map[string]*site{}
	for _, r := range rows {
		id := str(r["siteid"])
		lat, ok1 := num(r["twd97lat"])
		lon, ok2 := num(r["twd97lon"])
		day := str(r["sampledate"])
		if len(day) >= 10 {
			day = day[:10]
		}
		if id == "" || !ok1 || !ok2 || !inTaiwan(lat, lon) {
			continue
		}
		s := sites[id]
		if s == nil {
			s = &site{row: []any{id, str(r["sitename"]), round5(lat), round5(lon), nil, "", str(r["river"]), str(r["basin"]), str(r["county"]) + str(r["township"]), nil, map[string]any{}}, days: map[string]float64{}}
			sites[id] = s
		}
		v, ok := num(r["itemvalue"])
		if !ok {
			continue
		}
		s.days[day] = v
		if day >= s.last {
			s.last, s.val = day, v
		}
	}
	// 最新一次採樣的主要測項（近三個月）
	for _, item := range rpiItems {
		list, err := moenvAll("wqx_p_01", "itemengabbreviation,EQ,"+item+"|sampledate,GR,"+ago(100*24*time.Hour), "", 3)
		if err != nil {
			return nil, err
		}
		latest := map[string]string{}
		for _, r := range list {
			s := sites[str(r["siteid"])]
			day := str(r["sampledate"])
			v, ok := num(r["itemvalue"])
			if s == nil || !ok || day < latest[str(r["siteid"])] {
				continue
			}
			latest[str(r["siteid"])] = day
			s.row[10].(map[string]any)[item] = v
		}
	}
	out := make([][]any, 0, len(sites))
	for _, s := range sites {
		hist := make([][]any, 0, len(s.days))
		for day, v := range s.days {
			hist = append(hist, []any{day, v})
		}
		sort.Slice(hist, func(i, j int) bool { return hist[i][0].(string) < hist[j][0].(string) })
		s.row[4], s.row[5], s.row[9] = s.val, s.last, hist
		out = append(out, s.row)
	}
	if len(out) == 0 {
		return nil, errors.New("沒有河川水質資料")
	}
	return out, nil
}}

// ---- 放流口（ems_s_03，以懸浮固體的申報列代表每個放流口，近一年的申報）＋水污染裁處（ems_p_46，近三年） ----
// rows：[事業編號/放流口, 事業名稱, 緯度, 經度, 承受水體, 事業編號, 近三年裁處次數, 最近一次裁處日期, 許可種類, 申報懸浮固體 mg/L|null, 申報期間迄]

type penalty struct {
	Date  string `json:"date"`
	Money any    `json:"money"`
	Law   string `json:"law"`
	Fact  string `json:"fact"`
	By    string `json:"by"`
}

var feedPenalty = &feed{name: "MoenvPenalty", ttl: 24 * time.Hour, load: func() (any, error) {
	rows, err := moenvAll("ems_p_46", "transgress_type,EQ,水污染|penalty_date,GR,"+ago(3*365*24*time.Hour), "", 30)
	if err != nil {
		return nil, err
	}
	by := map[string][]penalty{}
	for _, r := range rows {
		ems := str(r["ems_no"])
		if ems == "" {
			continue
		}
		var money any
		if m, ok := num(r["penalty_money"]); ok {
			money = m
		}
		by[ems] = append(by[ems], penalty{str(r["penalty_date"]), money, str(r["transgress_law"]), str(r["openinfor"]), str(r["county_name"])})
	}
	for _, list := range by {
		sort.Slice(list, func(i, j int) bool { return list[i].Date > list[j].Date })
	}
	return by, nil
}}

var feedOutlets = &feed{name: "MoenvOutlets", ttl: 24 * time.Hour, load: func() (any, error) {
	rows, err := moenvAll("ems_s_03", "emi_item,EQ,懸浮固體（mg/L）|emi_sdate,GR,"+ago(365*24*time.Hour), "", 40)
	if err != nil {
		return nil, err
	}
	pv, _, _ := feedPenalty.get()
	pens, _ := pv.(map[string][]penalty)
	byOutlet := map[string][]any{}
	for _, r := range rows {
		ems, let := str(r["ems_no"]), str(r["let"])
		lat, ok1 := num(r["latitude"])
		lon, ok2 := num(r["longitude"])
		if ems == "" || !ok1 || !ok2 || !inTaiwan(lat, lon) {
			continue
		}
		id := ems + "/" + let
		end := str(r["emi_edate"])
		if old := byOutlet[id]; old != nil && old[10].(string) >= end {
			continue // 同一個放流口留最近一期的申報
		}
		var ss any
		if v, ok := num(r["emi_value"]); ok {
			ss = v
		}
		n, last := 0, ""
		if list := pens[ems]; len(list) > 0 {
			n, last = len(list), list[0].Date
		}
		byOutlet[id] = []any{id, str(r["fac_name"]), round5(lat), round5(lon), str(r["let_watertype"]), ems, n, last, str(r["per_type"]), ss, end}
	}
	out := make([][]any, 0, len(byOutlet))
	for _, row := range byOutlet {
		out = append(out, row)
	}
	if len(out) == 0 {
		return nil, errors.New("沒有放流口資料")
	}
	return out, nil
}}

// ---- 河川揚塵（aqx_p_04 每小時＋aqx_p_29 測站位置）：[測站代碼, 測站名稱, 緯度, 經度, PM10 μg/m³|null, 觀測時間, 縣市鄉鎮, 風速 m/s|null] ----

var feedDustSites = &feed{name: "MoenvDustSites", ttl: 24 * time.Hour, load: func() (any, error) {
	return moenvAll("aqx_p_29", "", "", 2)
}}

var feedDust = &feed{name: "MoenvDust", ttl: time.Hour, load: func() (any, error) {
	return moenvAll("aqx_p_04", "datacreationdate,GR,"+time.Now().In(taipei).Add(-6*time.Hour).Format("2006-01-02 15:04:05"), "datacreationdate desc", 2)
}}

func govDust() ([][]any, time.Time, bool) {
	sv, _ := feedDustSites.peek()
	sites, _ := sv.([]map[string]any)
	dv, at := feedDust.peek()
	data, _ := dv.([]map[string]any)
	latest := map[string]map[string]any{}
	for _, r := range data {
		id := str(r["siteid"])
		if old, ok := latest[id]; !ok || str(r["datacreationdate"]) > str(old["datacreationdate"]) {
			latest[id] = r
		}
	}
	rows := [][]any{}
	for _, s := range sites {
		id := str(s["siteid"])
		r := latest[id]
		lat, ok1 := num(s["twd97lat"])
		lon, ok2 := num(s["twd97lon"])
		if r == nil || !ok1 || !ok2 || !inTaiwan(lat, lon) {
			continue
		}
		rows = append(rows, []any{id, str(s["sitename"]), round5(lat), round5(lon), optNum(r["pm10_conc"]), str(r["datacreationdate"]),
			str(s["county"]) + str(s["township"]), optNum(r["wind_speed"])})
	}
	return rows, at, sv != nil && dv != nil
}

// ---- 土壤及地下水污染場址（ems_s_07，列管中）：[場址代碼, 名稱, 緯度, 經度, 場址類型, 污染物, 管制類別, 公告日期, 縣市鄉鎮, 面積 m²|null] ----

var feedSoil = &feed{name: "MoenvSoil", ttl: 24 * time.Hour, load: func() (any, error) {
	rows, err := moenvAll("ems_s_07", "", "", 20)
	if err != nil {
		return nil, err
	}
	out := [][]any{}
	for _, r := range rows {
		lat, ok1 := num(r["wgs84_lat"])
		lon, ok2 := num(r["wgs84_lng"])
		if !ok1 || !ok2 || !inTaiwan(lat, lon) || str(r["deanno_date"]) != "" {
			continue // 已解除列管的不列
		}
		out = append(out, []any{str(r["site_id"]), str(r["site_name"]), round5(lat), round5(lon), str(r["site_type"]), str(r["pollutant"]),
			str(r["controltype"]), str(r["anno_date"]), str(r["county"]) + str(r["township"]), optNum(r["sitearea"])})
	}
	if len(out) == 0 {
		return nil, errors.New("沒有污染場址資料")
	}
	return out, nil
}}

// ---- 水環境巡守隊（empd_p_01）：依流域 ----

var feedPatrol = &feed{name: "MoenvPatrol", ttl: 24 * time.Hour, load: func() (any, error) {
	return moenvAll("empd_p_01", "", "", 3)
}}

// ---- 河川巡守路線（gisepa_p_22：平台只給一個 KML 檔的網址；線上沒有隊名）：[[緯度, 經度]…] 的線 ----

var kmlCoordsRe = regexp.MustCompile(`(?s)<coordinates>(.*?)</coordinates>`)

var feedRoutes = &feed{name: "MoenvRoutes", ttl: 7 * 24 * time.Hour, load: func() (any, error) {
	files, err := moenvAll("gisepa_p_22", "", "", 1)
	if err != nil {
		return nil, err
	}
	lines := [][][2]float64{}
	for _, f := range files {
		u := str(f["url"])
		if !strings.HasPrefix(u, "https://") {
			continue
		}
		b, err := govGet(u, 16<<20)
		if err != nil {
			return nil, err
		}
		for _, m := range kmlCoordsRe.FindAllSubmatch(b, -1) {
			var line [][2]float64
			for _, xyz := range strings.Fields(string(m[1])) {
				c := strings.Split(xyz, ",")
				if len(c) < 2 {
					continue
				}
				lon, err1 := strconv.ParseFloat(c[0], 64)
				lat, err2 := strconv.ParseFloat(c[1], 64)
				if err1 == nil && err2 == nil && inTaiwan(lat, lon) {
					line = append(line, [2]float64{round5(lat), round5(lon)})
				}
			}
			if len(line) > 1 {
				lines = append(lines, line)
			}
		}
	}
	if len(lines) == 0 {
		return nil, errors.New("沒有巡守路線")
	}
	return lines, nil
}}

func (h *handler) getMoenv(w http.ResponseWriter, r *http.Request, p string) bool {
	rest, ok := strings.CutPrefix(p, "/api/moenv/")
	if !ok {
		return false
	}
	if moenvKey() == "" {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "環境資料未啟用", "off": true})
		return true
	}
	w.Header().Set("Cache-Control", "no-cache")
	switch rest {
	case "routes": // 河川巡守路線
		v, _ := feedRoutes.peek()
		lines, _ := v.([][][2]float64)
		if lines == nil {
			lines = [][][2]float64{}
		}
		writeJSON(w, http.StatusOK, map[string]any{"lines": lines, "loading": v == nil})
	case "penalty": // 某事業近三年的水污染裁處（新的在前，最多十筆）
		v, _, _ := feedPenalty.get()
		by, _ := v.(map[string][]penalty)
		list := by[strings.TrimSpace(r.URL.Query().Get("ems"))]
		if len(list) > 10 {
			list = list[:10]
		}
		if list == nil {
			list = []penalty{}
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": list})
	case "patrol": // 某流域的水環境巡守隊（人數多的在前）
		basin := strings.TrimSuffix(strings.TrimSpace(r.URL.Query().Get("basin")), "流域")
		v, _, _ := feedPatrol.get()
		rows, _ := v.([]map[string]any)
		items := []map[string]any{}
		people := 0.0
		for _, t := range rows {
			if basin == "" || strings.TrimSuffix(str(t["river"]), "流域") != basin {
				continue
			}
			n, _ := num(t["total_value"])
			people += n
			items = append(items, map[string]any{"name": str(t["name"]), "county": str(t["county"]), "people": n})
		}
		sort.Slice(items, func(i, j int) bool { return items[i]["people"].(float64) > items[j]["people"].(float64) })
		writeJSON(w, http.StatusOK, map[string]any{"basin": basin, "teams": len(items), "people": people, "items": items})
	default:
		writeErr(w, http.StatusNotFound, "沒有這項資料", nil)
	}
	return true
}
