package main

// gov.go：政府開放資料。
// feed 是一個上游來源的記憶體快取：TTL 內直接用；過期時有舊值就先頂著、背景更新（不擋回應），完全沒有值才同步抓；
// 失敗後一分鐘（或該來源的 retry）內不再重抓、沿用舊值；同一來源同時只抓一次。hydro.go 的即時水位、alerts.go 的示警也用它。
// 所有來源登記在 sources.go 的目錄，govKeep 讓它們在 TTL 到期時自動重抓，不必等有人看。
// 地圖圖層的精簡資料由 GET /api/gov/{id} 提供（圖層打開才載入），資料全在記憶體、可重建，不進資料庫。
// 來源（免金鑰、實測 2026-10）：水利署開放資料、民生公共物聯網 SensorThings（sta.colife.org.tw；
// 原 sta.ci.taiwan.gov.tw 已於 2025 年底停用）、農業部開放資料。

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

type feed struct {
	name  string
	ttl   time.Duration
	retry time.Duration // 失敗後多久再試（0＝feedRetry）；有額度的來源（TDX）設長一點
	load  func() (any, error)

	mu       sync.Mutex
	val      any
	stamp    time.Time // 最近一次成功
	tried    time.Time // 最近一次抓取（成功或失敗）
	fetching bool
	err      error
}

const feedRetry = time.Minute

func (f *feed) backoff() time.Duration {
	if f.retry > 0 {
		return f.retry
	}
	return feedRetry
}

// get 回傳目前的值、成功時間與最近一次的錯誤（成功後清空）。
func (f *feed) get() (any, time.Time, error) {
	f.mu.Lock()
	has := f.val != nil
	if (has && time.Since(f.stamp) < f.ttl) || f.fetching || time.Since(f.tried) < f.backoff() {
		defer f.mu.Unlock()
		return f.val, f.stamp, f.err
	}
	f.fetching = true
	f.tried = time.Now()
	f.mu.Unlock()
	if has {
		go f.refresh()
	} else {
		f.refresh()
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.val, f.stamp, f.err
}

func (f *feed) refresh() {
	v, err := f.load()
	f.mu.Lock()
	defer f.mu.Unlock()
	f.fetching = false
	if err != nil {
		f.err = err
		if !errors.Is(err, errNoKey) {
			log.Printf("來源 %s 抓取失敗：%v", f.name, err)
		}
		return
	}
	f.val, f.stamp, f.err = v, time.Now(), nil
}

// ready：已經有值（搜尋這類不該等上游的地方，先看有沒有再取）。
func (f *feed) ready() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.val != nil
}

// peek：不等上游——過期或沒有值就在背景更新，立刻回目前的值（可能是 nil）。地圖圖層用它：剛啟動時物聯網影像的驗證要一兩分鐘，
// 請求不能卡在那裡；前端看到 loading 就稍後再要。
func (f *feed) peek() (any, time.Time) {
	f.mu.Lock()
	need := (f.val == nil || time.Since(f.stamp) >= f.ttl) && !f.fetching && time.Since(f.tried) >= f.backoff()
	if need {
		f.fetching = true
		f.tried = time.Now()
	}
	v, at := f.val, f.stamp
	f.mu.Unlock()
	if need {
		go f.refresh()
	}
	return v, at
}

// feedState：資料來源頁用的狀態（不觸發抓取；錯誤只說有沒有，原文可能含金鑰，不外送）。
type feedState struct {
	has, failed, fetching bool
	stamp                 time.Time
}

func (f *feed) state() feedState {
	f.mu.Lock()
	defer f.mu.Unlock()
	return feedState{f.val != nil, f.err != nil, f.fetching, f.stamp}
}

// value：目前的值（不觸發抓取）。
func (f *feed) value() any {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.val
}

// rows 取出精簡陣列型的值（不等上游；ok＝已經有值）。
func (f *feed) rows() ([][]any, time.Time, bool) {
	v, at := f.peek()
	r, _ := v.([][]any)
	if r == nil {
		return [][]any{}, at, v != nil
	}
	return r, at, true
}

