package main

// tdx.go：交通部 TDX 運輸資料流通服務（會員金鑰 TDX_CLIENT_ID／TDX_CLIENT_SECRET；沒有就不出現）。
// 只取和河川有關的兩份：
//   省道監視器（公路局）：距河川 50 公尺內的（多半在橋上；河川線以 50 公尺容差精簡過），併入監視影像圖層；
//     快照由公路局主機直接給，不經 TDX。
//   GET /api/tdx/bike?bbox=  河濱自行車道（各縣市；沿著河川的路線）
//
// 額度：基本會員每月 3 點（1,500 次呼叫或 150 MB 各算 1 點，合計），用完當月停用、不會收費——要準備的是中斷。
//   - 先記帳再送（tdx_usage，臺北時間的月份；token 也算一次、位元組以解壓後計），本月達 2.4 點（八成）就不再送。
//   - 所有請求排隊、間隔 12.5 秒（每分鐘至多 5 次）。429 暫停一小時、403 暫停到下個月；401 換 token 重試一次。
//   - TDX 的回應（只選需要的欄位）存 tdx_cache，重新啟動、部署或調整篩選都不重抓；過期了才打，打不到就沿用舊的。
//   - 監視器清單一天一次、自行車道每縣市半個月一次：每月約 0.3 點。

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

var (
	tdxAuthURL = "https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token"
	tdxAPIURL  = "https://tdx.transportdata.tw/api/basic/"
	tdxHTTP    = &http.Client{Timeout: 60 * time.Second}
)

const (
	tdxCap = 2.4 // 每月點數上限（額度 3 點的八成）
	tdxGap = 12500 * time.Millisecond
)

func tdxKeys() (string, string) {
	return strings.TrimSpace(os.Getenv("TDX_CLIENT_ID")), strings.TrimSpace(os.Getenv("TDX_CLIENT_SECRET"))
}

var errTdxPaused = errors.New("TDX 暫停中")

type tdxHTTPError int

func (e tdxHTTPError) Error() string { return fmt.Sprintf("TDX：HTTP %d", int(e)) }

var tdx struct {
	mu     sync.Mutex // 一次只送一個請求（含排隊間隔）
	token  string
	expire time.Time
	last   time.Time // 上一次送出

	stateMu sync.Mutex // 暫停狀態另用一把鎖：資料來源頁讀它時不必等排隊中的請求
	paused  time.Time  // 暫停到
	why     string
}

func tdxMonth(t time.Time) string { return t.In(taipei).Format("2006-01") }

// tdxPoints：TDX 的點數算法（1,500 次＝1 點、150 MB＝1 點）。
func tdxPoints(calls, bytes int64) float64 { return float64(calls)/1500 + float64(bytes)/150e6 }

func tdxUsage() (calls, bytes int64) {
	_ = appDB.QueryRow("SELECT calls,bytes FROM tdx_usage WHERE month=?", tdxMonth(time.Now())).Scan(&calls, &bytes)
	return
}

func tdxCharge(calls, bytes int64) error {
	month := tdxMonth(time.Now())
	_, err := appDB.Exec(`INSERT INTO tdx_usage(month,calls,bytes) VALUES(?,?,?)
		ON CONFLICT(month) DO UPDATE SET calls=calls+excluded.calls, bytes=bytes+excluded.bytes`, month, calls, bytes)
	if err == nil {
		_, err = appDB.Exec("DELETE FROM tdx_usage WHERE month<?", tdxMonth(time.Now().AddDate(0, -2, 0)))
	}
	return err
}

func tdxPausedNow() bool {
	tdx.stateMu.Lock()
	defer tdx.stateMu.Unlock()
	return time.Now().Before(tdx.paused)
}

func tdxPause(until time.Time, why string) {
	tdx.stateMu.Lock()
	tdx.paused, tdx.why = until, why
	tdx.stateMu.Unlock()
	log.Printf("TDX 暫停到 %s：%s", until.In(taipei).Format("2006-01-02 15:04"), why)
}

func nextMonth() time.Time {
	t := time.Now().In(taipei)
	return time.Date(t.Year(), t.Month()+1, 1, 0, 0, 0, 0, taipei)
}

