package main

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

var repFields = []string{"river", "river_code", "basin", "authority", "location", "description", "contact", "status", "note", "taken_at", "photo_lat", "photo_lon"}

func (h *handler) getUsers(w http.ResponseWriter, r *http.Request, p string) bool {
	switch {
	case reUserAvatar.MatchString(p):
		// 頭像公開讀（導覽顯示用，不含個資）
		id := reUserAvatar.FindStringSubmatch(p)[1]
		db := appDB
		var blob []byte
		var name sql.NullString
		err := db.QueryRow("SELECT avatar_blob,avatar_name FROM users WHERE id=?", id).Scan(&blob, &name)
		if err != nil || blob == nil {
			w.WriteHeader(http.StatusNotFound)
			return true
		}
		// 同一網址換頭像後要立刻生效：每次以 ETag 重新驗證，未變更回 304。
		sum := sha256.Sum256(blob)
		etag := `"` + hex.EncodeToString(sum[:8]) + `"`
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("ETag", etag)
		if r.Header.Get("If-None-Match") == etag {
			w.WriteHeader(http.StatusNotModified)
			return true
		}
		servePhotoBlob(w, blob, name.String)
		return true
	case p == "/api/users":
		// 後台用戶列表（管理員）
		if !requireAdmin(w, r) {
			return true
		}
		limit, offset, order := paging(r.URL.Query())
		q := strings.TrimSpace(r.URL.Query().Get("q"))
		db := appDB
		var rows *sql.Rows
		var err error
		base := "SELECT u.id,u.username,u.phone,u.is_admin,u.demo,u.created_at," +
			"length(u.avatar_blob) AS avatar_size," +
			"(SELECT COUNT(*) FROM reports r WHERE r.user_id=u.id) AS reports," +
			"(SELECT COUNT(*) FROM sessions s WHERE s.user_id=u.id AND s.expires_at>" + strconv.FormatInt(time.Now().Unix(), 10) + ") AS logins," +
			"(SELECT GROUP_CONCAT(e.email,',') FROM user_emails e WHERE e.user_id=u.id) AS emails" +
			" FROM users u"
		if q != "" {
			like := "%" + likeEsc(q) + "%"
			rows, err = db.Query(base+" WHERE u.username LIKE ? ESCAPE '\\' OR u.phone LIKE ? ESCAPE '\\' ORDER BY u.id "+order+" LIMIT ? OFFSET ?",
				like, like, limit, offset)
		} else {
			rows, err = db.Query(base+" ORDER BY u.id "+order+" LIMIT ? OFFSET ?", limit, offset)
		}
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		defer rows.Close()
		list, err := rowsToMaps(rows)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		writeJSON(w, 200, list)
		return true

	}
	return false
}

func (h *handler) postAvatar(w http.ResponseWriter, r *http.Request, p string) bool {
	switch {
	case p == "/api/auth/avatar":
		// 頭像上傳（multipart，圖片 ≤2MB；canvas 壓縮由前端做，後端驗大小＋魔術位元組真圖）
		u := currentUser(r)
		if u == nil {
			writeErr(w, 401, "尚未登入", nil)
			return true
		}
		r.Body = http.MaxBytesReader(w, r.Body, 3_000_000)
		if err := r.ParseMultipartForm(3_000_000); err != nil {
			writeErr(w, 400, "表單解析失敗", nil)
			return true
		}
		defer r.MultipartForm.RemoveAll()
		files := r.MultipartForm.File["avatar"]
		if len(files) == 0 {
			writeErr(w, 400, "請選擇要上傳的頭像圖片", nil)
			return true
		}
		f, err := files[0].Open()
		if err != nil {
			writeErr(w, 400, "圖片讀取失敗，請換一張再試", nil)
			return true
		}
		blob, err := io.ReadAll(io.LimitReader(f, 2_000_001))
		f.Close()
		if err != nil || len(blob) == 0 {
			writeErr(w, 400, "圖片讀取失敗，請換一張再試", nil)
			return true
		}
		if len(blob) > 2_000_000 {
			writeErr(w, 400, "頭像超過 2MB，請換一張較小的圖片", nil)
			return true
		}
		if kind := sniffImageKind(blob); kind == "" || kind == "heic" {
			writeErr(w, 400, "頭像不是支援的圖片格式（jpeg／png／webp／gif／avif）", nil)
			return true
		}
		name := truncRunes(filepath.Base(files[0].Filename), 120)
		db := appDB
		if _, err := db.Exec("UPDATE users SET avatar_name=?,avatar_blob=? WHERE id=?", name, blob, u.id); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		writeJSON(w, 200, map[string]any{"ok": true, "avatar_name": name})
		return true
	}
	return false
}

