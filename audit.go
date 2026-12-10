package main

// audit.go：後台操作紀錄（誰、何時、對什麼做了什麼）。和業務寫入在同一個交易裡：紀錄寫不進去，操作也不算數。
// 帳號被刪後 user_id 變 NULL，username 是當時的快照。自動儲存不記（歷史版本已經留了）。

import (
	"database/sql"
	"net/http"
	"strings"
	"time"
)

type execer interface {
	Exec(string, ...any) (sql.Result, error)
}

func logAudit(db execer, u *sessionUser, action, target, detail string) error {
	var id any
	name := ""
	if u != nil {
		id, name = u.id, u.username
	}
	_, err := db.Exec("INSERT INTO audit_log(user_id,username,action,target,detail,at) VALUES(?,?,?,?,?,?)",
		id, name, action, truncRunes(target, 200), truncRunes(detail, 2000), time.Now().Unix())
	return err
}

func (h *handler) getAudit(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/admin/audit" {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	q := r.URL.Query()
	limit, offset, _ := paging(q)
	where, args := []string{"1=1"}, []any{}
	if a := strings.TrimSpace(q.Get("action")); a != "" {
		where = append(where, "action LIKE ? ESCAPE '\\'")
		args = append(args, likeEsc(a)+"%")
	}
	if t := strings.TrimSpace(q.Get("target")); t != "" {
		where = append(where, "target=?")
		args = append(args, t)
	}
	rows, err := appDB.Query("SELECT id,user_id,username,action,target,detail,at FROM audit_log WHERE "+strings.Join(where, " AND ")+
		" ORDER BY id DESC LIMIT ? OFFSET ?", append(args, limit, offset)...)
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
