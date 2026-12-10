package main

// notices.go：公告。內文與故事同一套格式（rich.go，根節點是 note：只有文字與相片），
// 狀態 draft／published；置頂的排最前面。首頁「最新公告」與 /notice 都向 /api/notices 要。

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

var (
	reNoticeAdmin = regexp.MustCompile(`^/api/admin/notices/(\d+)$`)
	noticeTags    = []string{"", "重要", "更新", "活動"}
)

const emptyNote = `{"type":"note"}`

func noticeRows(where string) ([]map[string]any, error) {
	rows, err := appDB.Query(`SELECT n.id,n.tag,n.title,n.body,n.pinned,n.status,n.published_at,n.updated_at,COALESCE(u.username,'')
		FROM notices n LEFT JOIN users u ON u.id=n.updated_by WHERE ` + where + ` ORDER BY n.pinned DESC,n.published_at DESC,n.id DESC LIMIT 200`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, pinned, pubAt, upAt int64
		var tag, title, body, status, by string
		if err := rows.Scan(&id, &tag, &title, &body, &pinned, &status, &pubAt, &upAt, &by); err != nil {
			return nil, err
		}
		if body == "" {
			body = emptyNote
		}
		out = append(out, map[string]any{"id": id, "tag": tag, "title": title, "body": body, "pinned": pinned == 1, "status": status,
			"published_at": pubAt, "updated_at": upAt, "updated_by": by})
	}
	return out, rows.Err()
}

func (h *handler) getNotices(w http.ResponseWriter, r *http.Request, p string) bool {
	switch p {
	case "/api/notices":
		list, err := noticeRows("n.status='published'")
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		for _, n := range list {
			doc, err := parseDoc(n["body"].(string))
			if err != nil {
				doc = &richNode{Type: "note"}
			}
			n["body"] = richPublic(doc)
			delete(n, "status")
			delete(n, "updated_at")
			delete(n, "updated_by")
		}
		body, _ := json.Marshal(map[string]any{"notices": list})
		writeCached(w, r, body)
		return true
	case "/api/admin/notices":
		if !requireAdmin(w, r) {
			return true
		}
		list, err := noticeRows("1=1")
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		for _, n := range list {
			n["body"] = json.RawMessage(n["body"].(string))
		}
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, 200, list)
		return true
	}
	return false
}

type noticeInput struct {
	Tag    string
	Title  string
	Body   json.RawMessage
	Pinned bool
	Status string
}

func (in *noticeInput) clean() (string, error) {
	in.Title = strings.TrimSpace(cleanStr(in.Title))
	if in.Title == "" || utf8.RuneCountInString(in.Title) > 80 {
		return "", richFail("標題要有 1–80 字")
	}
	if !inList(in.Tag, noticeTags) {
		return "", richFail("標籤只能是重要、更新或活動")
	}
	if in.Status != "draft" && in.Status != "published" {
		return "", richFail("狀態不對")
	}
	if len(in.Body) == 0 || string(in.Body) == "null" {
		in.Body = json.RawMessage(emptyNote)
	}
	doc, err := richClean(in.Body, "note")
	if err != nil {
		return "", err
	}
	if sha := missingMedia(appDB, doc); sha != "" {
		return "", richFail("有相片不見了，請重新上傳")
	}
	js, _ := json.Marshal(doc)
	return string(js), nil
}

func (h *handler) postNotices(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/admin/notices" {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	var in noticeInput
	if !readBody(r, richMaxBytes+4096, &in) {
		writeErr(w, 400, "JSON 解析失敗或內容太大", nil)
		return true
	}
	body, err := in.clean()
	if err != nil {
		writeRichErr(w, err)
		return true
	}
	u := currentUser(r)
	now := time.Now().Unix()
	pubAt := int64(0)
	if in.Status == "published" {
		pubAt = now
	}
	tx, err := appDB.BeginTx(r.Context(), nil)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer tx.Rollback()
	res, err := tx.Exec("INSERT INTO notices(tag,title,body,pinned,status,published_at,updated_by,updated_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
		in.Tag, in.Title, body, boolToInt(in.Pinned), in.Status, pubAt, u.id, now, now)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	id, _ := res.LastInsertId()
	if err = logAudit(tx, u, "notice.create", strconv.FormatInt(id, 10), in.Title+"（"+in.Status+"）"); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if err = tx.Commit(); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	writeJSON(w, 200, map[string]any{"ok": true, "id": id})
	return true
}

func (h *handler) putNotices(w http.ResponseWriter, r *http.Request, p string) bool {
	if !reNoticeAdmin.MatchString(p) {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	id, _ := strconv.ParseInt(reNoticeAdmin.FindStringSubmatch(p)[1], 10, 64)
	var in noticeInput
	if !readBody(r, richMaxBytes+4096, &in) {
		writeErr(w, 400, "JSON 解析失敗或內容太大", nil)
		return true
	}
	body, err := in.clean()
	if err != nil {
		writeRichErr(w, err)
		return true
	}
	tx, err := appDB.BeginTx(r.Context(), nil)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer tx.Rollback()
	var pubAt int64
	var status string
	if err = tx.QueryRow("SELECT published_at,status FROM notices WHERE id=?", id).Scan(&pubAt, &status); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeErr(w, 404, "找不到這則公告", nil)
		} else {
			writeErr(w, 500, "DB 錯誤", nil)
		}
		return true
	}
	now := time.Now().Unix()
	if in.Status == "published" && status != "published" { // 草稿第一次公開：發布時間是現在
		pubAt = now
	}
	u := currentUser(r)
	if _, err = tx.Exec("UPDATE notices SET tag=?,title=?,body=?,pinned=?,status=?,published_at=?,updated_by=?,updated_at=? WHERE id=?",
		in.Tag, in.Title, body, boolToInt(in.Pinned), in.Status, pubAt, u.id, now, id); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if err = logAudit(tx, u, "notice.update", strconv.FormatInt(id, 10), in.Title+"（"+in.Status+"）"); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if err = tx.Commit(); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	writeJSON(w, 200, map[string]any{"ok": true, "id": id})
	return true
}

func (h *handler) deleteNotices(w http.ResponseWriter, r *http.Request, p string) bool {
	if !reNoticeAdmin.MatchString(p) {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	id, _ := strconv.ParseInt(reNoticeAdmin.FindStringSubmatch(p)[1], 10, 64)
	tx, err := appDB.BeginTx(r.Context(), nil)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer tx.Rollback()
	var title string
	if err = tx.QueryRow("SELECT title FROM notices WHERE id=?", id).Scan(&title); err != nil {
		writeErr(w, 404, "找不到這則公告", nil)
		return true
	}
	if _, err = tx.Exec("DELETE FROM notices WHERE id=?", id); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if err = logAudit(tx, currentUser(r), "notice.delete", strconv.FormatInt(id, 10), title); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if err = tx.Commit(); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	writeJSON(w, 200, map[string]any{"ok": true})
	return true
}
