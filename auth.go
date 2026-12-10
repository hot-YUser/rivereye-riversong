package main

import (
	"context"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const pbkdf2Iter = 150000
const sessionTTL = int64(30 * 24 * 3600)

// 密碼嘗試節流：同一帳號在視窗內連續失敗達上限即暫停驗證，擋暴力猜測；驗證成功即清除。
const (
	guardFails  = 8
	guardWindow = 10 * time.Minute
)

type guardEntry struct {
	fails    int
	inflight int // 正在驗證中的嘗試：先佔名額，並行請求不能同時通過檢查
	since    time.Time
}

var guardMu sync.Mutex
var guardDone = sync.NewCond(&guardMu) // 有驗證結束就喚醒排隊中的請求
var guardHits = map[int]*guardEntry{}

// checkPassword 驗證帳號密碼並計入節流；blocked 為 true 時未驗證，呼叫方回 429。
// 名額＝上限減去已失敗次數；名額被進行中的驗證佔滿時排隊等候（不直接拒絕正確密碼的並行請求）。
func checkPassword(userID int, stored, pw string) (ok, blocked bool) {
	guardMu.Lock()
	var entry *guardEntry
	for {
		entry = guardHits[userID]
		if entry != nil && entry.inflight == 0 && time.Since(entry.since) > guardWindow {
			entry = nil
		}
		if entry == nil {
			entry = &guardEntry{since: time.Now()}
			guardHits[userID] = entry
		}
		if entry.fails >= guardFails {
			guardMu.Unlock()
			return false, true
		}
		if entry.fails+entry.inflight < guardFails {
			break
		}
		guardDone.Wait()
	}
	entry.inflight++
	guardMu.Unlock()
	ok = verifyPass(stored, pw)
	guardMu.Lock()
	entry.inflight--
	if ok {
		entry.fails = 0
	} else {
		entry.fails++
	}
	if entry.fails == 0 && entry.inflight == 0 && guardHits[userID] == entry {
		delete(guardHits, userID)
	}
	guardDone.Broadcast()
	guardMu.Unlock()
	return ok, false
}

// 查無帳號時也跑一次同成本的驗證，回應時間不洩漏帳號是否存在。
var dummyOnce sync.Once
var dummyHash string

func spendPassword(pw string) {
	dummyOnce.Do(func() { dummyHash, _ = hashPass("rivereye-timing-guard") })
	verifyPass(dummyHash, pw)
}

// bearerToken 以與 authenticate 相同的規則取出 Bearer token。
func bearerToken(r *http.Request) string {
	fields := strings.Fields(r.Header.Get("Authorization"))
	if len(fields) == 2 && strings.EqualFold(fields[0], "Bearer") {
		return fields[1]
	}
	return ""
}

// stringFields：指定欄位若存在就必須是字串，型別錯誤不得被當成空值默默處理。
func stringFields(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if v, has := m[k]; has {
			if _, ok := v.(string); !ok {
				return k
			}
		}
	}
	return ""
}

func writeTooMany(w http.ResponseWriter) {
	writeErr(w, http.StatusTooManyRequests, "密碼錯誤次數過多，請 10 分鐘後再試", nil)
}

// usernameProblem：用戶名規則。不可像手機或郵箱，避免冒用他人的登入識別。
func usernameProblem(name string) string {
	n := utf8.RuneCountInString(name)
	switch {
	case n < 2 || n > 24:
		return "用戶名須為 2–24 字"
	case strings.Contains(name, ":"):
		return "用戶名不可含冒號"
	case strings.Contains(name, "@") || rePhone.MatchString(name):
		return "用戶名不可使用手機或郵箱格式"
	}
	return ""
}

// normEmail：郵箱一律小寫保存與比對（大小寫不同不得變成兩個帳號）。
func normEmail(s string) string { return strings.ToLower(strings.TrimSpace(s)) }

// parseEmails 接受字串（逗號分隔，含全形逗號）或字串陣列；正規化、驗證並去重。
func parseEmails(raw any) ([]string, string) {
	var items []string
	switch value := raw.(type) {
	case string:
		items = strings.Split(strings.ReplaceAll(value, "，", ","), ",")
	case []any:
		for _, item := range value {
			email, ok := item.(string)
			if !ok {
				return nil, "郵箱須為字串"
			}
			items = append(items, email)
		}
	default:
		return nil, "郵箱須為字串或陣列"
	}
	seen := map[string]bool{}
	out := []string{}
	for _, item := range items {
		email := normEmail(item)
		if email == "" || seen[email] {
			continue
		}
		if !reEmail.MatchString(email) {
			return nil, "郵箱格式不正確：" + email
		}
		seen[email] = true
		out = append(out, email)
	}
	return out, ""
}

