package main

// blocks.go：相片黑名單。管理員從審查卡把某則紀錄的相片拉黑，之後誰都不能再用那張相片記錄
// （postReports 送件時檢查），以內容 sha256 判定、跟去重同一個雜湊；不做相似比對——重新編碼過的同一張相片雜湊不同，擋不住。
// 只留短邊 96 的小縮圖，誤拉黑時在後台認得出來、可以取消（標準庫解不開的 WebP／AVIF 沒有縮圖）。
// GET /api/admin/blocks（新的在前）、POST /api/admin/blocks {report_id, photos, note, delete}、DELETE /api/admin/blocks/{雜湊}。

import (
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const blockThumbEdge = 96

var reBlock = regexp.MustCompile(`^/api/admin/blocks/([0-9a-f]{64})$`)

// photoBlocked：這個雜湊在黑名單裡嗎（送件交易內呼叫）。
func photoBlocked(tx *sql.Tx, hash string) (bool, error) {
	var n int
	err := tx.QueryRow("SELECT COUNT(*) FROM photo_blocks WHERE hash=?", hash).Scan(&n)
	return n > 0, err
}

func (h *handler) getBlocks(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/admin/blocks" {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	limit, offset, _ := paging(r.URL.Query())
	var total int
	if err := appDB.QueryRow("SELECT COUNT(*) FROM photo_blocks").Scan(&total); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	rows, err := appDB.Query("SELECT hash,thumb,name,note,report_id,EXISTS(SELECT 1 FROM reports WHERE id=report_id),by_name,created_at FROM photo_blocks ORDER BY created_at DESC, hash LIMIT ? OFFSET ?", limit, offset)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer rows.Close()
	items := []map[string]any{}
	for rows.Next() {
		var hash, name, note, by string
		var thumb []byte
		var report, at int64
		var exists bool
		if err := rows.Scan(&hash, &thumb, &name, &note, &report, &exists, &by, &at); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		src := ""
		if len(thumb) > 0 {
			src = "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(thumb)
		}
		items = append(items, map[string]any{"hash": hash, "thumb": src, "name": name, "note": note, "report": report, "exists": exists, "by": by, "at": at})
	}
	if rows.Err() != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	writeJSON(w, 200, map[string]any{"total": total, "items": items})
	return true
}

// postBlocks：把一則紀錄的相片（photos 是 report_photos 的編號，空的＝全部）拉黑，delete 時同一個交易刪掉那則紀錄。
func (h *handler) postBlocks(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/admin/blocks" {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	in, ok := readJSON(r, 64<<10)
	if !ok {
		writeErr(w, 400, "格式不正確", nil)
		return true
	}
	reportID, _ := in["report_id"].(float64)
	note := truncRunes(strings.TrimSpace(strOf(in, "note")), 200)
	drop, _ := in["delete"].(bool)
	want := map[int64]bool{}
	if list, ok := in["photos"].([]any); ok {
		for _, v := range list {
			if f, ok := v.(float64); ok {
				want[int64(f)] = true
			}
		}
	}
	if reportID <= 0 || reportID != float64(int64(reportID)) {
		writeErr(w, 400, "找不到該筆資料", nil)
		return true
	}
	id := int64(reportID)
	// 縮圖在交易外先做好：解碼大相片要一點時間，不佔著唯一的寫入連線
	type pick struct {
		name, hash string
		thumb      []byte
	}
	var picks []pick
	rows, err := appDB.Query("SELECT id,photo_name,photo_blob,photo_hash FROM report_photos WHERE report_id=? ORDER BY id", id)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	type photoRow struct {
		id         int64
		name, hash string
		blob       []byte
	}
	var all []photoRow
	for rows.Next() {
		var x photoRow
		if err := rows.Scan(&x.id, &x.name, &x.blob, &x.hash); err != nil {
			rows.Close()
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		all = append(all, x)
	}
	rows.Close()
	for _, x := range all {
		if len(want) > 0 && !want[x.id] {
			continue
		}
		if x.hash == "" { // 舊資料還沒回填雜湊
			sum := sha256.Sum256(x.blob)
			x.hash = hex.EncodeToString(sum[:])
		}
		thumb, _ := makeThumbEdge(x.blob, blockThumbEdge)
		picks = append(picks, pick{x.name, x.hash, thumb})
	}
	if len(picks) == 0 {
		writeErr(w, 400, "這則紀錄沒有選到相片", nil)
		return true
	}
	u := currentUser(r)
	tx, err := appDB.BeginTx(r.Context(), nil)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer tx.Rollback()
	now, added := time.Now().Unix(), 0
	for _, x := range picks {
		res, err := tx.Exec("INSERT OR IGNORE INTO photo_blocks(hash,thumb,name,note,report_id,by_name,created_at) VALUES(?,?,?,?,?,?,?)", x.hash, x.thumb, truncRunes(x.name, 120), note, id, u.username, now)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		n, _ := res.RowsAffected()
		added += int(n)
	}
	detail := strconv.Itoa(len(picks)) + " 張"
	if note != "" {
		detail += "：" + note
	}
	if err := logAudit(tx, u, "photo.block", strconv.FormatInt(id, 10), detail); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if drop {
		if gone, err := deleteReportTx(tx, id); err != nil || !gone {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if err := logAudit(tx, u, "report.delete", strconv.FormatInt(id, 10), "拉黑相片時一起刪除"); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
	}
	if err := tx.Commit(); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if drop {
		statsDrop()
	}
	writeJSON(w, 200, map[string]any{"ok": true, "blocked": len(picks), "added": added, "deleted": drop})
	return true
}

func (h *handler) deleteBlocks(w http.ResponseWriter, r *http.Request, p string) bool {
	m := reBlock.FindStringSubmatch(p)
	if m == nil {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	tx, err := appDB.BeginTx(r.Context(), nil)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer tx.Rollback()
	var name string
	err = tx.QueryRow("SELECT name FROM photo_blocks WHERE hash=?", m[1]).Scan(&name)
	if errors.Is(err, sql.ErrNoRows) {
		writeErr(w, 404, "黑名單裡沒有這張相片", nil)
		return true
	}
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if _, err := tx.Exec("DELETE FROM photo_blocks WHERE hash=?", m[1]); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if err := logAudit(tx, currentUser(r), "photo.unblock", m[1][:12], name); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if err := tx.Commit(); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	writeJSON(w, 200, map[string]any{"ok": true})
	return true
}
