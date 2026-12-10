package main

// cwa.go：中央氣象署開放資料（要會員金鑰 CWA_KEY；沒有金鑰時這些端點回 503，前端不顯示相依的圖層與列）。
// 金鑰只在伺服器；雷達圖是氣象署給的公開檔案，由本站存最近一小時的每一張再提供（氣象署只放最新一張）。
//   GET /api/gov/rain        雨量站（1,336 站，含水利署與水保署的站，每 10 分鐘）
//   GET /api/cwa/radar       雷達回波（透明底圖，每 10 分鐘）的時間軸；/api/cwa/radar/{時間} 是那一張圖
//   GET /api/cwa/forecast?town=鄉鎮代碼  鄉鎮未來三天預報（縣市資料集一小時抓一次）
//   GET /api/cwa/tide?lat=&lon=  15 公里內最近的潮汐預報地點，今天與明天的滿潮、乾潮

import (
	"errors"
	"math"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const cwaAPI = "https://opendata.cwa.gov.tw/"

func cwaKey() string   { return strings.TrimSpace(os.Getenv("CWA_KEY")) }
func moenvKey() string { return strings.TrimSpace(os.Getenv("MOENV_KEY")) }

var errNoKey = errors.New("沒有設定金鑰")

func cwaJSON(path string, q url.Values, limit int64, v any) error {
	k := cwaKey()
	if k == "" {
		return errNoKey
	}
	if q == nil {
		q = url.Values{}
	}
	q.Set("Authorization", k)
	q.Set("format", "JSON")
	return govJSON(cwaAPI+path+"?"+q.Encode(), limit, v)
}

// ---- 雨量站：[站號, 站名, 緯度, 經度, 10 分鐘, 1 小時, 3 小時, 24 小時, 本日累積, 觀測時間, 縣市鄉鎮, 維護單位]（毫米；負值＝儀器異常，給 null） ----

var feedRain = &feed{name: "CwaRain", ttl: 10 * time.Minute, load: func() (any, error) {
	type amount struct {
		Precipitation any `json:"Precipitation"`
	}
	var d struct {
		Records struct {
			Station []struct {
				StationName string
				StationId   string
				Maintainer  string
				ObsTime     struct{ DateTime string }
				GeoInfo     struct {
					Coordinates []struct {
						CoordinateName string
						Lat            any `json:"StationLatitude"`
						Lon            any `json:"StationLongitude"`
					}
					CountyName, TownName string
				}
				RainfallElement struct {
					Now       amount
					Past10Min amount
					Past1hr   amount
					Past3hr   amount
					Past24hr  amount
				}
			}
		} `json:"records"`
	}
	if err := cwaJSON("api/v1/rest/datastore/O-A0002-001", nil, 8<<20, &d); err != nil {
		return nil, err
	}
	mm := func(a amount) any {
		if v, ok := num(a.Precipitation); ok && v >= 0 {
			return v
		}
		return nil
	}
	rows := [][]any{}
	for _, s := range d.Records.Station {
		var lat, lon float64
		for _, c := range s.GeoInfo.Coordinates {
			if c.CoordinateName == "WGS84" {
				lat, _ = num(c.Lat)
				lon, _ = num(c.Lon)
			}
		}
		if !inTaiwan(lat, lon) {
			continue
		}
		r := s.RainfallElement
		rows = append(rows, []any{s.StationId, s.StationName, round5(lat), round5(lon), mm(r.Past10Min), mm(r.Past1hr), mm(r.Past3hr), mm(r.Past24hr), mm(r.Now),
			s.ObsTime.DateTime, s.GeoInfo.CountyName + s.GeoInfo.TownName, s.Maintainer})
	}
	if len(rows) == 0 {
		return nil, errors.New("氣象署雨量站沒有資料")
	}
	return rows, nil
}}

// ---- 雷達回波：O-A0058-006（臺灣鄰近地區、透明底圖，3600×3600，經度 118–124、緯度 20.5–26.5 的等距經緯度格） ----

type radarFrame struct {
	key string // 20261013T0440
	at  string // 2026-10-13T04:40:00+08:00
	png []byte
}

var radarMu sync.Mutex
var radarFrames []radarFrame // 由舊到新，最多一小時

const radarKeep = 7

var feedRadar = &feed{name: "CwaRadar", ttl: 5 * time.Minute, load: func() (any, error) {
	var d struct {
		Open struct {
			Dataset struct {
				Resource struct {
					URL string `json:"ProductURL"`
				} `json:"resource"`
				DateTime string `json:"DateTime"`
			} `json:"dataset"`
		} `json:"cwaopendata"`
	}
	if err := cwaJSON("fileapi/v1/opendataapi/O-A0058-006", nil, 1<<20, &d); err != nil {
		return nil, err
	}
	t, err := time.Parse(time.RFC3339, d.Open.Dataset.DateTime)
	u := d.Open.Dataset.Resource.URL
	if err != nil || !strings.HasPrefix(u, "https://") {
		return nil, errors.New("雷達回波的資料格式不符")
	}
	key := t.In(taipei).Format("20060102T1504")
	radarMu.Lock()
	have := len(radarFrames) > 0 && radarFrames[len(radarFrames)-1].key == key
	radarMu.Unlock()
	if !have {
		png, err := govGet(u, 8<<20)
		if err != nil {
			return nil, err
		}
		if !strings.HasPrefix(string(png[:min(len(png), 8)]), "\x89PNG") {
			return nil, errors.New("雷達回波不是 PNG")
		}
		radarMu.Lock()
		radarFrames = append(radarFrames, radarFrame{key, t.In(taipei).Format(time.RFC3339), png})
		sort.Slice(radarFrames, func(i, j int) bool { return radarFrames[i].key < radarFrames[j].key })
		if n := len(radarFrames); n > radarKeep {
			radarFrames = append([]radarFrame(nil), radarFrames[n-radarKeep:]...)
		}
		radarMu.Unlock()
	}
	return key, nil
}}

func (h *handler) getCwa(w http.ResponseWriter, r *http.Request, p string) bool {
	rest, ok := strings.CutPrefix(p, "/api/cwa/")
	if !ok {
		return false
	}
	if cwaKey() == "" {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "氣象資料未啟用", "off": true})
		return true
	}
	switch {
	case rest == "radar":
		feedRadar.get()
		radarMu.Lock()
		frames := make([]map[string]string, 0, len(radarFrames))
		for _, f := range radarFrames {
			frames = append(frames, map[string]string{"at": f.at, "url": "/api/cwa/radar/" + f.key})
		}
		radarMu.Unlock()
		w.Header().Set("Cache-Control", "no-cache")
		writeJSON(w, http.StatusOK, map[string]any{"bounds": [][2]float64{{20.5, 118}, {26.5, 124}}, "frames": frames})
	case strings.HasPrefix(rest, "radar/"):
		key := strings.TrimPrefix(rest, "radar/")
		radarMu.Lock()
		var png []byte
		for _, f := range radarFrames {
			if f.key == key {
				png = f.png
			}
		}
		radarMu.Unlock()
		if png == nil {
			writeErr(w, http.StatusNotFound, "沒有這張雷達圖", nil)
			return true
		}
		w.Header().Set("Content-Type", "image/png")
		w.Header().Set("Cache-Control", "public, max-age=86400, immutable") // 每張以時間為名，內容不會變
		_, _ = w.Write(png)
	case rest == "forecast":
		getForecast(w, r)
	case rest == "tide": // 最近的潮汐預報地點（15 公里內）
		lat, err1 := strconv.ParseFloat(r.URL.Query().Get("lat"), 64)
		lon, err2 := strconv.ParseFloat(r.URL.Query().Get("lon"), 64)
		if err1 != nil || err2 != nil || !inTaiwan(lat, lon) {
			writeErr(w, http.StatusBadRequest, "經緯度不合法", nil)
			return true
		}
		v, _ := feedTide.peek()
		places, _ := v.([]tidePlace)
		var best *tidePlace
		bd := 15000.0
		for i := range places {
			if d := haversineM(lat, lon, places[i].Lat, places[i].Lon); d <= bd {
				best, bd = &places[i], d
			}
		}
		w.Header().Set("Cache-Control", "no-cache")
		if best == nil {
			writeJSON(w, http.StatusOK, map[string]any{"loading": v == nil})
			return true
		}
		writeJSON(w, http.StatusOK, map[string]any{"name": best.Name, "dist": math.Round(bd), "days": best.Days})
	default:
		writeErr(w, http.StatusNotFound, "沒有這項資料", nil)
	}
	return true
}

