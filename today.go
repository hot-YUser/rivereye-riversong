package main

// today.go：GET /api/today 首頁「今日河川」——生效中的示警、達到警戒的水位站、24 小時最大雨量、主要水庫的蓄水率，
// 以及概況的資料規模（sources）。全部取自已在記憶體的資料（不等上游）；某項還沒有資料就不給那一項。

import (
	"net/http"
	"sort"
	"strconv"
	"time"
)

func (h *handler) getToday(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/today" {
		return false
	}
	out := todayData()
	out["sources"] = sourceCounts()
	w.Header().Set("Cache-Control", "no-cache")
	writeJSON(w, http.StatusOK, out)
	return true
}

// sourceCounts：首頁概況的資料規模——啟用中的來源數、其中即時的、問問河查得到的（同 /api/sources 的 pace、map_only）。
func sourceCounts() map[string]int {
	n, live, ai := 0, 0, 0
	for _, s := range sources {
		o := s.out()
		if o.State == "off" {
			continue
		}
		n++
		if o.Pace == pLive {
			live++
		}
		if !o.MapOnly {
			ai++
		}
	}
	return map[string]int{"n": n, "live": live, "ai": ai}
}

// todayData：今日河川的內容（首頁與問問河的 today 工具共用）。
func todayData() map[string]any {
	out := map[string]any{"at": time.Now().In(taipei).Format("2006-01-02T15:04:05-07:00")}

	if list, _, ok := activeAlerts(); ok {
		a := map[string]any{"n": len(list)}
		if len(list) > 0 {
			a["level"], a["title"] = list[0].Level, list[0].Title
		}
		out["alerts"] = a
	}

	// 水位站：達到警戒的數量與最嚴重的一站（與 /api/hydro/map 同一套判斷）
	if levels, _, _ := liveLevels(); len(levels) > 0 {
		rows, err := appDB.Query("SELECT sid,name,river FROM wr_station WHERE stype='wl'")
		if err == nil {
			var list [][3]string // 先讀完再查警戒值：資料庫只有一條連線，邊讀邊查會互等
			for rows.Next() {
				var s [3]string
				if rows.Scan(&s[0], &s[1], &s[2]) == nil {
					list = append(list, s)
				}
			}
			rows.Close()
			n, worst, worstName := 0, 4, ""
			for _, st := range list {
				sid, name, river := st[0], st[1], st[2]
				lv, ok := levels[shortID(sid)]
				if !ok {
					continue
				}
				for i, v := range alertLevels(appDB, name, river) {
					if v != 0 && lv.Level >= v {
						n++
						if i+1 < worst {
							worst, worstName = i+1, name
						}
						break
					}
				}
			}
			s := map[string]any{"n": n}
			if n > 0 {
				s["level"], s["name"] = strconv.Itoa(worst), worstName
			}
			out["stations"] = s
		}
	}

	// 雨量：24 小時最大的一站與達到大雨（24 小時 80 或 1 小時 40 毫米）的站數
	if rows, _, ok := feedRain.rows(); ok && len(rows) > 0 {
		var top []any
		max, heavy := -1.0, 0
		for _, r := range rows {
			h24, _ := r[7].(float64)
			h1, _ := r[5].(float64)
			if h24 >= 80 || h1 >= 40 {
				heavy++
			}
			if h24 > max {
				max, top = h24, r
			}
		}
		out["rain"] = map[string]any{"h24": max, "name": top[1], "place": top[10], "heavy": heavy}
	}

	// 水庫：有效容量最大的五座
	if rows, _, ok := govReservoirs(); ok && len(rows) > 0 {
		big := [][]any{}
		for _, r := range rows {
			if _, ok := r[4].(float64); ok {
				big = append(big, r)
			}
		}
		sort.Slice(big, func(i, j int) bool {
			a, _ := big[i][6].(float64)
			b, _ := big[j][6].(float64)
			return a > b
		})
		list := []map[string]any{}
		for i, r := range big {
			if i == 5 {
				break
			}
			list = append(list, map[string]any{"name": r[1], "pct": r[4]})
		}
		out["reservoirs"] = list
	}
	return out
}
