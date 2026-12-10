package main

// feedback.go：意見回饋，兩種共用一張表：
//   species：紀錄詳情的「辨識不對？」，指著一則公開紀錄上的一個物種（text 是「應該是什麼」，可空白）。
//   site：頁尾與常見問題的「意見回饋」，對整個網站的建議（text 必填）。
//   POST /api/feedback {kind, report, sci, text, contact, page, ver} → {ok, id}；匿名也能送，每個來源每小時最多 10 則。
//   後台 GET /api/admin/feedback?status=open|done|all、POST /api/admin/feedback/:id {status, note}。
//   物種的那種在後台同一張卡片上直接否定或確認那個物種（沿用 /api/admin/species/:id），回報者的話只是參考：模型只給建議，人確認才算。

import (
	"database/sql"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

var reAdminFeedback = regexp.MustCompile(`^/api/admin/feedback/(\d+)$`)

var feedbackRate = struct {
	sync.Mutex
	hour int64
	hits map[string]int
}{hits: map[string]int{}}

func feedbackAllow(r *http.Request) bool {
	hour := time.Now().Unix() / 3600
	who := clientIP(r)
	feedbackRate.Lock()
	defer feedbackRate.Unlock()
	if hour != feedbackRate.hour {
		feedbackRate.hour = hour
		feedbackRate.hits = map[string]int{}
	}
	feedbackRate.hits[who]++
	return feedbackRate.hits[who] <= 10
}

func (h *handler) postFeedback(w http.ResponseWriter, r *http.Request, p string) bool {
	switch {
	case p == "/api/feedback":
		var in struct {
			Kind, Sci, Text, Contact, Page, Ver string
			Report                              int
		}
		if !readBody(r, 16<<10, &in) {
			writeErr(w, 400, "格式不對", nil)
			return true
		}
		text := strings.TrimSpace(in.Text)
		if len([]rune(text)) > 1000 {
			writeErr(w, 400, "最多 1000 字", nil)
			return true
		}
		var zh string
		switch in.Kind {
		case "species":
			if in.Report <= 0 || !reportVisible(appDB, r, in.Report, false) {
				writeErr(w, 404, "找不到這則紀錄", nil)
				return true
			}
			if appDB.QueryRow("SELECT zh FROM report_species WHERE report_id=? AND sci=? AND tier<>'rejected' LIMIT 1", in.Report, in.Sci).Scan(&zh) != nil {
				writeErr(w, 404, "這則紀錄沒有這個物種", nil)
				return true
			}
		case "site":
			in.Report, in.Sci = 0, ""
			if len([]rune(text)) < 2 {
				writeErr(w, 400, "寫一點想說的話", nil)
				return true
			}
		default:
			writeErr(w, 400, "不知道是哪一種回饋", nil)
			return true
		}
		if !feedbackAllow(r) {
			writeErr(w, 429, "送太多次了，過一陣子再試", nil)
			return true
		}
		var uid any
		if me := currentUser(r); me != nil {
			uid = me.id
		}
		res, err := appDB.Exec("INSERT INTO feedback(kind,report_id,sci,zh,text,contact,page,ver,ua,user_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
			in.Kind, in.Report, in.Sci, zh, text, truncRunes(strings.TrimSpace(in.Contact), 100), truncRunes(in.Page, 100), truncRunes(in.Ver, 40),
			truncRunes(r.UserAgent(), 200), uid, time.Now().Unix())
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		id, _ := res.LastInsertId()
		writeJSON(w, 200, js{"ok": true, "id": id})
		return true
	case reAdminFeedback.MatchString(p):
		// 標成處理好了（done）或重新打開（open），可附一句備註
		if !requireAdmin(w, r) {
			return true
		}
		id, _ := strconv.ParseInt(reAdminFeedback.FindStringSubmatch(p)[1], 10, 64)
		var in struct{ Status, Note string }
		if !readBody(r, 8<<10, &in) || (in.Status != "open" && in.Status != "done") {
			writeErr(w, 400, "只能標成處理好了或重新打開", nil)
			return true
		}
		me := currentUser(r)
		tx, err := appDB.BeginTx(r.Context(), nil)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		defer tx.Rollback()
		var by, at any
		if in.Status == "done" {
			by, at = me.id, time.Now().Unix()
		} else {
			at = 0
		}
		res, err := tx.Exec("UPDATE feedback SET status=?,note=?,done_by=?,done_at=? WHERE id=?", in.Status, truncRunes(strings.TrimSpace(in.Note), 500), by, at, id)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if n, _ := res.RowsAffected(); n == 0 {
			writeErr(w, 404, "找不到這則回饋", nil)
			return true
		}
		if err = logAudit(tx, me, "feedback."+in.Status, strconv.FormatInt(id, 10), truncRunes(in.Note, 120)); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if err = tx.Commit(); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		writeJSON(w, 200, js{"ok": true})
		return true
	}
	return false
}

func (h *handler) getFeedback(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/admin/feedback" {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	where := "f.status='open'"
	switch r.URL.Query().Get("status") {
	case "done":
		where = "f.status='done'"
	case "all":
		where = "1"
	}
	rows, err := appDB.Query(`SELECT f.id,f.kind,f.report_id,f.sci,f.zh,f.text,f.contact,f.page,f.ver,f.ua,COALESCE(u.username,''),f.status,f.note,COALESCE(d.username,''),f.done_at,f.created_at,
		COALESCE((SELECT s.id FROM report_species s WHERE s.report_id=f.report_id AND s.sci=f.sci AND f.kind='species' ORDER BY s.id LIMIT 1),0),
		COALESCE((SELECT s.tier FROM report_species s WHERE s.report_id=f.report_id AND s.sci=f.sci AND f.kind='species' ORDER BY s.id LIMIT 1),'')
		FROM feedback f LEFT JOIN users u ON u.id=f.user_id LEFT JOIN users d ON d.id=f.done_by WHERE ` + where + ` ORDER BY f.id DESC LIMIT 300`)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer rows.Close()
	out := []js{}
	for rows.Next() {
		var id, rid, doneAt, at, sid int64
		var kind, sci, zh, text, contact, page, ver, ua, user, status, note, doneBy, tier string
		if rows.Scan(&id, &kind, &rid, &sci, &zh, &text, &contact, &page, &ver, &ua, &user, &status, &note, &doneBy, &doneAt, &at, &sid, &tier) != nil {
			continue
		}
		o := js{"id": id, "kind": kind, "text": text, "contact": contact, "page": page, "ver": ver, "ua": ua, "user": user, "status": status, "note": note, "at": at}
		if kind == "species" {
			o["report"], o["sci"], o["zh"], o["species_id"], o["tier"] = rid, sci, zh, sid, tier
		}
		if status == "done" {
			o["done_by"], o["done_at"] = doneBy, doneAt
		}
		out = append(out, o)
	}
	writeJSON(w, 200, out)
	return true
}

// feedbackOpen：後台分頁列上「回饋」的小數字。
func feedbackOpen() int64 {
	var n int64
	if err := appDB.QueryRow("SELECT COUNT(*) FROM feedback WHERE status='open'").Scan(&n); err != nil && err != sql.ErrNoRows {
		return 0
	}
	return n
}