// postUserAdmin：POST /api/admin/users/{id}/revoke 撤銷這個帳號所有的登入（手機遺失、密碼外流時用）。
func (h *handler) postUserAdmin(w http.ResponseWriter, r *http.Request, p string) bool {
	m := reUserRevoke.FindStringSubmatch(p)
	if m == nil {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	target, _ := strconv.Atoi(m[1])
	tx, err := appDB.BeginTx(r.Context(), nil)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer tx.Rollback()
	var name string
	if err = tx.QueryRow("SELECT username FROM users WHERE id=?", target).Scan(&name); err != nil {
		writeErr(w, 404, "找不到該筆資料", nil)
		return true
	}
	res, err := tx.Exec("DELETE FROM sessions WHERE user_id=?", target)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	n, _ := res.RowsAffected()
	if err = logAudit(tx, currentUser(r), "user.revoke", name, strconv.FormatInt(n, 10)+" 個登入"); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if err = tx.Commit(); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	writeJSON(w, 200, map[string]any{"ok": true, "revoked": n})
	return true
}

func (h *handler) putUsers(w http.ResponseWriter, r *http.Request, p string) bool {
	if !reUserID.MatchString(p) {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	target, err := strconv.Atoi(reUserID.FindStringSubmatch(p)[1])
	if err != nil || target <= 0 {
		writeErr(w, 404, "找不到該筆資料", nil)
		return true
	}
	input, ok := readJSON(r, 2_000_000)
	if !ok {
		writeErr(w, 400, "JSON 解析失敗", nil)
		return true
	}
	if bad := stringFields(input, "username", "phone"); bad != "" {
		writeErr(w, 400, bad+" 須為字串", map[string]string{bad: "須為字串"})
		return true
	}
	_, hasName := input["username"]
	_, hasPhone := input["phone"]
	wantedName, wantedPhone := strings.TrimSpace(strOf(input, "username")), strings.TrimSpace(strOf(input, "phone"))
	if hasPhone && wantedPhone != "" && !rePhone.MatchString(wantedPhone) {
		writeErr(w, 400, "手機須為 09 開頭 10 碼", map[string]string{"phone": "手機格式不正確"})
		return true
	}
	var emails []string
	rawEmails, hasEmails := input["emails"]
	if hasEmails {
		var problem string
		if emails, problem = parseEmails(rawEmails); problem != "" {
			writeErr(w, 400, problem, map[string]string{"emails": problem})
			return true
		}
	}
	rawAdmin, hasAdmin := input["is_admin"]
	wantedAdmin := false
	if hasAdmin {
		var ok bool
		wantedAdmin, ok = rawAdmin.(bool)
		if !ok {
			writeErr(w, 400, "管理員旗標須為布林值", nil)
			return true
		}
	}
	rawDemo, hasDemo := input["demo"] // 示範帳號（見 util.go 的 pubWhere）
	wantedDemo := false
	if hasDemo {
		var ok bool
		if wantedDemo, ok = rawDemo.(bool); !ok {
			writeErr(w, 400, "示範旗標須為布林值", nil)
			return true
		}
	}
	if !hasName && !hasPhone && !hasEmails && !hasAdmin && !hasDemo {
		writeErr(w, 400, "沒有可更新的欄位", nil)
		return true
	}
	tx, err := appDB.BeginTx(r.Context(), nil)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer tx.Rollback()
	var oldName, oldPhone string
	var oldAdmin, oldDemo int
	if err = tx.QueryRow("SELECT username,phone,is_admin,demo FROM users WHERE id=?", target).Scan(&oldName, &oldPhone, &oldAdmin, &oldDemo); err != nil {
		writeErr(w, 404, "找不到該筆資料", nil)
		return true
	}
	if !hasName {
		wantedName = oldName
	}
	// 只檢查真正改動的用戶名：舊資料不合新規則時，管理員仍能修改該帳號的其他欄位。
	if wantedName != oldName {
		if problem := usernameProblem(wantedName); problem != "" {
			writeErr(w, 400, problem, map[string]string{"username": problem})
			return true
		}
	}
	if !hasPhone {
		wantedPhone = oldPhone
	}
	if !hasAdmin {
		wantedAdmin = oldAdmin == 1
	}
	if !hasDemo {
		wantedDemo = oldDemo == 1
	}
	if wantedDemo && wantedAdmin {
		writeErr(w, 400, "示範帳號不能是管理員", nil)
		return true
	}
	if oldDemo == 1 && !wantedDemo { // 取消示範會讓它的假回報變成公開的：先刪掉回報
		var n int
		if err = tx.QueryRow("SELECT COUNT(*) FROM reports WHERE user_id=?", target).Scan(&n); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if n > 0 {
			writeErr(w, 409, "示範帳號還有 "+strconv.Itoa(n)+" 則紀錄，刪除後才能取消示範", nil)
			return true
		}
	}
	if hasPhone && wantedPhone != "" {
		var count int
		if err = tx.QueryRow("SELECT COUNT(*) FROM users WHERE phone=? AND id<>?", wantedPhone, target).Scan(&count); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if count != 0 {
			writeErr(w, 409, "此手機已有人使用", map[string]string{"phone": "已有人使用"})
			return true
		}
	}
	var emailCount int
	if hasEmails {
		emailCount = len(emails)
	} else if err = tx.QueryRow("SELECT COUNT(*) FROM user_emails WHERE user_id=?", target).Scan(&emailCount); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if !wantedAdmin && wantedPhone == "" && emailCount == 0 {
		writeErr(w, 400, "手機與郵箱請至少保留一項", nil)
		return true
	}
	if oldAdmin == 1 && !wantedAdmin {
		var count int
		if err = tx.QueryRow("SELECT COUNT(*) FROM users WHERE is_admin=1").Scan(&count); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if count <= 1 {
			writeErr(w, 400, "不可拔掉最後一個管理員", nil)
			return true
		}
	}
	if hasEmails {
		for _, email := range emails {
			var owner int
			err = tx.QueryRow("SELECT user_id FROM user_emails WHERE email=?", email).Scan(&owner)
			if err == nil && owner != target {
				writeErr(w, 409, "此郵箱已屬於其他帳號，請以所有權證明合併", map[string]string{"emails": "郵箱已被使用"})
				return true
			}
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
		}
		if _, err = tx.Exec("DELETE FROM user_emails WHERE user_id=?", target); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		for _, email := range emails {
			if _, err = tx.Exec("INSERT INTO user_emails(user_id,email,created_at) VALUES(?,?,?)", target, email, time.Now().Unix()); err != nil {
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
		}
	}
	if _, err = tx.Exec("UPDATE users SET username=?,phone=?,is_admin=?,demo=? WHERE id=?", wantedName, wantedPhone, boolToInt(wantedAdmin), boolToInt(wantedDemo), target); err != nil {
		writeErr(w, 409, "用戶名已有人使用或資料衝突", nil)
		return true
	}
	changes := []string{}
	for _, c := range []struct {
		on   bool
		name string
	}{{wantedName != oldName, "用戶名"}, {wantedPhone != oldPhone, "手機"}, {hasEmails, "郵箱"}, {wantedAdmin != (oldAdmin == 1), "管理員"}, {wantedDemo != (oldDemo == 1), "示範"}} {
		if c.on {
			changes = append(changes, c.name)
		}
	}
	if err = logAudit(tx, currentUser(r), "user.update", wantedName, strings.Join(changes, "、")); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if err = tx.Commit(); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	writeJSON(w, 200, map[string]any{"ok": true, "id": target})
	return true
}
