package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// google.go：Google 地圖補位——Google 底圖與疊加層（瀏覽器以 Map Tiles API 直連）、地點搜尋（Places API (New)，
// 伺服器代打，金鑰不出伺服器）、街景（伺服器查中繼資料，畫面用 Maps Embed API）、地圖上某點的門牌地址與海拔
// （Geocoding、Elevation，伺服器代打）。
// 設定只有環境變數：GOOGLE_MAPS_KEY（瀏覽器金鑰：限本站網址，只開 Map Tiles API、Maps Embed API）、
// GOOGLE_SERVER_KEY（伺服器金鑰：限 VPS IP，只開 Places API (New)、Street View Static API、Geocoding API、
// Elevation API）、GOOGLE_OFF=1 全關。
// 沒設金鑰＝功能不出現。
//
// 絕不付費：Cloud Console 的每日配額是唯一的硬保證。本站另記用量（google_usage），任一計費項目達每日或每月
// 上限（月＝免費額度九成）即停用相依功能到隔日／下個月；Google 回配額或授權錯誤時，該功能暫停一小時。
// 伺服器代打的精確計數；瀏覽器直連的圖磚由前端回報（快取命中也算，只會多算）。Embed 與街景中繼資料免費無上限，不計。
var (
	googleBrowserKey = os.Getenv("GOOGLE_MAPS_KEY")
	googleServerKey  = os.Getenv("GOOGLE_SERVER_KEY")
	googleOff        = os.Getenv("GOOGLE_OFF") == "1"

	placesAPI     = "https://places.googleapis.com/v1"
	streetMetaAPI = "https://maps.googleapis.com/maps/api/streetview/metadata"
	geocodeAPI    = "https://maps.googleapis.com/maps/api/geocode/json"
	elevationAPI  = "https://maps.googleapis.com/maps/api/elevation/json"
	googleHTTP    = &http.Client{Timeout: 8 * time.Second}
)

// 計費項目的每日、每月上限。月上限＝每月免費額度的九成；日上限讓單日濫用只停一天，也是建議的 Cloud Console 每日配額。
var googleLimits = map[string][2]int{
	"tiles":        {3000, 90000}, // Map Tiles API 2D Map Tiles：每月免費 100,000
	"autocomplete": {300, 9000},   // Autocomplete Requests：每月免費 10,000（每次查詢都算，session 第 13 次起免費的不扣）
	"details":      {300, 9000},   // Place Details Essentials（location、viewport）：每月免費 10,000
	"geocode":      {300, 9000},   // Geocoding（反查門牌地址）：每月免費 10,000
	"elevation":    {150, 4500},   // Elevation（Pro 級）：每月免費只有 5,000，日上限 150（31 天 4,650）
}

var (
	googleMu     sync.Mutex
	googlePaused = map[string]time.Time{} // 功能 → 暫停到何時
	geoMinute    int64
	geoHits      = map[string]int{} // 本分鐘每個來源的請求數
)

var errGooglePaused = errors.New("google paused")

type geoState struct {
	Key        string `json:"key"`
	Tiles      bool   `json:"tiles"`
	Search     bool   `json:"search"`
	StreetView bool   `json:"streetview"`
	Address    bool   `json:"address"`
	Elevation  bool   `json:"elevation"`
}

// googlePeriods：Google 的日與月以太平洋時間切換；固定用 UTC-8（夏令時比 Google 晚一小時換日，偏保守）。
// prev 是上個月，更早的紀錄刪掉。
func googlePeriods(now time.Time) (day, month, prev string) {
	t := now.UTC().Add(-8 * time.Hour)
	first := time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, time.UTC)
	return t.Format("2006-01-02"), t.Format("2006-01"), first.AddDate(0, 0, -1).Format("2006-01")
}

