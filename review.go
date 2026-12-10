package main

// review.go：後台審查佇列。GET /api/admin/reports 一次給審查卡片要的全部（相片編號、當時的環境、審查紀錄）與各狀態的筆數，
// 預設最舊的待審查先看；POST /api/admin/reports/review 批次通過／不通過（不通過的理由寫在 note，回報者在「我的回報」看得到）。
// 每次審查記下誰、何時（reviewed_by／reviewed_at）並寫進操作紀錄。

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"
)

func (h *handler) getReview(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/admin/reports" {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	q := r.URL.Query()
	limit, offset, _ := paging(q)
	order := "ASC" // 審查：最舊的先
	if strings.EqualFold(q.Get("order"), "desc") {
		order = "DESC"
	}
	conds, args := []string{"1=1"}, []any{}
	if s := q.Get("status"); inList(s, statuses) {
		conds, args = append(conds, "r.status=?"), append(args, s)
	}
	if t, ok := tagKnown(q.Get("tag")); ok { // 管理員看得到建議的：審查時要確認
		conds, args = append(conds, "r.id IN (SELECT report_id FROM report_tags WHERE tag=? AND state IN ('on','suggest'))"), append(args, t.Name)
	}
	if s := strings.TrimSpace(q.Get("q")); s != "" {
		like := "%" + likeEsc(s) + "%"
		id, _ := strconv.Atoi(strings.TrimPrefix(s, "#")) // 「#53」或「53」也找編號（重複相片的訊息說的是編號）
		conds = append(conds, "(r.id=? OR r.river LIKE ? ESCAPE '\\' OR r.location LIKE ? ESCAPE '\\' OR r.description LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\')")
		args = append(args, id, like, like, like, like)
	}
	where := " FROM reports r LEFT JOIN users u ON u.id=r.user_id WHERE " + strings.Join(conds, " AND ")
	var total int
	if err := appDB.QueryRow("SELECT COUNT(*)"+where, args...).Scan(&total); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	orderBy := " ORDER BY r.id " + order
	if q.Get("sort") == "ai" { // AI 建議優先：需要處理的程度高的先看，同分最舊的先
		orderBy = " ORDER BY CASE WHEN r.ai<>'' THEN json_extract(r.ai,'$.severity') ELSE -1 END DESC, r.id ASC"
	}
	rows, err := appDB.Query(`SELECT r.id,r.river,r.river_code,r.basin,r.authority,r.location,r.category,r.description,r.contact,r.taken_at,r.photo_lat,r.photo_lon,
		r.status,r.note,r.user_id,COALESCE(u.username,'') AS username,COALESCE(u.demo,0) AS demo,r.created_at,r.context,r.reviewed_at,
		COALESCE((SELECT username FROM users WHERE id=r.reviewed_by),'') AS reviewed_by,
		r.ai,r.ai_state,r.ai_ok,r.bio_state,r.other_what,r.town,r.village,r.event_id,r.capsule,r.capsule_at,r.align_to,r.bearing,
		(SELECT COUNT(*) FROM reports e WHERE e.event_id=r.event_id AND r.event_id>0) AS event_n`+where+orderBy+" LIMIT ? OFFSET ?", append(args, limit, offset)...)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	items, err := rowsToMaps(rows)
	rows.Close()
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	byID := map[int64]map[string]any{}
	ids := []string{}
	for _, it := range items {
		id, _ := it["id"].(int64)
		byID[id] = it
		ids = append(ids, strconv.FormatInt(id, 10))
		it["photos"] = []int64{}
		if c, _ := it["context"].(string); c != "" {
			it["context"] = json.RawMessage(c)
		} else {
			it["context"] = nil
		}
		if a, _ := it["ai"].(string); a != "" {
			it["ai"] = json.RawMessage(a)
		} else {
			it["ai"] = nil
		}
		it["species"] = reportSpecies(id, true)
		it["tags"] = reportTags(id, true) // 含模型的建議（✓／✕ 走 PUT /api/reports/{id}/tags）
		if a := audioMeta(r, int(id)); a != nil {
			it["audio"] = a
		}
	}
	if len(ids) > 0 { // 編號都是整數，直接組 IN
		prow, err := appDB.Query("SELECT report_id,id FROM report_photos WHERE report_id IN (" + strings.Join(ids, ",") + ") ORDER BY id")
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		for prow.Next() {
			var rid, pid int64
			if prow.Scan(&rid, &pid) == nil {
				if it := byID[rid]; it != nil {
					it["photos"] = append(it["photos"].([]int64), pid)
				}
			}
		}
		prow.Close()
	}
	counts, err := statGroups("SELECT status,COUNT(*) FROM reports GROUP BY status")
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, map[string]any{"items": items, "total": total, "counts": counts})
	return true
}

func (h *handler) postReview(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/admin/reports/review" {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	var in struct {
		IDs    []int64
		Status string
		Note   *string
	}
	if !readBody(r, 64<<10, &in) {
		writeErr(w, 400, "JSON 解析失敗", nil)
		return true
	}
	if !inList(in.Status, statuses) || len(in.IDs) == 0 || len(in.IDs) > 500 {
		writeErr(w, 400, "請選紀錄與審查結果", nil)
		return true
	}
	ids := make([]string, 0, len(in.IDs))
	for _, id := range in.IDs {
		if id <= 0 {
			writeErr(w, 400, "紀錄編號不對", nil)
			return true
		}
		ids = append(ids, strconv.FormatInt(id, 10))
	}
	u := currentUser(r)
	now := time.Now().Unix()
	set, args := "status=?,reviewed_at=?,reviewed_by=?", []any{in.Status, now, u.id}
	detail := in.Status
	if in.Note != nil {
		note := truncRunes(strings.ReplaceAll(*in.Note, "\r\n", "\n"), 500)
		set, args = set+",note=?", append(args, note)
		if note != "" {
			detail += "：" + note
		}
	}
	tx, err := appDB.BeginTx(r.Context(), nil)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer tx.Rollback()
	res, err := tx.Exec("UPDATE reports SET "+set+" WHERE id IN ("+strings.Join(ids, ",")+")", args...)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if in.Status == "通過" { // 卡片上看得到 AI 的整理：通過＝一起確認（還沒做完的之後另外確認）
		if _, err = tx.Exec("UPDATE reports SET ai_ok=1 WHERE ai<>'' AND id IN (" + strings.Join(ids, ",") + ")"); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		writeErr(w, 404, "找不到這些紀錄", nil)
		return true
	}
	if err = logAudit(tx, u, "report.review", strings.Join(ids, ","), detail); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if err = tx.Commit(); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	statsDrop()
	writeJSON(w, 200, map[string]any{"ok": true, "n": n, "at": now})
	return true
}