// ---- 潮汐預報（F-A0021-001，沿海 266 處未來一個月，每天抓一次）：只留今天與明天，給「這裡是哪裡」（離海岸 15 公里內） ----

type tideEvent struct {
	At   string `json:"at"`
	Tide string `json:"tide"` // 滿潮／乾潮
	H    any    `json:"h"`    // 相對當地平均海水面（公分）
}

type tideDay struct {
	Date   string      `json:"date"`
	Range  string      `json:"range"` // 大／中／小（潮差）
	Events []tideEvent `json:"events"`
}

type tidePlace struct {
	Name     string
	Lat, Lon float64
	Days     []tideDay
}

var feedTide = &feed{name: "CwaTide", ttl: 6 * time.Hour, load: func() (any, error) {
	var d struct {
		Records struct {
			TideForecasts []struct {
				Location struct {
					LocationName        string
					Latitude, Longitude any
					TimePeriods         struct {
						Daily []struct {
							Date      string
							TideRange string
							Time      []struct {
								DateTime    string
								Tide        string
								TideHeights struct {
									AboveLocalMSL any
								}
							}
						}
					}
				}
			}
		} `json:"records"`
	}
	if err := cwaJSON("api/v1/rest/datastore/F-A0021-001", nil, 32<<20, &d); err != nil {
		return nil, err
	}
	now := time.Now().In(taipei)
	keep := map[string]bool{now.Format("2006-01-02"): true, now.Add(24 * time.Hour).Format("2006-01-02"): true}
	places := []tidePlace{}
	for _, f := range d.Records.TideForecasts {
		l := f.Location
		lat, ok1 := num(l.Latitude)
		lon, ok2 := num(l.Longitude)
		if !ok1 || !ok2 || !inTaiwan(lat, lon) {
			continue
		}
		p := tidePlace{Name: l.LocationName, Lat: lat, Lon: lon}
		for _, day := range l.TimePeriods.Daily {
			if !keep[day.Date] {
				continue
			}
			td := tideDay{Date: day.Date, Range: day.TideRange, Events: []tideEvent{}}
			for _, t := range day.Time {
				td.Events = append(td.Events, tideEvent{t.DateTime, t.Tide, t.TideHeights.AboveLocalMSL})
			}
			p.Days = append(p.Days, td)
		}
		sort.Slice(p.Days, func(i, j int) bool { return p.Days[i].Date < p.Days[j].Date })
		if len(p.Days) > 0 {
			places = append(places, p)
		}
	}
	if len(places) == 0 {
		return nil, errors.New("沒有潮汐預報")
	}
	return places, nil
}}