// tdxSend：送出一個請求（呼叫端持有 tdx.mu）。先檢查額度並記帳，排隊間隔，讀完內文再補記位元組。
func tdxSend(req *http.Request, limit int64) ([]byte, int, error) {
	if tdxPausedNow() {
		return nil, 0, errTdxPaused
	}
	calls, bytes := tdxUsage()
	if tdxPoints(calls+1, bytes) > tdxCap {
		tdxPause(nextMonth(), "本月額度已用到八成")
		return nil, 0, errTdxPaused
	}
	if err := tdxCharge(1, 0); err != nil {
		return nil, 0, err
	}
	if wait := tdxGap - time.Since(tdx.last); wait > 0 {
		time.Sleep(wait)
	}
	tdx.last = time.Now()
	resp, err := tdxHTTP.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	_ = tdxCharge(0, int64(len(b))) // Transport 自動解壓：記的是解壓後的大小，只會多算
	if err != nil {
		return nil, resp.StatusCode, err
	}
	if int64(len(b)) > limit {
		return nil, resp.StatusCode, errors.New("TDX 回應過大")
	}
	switch resp.StatusCode {
	case http.StatusTooManyRequests:
		tdxPause(time.Now().Add(time.Hour), "429")
	case http.StatusForbidden:
		tdxPause(nextMonth(), "403（額度用完或停權）")
	}
	return b, resp.StatusCode, nil
}

func tdxToken(id, secret string) error {
	form := url.Values{"grant_type": {"client_credentials"}, "client_id": {id}, "client_secret": {secret}}
	req, err := http.NewRequest(http.MethodPost, tdxAuthURL, strings.NewReader(form.Encode()))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	b, status, err := tdxSend(req, 1<<16)
	if err != nil {
		return err
	}
	var d struct {
		Token   string  `json:"access_token"`
		Expires float64 `json:"expires_in"`
	}
	if status != http.StatusOK || json.Unmarshal(b, &d) != nil || d.Token == "" {
		return fmt.Errorf("TDX token：HTTP %d", status)
	}
	tdx.token = d.Token
	tdx.expire = time.Now().Add(time.Duration(d.Expires)*time.Second - time.Hour)
	return nil
}

// tdxGet：GET TDX 基本服務的 path，解析 JSON 到 v。
func tdxGet(path string, limit int64, v any) error {
	id, secret := tdxKeys()
	if id == "" || secret == "" {
		return errNoKey
	}
	tdx.mu.Lock()
	defer tdx.mu.Unlock()
	for attempt := 0; attempt < 2; attempt++ {
		if tdx.token == "" || time.Now().After(tdx.expire) {
			if err := tdxToken(id, secret); err != nil {
				return err
			}
		}
		req, err := http.NewRequest(http.MethodGet, tdxAPIURL+path, nil)
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bearer "+tdx.token)
		b, status, err := tdxSend(req, limit)
		if err != nil {
			return err
		}
		if status == http.StatusUnauthorized {
			tdx.token = ""
			continue
		}
		if status != http.StatusOK {
			return tdxHTTPError(status)
		}
		return json.Unmarshal(b, v)
	}
	return errors.New("TDX：授權失敗")
}

// tdxCached：key（種類/版本/項目）的快取在 maxAge 內就用快取，否則 fetch 並存起來；fetch 失敗時沿用舊快取（有的話）。
// 選取的欄位改了就升版本，存新版時刪掉同種類的舊版。回傳快取的時間（＝向 TDX 取得的時間）。
func tdxCached(key string, maxAge time.Duration, v any, fetch func() (any, error)) (time.Time, error) {
	var saved int64
	var data string
	err := appDB.QueryRow("SELECT saved,data FROM tdx_cache WHERE key=?", key).Scan(&saved, &data)
	if err == nil && time.Since(time.Unix(saved, 0)) < maxAge {
		return time.Unix(saved, 0), json.Unmarshal([]byte(data), v)
	}
	fresh, ferr := fetch()
	if ferr != nil {
		if err == nil {
			return time.Unix(saved, 0), json.Unmarshal([]byte(data), v)
		}
		return time.Time{}, ferr
	}
	b, err := json.Marshal(fresh)
	if err != nil {
		return time.Time{}, err
	}
	now := time.Now()
	if _, err = appDB.Exec(`INSERT INTO tdx_cache(key,saved,data) VALUES(?,?,?)
		ON CONFLICT(key) DO UPDATE SET saved=excluded.saved, data=excluded.data`, key, now.Unix(), string(b)); err != nil {
		return time.Time{}, err
	}
	if part := strings.SplitN(key, "/", 3); len(part) == 3 {
		_, _ = appDB.Exec("DELETE FROM tdx_cache WHERE key LIKE ? AND key NOT LIKE ?", part[0]+"/%", part[0]+"/"+part[1]+"/%")
	}
	return now, json.Unmarshal(b, v)
}