var govClient = &http.Client{Timeout: 25 * time.Second}

func govGet(u string, limit int64) ([]byte, error) { return govGetH(u, nil, limit) }

// govGetH：GET 並帶上標頭（例如 eBird 的金鑰）。連線錯誤不帶網址：有些來源的金鑰在網址裡，錯誤會進 log。
func govGetH(u string, header map[string]string, limit int64) ([]byte, error) {
	req, err := http.NewRequest(http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", siteUserAgent())
	for k, v := range header {
		req.Header.Set(k, v)
	}
	resp, err := govClient.Do(req)
	if err != nil {
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err
		}
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err == nil && int64(len(b)) > limit {
		err = errors.New("回應過大")
	}
	return b, err
}

func govJSON(u string, limit int64, v any) error {
	b, err := govGet(u, limit)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, v)
}

var taipei = time.FixedZone("Asia/Taipei", 8*3600)

// tpe 把 RFC3339（含 Z）換成臺灣時間的 2006-01-02T15:04:05+08:00；解析不了照原樣。
func tpe(s string) string {
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		return s
	}
	return t.In(taipei).Format("2006-01-02T15:04:05-07:00")
}

func num(v any) (float64, bool) { return liveNumber(v) }
func str(v any) string {
	switch x := v.(type) {
	case string:
		return strings.TrimSpace(x)
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	}
	return ""
}

// inTaiwan：臺灣與周邊離島的經緯度範圍（擋掉 0、對調與明顯錯誤的座標）。
func inTaiwan(lat, lon float64) bool { return lat > 20 && lat < 27 && lon > 116 && lon < 124 }

// ---- 水利署開放資料（opendata.wra.gov.tw/api/v2/{uuid}，每頁上限一千筆） ----

const wraAPI = "https://opendata.wra.gov.tw/api/v2/"

func wraAll(uuid string) ([]map[string]any, error) {
	var all []map[string]any
	for page := 1; page <= 20; page++ {
		var rows []map[string]any
		if err := govJSON(wraAPI+uuid+"?format=JSON&size=1000&page="+strconv.Itoa(page), 16<<20, &rows); err != nil {
			return nil, err
		}
		all = append(all, rows...)
		if len(rows) < 1000 {
			break
		}
	}
	return all, nil
}

// ---- 民生公共物聯網 SensorThings ----

const (
	staWater = "https://sta.colife.org.tw/STA_WaterResource_v2/v1.0/"
	staSewer = "https://sta.colife.org.tw/STA_RainSewer/v1.0/"
)

type staDS struct {
	Description string `json:"description"`
	Thing       struct {
		Properties map[string]any `json:"properties"`
		Locations  []struct {
			Location struct {
				Coordinates []float64 `json:"coordinates"`
			} `json:"location"`
		} `json:"Locations"`
	} `json:"Thing"`
	Observations []struct {
		Result any    `json:"result"`
		Time   string `json:"phenomenonTime"`
	} `json:"Observations"`
}

func (d staDS) lonLat() (float64, float64, bool) {
	if len(d.Thing.Locations) == 0 || len(d.Thing.Locations[0].Location.Coordinates) < 2 {
		return 0, 0, false
	}
	c := d.Thing.Locations[0].Location.Coordinates
	return c[1], c[0], inTaiwan(c[1], c[0])
}

func (d staDS) prop(k string) string { return str(d.Thing.Properties[k]) }

var staDescRe = regexp.MustCompile(`(?:^|, )([A-Za-z_]+)=([^,]*)`)

// descField：Datastream description 是「key=value, key=value」字串。
func (d staDS) descField(k string) string {
	for _, m := range staDescRe.FindAllStringSubmatch(d.Description, -1) {
		if m[1] == k {
			return strings.TrimSpace(m[2])
		}
	}
	return ""
}

