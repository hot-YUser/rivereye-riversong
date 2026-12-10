package main

// team.go：隊伍接力（圖鑑的競賽，取捨在 docs/agent/collect.md）。每人一隊、每隊最多 8 人；隊名從清單挑（不用審核）；
// 管理員不能參加；示範帳號建的隊只有示範帳號看得到、加得進去。只比隊伍，不排個人。
//   GET／POST /api/dex/team（要登入）：自己的隊、接力卡；create、join、leave、rename。
//   GET /api/dex/teams?river=：這條河的隊伍排行（公開，60 秒快取）。
// 接力卡 20 格＝3 河段 × 4 時段＋最多 8 種物種。只算：隊員本人的、本月、通過審查、有錄音、在隊伍的河、加入之後才送出的；
// 同一段錄音（雜湊相同）全站只算最早那則；拍攝時間早於上傳 72 小時以上的不算；物種只看模型的很可能以上（本人說是不算）。

import (
	"crypto/rand"
	"database/sql"
	"errors"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	teamMax        = 8
	teamSpeciesCap = 8
	teamTotal      = 12 + teamSpeciesCap
	teamLate       = 72 * 3600 // 拍攝時間與上傳時間最多差多久
	teamCodeChars  = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
)

var teamNames = []string{"翠鳥隊", "夜鷺隊", "小白鷺隊", "紅冠水雞隊", "白腹秧雞隊", "珠頸斑鳩隊", "斑文鳥隊", "白鶺鴒隊", "褐頭鷦鶯隊", "磯鷸隊",
	"黑眶蟾蜍隊", "澤蛙隊", "小雨蛙隊", "蜻蜓隊", "螢火蟲隊", "溪哥隊", "毛蟹隊"}

type teamRow struct {
	id                int64
	name, code, river string
	demo              bool
}

func teamCode() (string, error) {
	b := make([]byte, 6)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	for i := range b {
		b[i] = teamCodeChars[int(b[i])%len(teamCodeChars)] // 32 整除 256，沒有偏差
	}
	return string(b), nil
}

func teamNameOK(name string) bool {
	for _, n := range teamNames {
		if n == name {
			return true
		}
	}
	return false
}

func riverKnown(name string) bool {
	for _, g := range riverGroupsLoad() {
		if g.name == name {
			return true
		}
	}
	return false
}

// teamOf：這個人的隊伍與加入時間；沒有隊伍回 nil。
func teamOf(q interface {
	QueryRow(string, ...any) *sql.Row
}, uid int) (*teamRow, int64, error) {
	var t teamRow
	var joined int64
	var demo int
	err := q.QueryRow(`SELECT t.id,t.name,t.code,t.river,COALESCE((SELECT demo FROM users WHERE id=t.created_by),0),m.joined_at
		FROM team_members m JOIN teams t ON t.id=m.team_id WHERE m.user_id=?`, uid).Scan(&t.id, &t.name, &t.code, &t.river, &demo, &joined)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, 0, nil
	}
	if err != nil {
		return nil, 0, err
	}
	t.demo = demo == 1
	return &t, joined, nil
}

