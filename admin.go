package main

import (
	"database/sql"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync/atomic"
	"time"
)

var adminQueryBusy atomic.Bool

func statGroups(query string) (map[string]int, error) {
	rows, err := appDB.Query(query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int{}
	for rows.Next() {
		var name string
		var count int
		if err := rows.Scan(&name, &count); err != nil {
			return nil, err
		}
		out[name] = count
	}
	return out, rows.Err()
}

func (h *handler) getAdmin(w http.ResponseWriter, r *http.Request, p string) bool {
	switch {
	case p == "/api/stats":
		if !requireAdmin(w, r) {
			return true
		}
		db := appDB
		var userCount, reps int
		if err := db.QueryRow("SELECT COUNT(*) FROM users").Scan(&userCount); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if err := db.QueryRow("SELECT COUNT(*) FROM reports").Scan(&reps); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		byStatus, err := statGroups("SELECT status,COUNT(*) FROM reports GROUP BY status")
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		byCat, err := statGroups("SELECT tag,COUNT(*) FROM report_tags WHERE state='on' GROUP BY tag")
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		byRiver, err := statGroups("SELECT COALESCE(NULLIF(river_code,''),river),COUNT(*) FROM reports GROUP BY COALESCE(NULLIF(river_code,''),river) ORDER BY COUNT(*) DESC LIMIT 20")
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		info, err := os.Stat(dbPath)
		if err != nil {
			writeErr(w, 500, "資料庫檔案無法讀取", nil)
			return true
		}
		out := map[string]any{
			"users": userCount, "reports": reps,
			"by_status": byStatus, "by_tag": byCat, "by_river": byRiver, "db_bytes": info.Size(),
		}
		if chatOn() {
			out["ask"] = chatBudget() // 問問河的預算視窗、思考強度與 pi 版本（只給管理員，公開頁面不提）
		}
		writeJSON(w, 200, out)
		return true
	case p == "/api/admin/overview":
		if !requireAdmin(w, r) {
			return true
		}
		out, err := overview()
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, 200, out)
		return true
	case p == "/api/schema":
		// 資料表結構：SQL 主控台查得到的資料表與欄位（同 sql-query.go 的白名單：問問河對話、登入憑證、密碼雜湊與影像本體不列）。
		if !requireAdmin(w, r) {
			return true
		}
		rows, err := appDB.Query("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		var tables []string
		for rows.Next() {
			var t string
			if rows.Scan(&t) == nil && !sqlHiddenTable(t) {
				tables = append(tables, t)
			}
		}
		rows.Close()
		out := map[string]any{}
		for _, t := range tables {
			cols, err := appDB.Query("SELECT cid,name,type,\"notnull\",dflt_value,pk FROM pragma_table_info(?)", t)
			if err != nil {
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
			info := []map[string]any{}
			for cols.Next() {
				var cid, notnull, pk int
				var name, typ string
				var dflt sql.NullString
				if err := cols.Scan(&cid, &name, &typ, &notnull, &dflt, &pk); err != nil {
					cols.Close()
					writeErr(w, 500, "DB 錯誤", nil)
					return true
				}
				if sqlHiddenCol(t, name) {
					continue
				}
				col := map[string]any{"cid": cid, "name": name, "type": typ, "notnull": notnull, "pk": pk, "dflt_value": nil}
				if dflt.Valid {
					col["dflt_value"] = dflt.String
				}
				info = append(info, col)
			}
			cols.Close()
			out[t] = info
		}
		writeJSON(w, 200, out)
		return true
	}
	return false
}

// overview：後台總覽的數字。問問河只數筆數（chat_usage 的提問數、回覆的狀態），不讀任何對話內容。
func overview() (map[string]any, error) {
	now := time.Now()
	day0 := time.Date(now.In(taipei).Year(), now.In(taipei).Month(), now.In(taipei).Day(), 0, 0, 0, 0, taipei).Unix()
	out := map[string]any{"at": now.Unix(), "chat_on": chatOn(), "ai": aiQueue()}
	one := func(q string, args ...any) int64 {
		var n int64
		_ = appDB.QueryRow(q, args...).Scan(&n)
		return n
	}
	byStatus, err := statGroups("SELECT status,COUNT(*) FROM reports GROUP BY status")
	if err != nil {
		return nil, err
	}
	byCat, err := statGroups("SELECT tag,COUNT(*) FROM report_tags WHERE state='on' GROUP BY tag")
	if err != nil {
		return nil, err
	}
	// 近 30 天每天新增（臺北時間）；審查時間中位數取近 90 天審查過的
	days := make([]int64, 30)
	rows, err := appDB.Query("SELECT created_at FROM reports WHERE created_at>=?", day0-29*86400)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var at int64
		if rows.Scan(&at) == nil {
			if i := (at - (day0 - 29*86400)) / 86400; i >= 0 && i < 30 {
				days[i]++
			}
		}
	}
	rows.Close()
	var waits []int64
	rows, err = appDB.Query("SELECT reviewed_at-created_at FROM reports WHERE reviewed_at>? AND reviewed_at>=created_at", now.Unix()-90*86400)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var d int64
		if rows.Scan(&d) == nil {
			waits = append(waits, d)
		}
	}
	rows.Close()
	median := int64(-1)
	if len(waits) > 0 {
		sort.Slice(waits, func(i, j int) bool { return waits[i] < waits[j] })
		median = waits[len(waits)/2]
	}
	out["reports"] = map[string]any{
		"total": one("SELECT COUNT(*) FROM reports"), "today": one("SELECT COUNT(*) FROM reports WHERE created_at>=?", day0),
		"pending": byStatus["待審查"], "by_status": byStatus, "by_tag": byCat, "days": days, "review_median": median, "reviewed_90d": len(waits),
		"oldest_pending": one("SELECT COALESCE(MIN(created_at),0) FROM reports WHERE status='待審查'"),
	}
	out["feedback"] = map[string]any{"open": feedbackOpen()}
	today := now.In(taipei).Format("2006-01-02")
	month := now.In(taipei).Format("2006-01")
	out["chat"] = map[string]any{
		"today":        one("SELECT COALESCE(SUM(n),0) FROM chat_usage WHERE day=? AND (who LIKE 'u:%' OR who LIKE 'a:%')", today),
		"month":        one("SELECT COALESCE(SUM(n),0) FROM chat_usage WHERE day>=? AND (who LIKE 'u:%' OR who LIKE 'a:%')", month+"-01"),
		"listen_today": one("SELECT COALESCE(SUM(n),0) FROM chat_usage WHERE day=? AND (who LIKE 'ls:u:%' OR who LIKE 'ls:a:%')", today),
		"errors_today": one("SELECT COUNT(*) FROM chat_messages WHERE role='assistant' AND status='error' AND created_at>=?", day0),
		"convs":        one("SELECT COUNT(*) FROM chat_conversations"),
		"budget":       nil,
	}
	if chatOn() {
		out["chat"].(map[string]any)["budget"] = chatBudget()
		if d := agentDownFor(); d >= 30*time.Second {
			out["chat"].(map[string]any)["down_since"] = now.Add(-d).Unix() // gateway 從這時起連不上
		}
	}
	gday, gmonth, _ := googlePeriods(now)
	used := map[string]int64{}
	if rows, err = appDB.Query("SELECT period,sku,count FROM google_usage WHERE period IN (?,?)", gday, gmonth); err == nil {
		for rows.Next() {
			var period, sku string
			var n int64
			if rows.Scan(&period, &sku, &n) == nil {
				used[period+"|"+sku] = n
			}
		}
		rows.Close()
	}
	google := []map[string]any{}
	for _, sku := range []string{"tiles", "autocomplete", "details", "geocode", "elevation"} {
		limit := googleLimits[sku]
		google = append(google, map[string]any{"sku": sku, "day": used[gday+"|"+sku], "day_cap": limit[0], "month": used[gmonth+"|"+sku], "month_cap": limit[1]})
	}
	out["google"] = map[string]any{"on": !googleOff && (googleBrowserKey != "" || googleServerKey != ""), "day": gday, "month": gmonth, "items": google}
	calls, bytes := tdxUsage()
	out["tdx"] = map[string]any{"on": keyOn("tdx"), "calls": calls, "bytes": bytes, "points": tdxPoints(calls, bytes), "cap": tdxCap}
	var dbBytes int64
	if info, err := os.Stat(dbPath); err == nil {
		dbBytes = info.Size()
	}
	if info, err := os.Stat(dbPath + "-wal"); err == nil {
		dbBytes += info.Size()
	}
	out["content"] = map[string]any{
		"users": one("SELECT COUNT(*) FROM users"), "admins": one("SELECT COUNT(*) FROM users WHERE is_admin=1"),
		"stories": one("SELECT COUNT(*) FROM stories"), "stories_live": one("SELECT COUNT(*) FROM stories WHERE published<>''"),
		"stories_dirty": one("SELECT COUNT(*) FROM stories WHERE published<>'' AND draft<>published"),
		"notices":       one("SELECT COUNT(*) FROM notices WHERE status='published'"), "notices_draft": one("SELECT COUNT(*) FROM notices WHERE status<>'published'"),
		"media": one("SELECT COUNT(*) FROM media"), "media_bytes": one("SELECT COALESCE(SUM(length(blob)),0) FROM media"),
		"photo_bytes": one("SELECT COALESCE(SUM(length(photo_blob)),0) FROM report_photos"), "db_bytes": dbBytes,
	}
	return out, nil
}

