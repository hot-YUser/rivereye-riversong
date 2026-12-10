package main

// eco.go：生態與人文。
//   GET /api/eco/near?lat=&lon=  一公里內的物種紀錄（臺灣生物多樣性資訊聯盟 TBIA，免金鑰、座標模糊化；不開放跨來源，由伺服器代查，
//                                依 0.01° 格子快取一天）：最常記錄的物種、保育類、魚類
//   GET /api/eco/fishban?river=  各縣市封溪護漁公告（農業部，溪名或範圍文字提到這條河的）
//   GET /api/gov/spots           河岸景點（交通部觀光署景點資料，每天更新的 zip；只留離河道 300 公尺內的）

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// ---- TBIA ----

// tbiaAPI 在 knobs.go（測試換成本機假服務）

type tbiaRec struct {
	Name      string `json:"common_name_c"`
	Sci       string `json:"scientificName"`
	SourceSci string `json:"sourceScientificName"`
	Class     string `json:"class_c"`
}

func tbiaQuery(lat, lon float64, extra url.Values) (int, []tbiaRec, error) {
	q := url.Values{"circle": {fmt.Sprintf("%.4f,%.4f,1", lon, lat)}, "limit": {"1000"}}
	for k, v := range extra {
		q[k] = v
	}
	var d struct {
		Meta struct {
			Total int `json:"total"`
		} `json:"meta"`
		Data []tbiaRec `json:"data"`
	}
	if err := govJSON(tbiaAPI+"?"+q.Encode(), 16<<20, &d); err != nil {
		return 0, nil, err
	}
	return d.Meta.Total, d.Data, nil
}

type speciesCount struct {
	Name  string `json:"name"`
	Sci   string `json:"sci"`
	Class string `json:"class,omitempty"`
	N     int    `json:"n"`
}

// tally：依物種（學名）計數，多的在前；沒有中文名的用學名。
func tally(recs []tbiaRec, limit int) []speciesCount {
	by := map[string]*speciesCount{}
	var order []string
	for _, r := range recs {
		sci := r.Sci
		if sci == "" {
			sci = r.SourceSci
		}
		if sci == "" {
			continue
		}
		s := by[sci]
		if s == nil {
			name := r.Name
			if name == "" {
				name = sci
			}
			s = &speciesCount{Name: name, Sci: sci, Class: r.Class}
			by[sci] = s
			order = append(order, sci)
		}
		s.N++
	}
	out := make([]speciesCount, 0, len(order))
	for _, k := range order {
		out = append(out, *by[k])
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].N > out[j].N })
	if len(out) > limit {
		out = out[:limit]
	}
	return out
}

type ecoNear struct {
	Records   int            `json:"records"` // 一公里內的紀錄筆數（全部）
	Species   int            `json:"species"` // 最近一千筆裡的物種數
	Top       []speciesCount `json:"top"`
	Protected []speciesCount `json:"protected"`
	Fish      []speciesCount `json:"fish"`
	at        time.Time
}

var ecoMu sync.Mutex
var ecoCache = map[string]*ecoNear{}

func ecoAt(lat, lon float64) (*ecoNear, error) {
	key := fmt.Sprintf("%.2f,%.2f", lat, lon)
	ecoMu.Lock()
	if e := ecoCache[key]; e != nil && time.Since(e.at) < 24*time.Hour {
		ecoMu.Unlock()
		return e, nil
	}
	ecoMu.Unlock()
	clat, _ := strconv.ParseFloat(key[:strings.Index(key, ",")], 64) // 以格子中心查，同一格的人看到同一份
	clon, _ := strconv.ParseFloat(key[strings.Index(key, ",")+1:], 64)
	total, all, err := tbiaQuery(clat, clon, nil)
	if err != nil {
		return nil, err
	}
	_, prot, err := tbiaQuery(clat, clon, url.Values{"isProtected": {"true"}, "limit": {"300"}})
	if err != nil {
		return nil, err
	}
	_, fish, err := tbiaQuery(clat, clon, url.Values{"bioGroup": {"魚類"}, "limit": {"300"}})
	if err != nil {
		return nil, err
	}
	e := &ecoNear{Records: total, Species: len(tally(all, 1<<30)), Top: tally(all, 12), Protected: tally(prot, 12), Fish: tally(fish, 12), at: time.Now()}
	ecoMu.Lock()
	if len(ecoCache) > 5000 {
		ecoCache = map[string]*ecoNear{} // 上限：不讓快取無限長大
	}
	ecoCache[key] = e
	ecoMu.Unlock()
	return e, nil
}

// ---- 封溪護漁（農業部）----

