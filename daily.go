package main

// daily.go：每天的河川概況留一份紀錄（daily 表，一天一列，留 400 天）。即時資料只放在記憶體、過了就沒有，
// 每週的 AI 週報要比較「這週與上週」才需要它。dailyKeep 每 10 分鐘把今日河川（today.go:todayData）併進今天那一列：
// 示警數、達警戒的水位站數與最嚴重的一站、24 小時最大雨量與那一站、大雨站數取當天的最大值，水庫蓄水率取當天的最後一筆。

import (
	"encoding/json"
	"log"
	"time"
)

type dayDoc struct {
	Alerts       int                `json:"alerts"`
	AlertTitle   string             `json:"alert_title,omitempty"`
	Stations     int                `json:"stations"`
	StationLevel string             `json:"station_level,omitempty"`
	StationName  string             `json:"station_name,omitempty"`
	RainH24      float64            `json:"rain_h24"`
	RainName     string             `json:"rain_name,omitempty"`
	RainPlace    string             `json:"rain_place,omitempty"`
	Heavy        int                `json:"heavy"`
	Reservoirs   map[string]float64 `json:"reservoirs,omitempty"`
	Samples      int                `json:"samples"`
}

func dailyKeep() {
	defer func() {
		if e := recover(); e != nil {
			log.Printf("每日紀錄停止：%v", e)
		}
	}()
	time.Sleep(3 * time.Minute) // 啟動後先讓即時資料載入
	for {
		dailyStep()
		time.Sleep(10 * time.Minute)
	}
}

func dailyStep() {
	day := time.Now().In(taipei).Format("2006-01-02")
	var d dayDoc
	var raw string
	if appDB.QueryRow("SELECT doc FROM daily WHERE day=?", day).Scan(&raw) == nil {
		_ = json.Unmarshal([]byte(raw), &d)
	}
	t := todayData()
	if a, ok := t["alerts"].(map[string]any); ok {
		if n, _ := a["n"].(int); n >= d.Alerts {
			d.Alerts = n
			if s, _ := a["title"].(string); s != "" {
				d.AlertTitle = s
			}
		}
	}
	if s, ok := t["stations"].(map[string]any); ok {
		if n, _ := s["n"].(int); n >= d.Stations {
			d.Stations = n
			d.StationLevel, _ = s["level"].(string)
			d.StationName, _ = s["name"].(string)
		}
	}
	if r, ok := t["rain"].(map[string]any); ok {
		if h, _ := r["h24"].(float64); h >= d.RainH24 {
			d.RainH24 = h
			d.RainName = str(r["name"])
			d.RainPlace = str(r["place"])
		}
		if n, _ := r["heavy"].(int); n > d.Heavy {
			d.Heavy = n
		}
	}
	if list, ok := t["reservoirs"].([]map[string]any); ok && len(list) > 0 {
		if d.Reservoirs == nil {
			d.Reservoirs = map[string]float64{}
		}
		for _, x := range list {
			if pct, ok := x["pct"].(float64); ok {
				d.Reservoirs[str(x["name"])] = pct
			}
		}
	}
	d.Samples++
	b, _ := json.Marshal(d)
	now := time.Now().Unix()
	if _, err := appDB.Exec("INSERT INTO daily(day,doc,updated_at) VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET doc=excluded.doc,updated_at=excluded.updated_at", day, string(b), now); err != nil {
		log.Printf("每日紀錄寫入失敗：%v", err)
		return
	}
	_, _ = appDB.Exec("DELETE FROM daily WHERE day<?", time.Now().In(taipei).AddDate(0, 0, -400).Format("2006-01-02"))
}

// dailyRange：從 from 到 to（含）的每日紀錄（週報用）。
func dailyRange(from, to string) map[string]dayDoc {
	out := map[string]dayDoc{}
	rows, err := appDB.Query("SELECT day,doc FROM daily WHERE day>=? AND day<=? ORDER BY day", from, to)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var day, raw string
		var d dayDoc
		if rows.Scan(&day, &raw) == nil && json.Unmarshal([]byte(raw), &d) == nil {
			out[day] = d
		}
	}
	return out
}