// 新密碼只產生 PBKDF2；加密失敗不得退回弱雜湊。
func hashPass(pw string) (string, error) {
	var salt [16]byte
	if _, err := rand.Read(salt[:]); err != nil {
		return "", err
	}
	key, err := pbkdf2.Key(sha256.New, pw, salt[:], pbkdf2Iter, 32)
	if err != nil {
		return "", err
	}
	return "pbkdf2-sha256$" + strconv.Itoa(pbkdf2Iter) + "$" + base64.StdEncoding.EncodeToString(salt[:]) + "$" + base64.StdEncoding.EncodeToString(key), nil
}

func verifyPass(stored, pw string) bool {
	if len(pw) > 64 || len(stored) > 256 {
		return false
	}
	if strings.HasPrefix(stored, "pbkdf2-sha256$") {
		parts := strings.Split(stored, "$")
		if len(parts) != 4 {
			return false
		}
		iter, err := strconv.Atoi(parts[1])
		if err != nil || iter < 10000 || iter > 1000000 {
			return false
		}
		salt, saltErr := base64.StdEncoding.DecodeString(parts[2])
		want, keyErr := base64.StdEncoding.DecodeString(parts[3])
		if saltErr != nil || keyErr != nil || len(salt) != 16 || len(want) != 32 {
			return false
		}
		got, err := pbkdf2.Key(sha256.New, pw, salt, iter, 32)
		return err == nil && subtle.ConstantTimeCompare(got, want) == 1
	}
	if strings.HasPrefix(stored, "sha256:") {
		spendPassword(pw) // 舊格式也付出一次 PBKDF2 的時間，回應快慢不洩漏帳號狀態
		sum := sha256.Sum256([]byte("rivereye-salt::" + pw))
		return subtle.ConstantTimeCompare([]byte("sha256:"+hex.EncodeToString(sum[:])), []byte(stored)) == 1
	}
	return false
}

func newToken() string {
	var bytes [24]byte
	// Go 1.27 的 rand.Read 在熵來源故障時由 runtime 終止，不會回傳弱 token。
	rand.Read(bytes[:])
	return hex.EncodeToString(bytes[:])
}