// staDatastreams：某名稱的全部資料流，帶站（屬性、位置）與最新一筆觀測。
func staDatastreams(base, name string, withObs bool) ([]staDS, error) {
	expand := "Thing($select=properties;$expand=Locations($select=location))"
	if withObs {
		expand += ",Observations($top=1;$orderby=phenomenonTime desc;$select=result,phenomenonTime)"
	}
	q := url.Values{"$filter": {"name eq '" + name + "'"}, "$select": {"description"}, "$expand": {expand}, "$top": {"1000"}}
	next := base + "Datastreams?" + q.Encode()
	var all []staDS
	for page := 0; next != "" && page < 20; page++ {
		var d struct {
			Value []staDS `json:"value"`
			Next  string  `json:"@iot.nextLink"`
		}
		if err := govJSON(next, 32<<20, &d); err != nil {
			return nil, err
		}
		all = append(all, d.Value...)
		next = d.Next
	}
	return all, nil
}

// ---- 監視影像：水利署河川監視（參照表）＋水資源物聯網（一站多支併成一筆）＋農業部土石流觀測站＋省道監視器（tdx.go） ----
// rows：[代碼, 名稱, 緯度, 經度, [影像網址…（~ 開頭見 iapiImage）], 來源(wra|iot|swc|road), 河川]

// iapiImage：水資源物聯網影像網址的共同前綴；rows 裡以「~」開頭的網址＝這個前綴加上其餘部分。
const iapiImage = "https://iapi.wra.gov.tw/v3/api/Image/"

var camSuffixRe = regexp.MustCompile(`(?i)[\s_-]*(視訊監測影格照片|CCTV|照片|監視|水位畫面)\s*$`)

// 水資源物聯網的影像九成以上是同一張「NO IMAGE AVAILABLE」預設圖（鏡頭離線；實測 2026-10）：每站抓第一支的標頭
// （不支援 HEAD 與 Range，讀到 Content-Length 就關連線），最常見的那個大小就是預設圖，只留有真影像的站。六小時重驗一次。
var feedIoTCams = &feed{name: "IoTCams", ttl: 6 * time.Hour, load: func() (any, error) {
	ds, err := staDatastreams(staWater, "視訊監測影格照片", true)
	if err != nil {
		return nil, err
	}
	type cam struct {
		row  []any
		urls []string
		seen map[string]bool
	}
	byStation := map[string]*cam{}
	var order []string
	for _, d := range ds {
		lat, lon, ok := d.lonLat()
		sid := d.prop("stationID")
		if !ok || sid == "" || len(d.Observations) == 0 {
			continue
		}
		u := str(d.Observations[0].Result)
		if !strings.HasPrefix(u, "https://") {
			continue
		}
		if rest, ok := strings.CutPrefix(u, iapiImage); ok {
			u = "~" + rest // 絕大多數是同一個前綴：縮寫省流量，前端還原
		}
		c := byStation[sid]
		if c == nil {
			// 站名多半可讀；純英數代碼（如 XZ-image01）改用資料流全名去掉「視訊監測影格照片」之類的字尾
			name := d.prop("stationName")
			if name == "" || !hasHan(name) {
				if full := camSuffixRe.ReplaceAllString(d.descField("Datastream_FullName"), ""); full != "" {
					name = full
				}
			}
			c = &cam{row: []any{"i:" + sid, name, round5(lat), round5(lon), nil, "iot", ""}, seen: map[string]bool{}}
			byStation[sid] = c
			order = append(order, sid)
		}
		if !c.seen[u] {
			c.seen[u] = true
			c.urls = append(c.urls, u)
		}
	}
	sizes := make([]int64, len(order))
	sem := make(chan struct{}, 8)
	var wg sync.WaitGroup
	for i, sid := range order {
		wg.Add(1)
		go func(i int, u string) {
			defer wg.Done()
			sem <- struct{}{}
			sizes[i] = imageSize(camURL(u))
			<-sem
		}(i, byStation[sid].urls[0])
	}
	wg.Wait()
	count := map[int64]int{}
	for _, n := range sizes {
		if n > 0 {
			count[n]++
		}
	}
	var blank int64
	for n, k := range count {
		if k*5 >= len(order) && k > count[blank] { // 同一個大小佔兩成以上＝預設圖
			blank = n
		}
	}
	rows := make([][]any, 0, len(order))
	for i, sid := range order {
		if sizes[i] <= 0 || sizes[i] == blank {
			continue
		}
		c := byStation[sid]
		c.row[4] = c.urls
		rows = append(rows, c.row)
	}
	if len(rows) == 0 {
		return nil, errors.New("水資源物聯網沒有可用的監視影像")
	}
	return rows, nil
}}