// googleSpend：記下 n 次用量，回傳記完後是否仍在每日、每月上限內。
func googleSpend(sku string, n int) (bool, error) {
	day, month, prev := googlePeriods(time.Now())
	limit := googleLimits[sku]
	tx, err := appDB.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	ok := true
	for i, period := range []string{day, month} {
		var count int
		if err = tx.QueryRow(`INSERT INTO google_usage(period,sku,count) VALUES(?,?,?)
			ON CONFLICT(period,sku) DO UPDATE SET count=count+excluded.count RETURNING count`, period, sku, n).Scan(&count); err != nil {
			return false, err
		}
		ok = ok && count <= limit[i]
	}
	if _, err = tx.Exec("DELETE FROM google_usage WHERE period<?", prev); err != nil {
		return false, err
	}
	return ok, tx.Commit()
}

func googleUp(feature string) bool {
	googleMu.Lock()
	defer googleMu.Unlock()
	return time.Now().After(googlePaused[feature])
}

func googlePause(feature, why string) {
	googleMu.Lock()
	googlePaused[feature] = time.Now().Add(time.Hour)
	googleMu.Unlock()
	log.Printf("Google %s 暫停一小時：%s", feature, why)
}

// googleStatus：各功能目前能不能用。搜尋結果只能放在 Google 底圖上（條款），所以底圖停用時搜尋一起停。
func googleStatus() (geoState, error) {
	var st geoState
	day, month, _ := googlePeriods(time.Now())
	rows, err := appDB.Query("SELECT period,sku,count FROM google_usage WHERE period IN (?,?)", day, month)
	if err != nil {
		return st, err
	}
	defer rows.Close()
	used := map[string]int{}
	for rows.Next() {
		var period, sku string
		var count int
		if err = rows.Scan(&period, &sku, &count); err != nil {
			return st, err
		}
		used[period+"|"+sku] = count
	}
	if err = rows.Err(); err != nil {
		return st, err
	}
	under := func(sku string) bool {
		limit := googleLimits[sku]
		return used[day+"|"+sku] < limit[0] && used[month+"|"+sku] < limit[1]
	}
	st.Tiles = !googleOff && googleBrowserKey != "" && under("tiles") && googleUp("tiles")
	st.Search = st.Tiles && googleServerKey != "" && under("autocomplete") && under("details") && googleUp("places")
	st.StreetView = !googleOff && googleBrowserKey != "" && googleServerKey != "" && googleUp("streetview")
	st.Address = !googleOff && googleServerKey != "" && under("geocode") && googleUp("geocode")
	st.Elevation = !googleOff && googleServerKey != "" && under("elevation") && googleUp("elevation")
	if st.Tiles || st.StreetView {
		st.Key = googleBrowserKey
	}
	return st, nil
}

// geoAllow：每個來源每分鐘最多 60 次。經反向代理時取 CF-Connecting-IP，本機直連看 RemoteAddr。
func geoAllow(r *http.Request) bool {
	ip := r.Header.Get("CF-Connecting-IP")
	if ip == "" {
		ip, _, _ = net.SplitHostPort(r.RemoteAddr)
	}
	minute := time.Now().Unix() / 60
	googleMu.Lock()
	defer googleMu.Unlock()
	if minute != geoMinute {
		geoMinute = minute
		geoHits = map[string]int{}
	}
	geoHits[ip]++
	return geoHits[ip] <= 60
}

// googleDo：送出請求並解析 JSON。429／403（配額或授權）時暫停 feature 一小時。
func googleDo(req *http.Request, feature string, out any) error {
	resp, err := googleHTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode == http.StatusForbidden {
		googlePause(feature, fmt.Sprintf("HTTP %d %.300s", resp.StatusCode, body))
		return errGooglePaused
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP %d %.300s", resp.StatusCode, body)
	}
	return json.Unmarshal(body, out)
}

// geoOff：功能停用（額度用完或暫停）。off 讓前端在這次瀏覽中收起該功能。
func geoOff(w http.ResponseWriter, msg string) {
	writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": msg, "off": true})
}

func geoFail(w http.ResponseWriter, err error) {
	if errors.Is(err, errGooglePaused) {
		geoOff(w, "Google 服務暫停使用")
		return
	}
	log.Printf("Google 請求失敗：%v", err)
	writeErr(w, http.StatusBadGateway, "Google 服務暫時無法連線", nil)
}