// teamBoard：接力卡（河段 × 時段、物種）與蓋了幾格。
func teamBoard(t *teamRow, from, to int64) ([][2]int, []string, int, error) {
	rows, err := appDB.Query(`SELECT r.id,r.created_at,r.taken_at,r.photo_lat,r.photo_lon,a.hash
		FROM reports r JOIN team_members m ON m.user_id=r.user_id JOIN report_audio a ON a.report_id=r.id
		WHERE m.team_id=? AND r.status='通過' AND r.river=? AND r.created_at>=m.joined_at AND r.created_at<? ORDER BY r.id`, t.id, t.river, to+teamLate)
	if err != nil {
		return nil, nil, 0, err
	}
	type rec struct {
		id, at   int64
		lat, lon sql.NullFloat64
		hash     string
	}
	var recs []rec
	hashes := map[string]bool{}
	for rows.Next() {
		var x rec
		var created, taken int64
		if rows.Scan(&x.id, &created, &taken, &x.lat, &x.lon, &x.hash) != nil {
			continue
		}
		x.at = created
		if taken > 0 {
			if taken < created-teamLate {
				continue // 很久以前錄的，現在才上傳：不算
			}
			if taken <= created+600 {
				x.at = taken
			}
		}
		if x.at < from || x.at >= to {
			continue
		}
		recs = append(recs, x)
		hashes[x.hash] = true
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, nil, 0, err
	}
	rows.Close()
	// 同一段錄音只算全站最早那則（別人、別隊先送的也算先）
	first := map[string]int64{}
	if len(hashes) > 0 {
		list := make([]any, 0, len(hashes))
		marks := make([]string, 0, len(hashes))
		for h := range hashes {
			list = append(list, h)
			marks = append(marks, "?")
		}
		hr, err := appDB.Query("SELECT hash,MIN(report_id) FROM report_audio WHERE hash IN ("+strings.Join(marks, ",")+") GROUP BY hash", list...)
		if err != nil {
			return nil, nil, 0, err
		}
		for hr.Next() {
			var h string
			var id int64
			if hr.Scan(&h, &id) == nil {
				first[h] = id
			}
		}
		hr.Close()
	}
	sec := dexSections(t.river)
	cells := map[[2]int]bool{}
	ok := []int64{}
	at := map[int64]int64{}
	for _, x := range recs {
		if first[x.hash] != x.id {
			continue
		}
		ok = append(ok, x.id)
		at[x.id] = x.at
		if x.lat.Valid && x.lon.Valid {
			if _, s, good := sec.pos(x.lat.Float64, x.lon.Float64); good {
				_, p := dexTime(x.at)
				cells[[2]int{s, p}] = true
			}
		}
	}
	cl := [][2]int{}
	for c := range cells {
		cl = append(cl, c)
	}
	sort.Slice(cl, func(i, j int) bool { return cl[i][0]*4+cl[i][1] < cl[j][0]*4+cl[j][1] })
	species := []string{}
	if len(ok) > 0 {
		sr, err := appDB.Query("SELECT report_id,sci FROM report_species WHERE tier IN ('likely','confirmed') AND report_id IN (" + idList(ok) + ")")
		if err != nil {
			return nil, nil, 0, err
		}
		tw := twSpecies()
		when := map[string]int64{}
		for sr.Next() {
			var id int64
			var sci string
			if sr.Scan(&id, &sci) != nil {
				continue
			}
			k, _, _ := dexCanon(tw, sci, "")
			if w, seen := when[k]; !seen || at[id] < w {
				when[k] = at[id]
			}
		}
		sr.Close()
		for k := range when {
			species = append(species, k)
		}
		sort.Slice(species, func(i, j int) bool {
			return when[species[i]] < when[species[j]] || when[species[i]] == when[species[j]] && species[i] < species[j]
		})
		if len(species) > teamSpeciesCap {
			species = species[:teamSpeciesCap]
		}
	}
	return cl, species, len(cl) + len(species), nil
}

func teamView(me *sessionUser) (js, error) {
	key, from, to := dexMonth(time.Now())
	out := js{"team": nil, "names": teamNames, "month": js{"key": key, "from": from, "to": to}, "secs": dexSections(dexDefaultRiver).names, "board": nil}
	if me.isAdmin {
		out["admin"] = true
		return out, nil
	}
	t, _, err := teamOf(appDB, me.id)
	if err != nil || t == nil {
		return out, err
	}
	rows, err := appDB.Query("SELECT u.id,u.username,m.joined_at FROM team_members m JOIN users u ON u.id=m.user_id WHERE m.team_id=? ORDER BY m.joined_at,u.id", t.id)
	if err != nil {
		return nil, err
	}
	members := []js{}
	for rows.Next() {
		var id int
		var name string
		var since int64
		if rows.Scan(&id, &name, &since) != nil {
			continue
		}
		m := js{"name": name, "since": since}
		if id == me.id {
			m["me"] = true
		}
		members = append(members, m)
	}
	rows.Close()
	cells, species, stamps, err := teamBoard(t, from, to)
	if err != nil {
		return nil, err
	}
	out["team"] = js{"id": t.id, "name": t.name, "code": t.code, "river": t.river, "max": teamMax, "members": members}
	out["secs"] = dexSections(t.river).names
	out["board"] = js{"cells": cells, "species": species, "cap": teamSpeciesCap, "stamps": stamps, "total": teamTotal, "done": stamps == teamTotal}
	return out, nil
}

func (h *handler) getDexTeam(w http.ResponseWriter, r *http.Request) {
	me := currentUser(r)
	if me == nil {
		writeErr(w, 401, "登入後才能組隊", nil)
		return
	}
	out, err := teamView(me)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return
	}
	w.Header().Set("Vary", "Authorization")
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, out)
}