// ---- 鄉鎮預報：F-D0047 的縣市「未來 3 天」資料集（每 3 小時一段），以鄉鎮代碼（國土測繪中心 townCode 同一套）取出 ----
// 縣市代碼 → 資料集編號，取自氣象署開放資料的資料集清單（F-D0047-001～085 的奇數是各縣市未來 3 天）。

var cwaTownSets = map[string]string{
	"10002": "001", "68000": "005", "10004": "009", "10005": "013", "10007": "017", "10008": "021", "10009": "025", "10010": "029",
	"10013": "033", "10014": "037", "10015": "041", "10016": "045", "10017": "049", "10018": "053", "10020": "057", "63000": "061",
	"64000": "065", "65000": "069", "66000": "073", "67000": "077", "09007": "081", "09020": "085",
}

type forecastSlot struct {
	From, To string
	Weather  string
	Desc     string
	PoP      any
}

var forecastMu sync.Mutex
var forecastFeeds = map[string]*feed{}

func countyForecast(set string) *feed {
	forecastMu.Lock()
	defer forecastMu.Unlock()
	f := forecastFeeds[set]
	if f == nil {
		f = &feed{name: "CwaForecast" + set, ttl: time.Hour, load: func() (any, error) {
			var d struct {
				Records struct {
					Locations []struct {
						Location []struct {
							Geocode        string
							WeatherElement []struct {
								ElementName string
								Time        []struct {
									StartTime    string
									EndTime      string
									ElementValue []map[string]string
								}
							}
						}
					}
				} `json:"records"`
			}
			q := url.Values{"ElementName": {"天氣現象,3小時降雨機率,天氣預報綜合描述"}}
			if err := cwaJSON("api/v1/rest/datastore/F-D0047-"+set, q, 16<<20, &d); err != nil {
				return nil, err
			}
			towns := map[string][]forecastSlot{}
			for _, ls := range d.Records.Locations {
				for _, l := range ls.Location {
					slots := map[string]*forecastSlot{}
					var order []string
					for _, e := range l.WeatherElement {
						for _, t := range e.Time {
							s := slots[t.StartTime]
							if s == nil {
								s = &forecastSlot{From: t.StartTime, To: t.EndTime}
								slots[t.StartTime] = s
								order = append(order, t.StartTime)
							}
							if len(t.ElementValue) == 0 {
								continue
							}
							v := t.ElementValue[0]
							switch e.ElementName {
							case "天氣現象":
								s.Weather = v["Weather"]
							case "3小時降雨機率":
								if p, ok := num(v["ProbabilityOfPrecipitation"]); ok {
									s.PoP = p
								}
							case "天氣預報綜合描述":
								s.Desc = v["WeatherDescription"]
							}
						}
					}
					sort.Strings(order)
					list := make([]forecastSlot, 0, len(order))
					for _, k := range order {
						list = append(list, *slots[k])
					}
					towns[l.Geocode] = list
				}
			}
			if len(towns) == 0 {
				return nil, errors.New("預報沒有鄉鎮")
			}
			return towns, nil
		}}
		forecastFeeds[set] = f
	}
	return f
}