// tdxStatus：資料來源頁用——本月用量與是否暫停。
func tdxStatus() map[string]any {
	calls, bytes := tdxUsage()
	tdx.stateMu.Lock()
	paused, why := tdx.paused, tdx.why
	tdx.stateMu.Unlock()
	st := map[string]any{"calls": calls, "mb": math.Round(float64(bytes)/1e5) / 10, "pct": math.Round(tdxPoints(calls, bytes)/3*1000) / 10}
	if time.Now().Before(paused) {
		st["paused"], st["why"] = stampOf(paused), why
	}
	return st
}

// ---- 省道監視器：[代碼, 描述, 緯度, 經度, [快照網址], "road", 河川]（併入 /api/gov/cams） ----

type roadCCTV struct {
	CCTVID, VideoImageURL, SurveillanceDescription, RoadName string
	PositionLat, PositionLon                                 float64
}

var feedRoadCams = &feed{name: "TdxRoadCams", ttl: 24 * time.Hour, retry: time.Hour, load: func() (any, error) {
	var d struct{ CCTVs []roadCCTV }
	if _, err := tdxCached("cams/3/highway", 24*time.Hour, &d, func() (any, error) {
		err := tdxGet("v2/Road/Traffic/CCTV/Highway?$format=JSON&$select=CCTVID,VideoImageURL,PositionLon,PositionLat,SurveillanceDescription,RoadName", 16<<20, &d)
		return d, err
	}); err != nil {
		return nil, err
	}
	gisLoad()
	rows := [][]any{}
	for _, c := range d.CCTVs {
		if !inTaiwan(c.PositionLat, c.PositionLon) || !strings.HasPrefix(c.VideoImageURL, "https://") {
			continue
		}
		x, y := gisTo3826(c.PositionLat, c.PositionLon)
		river, dist := nearestRiver(x, y)
		if river == "" || dist < 0 || dist > 50 {
			continue
		}
		name := c.SurveillanceDescription
		if name == "" {
			name = c.RoadName
		}
		rows = append(rows, []any{"t:" + c.CCTVID, name, round5(c.PositionLat), round5(c.PositionLon), []string{c.VideoImageURL}, "road", river})
	}
	if len(rows) == 0 {
		return nil, errors.New("沒有省道監視器")
	}
	return rows, nil
}}

// ---- 河濱自行車道：各縣市的路線中沿著河川的 ----

var tdxCities = []string{"Taipei", "NewTaipei", "Taoyuan", "Taichung", "Tainan", "Kaohsiung", "Keelung", "Hsinchu", "HsinchuCounty",
	"MiaoliCounty", "ChanghuaCounty", "NantouCounty", "YunlinCounty", "ChiayiCounty", "Chiayi", "PingtungCounty", "YilanCounty",
	"HualienCounty", "TaitungCounty", "KinmenCounty", "PenghuCounty", "LienchiangCounty"}

type bikeRoute struct {
	Name  string         `json:"name"`
	Place string         `json:"place"`
	Len   float64        `json:"len"` // 公尺
	River string         `json:"river"`
	Box   [4]float64     `json:"box"` // 南, 西, 北, 東
	Lines [][][2]float64 `json:"lines"`
}

// wktLines：LINESTRING／MULTILINESTRING 的 WKT（經度 緯度）轉成 [[緯度, 經度]…] 的線。
func wktLines(s string) [][][2]float64 {
	var lines [][][2]float64
	for _, part := range strings.Split(s, ")") {
		part = strings.TrimLeft(part, "(, ")
		if i := strings.LastIndex(part, "("); i >= 0 {
			part = part[i+1:]
		}
		var line [][2]float64
		for _, xy := range strings.Split(part, ",") {
			f := strings.Fields(xy)
			if len(f) < 2 {
				continue
			}
			lon, err1 := strconv.ParseFloat(f[0], 64)
			lat, err2 := strconv.ParseFloat(f[1], 64)
			if err1 == nil && err2 == nil && inTaiwan(lat, lon) {
				line = append(line, [2]float64{round5(lat), round5(lon)})
			}
		}
		if len(line) > 1 {
			lines = append(lines, line)
		}
	}
	return lines
}