var feedFishBan = &feed{name: "FishBan", ttl: 24 * time.Hour, load: func() (any, error) {
	var list []map[string]any
	if err := govJSON("https://data.moa.gov.tw/Service/OpenData/DataFileService.aspx?UnitId=H99&IsTransData=1", 4<<20, &list); err != nil {
		return nil, err
	}
	if len(list) == 0 {
		return nil, errors.New("沒有封溪護漁資料")
	}
	return list, nil
}}

// ---- 河岸景點（觀光署）：[景點代碼, 名稱, 緯度, 經度, 圖片網址, 簡介, 縣市鄉鎮, 河川, 離河道公尺] ----

var feedSpots = &feed{name: "Spots", ttl: 24 * time.Hour, load: func() (any, error) {
	b, err := govGet("https://media.taiwan.net.tw/XMLReleaseAll_public/v2.0/Zh_tw/Attraction-json.zip", 32<<20)
	if err != nil {
		return nil, err
	}
	zr, err := zip.NewReader(bytes.NewReader(b), int64(len(b)))
	if err != nil {
		return nil, err
	}
	var d struct {
		Attractions []struct {
			ID          string `json:"AttractionID"`
			Name        string `json:"AttractionName"`
			Description string
			Lat         float64                     `json:"PositionLat"`
			Lon         float64                     `json:"PositionLon"`
			Address     struct{ City, Town string } `json:"PostalAddress"`
			Images      []struct{ URL string }
		}
	}
	for _, f := range zr.File {
		if f.Name != "AttractionList.json" {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			return nil, err
		}
		raw, err := io.ReadAll(io.LimitReader(rc, 128<<20))
		rc.Close()
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal(bytes.TrimPrefix(raw, []byte("\xef\xbb\xbf")), &d); err != nil {
			return nil, err
		}
	}
	gisLoad()
	rows := [][]any{}
	for _, a := range d.Attractions {
		if !inTaiwan(a.Lat, a.Lon) {
			continue
		}
		x, y := gisTo3826(a.Lat, a.Lon)
		river, dist := nearestRiver(x, y)
		if river == "" || dist < 0 || dist > 300 {
			continue
		}
		img := ""
		if len(a.Images) > 0 && strings.HasPrefix(a.Images[0].URL, "https://") {
			img = a.Images[0].URL
		}
		desc := strings.Join(strings.Fields(a.Description), " ")
		if utf8.RuneCountInString(desc) > 160 {
			desc = string([]rune(desc)[:160]) + "…"
		}
		rows = append(rows, []any{a.ID, a.Name, round5(a.Lat), round5(a.Lon), img, desc, a.Address.City + a.Address.Town, river, math.Round(dist)})
	}
	if len(rows) == 0 {
		return nil, errors.New("沒有河岸景點")
	}
	return rows, nil
}}

func (h *handler) getEco(w http.ResponseWriter, r *http.Request, p string) bool {
	rest, ok := strings.CutPrefix(p, "/api/eco/")
	if !ok {
		return false
	}
	switch rest {
	case "near":
		lat, err1 := strconv.ParseFloat(r.URL.Query().Get("lat"), 64)
		lon, err2 := strconv.ParseFloat(r.URL.Query().Get("lon"), 64)
		if err1 != nil || err2 != nil || !inTaiwan(lat, lon) {
			writeErr(w, http.StatusBadRequest, "經緯度不合法", nil)
			return true
		}
		e, err := ecoAt(lat, lon)
		if err != nil {
			writeErr(w, http.StatusServiceUnavailable, "物種資料暫時無法取得", nil)
			return true
		}
		w.Header().Set("Cache-Control", "public, max-age=3600")
		writeJSON(w, http.StatusOK, e)
	case "fishban":
		river := strings.TrimSpace(r.URL.Query().Get("river"))
		items := []map[string]string{}
		if utf8.RuneCountInString(river) >= 2 {
			v, _, _ := feedFishBan.get()
			list, _ := v.([]map[string]any)
			for _, b := range list {
				if strings.Contains(str(b["溪流名稱"]), river) || strings.Contains(str(b["封溪範圍"]), river) {
					items = append(items, map[string]string{"county": str(b["公告縣市"]), "area": str(b["地區"]), "stream": str(b["溪流名稱"]),
						"range": str(b["封溪範圍"]), "period": str(b["封溪時間"])})
				}
			}
		}
		w.Header().Set("Cache-Control", "no-cache")
		writeJSON(w, http.StatusOK, map[string]any{"items": items})
	default:
		writeErr(w, http.StatusNotFound, "沒有這項資料", nil)
	}
	return true
}