// getForecast：GET /api/cwa/forecast?town=63000050 → {town, slots:[{from, to, weather, desc, pop}]}（已過的時段略過）。
func getForecast(w http.ResponseWriter, r *http.Request) {
	town := strings.TrimSpace(r.URL.Query().Get("town"))
	if len(town) != 8 {
		writeErr(w, http.StatusBadRequest, "鄉鎮代碼不合法", nil)
		return
	}
	set, ok := cwaTownSets[town[:5]]
	if !ok {
		writeErr(w, http.StatusNotFound, "沒有這個縣市的預報", nil)
		return
	}
	v, _, err := countyForecast(set).get()
	towns, _ := v.(map[string][]forecastSlot)
	slots, ok := towns[town]
	if !ok {
		if err != nil {
			writeErr(w, http.StatusServiceUnavailable, "預報暫時無法取得", nil)
		} else {
			writeErr(w, http.StatusNotFound, "沒有這個鄉鎮的預報", nil)
		}
		return
	}
	now := time.Now()
	out := []map[string]any{}
	for _, s := range slots {
		if end, err := time.Parse(time.RFC3339, s.To); err == nil && !end.After(now) {
			continue // 已經過了的時段
		}
		out = append(out, map[string]any{"from": s.From, "to": s.To, "weather": s.Weather, "desc": s.Desc, "pop": s.PoP})
		if len(out) == 8 { // 未來 24 小時
			break
		}
	}
	w.Header().Set("Cache-Control", "no-cache")
	writeJSON(w, http.StatusOK, map[string]any{"town": town, "slots": out})
}