// geoSpend：先記用量再代打；超過上限就不送出。
func geoSpend(w http.ResponseWriter, sku string) bool {
	ok, err := googleSpend(sku, 1)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return false
	}
	if !ok {
		geoOff(w, "Google 免費額度已用完，暫停使用")
	}
	return ok
}

// tokenOK：session token 與 place ID 只會是 URL 安全的 base64 字元。
func tokenOK(s string, max int) bool {
	if s == "" || len(s) > max {
		return false
	}
	for _, c := range s {
		if !(c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-' || c == '_') {
			return false
		}
	}
	return true
}

func geoPoint(q url.Values) (lat, lon float64, ok bool) {
	lat, err1 := strconv.ParseFloat(q.Get("lat"), 64)
	lon, err2 := strconv.ParseFloat(q.Get("lon"), 64)
	ok = err1 == nil && err2 == nil && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180 // NaN 比較為 false，一併擋下
	return
}

type latLng struct {
	Latitude  float64 `json:"latitude"`
	Longitude float64 `json:"longitude"`
}

// getGeo：GET /api/geo/status｜search｜place｜streetview｜here。
func (h *handler) getGeo(w http.ResponseWriter, r *http.Request, p string) bool {
	if !strings.HasPrefix(p, "/api/geo/") {
		return false
	}
	w.Header().Set("Cache-Control", "no-store")
	st, err := googleStatus()
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	q := r.URL.Query()
	switch p {
	case "/api/geo/status":
		writeJSON(w, 200, st)
	case "/api/geo/search", "/api/geo/place":
		session := q.Get("session")
		switch {
		case !tokenOK(session, 64):
			writeErr(w, 400, "搜尋工作階段不合法", nil)
		case !st.Search:
			geoOff(w, "Google 搜尋暫停使用")
		case !geoAllow(r):
			writeErr(w, 429, "查詢太頻繁，請稍候", nil)
		case p == "/api/geo/search":
			geoSearch(w, r, q, session)
		default:
			geoPlace(w, r, q, session)
		}
	case "/api/geo/streetview":
		lat, lon, ok := geoPoint(q)
		switch {
		case !ok:
			writeErr(w, 400, "經緯度不合法", nil)
		case !st.StreetView:
			geoOff(w, "Google 街景暫停使用")
		case !geoAllow(r):
			writeErr(w, 429, "查詢太頻繁，請稍候", nil)
		default:
			geoStreetView(w, r, lat, lon)
		}
	case "/api/geo/here":
		lat, lon, ok := geoPoint(q)
		switch {
		case !ok:
			writeErr(w, 400, "經緯度不合法", nil)
		case !st.Address && !st.Elevation:
			geoOff(w, "Google 地址與海拔暫停使用")
		case !geoAllow(r):
			writeErr(w, 429, "查詢太頻繁，請稍候", nil)
		default:
			geoHere(w, r, lat, lon, st)
		}
	default:
		writeErr(w, 404, "找不到", nil)
	}
	return true
}

// geoSearch：Autocomplete (New)，限臺灣、以地圖中心偏好附近結果。只取地點（不要查詢字串建議）。
func geoSearch(w http.ResponseWriter, r *http.Request, q url.Values, session string) {
	input := strings.TrimSpace(q.Get("q"))
	if n := utf8.RuneCountInString(input); n < 2 || n > 80 {
		writeErr(w, 400, "請輸入 2 到 80 個字", nil)
		return
	}
	body := map[string]any{"input": input, "sessionToken": session, "languageCode": "zh-TW", "regionCode": "tw", "includedRegionCodes": []string{"tw"}}
	if lat, lon, ok := geoPoint(q); ok {
		body["locationBias"] = map[string]any{"circle": map[string]any{"center": latLng{lat, lon}, "radius": 50000}}
	}
	if !geoSpend(w, "autocomplete") {
		return
	}
	payload, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, placesAPI+"/places:autocomplete", bytes.NewReader(payload))
	if err != nil {
		geoFail(w, err)
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Goog-Api-Key", googleServerKey)
	req.Header.Set("X-Goog-FieldMask", "suggestions.placePrediction.placeId,suggestions.placePrediction.structuredFormat")
	var out struct {
		Suggestions []struct {
			PlacePrediction *struct {
				PlaceID          string `json:"placeId"`
				StructuredFormat struct {
					MainText      struct{ Text string } `json:"mainText"`
					SecondaryText struct{ Text string } `json:"secondaryText"`
				} `json:"structuredFormat"`
			} `json:"placePrediction"`
		} `json:"suggestions"`
	}
	if err = googleDo(req, "places", &out); err != nil {
		geoFail(w, err)
		return
	}
	items := []map[string]string{}
	for _, s := range out.Suggestions {
		if pp := s.PlacePrediction; pp != nil && pp.PlaceID != "" {
			items = append(items, map[string]string{"id": pp.PlaceID, "main": pp.StructuredFormat.MainText.Text, "sub": pp.StructuredFormat.SecondaryText.Text})
		}
	}
	writeJSON(w, 200, map[string]any{"items": items})
}