func camURL(u string) string {
	if rest, ok := strings.CutPrefix(u, "~"); ok {
		return iapiImage + rest
	}
	return u
}

// imageSize：影像的大小（位元組；拿不到是 0）。只讀標頭：有 Content-Length 就不讀內文。
func imageSize(u string) int64 {
	req, err := http.NewRequest(http.MethodGet, u, nil)
	if err != nil {
		return 0
	}
	req.Header.Set("User-Agent", siteUserAgent())
	resp, err := govClient.Do(req)
	if err != nil {
		return 0
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.HasPrefix(resp.Header.Get("Content-Type"), "image/") {
		return 0
	}
	if resp.ContentLength > 0 {
		return resp.ContentLength
	}
	n, _ := io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<20))
	return n
}

func hasHan(s string) bool {
	for _, r := range s {
		if r >= 0x4e00 && r <= 0x9fff {
			return true
		}
	}
	return false
}

var feedSwcCams = &feed{name: "SwcCams", ttl: 12 * time.Hour, load: func() (any, error) {
	var list []map[string]any
	if err := govJSON("https://data.moa.gov.tw/Service/OpenData/DataFileService.aspx?UnitId=111&IsTransData=1", 4<<20, &list); err != nil {
		return nil, err
	}
	rows := [][]any{}
	for i, c := range list {
		lat, ok1 := num(c["緯度"])
		lon, ok2 := num(c["經度"])
		u := str(c["影像連結網址"])
		if !ok1 || !ok2 || !inTaiwan(lat, lon) || !strings.HasPrefix(u, "https://") {
			continue
		}
		name := str(c["攝影機名稱"])
		if place := str(c["行政區"]); place != "" {
			name = place + " " + name
		}
		rows = append(rows, []any{"s:" + strconv.Itoa(i), name, round5(lat), round5(lon), []string{u}, "swc", ""})
	}
	return rows, nil
}}

func govCams() ([][]any, time.Time, bool) {
	rows := [][]any{}
	if r, err := appDB.Query("SELECT cid,name,river,lat,lon,image_url FROM wr_camera"); err == nil {
		for r.Next() {
			var cid, name, river, img string
			var lat, lon float64
			if r.Scan(&cid, &name, &river, &lat, &lon, &img) == nil && inTaiwan(lat, lon) && strings.HasPrefix(img, "https://") {
				rows = append(rows, []any{"w:" + cid, name, round5(lat), round5(lon), []string{img}, "wra", river})
			}
		}
		r.Close()
	}
	iot, at, ok1 := feedIoTCams.rows()
	swc, at2, ok2 := feedSwcCams.rows()
	if at2.After(at) {
		at = at2
	}
	rows = append(append(rows, iot...), swc...)
	if keyOn("tdx") { // 省道監視器（tdx.go）：沒有也不擋其他來源
		road, _, _ := feedRoadCams.rows()
		rows = append(rows, road...)
	}
	return rows, at, ok1 && ok2
}

// ---- 淹水感測（水利署與縣市合建，物聯網）：[代碼, 名稱, 緯度, 經度, 淹水深度 cm, 觀測時間, 管理單位] ----

