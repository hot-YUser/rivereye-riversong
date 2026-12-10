package main

// context.go：回報送出時當下的環境快照（能推導就不讓人填）。寫入成功後在背景算、更新 reports.context（JSON），不拖慢送件：
// 最近的水位站與警戒狀態、雨量站、河川水質測站、生效中且影響這個鄉鎮的示警、兩公里內的放流口數（不含事業名稱，名稱只在後台查）。
// 只用已在記憶體的資料（feed 的 peek；即時水位沒有值時會等一次），加上國土測繪中心的鄉鎮查詢（比對示警）。來源沒有資料就略過那一項。

import (
	"encoding/json"
	"log"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type envSnap struct {
	At      string     `json:"at"`
	Water   *envWater  `json:"water,omitempty"`
	Rain    *envRain   `json:"rain,omitempty"`
	RPI     *envRPI    `json:"rpi,omitempty"`
	Alerts  []envAlert `json:"alerts,omitempty"`
	Outlets *envOutlet `json:"outlets,omitempty"`
}

type envWater struct {
	Station string  `json:"station"`
	Dist    float64 `json:"dist"`
	Level   any     `json:"level"`
	State   string  `json:"state"` // 1／2／3＝達到該級警戒、ok、none（暫無即時資料）
	At      string  `json:"at,omitempty"`
}

type envRain struct {
	Station string  `json:"station"`
	Dist    float64 `json:"dist"`
	H1      any     `json:"h1"`
	H24     any     `json:"h24"`
	At      string  `json:"at,omitempty"`
}

type envRPI struct {
	Station string  `json:"station"`
	Dist    float64 `json:"dist"`
	Value   any     `json:"value"`
	Date    string  `json:"date"`
}

type envAlert struct {
	Title string `json:"title"`
	Event string `json:"event"`
	Level string `json:"level"`
}

type envOutlet struct {
	N         int `json:"n"`
	Penalized int `json:"penalized"` // 近三年曾因水污染被裁處的
}

// nearestRow：精簡陣列（[2]、[3] 是緯度、經度）裡最近、且在 max 公尺內的一列。
func nearestRow(rows [][]any, lat, lon, max float64) ([]any, float64) {
	var best []any
	bd := max
	for _, r := range rows {
		la, ok1 := r[2].(float64)
		lo, ok2 := r[3].(float64)
		if !ok1 || !ok2 {
			continue
		}
		if d := haversineM(lat, lon, la, lo); d <= bd {
			best, bd = r, d
		}
	}
	return best, math.Round(bd)
}

var townCodeRe = regexp.MustCompile(`<townCode>(\d+)</townCode>`)
var ctyCodeRe = regexp.MustCompile(`<ctyCode>(\d+)</ctyCode>`)

func buildSnap(lat, lon float64) envSnap {
	s := envSnap{At: time.Now().In(taipei).Format("2006-01-02T15:04:05-07:00")}
	db := appDB
	x, y := gisTo3826(lat, lon)

	if sid, name, river, d := hydroNear(db, "wl", x, y); sid != "" && d >= 0 && d <= 20000 {
		levels, _, _ := liveLevels()
		w := &envWater{Station: name, Dist: math.Round(d), State: "none"}
		if lv, ok := levels[shortID(sid)]; ok {
			w.Level, w.At, w.State = lv.Level, lv.At, "ok"
			for i, v := range alertLevels(db, name, river) {
				if v != 0 && lv.Level >= v {
					w.State = strconv.Itoa(i + 1)
					break
				}
			}
		}
		s.Water = w
	}
	if rows, _, _ := feedRain.rows(); len(rows) > 0 {
		if r, d := nearestRow(rows, lat, lon, 10000); r != nil {
			s.Rain = &envRain{Station: str(r[1]), Dist: d, H1: r[5], H24: r[7], At: str(r[9])}
		}
	}
	if rows, _, _ := feedRPI.rows(); len(rows) > 0 {
		if r, d := nearestRow(rows, lat, lon, 5000); r != nil {
			s.RPI = &envRPI{Station: str(r[1]), Dist: d, Value: r[4], Date: str(r[5])}
		}
	}
	if rows, _, _ := feedOutlets.rows(); len(rows) > 0 {
		o := &envOutlet{}
		for _, r := range rows {
			la, _ := r[2].(float64)
			lo, _ := r[3].(float64)
			if haversineM(lat, lon, la, lo) <= 2000 {
				o.N++
				if n, _ := r[6].(int); n > 0 {
					o.Penalized++
				}
			}
		}
		s.Outlets = o
	}
	if t, ok := townAt(lat, lon); ok { // 同一份查詢（有快取），回報整理的村里也用它
		town, county := "", t.ctyCode
		if len(t.townCode) >= 7 {
			town = t.townCode[:7]
		}
		if town != "" {
			list, _, _ := activeAlerts()
			for _, a := range list {
				for _, c := range a.Codes {
					if c == county || strings.HasPrefix(c, town) {
						s.Alerts = append(s.Alerts, envAlert{a.Title, a.Event, a.Level})
						break
					}
				}
			}
		}
	}
	return s
}

// reportContext：算好快照寫回那則回報。
func reportContext(id int64, lat, lon float64) {
	defer func() {
		if e := recover(); e != nil {
			log.Printf("回報 %d 的環境快照失敗：%v", id, e)
		}
	}()
	b, err := json.Marshal(buildSnap(lat, lon))
	if err != nil {
		return
	}
	if _, err := appDB.Exec("UPDATE reports SET context=? WHERE id=?", string(b), id); err != nil {
		log.Printf("回報 %d 的環境快照寫入失敗：%v", id, err)
	}
}