// teamFreeName：同一條河已經有同名的隊（看得到的那一邊）就加「 2」「 3」。
func teamFreeName(tx *sql.Tx, name, river string, demo bool, self int64) string {
	d := 0
	if demo {
		d = 1
	}
	rows, err := tx.Query("SELECT t.name FROM teams t WHERE t.river=? AND t.id<>? AND COALESCE((SELECT demo FROM users WHERE id=t.created_by),0)=?", river, self, d)
	if err != nil {
		return name
	}
	taken := map[string]bool{}
	for rows.Next() {
		var n string
		if rows.Scan(&n) == nil {
			taken[n] = true
		}
	}
	rows.Close()
	if !taken[name] {
		return name
	}
	for i := 2; ; i++ {
		if n := name + " " + strconv.Itoa(i); !taken[n] {
			return n
		}
	}
}

func (h *handler) postDexTeam(w http.ResponseWriter, r *http.Request) {
	me := currentUser(r)
	if me == nil {
		writeErr(w, 401, "登入後才能組隊", nil)
		return
	}
	if me.isAdmin {
		writeErr(w, 403, "管理員帳號不能參加隊伍", nil)
		return
	}
	var in struct {
		Do    string `json:"do"`
		Name  string `json:"name"`
		River string `json:"river"`
		Code  string `json:"code"`
	}
	if !readBody(r, 4<<10, &in) {
		writeErr(w, 400, "格式不對", nil)
		return
	}
	if msg := usageAllow(chatIdentity(r), "team:", 30, 60, 0, 400, "組隊"); msg != "" { // 每分鐘的上限也算同一個 IP：一班人用同一個 Wi-Fi 一起加入不能被擋
		writeErr(w, 429, msg, nil)
		return
	}
	tx, err := appDB.BeginTx(r.Context(), nil)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return
	}
	defer tx.Rollback()
	cur, _, err := teamOf(tx, me.id)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return
	}
	now := time.Now().Unix()
	fail := func(status int, msg string) { writeErr(w, status, msg, nil) }
	switch in.Do {
	case "create":
		name, river := strings.TrimSpace(in.Name), strings.TrimSpace(in.River)
		if river == "" {
			river = dexDefaultRiver
		}
		if !teamNameOK(name) {
			fail(400, "隊名不對")
			return
		}
		if !riverKnown(river) {
			fail(400, "找不到這條河")
			return
		}
		if cur != nil {
			fail(409, "先離開現在的隊伍")
			return
		}
		name = teamFreeName(tx, name, river, me.demo, 0)
		var id int64
		for try := 0; try < 8; try++ {
			code, err := teamCode()
			if err != nil {
				fail(500, "DB 錯誤")
				return
			}
			res, err := tx.Exec("INSERT INTO teams(name,code,river,created_by,created_at) VALUES(?,?,?,?,?)", name, code, river, me.id, now)
			if err == nil {
				id, _ = res.LastInsertId()
				break
			}
			if !strings.Contains(err.Error(), "UNIQUE") {
				fail(500, "DB 錯誤")
				return
			}
		}
		if id == 0 {
			fail(500, "DB 錯誤")
			return
		}
		if _, err := tx.Exec("INSERT INTO team_members(user_id,team_id,joined_at) VALUES(?,?,?)", me.id, id, now); err != nil {
			fail(500, "DB 錯誤")
			return
		}
	case "join":
		code := strings.ToUpper(strings.TrimSpace(in.Code))
		var id int64
		var demo, n int
		err := tx.QueryRow("SELECT t.id,COALESCE((SELECT demo FROM users WHERE id=t.created_by),0),(SELECT COUNT(*) FROM team_members WHERE team_id=t.id) FROM teams t WHERE t.code=?", code).Scan(&id, &demo, &n)
		if errors.Is(err, sql.ErrNoRows) || err == nil && (demo == 1) != me.demo { // 示範的隊與一般的隊互相看不到
			fail(404, "邀請碼不對")
			return
		}
		if err != nil {
			fail(500, "DB 錯誤")
			return
		}
		if cur != nil && cur.id == id {
			break // 已經在這隊了
		}
		if cur != nil {
			fail(409, "先離開現在的隊伍")
			return
		}
		if n >= teamMax {
			fail(409, "這隊已經 8 個人了")
			return
		}
		if _, err := tx.Exec("INSERT INTO team_members(user_id,team_id,joined_at) VALUES(?,?,?)", me.id, id, now); err != nil {
			fail(500, "DB 錯誤")
			return
		}
	case "leave":
		if cur != nil {
			if _, err := tx.Exec("DELETE FROM team_members WHERE user_id=?", me.id); err != nil {
				fail(500, "DB 錯誤")
				return
			}
			if _, err := tx.Exec("DELETE FROM teams WHERE id=? AND NOT EXISTS (SELECT 1 FROM team_members WHERE team_id=?)", cur.id, cur.id); err != nil {
				fail(500, "DB 錯誤")
				return
			}
		}
	case "rename":
		name := strings.TrimSpace(in.Name)
		if !teamNameOK(name) {
			fail(400, "隊名不對")
			return
		}
		if cur == nil {
			fail(404, "還沒有隊伍")
			return
		}
		if _, err := tx.Exec("UPDATE teams SET name=? WHERE id=?", teamFreeName(tx, name, cur.river, cur.demo, cur.id), cur.id); err != nil {
			fail(500, "DB 錯誤")
			return
		}
	default:
		fail(400, "格式不對")
		return
	}
	if err := tx.Commit(); err != nil {
		fail(500, "DB 錯誤")
		return
	}
	teamsDrop()
	out, err := teamView(me)
	if err != nil {
		fail(500, "DB 錯誤")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, out)
}