var feedFlood = &feed{name: "Flood", ttl: 10 * time.Minute, load: func() (any, error) {
	ds, err := staDatastreams(staWater, "淹水深度", true)
	if err != nil {
		return nil, err
	}
	rows := make([][]any, 0, len(ds))
	seen := map[string]bool{}
	for _, d := range ds {
		lat, lon, ok := d.lonLat()
		sid := d.prop("stationID")
		if !ok || sid == "" || seen[sid] || len(d.Observations) == 0 {
			continue
		}
		v, ok := num(d.Observations[0].Result)
		if !ok || v < 0 || v > 1000 {
			continue
		}
		seen[sid] = true
		rows = append(rows, []any{sid, d.prop("stationName"), round5(lat), round5(lon), v, tpe(d.Observations[0].Time), d.prop("authority")})
	}
	if len(rows) == 0 {
		return nil, errors.New("沒有淹水感測資料")
	}
	return rows, nil
}}

// ---- 雨水下水道（內政部國土管理署，物聯網）：[代碼, 名稱, 緯度, 經度, 管內水深 m, 滿管比例|null, 觀測時間, 管理單位]
// 觀測值是水位高程，扣掉資料流描述裡的 Base_Elev 才是管內水深；滿管比例＝水深／管徑深（站屬性 StationPipeDepth）。

var feedSewer = &feed{name: "Sewer", ttl: 10 * time.Minute, load: func() (any, error) {
	ds, err := staDatastreams(staSewer, "水位", true)
	if err != nil {
		return nil, err
	}
	rows := make([][]any, 0, len(ds))
	for _, d := range ds {
		lat, lon, ok := d.lonLat()
		if !ok || len(d.Observations) == 0 {
			continue
		}
		level, ok1 := num(d.Observations[0].Result)
		base, ok2 := num(d.descField("Datastream_Base_Elev"))
		if !ok1 || !ok2 {
			continue
		}
		depth := level - base
		if depth < -1 || depth > 30 {
			continue
		}
		var ratio any
		if pipe, ok := num(d.prop("StationPipeDepth")); ok && pipe > 0 {
			ratio = round2(depth / pipe)
		}
		name := d.prop("stationName")
		if name == "" {
			name = d.descField("stationName")
		}
		rows = append(rows, []any{d.prop("stationID"), name, round5(lat), round5(lon), round2(depth), ratio, tpe(d.Observations[0].Time), d.prop("authority")})
	}
	if len(rows) == 0 {
		return nil, errors.New("沒有雨水下水道資料")
	}
	return rows, nil
}}

func round2(v float64) float64 { return math.Round(v*100) / 100 }

// ---- 水庫：位置（內嵌）＋每日營運（名稱、有效容量）＋即時水情（每小時）----
// 位置是水利署 ArcGIS 水庫堰壩點（GIC_WMS/MapServer 的 SWRESOIR 圖層，query outFields=RES_NAME,RV_NAME、outSR=4326）的快照：
// 水利署的 GIS 主機擋境外連線，正式站在國外抓不到；水庫位置不會變，與 seed/ 其他參照資料一樣內嵌。
// rows：[代碼, 名稱, 緯度, 經度, 蓄水率 %|null, 有效蓄水量 萬m³|null, 有效容量 萬m³|null, 水位 m|null, 進流量 cms|null, 出流量 cms|null, 觀測時間, 河川]

//go:embed seed/reservoir_points.json
var seedResPoints []byte

const resPointsDate = "2026-10-13" // 水庫位置快照日

var resPoints = sync.OnceValue(func() map[string][3]any {
	var d struct {
		Features []struct {
			Attr map[string]string      `json:"attributes"`
			Geo  struct{ X, Y float64 } `json:"geometry"`
		} `json:"features"`
	}
	pts := map[string][3]any{}
	if json.Unmarshal(seedResPoints, &d) == nil {
		for _, f := range d.Features {
			if name := f.Attr["RES_NAME"]; name != "" && inTaiwan(f.Geo.Y, f.Geo.X) {
				pts[name] = [3]any{round5(f.Geo.Y), round5(f.Geo.X), strings.TrimSpace(f.Attr["RV_NAME"])}
			}
		}
	}
	return pts
})

var feedResDaily = &feed{name: "ResDaily", ttl: time.Hour, load: func() (any, error) { return wraAll("51023e88-4c76-4dbc-bbb9-470da690d539") }}
var feedResLive = &feed{name: "ResLive", ttl: 30 * time.Minute, load: func() (any, error) { return wraAll("2be9044c-6e44-4856-aad5-dd108c2e6679") }}