// geoPlace：Place Details (New) 只要 location、viewport（Essentials），結束這次搜尋的 session。
func geoPlace(w http.ResponseWriter, r *http.Request, q url.Values, session string) {
	id := q.Get("id")
	if !tokenOK(id, 300) {
		writeErr(w, 400, "地點代碼不合法", nil)
		return
	}
	if !geoSpend(w, "details") {
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, placesAPI+"/places/"+id+"?languageCode=zh-TW&regionCode=tw&sessionToken="+session, nil)
	if err != nil {
		geoFail(w, err)
		return
	}
	req.Header.Set("X-Goog-Api-Key", googleServerKey)
	req.Header.Set("X-Goog-FieldMask", "location,viewport")
	var out struct {
		Location latLng `json:"location"`
		Viewport struct {
			Low  latLng `json:"low"`
			High latLng `json:"high"`
		} `json:"viewport"`
	}
	if err = googleDo(req, "places", &out); err != nil {
		geoFail(w, err)
		return
	}
	res := map[string]any{"lat": out.Location.Latitude, "lon": out.Location.Longitude}
	if v := out.Viewport; v.Low != v.High {
		res["box"] = []float64{v.Low.Latitude, v.Low.Longitude, v.High.Latitude, v.High.Longitude}
	}
	writeJSON(w, 200, res)
}

// geoStreetView：附近一百公尺內的戶外街景。沒有就回空 pano，前端提示；全景代碼不儲存（條款）。
func geoStreetView(w http.ResponseWriter, r *http.Request, lat, lon float64) {
	u := streetMetaAPI + "?location=" + strconv.FormatFloat(lat, 'f', 6, 64) + "," + strconv.FormatFloat(lon, 'f', 6, 64) +
		"&radius=100&source=outdoor&key=" + url.QueryEscape(googleServerKey)
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, u, nil)
	if err != nil {
		geoFail(w, err)
		return
	}
	var out struct {
		Status   string `json:"status"`
		PanoID   string `json:"pano_id"`
		Date     string `json:"date"`
		Location struct {
			Lat float64 `json:"lat"`
			Lng float64 `json:"lng"`
		} `json:"location"`
	}
	if err = googleDo(req, "streetview", &out); err != nil {
		geoFail(w, err)
		return
	}
	switch out.Status {
	case "OK":
		writeJSON(w, 200, map[string]any{"pano": out.PanoID, "lat": out.Location.Lat, "lon": out.Location.Lng, "date": out.Date})
	case "ZERO_RESULTS", "NOT_FOUND":
		writeJSON(w, 200, map[string]any{"pano": ""})
	case "OVER_QUERY_LIMIT", "REQUEST_DENIED":
		googlePause("streetview", out.Status)
		geoOff(w, "Google 街景暫停使用")
	default:
		geoFail(w, fmt.Errorf("街景中繼資料 %s", out.Status))
	}
}