// riverAlong：沿著河川的路線——路線上平均取至多 9 個點，至少一半離河川 200 公尺內（只是跨過河的街道不算）；
// 回這些點最常靠近的河。
func riverAlong(lines [][][2]float64) string {
	var pts [][2]float64
	for _, l := range lines {
		pts = append(pts, l...)
	}
	n := min(9, len(pts))
	if n == 0 {
		return ""
	}
	count := map[string]int{}
	near, best := 0, ""
	for k := 0; k < n; k++ {
		p := pts[k*(len(pts)-1)/max(1, n-1)]
		x, y := gisTo3826(p[0], p[1])
		if river, dist := nearestRiver(x, y); river != "" && dist >= 0 && dist <= 200 {
			near++
			count[river]++
			if count[river] > count[best] {
				best = river
			}
		}
	}
	if near*2 < n {
		return ""
	}
	return best
}

type bikeRaw struct {
	RouteName, City, Town string
	CyclingLength         float64
	Geometry              string
}

var feedBike = &feed{name: "TdxBike", ttl: 24 * time.Hour, retry: time.Hour, load: func() (any, error) {
	gisLoad()
	all := []bikeRoute{}
	got := 0
	for _, city := range tdxCities {
		var list []bikeRaw
		_, err := tdxCached("bike/2/"+city, 15*24*time.Hour, &list, func() (any, error) {
			err := tdxGet("v2/Cycling/Shape/City/"+city+"?$format=JSON&$select=RouteName,City,Town,CyclingLength,Geometry", 32<<20, &list)
			var he tdxHTTPError
			if errors.As(err, &he) && (he == http.StatusBadRequest || he == http.StatusNotFound) {
				return []bikeRaw{}, nil // 這個縣市沒有資料（例如新竹市）：記成空的，不每天重試
			}
			return list, err
		})
		if err != nil { // 這個縣市這次拿不到（額度、暫停或上游錯誤）：其他縣市照用，明天再試
			if !errors.Is(err, errTdxPaused) && !errors.Is(err, errNoKey) {
				log.Printf("TDX 自行車道 %s：%v", city, err)
			}
			continue
		}
		got++
		for _, r := range list {
			lines := wktLines(r.Geometry)
			river := riverAlong(lines)
			if river == "" {
				continue
			}
			box := [4]float64{90, 180, -90, -180}
			for _, l := range lines {
				for _, p := range l {
					box = [4]float64{math.Min(box[0], p[0]), math.Min(box[1], p[1]), math.Max(box[2], p[0]), math.Max(box[3], p[1])}
				}
			}
			all = append(all, bikeRoute{r.RouteName, r.City + r.Town, math.Round(r.CyclingLength), river, box, lines})
		}
	}
	if got == 0 {
		return nil, errors.New("沒有自行車道資料")
	}
	return all, nil
}}

// cacheSaved：tdx_cache 裡某前綴最舊的取得時間（資料來源頁的「資料時間」）。
func cacheSaved(prefix string) time.Time {
	var saved int64
	if appDB.QueryRow("SELECT COALESCE(MIN(saved),0) FROM tdx_cache WHERE key LIKE ?", prefix+"%").Scan(&saved) != nil || saved == 0 {
		return time.Time{}
	}
	return time.Unix(saved, 0)
}

func (h *handler) getTdx(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/tdx/bike" {
		return false
	}
	if !keyOn("tdx") {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "交通資料未啟用", "off": true})
		return true
	}
	v, _ := feedBike.peek()
	routes, _ := v.([]bikeRoute)
	var bb [4]float64
	b := strings.Split(r.URL.Query().Get("bbox"), ",")
	useBox := len(b) == 4
	for i := 0; useBox && i < 4; i++ {
		f, err := strconv.ParseFloat(b[i], 64)
		useBox = err == nil
		bb[i] = f
	}
	out := []bikeRoute{}
	for _, rt := range routes {
		if !useBox || (rt.Box[0] <= bb[2] && rt.Box[2] >= bb[0] && rt.Box[1] <= bb[3] && rt.Box[3] >= bb[1]) {
			out = append(out, rt)
		}
	}
	w.Header().Set("Cache-Control", "no-cache")
	writeJSON(w, http.StatusOK, map[string]any{"routes": out, "loading": v == nil})
	return true
}