func optNum(v any) any {
	if f, ok := num(v); ok {
		return f
	}
	return nil
}

func govReservoirs() ([][]any, time.Time, bool) {
	pts := resPoints()
	dv, _ := feedResDaily.peek()
	daily, _ := dv.([]map[string]any)
	lv, at := feedResLive.peek()
	live, _ := lv.([]map[string]any)
	latest := map[string]map[string]any{} // 代碼 → 最新一筆即時水情
	for _, r := range live {
		id := str(r["reservoiridentifier"])
		if old, ok := latest[id]; !ok || str(r["observationtime"]) > str(old["observationtime"]) {
			latest[id] = r
		}
	}
	rows := [][]any{}
	for _, d := range daily {
		id, name := str(d["reservoiridentifier"]), str(d["reservoirname"])
		p, ok := pts[name]
		if !ok {
			continue
		}
		capacity, okCap := num(d["capacity"])
		var pct, storage, level, inflow, outflow any
		obs := str(d["datetime"])
		if r := latest[id]; r != nil {
			obs = str(r["observationtime"])
			if s, ok := num(r["effectivewaterstoragecapacity"]); ok {
				storage = s
				if okCap && capacity > 0 {
					pct = round2(s / capacity * 100)
				}
			}
			level, inflow, outflow = optNum(r["waterlevel"]), optNum(r["inflowdischarge"]), optNum(r["totaloutflow"])
		}
		var capv any
		if okCap && capacity > 0 {
			capv = capacity
		}
		rows = append(rows, []any{id, name, p[0], p[1], pct, storage, capv, level, inflow, outflow, obs, p[2]})
	}
	return rows, at, dv != nil && lv != nil
}

// ---- 地下水位（水利署觀測井，每小時）：[井號, 井名, 緯度, 經度, 水位 m, 觀測時間, 管理單位] ----

// 井的位置：觀測井井況（含 TWD97 座標）。
var feedWellPoints = &feed{name: "WellPoints", ttl: 24 * time.Hour, load: func() (any, error) {
	rows, err := wraAll("3e86faea-e94a-4a91-a870-852d73e83c3d")
	if err != nil {
		return nil, err
	}
	pts := map[string][3]any{}
	for _, r := range rows {
		id, xy := str(r["wellidentifier"]), strings.Fields(str(r["locationbytwd97"]))
		if id == "" || len(xy) != 2 {
			continue
		}
		x, ok1 := num(xy[0])
		y, ok2 := num(xy[1])
		if !ok1 || !ok2 {
			continue
		}
		if lat, lon := gisTo4326(x, y); inTaiwan(lat, lon) {
			pts[id] = [3]any{round5(lat), round5(lon), str(r["wellname"])}
		}
	}
	return pts, nil
}}

var feedWellLive = &feed{name: "WellLive", ttl: time.Hour, load: func() (any, error) { return wraAll("58a7aa39-287a-4b96-985d-47ffbc7abbd4") }}

func govWells() ([][]any, time.Time, bool) {
	pv, _ := feedWellPoints.peek()
	pts, _ := pv.(map[string][3]any)
	lv, at := feedWellLive.peek()
	live, _ := lv.([]map[string]any)
	latest := map[string]map[string]any{}
	for _, r := range live {
		id := str(r["wellidentifier"])
		if old, ok := latest[id]; !ok || str(r["recordtime"]) > str(old["recordtime"]) {
			latest[id] = r
		}
	}
	rows := [][]any{}
	for id, r := range latest {
		p, ok := pts[id]
		level, okL := num(r["waterlevel"])
		if !ok || !okL {
			continue
		}
		name := str(r["name"])
		if name == "" {
			name = p[2].(string)
		}
		rows = append(rows, []any{id, name, p[0], p[1], level, str(r["recordtime"]), str(r["governmentunitidentifier"])})
	}
	return rows, at, pv != nil && lv != nil
}