/* ---------- 排行（只列隊伍，同分同名次，不比誰先到） ---------- */

var teamsCache struct {
	sync.Mutex
	m map[string]teamsCached
}

type teamsCached struct {
	at   time.Time
	data js
}

func teamsDrop() {
	teamsCache.Lock()
	teamsCache.m = nil
	teamsCache.Unlock()
}

func (h *handler) getDexTeams(w http.ResponseWriter, r *http.Request) {
	river := strings.TrimSpace(r.URL.Query().Get("river"))
	if river == "" {
		river = dexDefaultRiver
	}
	if len([]rune(river)) > 40 {
		writeErr(w, 400, "河名太長", nil)
		return
	}
	demo := demoOf(r)
	ck := river + "|" + strconv.FormatBool(demo != 0)
	teamsCache.Lock()
	c, hit := teamsCache.m[ck]
	teamsCache.Unlock()
	if !hit || time.Since(c.at) > 60*time.Second {
		key, from, to := dexMonth(time.Now())
		d := 0
		if demo != 0 {
			d = 1
		}
		rows, err := appDB.Query(`SELECT t.id,t.name,t.code,t.river,(SELECT COUNT(*) FROM team_members WHERE team_id=t.id) FROM teams t
			WHERE t.river=? AND COALESCE((SELECT demo FROM users WHERE id=t.created_by),0)=?`, river, d)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return
		}
		type item struct {
			t       teamRow
			members int
		}
		var list []item
		for rows.Next() {
			var x item
			if rows.Scan(&x.t.id, &x.t.name, &x.t.code, &x.t.river, &x.members) == nil {
				list = append(list, x)
			}
		}
		rows.Close()
		teams := []js{}
		for _, x := range list {
			_, _, stamps, err := teamBoard(&x.t, from, to)
			if err != nil {
				writeErr(w, 500, "DB 錯誤", nil)
				return
			}
			teams = append(teams, js{"id": x.t.id, "name": x.t.name, "members": x.members, "stamps": stamps, "done": stamps == teamTotal})
		}
		sort.SliceStable(teams, func(i, j int) bool {
			a, b := teams[i]["stamps"].(int), teams[j]["stamps"].(int)
			return a > b || a == b && teams[i]["id"].(int64) < teams[j]["id"].(int64)
		})
		for i, t := range teams {
			if i > 0 && t["stamps"] == teams[i-1]["stamps"] {
				t["rank"] = teams[i-1]["rank"]
			} else {
				t["rank"] = i + 1
			}
		}
		c = teamsCached{time.Now(), js{"river": river, "month": js{"key": key, "from": from, "to": to}, "total": teamTotal, "teams": teams}}
		teamsCache.Lock()
		if teamsCache.m == nil || len(teamsCache.m) > 200 {
			teamsCache.m = map[string]teamsCached{}
		}
		teamsCache.m[ck] = c
		teamsCache.Unlock()
	}
	w.Header().Set("Vary", "Authorization")
	if demo != 0 {
		w.Header().Set("Cache-Control", "no-store")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}
	writeJSON(w, 200, c.data)
}