func (h *handler) postAdmin(w http.ResponseWriter, r *http.Request, p string) bool {
	switch {
	case p == "/api/query":
		if !requireAdmin(w, r) {
			return true
		}
		m, ok := readJSON(r, 2_000_000)
		if !ok {
			writeErr(w, 400, "JSON 解析失敗", nil)
			return true
		}
		// 一次只跑一個後台查詢：每句最多吃滿三秒 CPU，不讓連點疊加（WAL 模式下也不擋一般寫入）。
		if !adminQueryBusy.CompareAndSwap(false, true) {
			writeErr(w, 429, "上一個查詢仍在執行中，請稍後再試", nil)
			return true
		}
		defer adminQueryBusy.Store(false)
		// 正式路徑見 sql-query.go：引號／註解感知單句檢查，只放 SELECT / WITH；
		// mode=ro + _query_only 唯讀連線、同 sql.Conn 綁 SQLITE_LIMIT_*、物化後 3s 可中斷、
		// 200 列＋256KiB 預算。SQL 錯誤脫敏（不回傳路徑／版本／語法細節）。
		db, err := openRO()
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		defer db.Close()
		cols, out, truncated, err := runAdminQuery(r.Context(), db, strings.TrimSpace(strOf(m, "sql")))
		if err != nil {
			if msg, rejected := sqlRejectReason(err); rejected {
				writeErr(w, 400, msg, nil)
				return true
			}
			writeErr(w, 400, "查詢失敗", nil)
			return true
		}
		writeJSON(w, 200, map[string]any{"columns": cols, "rows": out, "truncated": truncated})
		return true
	case p == "/api/admin/reset":
		if !requireAdmin(w, r) {
			return true
		}
		user := currentUser(r)
		m, ok := readJSON(r, 2_000_000)
		if !ok {
			writeErr(w, 400, "JSON 解析失敗", nil)
			return true
		}
		var hash string
		if err := appDB.QueryRow("SELECT pass_hash FROM users WHERE id=?", user.id).Scan(&hash); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if ok, blocked := checkPassword(user.id, hash, strOf(m, "password")); blocked {
			writeTooMany(w)
			return true
		} else if !ok {
			writeErr(w, 403, "管理員密碼不正確，清除已取消", nil)
			return true
		}
		tx, err := appDB.BeginTx(r.Context(), nil)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		defer tx.Rollback()
		// 保留執行清除的管理員與現行密碼，不能藉清資料復活公開的預設憑證。
		for _, statement := range []string{"DELETE FROM report_photos", "DELETE FROM report_audio", "DELETE FROM report_species", "DELETE FROM report_tags", "DELETE FROM feedback", "DELETE FROM dex_marks", "DELETE FROM team_members", "DELETE FROM teams", "DELETE FROM reports", "DELETE FROM weekly", "DELETE FROM cat_proposals", "DELETE FROM chat_conversations", "DELETE FROM chat_usage", "DELETE FROM sessions", "DELETE FROM user_emails"} {
			if _, err = tx.Exec(statement); err != nil {
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
		}
		if _, err = tx.Exec("DELETE FROM users WHERE id<>?", user.id); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if _, err = tx.Exec("UPDATE users SET phone='',avatar_name='',avatar_blob=NULL WHERE id=?", user.id); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if err = logAudit(tx, user, "admin.reset", "", ""); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if err = tx.Commit(); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		writeJSON(w, 200, map[string]any{"ok": true, "reset_at": time.Now().Unix()})
		return true
	}
	return false
}
