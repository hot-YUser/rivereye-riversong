package main

// home.go：GET /api/home 首頁一次要齊的摘要（相片動態另走 /api/feed）：
//   sound    大標上「聽一段河」播的錄音：最新的公開錄音，聽出物種的優先，從聽到的那一秒開始
//   time     回來最多次的三個地方（places.go）、最近的今昔對（對準舊相片拍的回報與它對準的那一則，兩則都公開），以及寄給未來、還沒打開的有幾封
//   photos   首頁大標背後輪播的相片紀錄 [編號, 河川或地標或村里, 拍攝時間]（最新的五百則；AI 整理標了人臉或車牌的不放）
// 都只算公開的回報（pubWhere），示範帳號看自己的；一分鐘快取。

import (
	"encoding/json"
	"net/http"
	"strconv"
	"sync"
	"time"
)

var homeCache struct {
	sync.Mutex
	m map[int]statEntry
}

func homeBuild(demo int) (js, error) {
	out := js{"at": time.Now().Unix()}
	// 聽一段河
	var sid int64
	var river string
	if appDB.QueryRow(`SELECT r.id,r.river FROM reports r JOIN report_audio a ON a.report_id=r.id
		WHERE `+audioPubSQL("a")+` AND `+pubWhere("r.", demo)+`
		ORDER BY EXISTS(SELECT 1 FROM report_species s WHERE s.report_id=r.id AND s.src='sound' AND s.tier<>'rejected') DESC, r.id DESC LIMIT 1`).Scan(&sid, &river) == nil {
		sound := js{"id": sid, "river": river}
		for _, s := range reportSpecies(sid, false) {
			if s["src"] == "sound" {
				sound["zh"], sound["t0"] = s["zh"], s["t0"]
				break
			}
		}
		out["sound"] = sound
	}
	// 時光
	pairs := []js{}
	rows, err := appDB.Query(`SELECT r.id,CASE WHEN r.taken_at>0 THEN r.taken_at ELSE r.created_at END,o.id,CASE WHEN o.taken_at>0 THEN o.taken_at ELSE o.created_at END,r.river
		FROM reports r JOIN reports o ON o.id=r.align_to WHERE r.align_to>0 AND ` + pubWhere("r.", demo) + ` AND ` + pubWhere("o.", demo) + ` ORDER BY r.id DESC LIMIT 3`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var nowID, nowAt, thenID, thenAt int64
		var river string
		if rows.Scan(&nowID, &nowAt, &thenID, &thenAt, &river) == nil {
			pairs = append(pairs, js{"now": js{"id": nowID, "at": nowAt}, "then": js{"id": thenID, "at": thenAt}, "river": river})
		}
	}
	rows.Close()
	var sealed, opened int
	now := time.Now().Unix()
	_ = appDB.QueryRow("SELECT COUNT(CASE WHEN capsule_at>? THEN 1 END),COUNT(CASE WHEN capsule_at>0 AND capsule_at<=? THEN 1 END) FROM reports WHERE "+pubWhere("", demo), now, now).Scan(&sealed, &opened)
	places := []js{}
	if x, err := placesOf(demo); err == nil {
		places = placeTop(x, 3)
	}
	out["time"] = js{"pairs": pairs, "sealed": sealed, "opened": opened, "places": places}
	// 輪播：有相片的公開紀錄。ai 可能是空字串（還沒整理），json_extract 遇到它會出錯，先 json_valid
	photos := [][]any{}
	rows, err = appDB.Query(`SELECT r.id,r.river,r.location,r.village,CASE WHEN r.taken_at>0 THEN r.taken_at ELSE r.created_at END FROM reports r
		WHERE EXISTS(SELECT 1 FROM report_photos p WHERE p.report_id=r.id) AND ` + pubWhere("r.", demo) + `
		AND CASE WHEN json_valid(r.ai) THEN COALESCE(json_extract(r.ai,'$.privacy.faces'),0)+COALESCE(json_extract(r.ai,'$.privacy.plates'),0) ELSE 0 END=0
		ORDER BY r.id DESC LIMIT 500`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id, at int64
		var river, location, village string
		if rows.Scan(&id, &river, &location, &village, &at) == nil {
			label := river
			if label == "" {
				label = location
			}
			if label == "" {
				label = village
			}
			photos = append(photos, []any{id, label, at})
		}
	}
	rows.Close()
	out["photos"] = photos
	return out, nil
}

func (h *handler) getHome(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/home" {
		return false
	}
	demo := demoOf(r)
	w.Header().Set("Vary", "Authorization")
	if demo != 0 {
		w.Header().Set("Cache-Control", "no-store")
	} else {
		w.Header().Set("Cache-Control", "public, max-age=60")
	}
	homeCache.Lock()
	e, ok := homeCache.m[demo]
	homeCache.Unlock()
	if !ok || time.Since(e.at) > time.Minute {
		out, err := homeBuild(demo)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		b, _ := json.Marshal(out)
		e = statEntry{time.Now(), b}
		homeCache.Lock()
		if homeCache.m == nil || len(homeCache.m) > 100 {
			homeCache.m = map[int]statEntry{}
		}
		homeCache.m[demo] = e
		homeCache.Unlock()
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Length", strconv.Itoa(len(e.body)))
	_, _ = w.Write(e.body)
	return true
}