// tokenHash：資料庫只存 token 的 sha256。token 本身是 192 位元隨機值，不需要加鹽或慢雜湊。
func tokenHash(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func newSession(db interface {
	Exec(string, ...any) (sql.Result, error)
}, userID int) (string, error) {
	token := newToken()
	now := time.Now().Unix()
	_, err := db.Exec("INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)", tokenHash(token), userID, now, now+sessionTTL)
	return token, err
}

type userContextKey struct{}

// dispatcher 解析一次；匿名不查 DB。後續權限判定共用同一請求的身份快照。
func authenticate(r *http.Request) (*http.Request, error) {
	headers := r.Header.Values("Authorization")
	if len(headers) != 1 {
		return r, nil
	}
	fields := strings.Fields(headers[0])
	if len(fields) != 2 {
		return r, nil
	}
	var user sessionUser
	var admin, demo int
	var err error
	switch {
	case strings.EqualFold(fields[0], "Bearer"):
		err = appDB.QueryRowContext(r.Context(), "SELECT u.id,u.username,u.is_admin,u.demo FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?", tokenHash(fields[1]), time.Now().Unix()).Scan(&user.id, &user.username, &admin, &demo)
	case strings.EqualFold(fields[0], "Basic"):
		raw, decodeErr := base64.StdEncoding.DecodeString(fields[1])
		if decodeErr != nil {
			return r, nil
		}
		name, password, ok := strings.Cut(string(raw), ":")
		if !ok {
			return r, nil
		}
		var hash string
		err = appDB.QueryRowContext(r.Context(), "SELECT id,username,pass_hash,is_admin FROM users WHERE username=?", name).Scan(&user.id, &user.username, &hash, &admin)
		if err == nil {
			if admin != 1 {
				return r, nil
			}
			if ok, _ := checkPassword(user.id, hash, password); !ok {
				return r, nil
			}
		}
	default:
		return r, nil
	}
	if errors.Is(err, sql.ErrNoRows) {
		return r, nil
	}
	if err != nil {
		return r, err
	}
	user.isAdmin = admin == 1
	user.demo = demo == 1
	return r.WithContext(context.WithValue(r.Context(), userContextKey{}, &user)), nil
}

func currentUser(r *http.Request) *sessionUser {
	user, _ := r.Context().Value(userContextKey{}).(*sessionUser)
	return user
}

// requireAdmin 失敗只回 JSON 401；不送 WWW-Authenticate，免得瀏覽器對 fetch 彈出原生帳密框。
func requireAdmin(w http.ResponseWriter, r *http.Request) bool {
	if user := currentUser(r); user != nil && user.isAdmin {
		return true
	}
	writeErr(w, http.StatusUnauthorized, "需要管理員權限", nil)
	return false
}

func adminOf(r *http.Request) (*sessionUser, bool) {
	user := currentUser(r)
	return user, user != nil && user.isAdmin
}

// findUserID：以手機、郵箱或用戶名擇一尋找帳號。手機／郵箱格式優先比對聯絡資料，
// 舊資料中長得像手機或郵箱的用戶名才不會遮住真正擁有該手機／郵箱的帳號。
func findUserID(db *sql.DB, login string) int {
	var id int
	if rePhone.MatchString(login) {
		if err := db.QueryRow("SELECT id FROM users WHERE phone=?", login).Scan(&id); err == nil {
			return id
		}
	}
	if strings.Contains(login, "@") {
		if err := db.QueryRow("SELECT user_id FROM user_emails WHERE email=?", normEmail(login)).Scan(&id); err == nil {
			return id
		}
	}
	if err := db.QueryRow("SELECT id FROM users WHERE username=?", login).Scan(&id); err == nil {
		return id
	}
	return 0
}

// mergeUsers：把 from 合併進 to（回報改掛、手機互補、頭像互補、郵箱搬家、清 from sessions、刪 from）。
// 全程同一交易；失敗整批回滾，不留半套。管理員永遠是存活方（from 是 admin 而 to 不是→反轉方向，呼叫方須處理存活方變更）。
// 回傳搬移的回報數與實際存活方 id。
func mergeUsers(db *sql.DB, from, to int) (moved int64, alive int, err error) {
	if from == to {
		return 0, to, nil
	}
	var fromAdmin, toAdmin int
	if err := db.QueryRow("SELECT is_admin FROM users WHERE id=?", from).Scan(&fromAdmin); err != nil {
		return 0, 0, err
	}
	if err := db.QueryRow("SELECT is_admin FROM users WHERE id=?", to).Scan(&toAdmin); err != nil {
		return 0, 0, err
	}
	if fromAdmin == 1 && toAdmin == 0 {
		return mergeUsers(db, to, from)
	}
	tx, err := db.Begin()
	if err != nil {
		return 0, 0, err
	}
	defer func() {
		if err != nil {
			_ = tx.Rollback()
		}
	}()
	if _, err = tx.Exec("UPDATE chat_conversations SET user_id=? WHERE user_id=?", to, from); err != nil {
		return 0, 0, err
	}
	res, err := tx.Exec("UPDATE reports SET user_id=? WHERE user_id=?", to, from)
	if err != nil {
		return 0, 0, err
	}
	moved, _ = res.RowsAffected()
	var fromPhone, toPhone string
	var fromAvatarName sql.NullString
	var fromAvatar []byte
	var toAvatarLen sql.NullInt64
	if err := tx.QueryRow("SELECT phone,avatar_name,avatar_blob FROM users WHERE id=?", from).Scan(&fromPhone, &fromAvatarName, &fromAvatar); err != nil {
		return 0, 0, err
	}
	if err := tx.QueryRow("SELECT phone,length(avatar_blob) FROM users WHERE id=?", to).Scan(&toPhone, &toAvatarLen); err != nil {
		return 0, 0, err
	}
	if toPhone == "" && fromPhone != "" {
		if _, err := tx.Exec("UPDATE users SET phone=? WHERE id=?", fromPhone, to); err != nil {
			return 0, 0, err
		}
	}
	if (!toAvatarLen.Valid || toAvatarLen.Int64 == 0) && len(fromAvatar) > 0 {
		avName := ""
		if fromAvatarName.Valid {
			avName = fromAvatarName.String
		}
		if _, err := tx.Exec("UPDATE users SET avatar_name=?,avatar_blob=? WHERE id=?", avName, fromAvatar, to); err != nil {
			return 0, 0, err
		}
	}
	// 郵箱搬家：先讀 from 清單→刪 from rows→插 to（UNIQUE 在 email 全域，IGNORE 防 to 已有同值）。
	var emails []string
	rows, err := tx.Query("SELECT email FROM user_emails WHERE user_id=?", from)
	if err != nil {
		return 0, 0, err
	}
	for rows.Next() {
		var e string
		if err := rows.Scan(&e); err != nil {
			rows.Close()
			return 0, 0, err
		}
		emails = append(emails, e)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, 0, err
	}
	if _, err := tx.Exec("DELETE FROM user_emails WHERE user_id=?", from); err != nil {
		return 0, 0, err
	}
	for _, e := range emails {
		if _, err := tx.Exec("INSERT OR IGNORE INTO user_emails(user_id,email,created_at) VALUES(?,?,?)", to, e, time.Now().Unix()); err != nil {
			return 0, 0, err
		}
	}
	if _, err := tx.Exec("DELETE FROM sessions WHERE user_id=?", from); err != nil {
		return 0, 0, err
	}
	if _, err := tx.Exec("DELETE FROM users WHERE id=?", from); err != nil {
		return 0, 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, 0, err
	}
	return moved, to, nil
}

func emailsOf(db *sql.DB, userID int) ([]string, error) {
	rows, err := db.Query("SELECT email FROM user_emails WHERE user_id=? ORDER BY id", userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var email string
		if err := rows.Scan(&email); err != nil {
			return nil, err
		}
		out = append(out, email)
	}
	return out, rows.Err()
}

func (h *handler) getAuth(w http.ResponseWriter, r *http.Request, p string) bool {
	switch {
	case p == "/api/auth/me":
		u := currentUser(r)
		if u == nil {
			writeErr(w, 401, "尚未登入", nil)
			return true
		}
		db := appDB
		var phone, avatarName, avatarRev string
		var avatarSize int64
		// avatar_rev：長度＋影像中段 8 位元組。換了頭像就換網址，瀏覽器不會沿用記憶體中的舊圖。
		if err := db.QueryRow("SELECT phone,avatar_name,COALESCE(length(avatar_blob),0),COALESCE(hex(substr(avatar_blob,length(avatar_blob)/2,8)),'') FROM users WHERE id=?", u.id).
			Scan(&phone, &avatarName, &avatarSize, &avatarRev); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		emailList, err := emailsOf(db, u.id)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		writeJSON(w, 200, map[string]any{"ok": true, "id": u.id, "username": u.username, "phone": phone, "emails": emailList,
			"is_admin": u.isAdmin, "demo": u.demo, "has_avatar": avatarSize > 0, "avatar_name": avatarName, "avatar_rev": strconv.FormatInt(avatarSize, 10) + avatarRev})
		return true
	}
	return false
}

func (h *handler) postAuth(w http.ResponseWriter, r *http.Request, p string) bool {
	switch {
	case p == "/api/auth/register":
		m, ok := readJSON(r, 2_000_000)
		if !ok {
			writeErr(w, 400, "JSON 解析失敗", nil)
			return true
		}
		username, phone, email := strings.TrimSpace(strOf(m, "username")), strings.TrimSpace(strOf(m, "phone")), normEmail(strOf(m, "email"))
		password := strOf(m, "password")
		errs := map[string]string{}
		if problem := usernameProblem(username); problem != "" {
			errs["username"] = problem
		}
		if phone != "" && !rePhone.MatchString(phone) {
			errs["phone"] = "手機須為 09 開頭 10 碼"
		}
		if email != "" && !reEmail.MatchString(email) {
			errs["email"] = "郵箱格式不正確"
		}
		if phone == "" && email == "" {
			errs["contact"] = "手機、郵箱請至少填寫一項"
		}
		if len(password) < 4 || len(password) > 64 {
			errs["password"] = "密碼須為 4–64 位元組"
		}
		if len(errs) != 0 {
			writeErr(w, 400, joinErrs(errs, []string{"username", "phone", "email", "contact", "password"}), errs)
			return true
		}
		hash, err := hashPass(password)
		if err != nil {
			writeErr(w, 500, "密碼處理失敗", nil)
			return true
		}
		tx, err := appDB.BeginTx(r.Context(), nil)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		defer tx.Rollback()
		for _, check := range []struct{ field, value, query string }{
			{"username", username, "SELECT COUNT(*) FROM users WHERE username=?"},
			{"phone", phone, "SELECT COUNT(*) FROM users WHERE phone<>'' AND phone=?"},
			{"email", email, "SELECT COUNT(*) FROM user_emails WHERE email=?"},
		} {
			if check.value == "" {
				continue
			}
			var count int
			if err := tx.QueryRow(check.query, check.value).Scan(&count); err != nil {
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
			if count != 0 {
				writeErr(w, 409, "此登入識別已有人使用", map[string]string{check.field: "已有人使用"})
				return true
			}
		}
		result, err := tx.Exec("INSERT INTO users(username,phone,pass_hash,is_admin,created_at) VALUES(?,?,?,0,?)", username, phone, hash, time.Now().Unix())
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		uid, err := result.LastInsertId()
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if email != "" {
			if _, err = tx.Exec("INSERT INTO user_emails(user_id,email,created_at) VALUES(?,?,?)", uid, email, time.Now().Unix()); err != nil {
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
		}
		token, err := newSession(tx, int(uid))
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if err = tx.Commit(); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		writeJSON(w, 200, map[string]any{"ok": true, "id": uid, "username": username, "is_admin": false, "token": token})
		return true

	case p == "/api/auth/login":
		m, ok := readJSON(r, 2_000_000)
		if !ok {
			writeErr(w, 400, "JSON 解析失敗", nil)
			return true
		}
		login := strings.TrimSpace(strOf(m, "login"))
		password := strOf(m, "password")
		if login == "" || password == "" {
			writeErr(w, 400, "請輸入帳號與密碼", nil)
			return true
		}
		db := appDB
		var username, phone, passHash string
		var isAdmin int
		// 以手機、郵箱或用戶名擇一比對
		id := findUserID(db, login)
		if id == 0 {
			spendPassword(password)
			writeErr(w, 401, "帳號或密碼錯誤", nil)
			return true
		}
		if err := db.QueryRow("SELECT username,phone,pass_hash,is_admin FROM users WHERE id=?", id).Scan(&username, &phone, &passHash, &isAdmin); err != nil {
			writeErr(w, 401, "帳號或密碼錯誤", nil)
			return true
		}
		if ok, blocked := checkPassword(id, passHash, password); blocked {
			writeTooMany(w)
			return true
		} else if !ok {
			writeErr(w, 401, "帳號或密碼錯誤", nil)
			return true
		}
		upgraded := passHash
		if !strings.HasPrefix(passHash, "pbkdf2-sha256$") {
			var err error
			upgraded, err = hashPass(password)
			if err != nil {
				writeErr(w, 500, "密碼處理失敗", nil)
				return true
			}
		}
		tx, err := db.BeginTx(r.Context(), nil)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		defer tx.Rollback()
		var currentHash string
		if err = tx.QueryRow("SELECT username,phone,pass_hash,is_admin FROM users WHERE id=?", id).Scan(&username, &phone, &currentHash, &isAdmin); err != nil || currentHash != passHash {
			writeErr(w, 401, "帳號或密碼已變更，請重新登入", nil)
			return true
		}
		if upgraded != passHash {
			if _, err = tx.Exec("UPDATE users SET pass_hash=? WHERE id=?", upgraded, id); err != nil {
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
		}
		// 順手清掉已過期的 session，表不會無限成長。
		if _, err = tx.Exec("DELETE FROM sessions WHERE expires_at<=?", time.Now().Unix()); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		tok, err := newSession(tx, id)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if err = tx.Commit(); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		emailList, err := emailsOf(db, id)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		writeJSON(w, 200, map[string]any{"ok": true, "id": id, "username": username, "phone": phone, "emails": emailList, "is_admin": isAdmin == 1, "token": tok})
		return true

	case p == "/api/auth/logout":
		if token := bearerToken(r); token != "" {
			if _, err := appDB.Exec("DELETE FROM sessions WHERE token_hash=?", tokenHash(token)); err != nil {
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
		}
		writeJSON(w, 200, map[string]any{"ok": true})
		return true

	case p == "/api/auth/reset":
		m, ok := readJSON(r, 2_000_000)
		if !ok {
			writeErr(w, 400, "JSON 解析失敗", nil)
			return true
		}
		login, password, proof := strings.TrimSpace(strOf(m, "login")), strOf(m, "password"), strOf(m, "current_password")
		// 管理員代重設可直接指定 user_id，避免以手機／郵箱／用戶名推測時選錯舊資料中的帳號。
		caller, administrator := adminOf(r)
		targetID, _ := m["user_id"].(float64)
		if (login == "" && !(administrator && targetID > 0)) || len(password) < 4 || len(password) > 64 {
			writeErr(w, 400, "請填登入識別及 4–64 位元組的新密碼", nil)
			return true
		}
		// 代重設只限管理員替「別人」重設；重設自己的密碼一律要目前密碼，與一般使用者相同。
		const wrongProof = "帳號或目前密碼不正確；若已忘記舊密碼，請聯繫管理員核對身分後重設"
		uid := 0
		if administrator && targetID > 0 {
			if err := appDB.QueryRow("SELECT id FROM users WHERE id=?", int(targetID)).Scan(&uid); err != nil && !errors.Is(err, sql.ErrNoRows) {
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
		} else {
			uid = findUserID(appDB, login)
		}
		if uid == 0 {
			if administrator {
				writeErr(w, 404, "找不到此帳號", nil)
				return true
			}
			spendPassword(proof)
			writeErr(w, 401, wrongProof, map[string]string{"current_password": "目前密碼不正確"})
			return true
		}
		proxy := administrator && caller.id != uid
		var oldHash, username string
		var isAdmin int
		if err := appDB.QueryRow("SELECT pass_hash,username,is_admin FROM users WHERE id=?", uid).Scan(&oldHash, &username, &isAdmin); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if !proxy {
			if ok, blocked := checkPassword(uid, oldHash, proof); blocked {
				writeTooMany(w)
				return true
			} else if !ok {
				writeErr(w, 401, wrongProof, map[string]string{"current_password": "目前密碼不正確"})
				return true
			}
		}
		hash, err := hashPass(password)
		if err != nil {
			writeErr(w, 500, "密碼處理失敗", nil)
			return true
		}
		tx, err := appDB.BeginTx(r.Context(), nil)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		defer tx.Rollback()
		result, err := tx.Exec("UPDATE users SET pass_hash=? WHERE id=? AND pass_hash=?", hash, uid, oldHash)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		changed, err := result.RowsAffected()
		if err != nil || changed != 1 {
			writeErr(w, 409, "密碼已由其他請求變更，請重新驗證", nil)
			return true
		}
		if _, err = tx.Exec("DELETE FROM sessions WHERE user_id=?", uid); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		body := map[string]any{"ok": true, "id": uid}
		if !proxy {
			token, err := newSession(tx, uid)
			if err != nil {
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
			body["token"], body["username"], body["is_admin"] = token, username, isAdmin == 1
		}
		if err = tx.Commit(); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		writeJSON(w, 200, body)
		return true

	case p == "/api/auth/profile":
		// 自助更改：用戶名／手機／郵箱整組／密碼（需登入）。全部先驗證、再單一交易提交：
		// 任何驗證或寫入失敗都整批回滾，不留局部變更。改密碼 MUST 附 current_password。
		u := currentUser(r)
		if u == nil {
			writeErr(w, 401, "尚未登入", nil)
			return true
		}
		m, ok := readJSON(r, 2_000_000)
		if !ok {
			writeErr(w, 400, "JSON 解析失敗", nil)
			return true
		}
		if bad := stringFields(m, "username", "phone", "password", "current_password"); bad != "" {
			writeErr(w, 400, bad+" 須為字串", map[string]string{bad: "須為字串"})
			return true
		}
		db := appDB
		var curName, curPhone, curHash string
		if err := db.QueryRow("SELECT username,phone,pass_hash FROM users WHERE id=?", u.id).Scan(&curName, &curPhone, &curHash); err != nil {
			writeErr(w, 401, "尚未登入", nil)
			return true
		}
		curEmails, err := emailsOf(db, u.id)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		// ---- 第一階段：解析期望值（不寫 DB） ----
		newName, hasName := curName, false
		if _, has := m["username"]; has {
			hasName = true
			newName = strings.TrimSpace(strOf(m, "username"))
			if newName != curName {
				if problem := usernameProblem(newName); problem != "" {
					writeErr(w, 400, problem, map[string]string{"username": problem})
					return true
				}
			}
		}
		newPhone, hasPhone := curPhone, false
		if _, has := m["phone"]; has {
			hasPhone = true
			newPhone = strings.TrimSpace(strOf(m, "phone"))
			if newPhone != "" && !rePhone.MatchString(newPhone) {
				writeErr(w, 400, "手機須為 09 開頭 10 碼", map[string]string{"phone": "手機須為 09 開頭 10 碼"})
				return true
			}
			if newPhone != "" {
				var owner int
				if err := db.QueryRow("SELECT id FROM users WHERE phone<>'' AND phone=? AND id<>?", newPhone, u.id).Scan(&owner); err == nil {
					writeErr(w, 409, "此手機已有人使用", map[string]string{"phone": "此手機已有人使用"})
					return true
				}
			}
		}
		newEmails, hasEmails := curEmails, false
		if raw, has := m["emails"]; has {
			hasEmails = true
			var problem string
			if newEmails, problem = parseEmails(raw); problem != "" {
				writeErr(w, 400, problem, map[string]string{"emails": problem})
				return true
			}
			// 自己的郵箱可保留；別人的郵箱走合併流程，不在這裡直接覆蓋
			for _, e := range newEmails {
				var owner int
				if err := db.QueryRow("SELECT user_id FROM user_emails WHERE email=?", e).Scan(&owner); err == nil && owner != u.id {
					writeErr(w, 409, "此郵箱已屬於其他帳號："+e+"（請改用帳號頁的新增郵箱功能合併）", map[string]string{"emails": "此郵箱已屬於其他帳號：" + e})
					return true
				}
			}
		}
		// 最終聯絡方式：用「改後值」判定（手機清空＋郵箱清空→拒絕），驗證期即擋，不碰 DB
		finalPhone := curPhone
		if hasPhone {
			finalPhone = newPhone
		}
		finalEmails := curEmails
		if hasEmails {
			finalEmails = newEmails
		}
		if finalPhone == "" && len(finalEmails) == 0 && !u.isAdmin {
			writeErr(w, 400, "手機與郵箱請至少保留一項", map[string]string{"contact": "手機與郵箱請至少保留一項"})
			return true
		}
		newPass, hasPass := "", false
		if _, has := m["password"]; has {
			if v := strOf(m, "password"); v != "" {
				hasPass = true
				newPass = v
				if len(newPass) < 4 || len(newPass) > 64 {
					writeErr(w, 400, "新密碼須為 4–64 字", map[string]string{"password": "新密碼須為 4–64 字"})
					return true
				}
				// 密碼驗證提前：錯密碼直接 401，DB 零變更
				if ok, blocked := checkPassword(u.id, curHash, strOf(m, "current_password")); blocked {
					writeTooMany(w)
					return true
				} else if !ok {
					writeErr(w, 401, "目前密碼不正確", map[string]string{"current_password": "目前密碼不正確"})
					return true
				}
			}
		}
		var newHash string
		if hasPass {
			var err error
			newHash, err = hashPass(newPass)
			if err != nil {
				writeErr(w, 500, "密碼處理失敗", nil)
				return true
			}
		}
		tx, err := db.BeginTx(r.Context(), nil)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		defer tx.Rollback()
		var livePhone, liveHash string
		if err = tx.QueryRow("SELECT phone,pass_hash FROM users WHERE id=?", u.id).Scan(&livePhone, &liveHash); err != nil {
			writeErr(w, 401, "帳號已變更，請重新登入", nil)
			return true
		}
		if hasPass && liveHash != curHash {
			writeErr(w, 409, "密碼已由其他請求變更，請重新驗證", nil)
			return true
		}
		if hasPhone {
			livePhone = newPhone
		}
		var liveEmailCount int
		if hasEmails {
			liveEmailCount = len(newEmails)
		} else if err = tx.QueryRow("SELECT COUNT(*) FROM user_emails WHERE user_id=?", u.id).Scan(&liveEmailCount); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if livePhone == "" && liveEmailCount == 0 && !u.isAdmin {
			writeErr(w, 400, "手機與郵箱請至少保留一項", nil)
			return true
		}
		if hasPhone && newPhone != "" {
			var count int
			if err = tx.QueryRow("SELECT COUNT(*) FROM users WHERE phone=? AND id<>?", newPhone, u.id).Scan(&count); err != nil {
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
			if count != 0 {
				writeErr(w, 409, "此手機已有人使用", map[string]string{"phone": "已有人使用"})
				return true
			}
		}
		rollback := func() { _ = tx.Rollback() }
		if hasName {
			if _, err := tx.Exec("UPDATE users SET username=? WHERE id=?", newName, u.id); err != nil {
				rollback()
				writeErr(w, 409, "此用戶名已有人使用", map[string]string{"username": "此用戶名已有人使用"})
				return true
			}
		}
		if hasPhone {
			if _, err := tx.Exec("UPDATE users SET phone=? WHERE id=?", newPhone, u.id); err != nil {
				rollback()
				writeErr(w, 409, "此手機已有人使用", map[string]string{"phone": "此手機已有人使用"})
				return true
			}
		}
		if hasEmails {
			if _, err := tx.Exec("DELETE FROM user_emails WHERE user_id=?", u.id); err != nil {
				rollback()
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
			for _, e := range newEmails {
				if _, err := tx.Exec("INSERT INTO user_emails(user_id,email,created_at) VALUES(?,?,?)", u.id, e, time.Now().Unix()); err != nil {
					rollback()
					writeErr(w, 409, "此郵箱已被使用："+e, map[string]string{"emails": "此郵箱已被使用：" + e})
					return true
				}
			}
		}
		if hasPass {
			if _, err := tx.Exec("UPDATE users SET pass_hash=? WHERE id=?", newHash, u.id); err != nil {
				rollback()
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
			// 保留當前 token，只撤銷其他 sessions。
			curTok := bearerToken(r)
			var err error
			if curTok != "" {
				_, err = tx.Exec("DELETE FROM sessions WHERE user_id=? AND token_hash<>?", u.id, tokenHash(curTok))
			} else {
				_, err = tx.Exec("DELETE FROM sessions WHERE user_id=?", u.id)
			}
			if err != nil {
				rollback()
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
		}
		if err := tx.Commit(); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		writeJSON(w, 200, map[string]any{"ok": true})
		return true
	case p == "/api/auth/emails":
		u := currentUser(r)
		if u == nil {
			writeErr(w, 401, "尚未登入", nil)
			return true
		}
		m, ok := readJSON(r, 2_000_000)
		if !ok {
			writeErr(w, 400, "JSON 解析失敗", nil)
			return true
		}
		email := normEmail(strOf(m, "email"))
		if !reEmail.MatchString(email) {
			writeErr(w, 400, "郵箱格式不正確", nil)
			return true
		}
		db := appDB
		if _, err := db.Exec("INSERT INTO user_emails(user_id,email,created_at) VALUES(?,?,?)", u.id, email, time.Now().Unix()); err == nil {
			writeJSON(w, 200, map[string]any{"ok": true, "email": email})
			return true
		}
		// 插入失敗：先判定是否撞他人郵箱。撞自己（競態重送）視為冪等成功；
		// 撞他人只報需合併，不自動合併（所有權證明走 /api/auth/merge）。查無擁有者即非衝突，是 DB 錯誤。
		var owner int
		if qerr := db.QueryRow("SELECT user_id FROM user_emails WHERE email=?", email).Scan(&owner); qerr != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if owner == u.id {
			writeJSON(w, 200, map[string]any{"ok": true, "email": email})
			return true
		}
		writeErr(w, 409, "此郵箱已屬於其他帳號，請證明該帳號控制權後合併", map[string]string{"code": "merge_required", "email": email})
		return true

	case p == "/api/auth/merge":
		// 帳號合併（保留功能但必須證明另一帳號控制權）：password 是「對方帳號的密碼」。
		// 成功走交易合併，管理員永遠是存活方；若存活方不是呼叫者，回 self_closed（呼叫者帳號已消失，不發 token）。
		u := currentUser(r)
		if u == nil {
			writeErr(w, 401, "尚未登入", nil)
			return true
		}
		m, ok := readJSON(r, 2_000_000)
		if !ok {
			writeErr(w, 400, "JSON 解析失敗", nil)
			return true
		}
		email := normEmail(strOf(m, "email"))
		proof := strOf(m, "password")
		if !reEmail.MatchString(email) {
			writeErr(w, 400, "郵箱格式不正確", nil)
			return true
		}
		if proof == "" {
			writeErr(w, 401, "請提供對方帳號密碼以證明控制權", map[string]string{"password": "請提供對方帳號密碼"})
			return true
		}
		db := appDB
		var owner int
		if err := db.QueryRow("SELECT user_id FROM user_emails WHERE email=?", email).Scan(&owner); err != nil {
			writeErr(w, 409, "此郵箱尚未綁定任何帳號，請直接新增郵箱", map[string]string{"email": "此郵箱尚未綁定"})
			return true
		}
		if owner == u.id {
			writeJSON(w, 200, map[string]any{"ok": true, "email": email, "merged": false})
			return true
		}
		var ownerHash string
		var ownerDemo int
		if err := db.QueryRow("SELECT pass_hash,demo FROM users WHERE id=?", owner).Scan(&ownerHash, &ownerDemo); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if ownerDemo == 1 || u.demo { // 合併會搬回報：示範回報不能變成公開的，真回報也不能藏進示範帳號
			writeErr(w, 409, "示範帳號不能合併", map[string]string{"email": "示範帳號不能合併"})
			return true
		}
		if ok, blocked := checkPassword(owner, ownerHash, proof); blocked {
			writeTooMany(w)
			return true
		} else if !ok {
			writeErr(w, 403, "對方帳號密碼不正確，合併已取消", map[string]string{"password": "對方帳號密碼不正確"})
			return true
		}
		moved, alive, merr := mergeUsers(db, owner, u.id)
		if merr != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if alive != u.id {
			// 對方是管理員：存活方是對方，我方帳號已消失。不發任何 token。
			writeJSON(w, 200, map[string]any{"ok": true, "email": email, "merged": true, "merged_reports": moved, "merged_into": alive, "self_closed": true})
			return true
		}
		writeJSON(w, 200, map[string]any{"ok": true, "email": email, "merged": true, "merged_reports": moved})
		return true
	}
	return false
}