// govKeep：每 30 秒把目錄（sources.go）裡過期的來源在背景重抓。資料不必等有人看才更新：雷達動畫的影格與
// 水位的 24 小時紀錄連續累積，第一個打開圖層的人也不用等上游（物聯網一次要十幾秒）。
func govKeep() {
	for {
		for _, s := range sources {
			if s.Need != "" && !keyOn(s.Need) {
				continue
			}
			for _, f := range s.Feeds {
				f.peek()
			}
		}
		time.Sleep(30 * time.Second)
	}
}

// govSearch：名稱含 q 的監視影像與水庫（相同的優先、再來是開頭相同），各至多 limit 筆；上游還沒有值就略過、不等。
func govSearch(q string, limit int) (cams, res [][]any) {
	pick := func(rows [][]any) [][]any {
		var hits [3][][]any
		for _, r := range rows {
			name, _ := r[1].(string)
			switch {
			case name == q:
				hits[0] = append(hits[0], r)
			case strings.HasPrefix(name, q):
				hits[1] = append(hits[1], r)
			case strings.Contains(name, q):
				hits[2] = append(hits[2], r)
			}
		}
		out := append(append(append([][]any{}, hits[0]...), hits[1]...), hits[2]...)
		if len(out) > limit {
			out = out[:limit]
		}
		return out
	}
	if feedIoTCams.ready() {
		all, _, _ := govCams()
		cams = pick(all)
	}
	if feedResDaily.ready() {
		all, _, _ := govReservoirs()
		res = pick(all)
	}
	return cams, res
}

// ---- GET /api/gov/{id} ----

var govLayers = map[string]func() ([][]any, time.Time, bool){
	"rain":      feedRain.rows,
	"cams":      govCams,
	"flood":     feedFlood.rows,
	"sewer":     feedSewer.rows,
	"reservoir": govReservoirs,
	"gwell":     govWells,
	"rpi":       feedRPI.rows,
	"outlet":    feedOutlets.rows,
	"dust":      govDust,
	"soil":      feedSoil.rows,
	"spots":     feedSpots.rows,
	"iriver":    feedIRiver.rows,
	"ebird":     feedEbirdSpots.rows,
	"sounds":    govSounds,
}

func (h *handler) getGov(w http.ResponseWriter, r *http.Request, p string) bool {
	id, ok := strings.CutPrefix(p, "/api/gov/")
	if !ok {
		return false
	}
	if id == "status" { // 要金鑰的來源有沒有啟用（前端據此藏起相依的圖層）
		writeJSON(w, http.StatusOK, map[string]any{"cwa": keyOn("cwa"), "moenv": keyOn("moenv"), "tdx": keyOn("tdx"), "ebird": keyOn("ebird"), "xc": keyOn("xc")})
		return true
	}
	layer := govLayers[id]
	if layer == nil {
		writeErr(w, http.StatusNotFound, "沒有這項資料", nil)
		return true
	}
	rows, at, ok := layer()
	if b := strings.Split(r.URL.Query().Get("bbox"), ","); len(b) == 4 { // 南,西,北,東：只回這個範圍內的（量大的圖層）
		var v [4]float64
		valid := true
		for i := range b {
			f, err := strconv.ParseFloat(b[i], 64)
			valid = valid && err == nil
			v[i] = f
		}
		if valid {
			in := make([][]any, 0, 256)
			for _, row := range rows {
				lat, _ := row[2].(float64)
				lon, _ := row[3].(float64)
				if lat >= v[0] && lat <= v[2] && lon >= v[1] && lon <= v[3] {
					in = append(in, row)
				}
			}
			rows = in
		}
	}
	w.Header().Set("Cache-Control", "no-cache")
	writeJSON(w, http.StatusOK, map[string]any{"at": stampOf(at), "rows": rows, "loading": !ok})
	return true
}

func stampOf(at time.Time) string {
	if at.IsZero() {
		return ""
	}
	return at.In(taipei).Format("2006-01-02T15:04:05-07:00")
}