// geoHere：地圖上某點的門牌地址（Geocoding 反查）與海拔（Elevation），各自先記帳再代打。
// 某一項到上限或被 Google 暫停時回 address_off／elevation_off，前端這次瀏覽就不再問那一項；
// 另一項照常回。地址與海拔都不儲存（條款）。
func geoHere(w http.ResponseWriter, r *http.Request, lat, lon float64, st geoState) {
	at := strconv.FormatFloat(lat, 'f', 6, 64) + "," + strconv.FormatFloat(lon, 'f', 6, 64)
	res := map[string]any{}
	for _, it := range []struct {
		on        bool
		sku, name string
		get       func() (any, error)
	}{
		{st.Address, "geocode", "address", func() (any, error) { return geoAddress(r, at) }},
		{st.Elevation, "elevation", "elevation", func() (any, error) { return geoElevation(r, at) }},
	} {
		if !it.on {
			continue
		}
		ok, err := googleSpend(it.sku, 1)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return
		}
		if !ok {
			res[it.name+"_off"] = true
			continue
		}
		v, err := it.get()
		switch {
		case errors.Is(err, errGooglePaused):
			res[it.name+"_off"] = true
		case err != nil:
			log.Printf("Google %s 失敗：%v", it.sku, err)
		case v != nil:
			res[it.name] = v
		}
	}
	writeJSON(w, 200, res)
}

// geoStatus：Geocoding／Elevation 回應裡的 status。配額或授權問題暫停該項一小時。
func geoStatus(sku, status, msg string) error {
	switch status {
	case "OK", "ZERO_RESULTS":
		return nil
	case "OVER_QUERY_LIMIT", "OVER_DAILY_LIMIT", "REQUEST_DENIED":
		googlePause(sku, status+" "+msg)
		return errGooglePaused
	}
	return fmt.Errorf("%s %s", status, msg)
}

// geoAddress：反查最精確、而且不是 Plus Code 的地址；去掉開頭的郵遞區號與「台灣」。沒有就回 nil。
func geoAddress(r *http.Request, at string) (any, error) {
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, geocodeAPI+"?latlng="+at+"&language=zh-TW&region=tw&key="+url.QueryEscape(googleServerKey), nil)
	if err != nil {
		return nil, err
	}
	var out struct {
		Status  string `json:"status"`
		Message string `json:"error_message"`
		Results []struct {
			Address string   `json:"formatted_address"`
			Types   []string `json:"types"`
		} `json:"results"`
	}
	if err = googleDo(req, "geocode", &out); err != nil {
		return nil, err
	}
	if err = geoStatus("geocode", out.Status, out.Message); err != nil {
		return nil, err
	}
	for _, x := range out.Results {
		plus := false
		for _, t := range x.Types {
			plus = plus || t == "plus_code"
		}
		if a := strings.TrimPrefix(strings.TrimLeft(x.Address, "0123456789"), "台灣"); !plus && a != "" {
			return a, nil
		}
	}
	return nil, nil
}

// geoElevation：海拔（公尺，一位小數）。
func geoElevation(r *http.Request, at string) (any, error) {
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, elevationAPI+"?locations="+at+"&key="+url.QueryEscape(googleServerKey), nil)
	if err != nil {
		return nil, err
	}
	var out struct {
		Status  string `json:"status"`
		Message string `json:"error_message"`
		Results []struct {
			Elevation float64 `json:"elevation"`
		} `json:"results"`
	}
	if err = googleDo(req, "elevation", &out); err != nil {
		return nil, err
	}
	if err = geoStatus("elevation", out.Status, out.Message); err != nil || len(out.Results) == 0 {
		return nil, err
	}
	return math.Round(out.Results[0].Elevation*10) / 10, nil
}

// postGeo：POST /api/geo/usage｛tiles: n｝前端回報直連 Google 的圖磚數（sendBeacon，匿名）。
func (h *handler) postGeo(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/geo/usage" {
		return false
	}
	m, ok := readJSON(r, 256)
	n, _ := m["tiles"].(float64)
	if !ok || n < 1 || n > 2000 || n != math.Trunc(n) {
		writeErr(w, 400, "用量格式不合法", nil)
		return true
	}
	if !geoAllow(r) {
		writeErr(w, 429, "回報太頻繁，請稍候", nil)
		return true
	}
	if _, err := googleSpend("tiles", int(n)); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	w.WriteHeader(http.StatusNoContent)
	return true
}
