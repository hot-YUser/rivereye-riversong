package main

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"fmt"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

func databaseURI(options string) string {
	return "file:" + url.PathEscape(filepath.ToSlash(dbPath)) + "?" + options
}

// 管理查詢另開真正唯讀連線；不讓查詢設定影響應用程式的寫入連線。
func openRO() (*sql.DB, error) {
	db, err := sql.Open("sqlite", databaseURI("mode=ro&_query_only=1&_busy_timeout=5000"))
	if err == nil {
		db.SetMaxOpenConns(1)
	}
	return db, err
}

func tableCols(tx *sql.Tx, table string) (map[string]bool, error) {
	rows, err := tx.Query("PRAGMA table_info(" + table + ")")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols := map[string]bool{}
	for rows.Next() {
		var cid, notNull, primaryKey int
		var name, kind string
		var defaultValue sql.NullString
		if err := rows.Scan(&cid, &name, &kind, &notNull, &defaultValue, &primaryKey); err != nil {
			return nil, err
		}
		cols[name] = true
	}
	return cols, rows.Err()
}

// 參照資料批次寫入：同一 SQL 只 prepare 一次，交易結束由 database/sql 關閉敘述。
type seedWriter struct {
	tx         *sql.Tx
	statements map[string]*sql.Stmt
}

func (w *seedWriter) Exec(query string, args ...any) (sql.Result, error) {
	stmt := w.statements[query]
	if stmt == nil {
		var err error
		stmt, err = w.tx.Prepare(query)
		if err != nil {
			return nil, err
		}
		w.statements[query] = stmt
	}
	return stmt.Exec(args...)
}

// initDB 只在 main 啟動時呼叫。建表、遷移、種子資料整筆提交，失敗保留原庫。
func initDB() (result *sql.DB, err error) {
	if err = os.MkdirAll(dataDir, 0o755); err != nil {
		return nil, err
	}
	// WAL：後台的長時間唯讀查詢不會擋住寫入（rollback journal 下讀者持有共享鎖時寫入只能等）。
	// 設定寫在資料庫檔案裡；停止服務後連同 -wal／-shm 一起複製整個資料目錄即可備份。
	db, err := sql.Open("sqlite", databaseURI("_journal_mode=WAL&_foreign_keys=on&_busy_timeout=10000&_txlock=immediate"))
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	defer func() {
		if err != nil {
			_ = db.Close()
		}
	}()
	tx, err := db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	for _, statement := range strings.Split(schemaSQL, ";") {
		if strings.TrimSpace(statement) != "" {
			if _, err = tx.Exec(statement); err != nil {
				return nil, err
			}
		}
	}
	additions := map[string][]string{
		"reports": {
			"user_id INTEGER REFERENCES users(id) ON DELETE SET NULL", "taken_at INTEGER NOT NULL DEFAULT 0",
			"photo_lat REAL", "photo_lon REAL", "river_code TEXT NOT NULL DEFAULT ''", "basin TEXT NOT NULL DEFAULT ''",
			"authority TEXT NOT NULL DEFAULT ''", "request_id TEXT NOT NULL DEFAULT ''", "request_hash TEXT NOT NULL DEFAULT ''",
			"context TEXT NOT NULL DEFAULT ''", "reviewed_at INTEGER NOT NULL DEFAULT 0", "reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL",
			// 回報 v2（v112 起）：AI 整理（reportai.go）、村里、事件、時光與膠囊、聲音辨識的狀態
			"ai TEXT NOT NULL DEFAULT ''", "ai_state TEXT NOT NULL DEFAULT ''", "ai_ok INTEGER NOT NULL DEFAULT 0", "ai_tries INTEGER NOT NULL DEFAULT 0",
			"ai_next INTEGER NOT NULL DEFAULT 0", "other_what TEXT NOT NULL DEFAULT ''", "town_code TEXT NOT NULL DEFAULT ''", "town TEXT NOT NULL DEFAULT ''",
			"village TEXT NOT NULL DEFAULT ''", "event_id INTEGER NOT NULL DEFAULT 0", "align_to INTEGER NOT NULL DEFAULT 0", "bearing REAL",
			"capsule TEXT NOT NULL DEFAULT ''", "capsule_at INTEGER NOT NULL DEFAULT 0", "bio_state TEXT NOT NULL DEFAULT ''", "photo_bio TEXT NOT NULL DEFAULT ''",
		},
		"users":         {"phone TEXT NOT NULL DEFAULT ''", "avatar_name TEXT NOT NULL DEFAULT ''", "avatar_blob BLOB", "is_admin INTEGER NOT NULL DEFAULT 0", "demo INTEGER NOT NULL DEFAULT 0"},
		"sessions":      {"expires_at INTEGER NOT NULL DEFAULT 0"},
		"report_photos": {"photo_hash TEXT NOT NULL DEFAULT ''"},
		// 問問河：對外只用隨機序號 pub；named＝使用者改過名（自動標題不覆蓋）
		"chat_conversations": {"pub TEXT NOT NULL DEFAULT ''", "named INTEGER NOT NULL DEFAULT 0", "auto_title TEXT NOT NULL DEFAULT ''"},
		// 記錄 v3（v118 起）：聲景佔的比例、NDSI（spectro.go）、物種出現在哪些時間
		"report_audio":   {"share TEXT NOT NULL DEFAULT ''", "ndsi REAL"},
		"report_species": {"times TEXT NOT NULL DEFAULT ''"},
		// 故事歷史版本（v188 起）：改動說明（類似 commit message）
		"story_revs": {"note TEXT NOT NULL DEFAULT ''"},
	}
	for table, definitions := range additions {
		cols, e := tableCols(tx, table)
		if e != nil {
			return nil, e
		}
		for _, definition := range definitions {
			name := strings.Fields(definition)[0]
			if !cols[name] {
				if _, err = tx.Exec("ALTER TABLE " + table + " ADD COLUMN " + definition); err != nil {
					return nil, err
				}
			}
		}
	}
	if _, err = tx.Exec("UPDATE chat_conversations SET pub=lower(hex(randomblob(16))) WHERE pub=''"); err != nil {
		return nil, err
	}
	if _, err = tx.Exec("CREATE UNIQUE INDEX IF NOT EXISTS chat_conv_pub ON chat_conversations(pub)"); err != nil {
		return nil, err
	}
	// 舊 token 不再以零期限永久有效；保留原本發行日起算的三十天。
	if _, err = tx.Exec("UPDATE sessions SET expires_at=created_at+? WHERE expires_at<=0", sessionTTL); err != nil {
		return nil, err
	}
	if err = migrateSessions(tx); err != nil {
		return nil, err
	}
	if err = normalizeEmails(tx); err != nil {
		return nil, err
	}
	if _, err = tx.Exec("DROP INDEX IF EXISTS idx_report_photos_hash"); err != nil {
		return nil, err
	}
	if _, err = tx.Exec("CREATE INDEX IF NOT EXISTS idx_report_photos_report ON report_photos(report_id,id)"); err != nil {
		return nil, err
	}
	if err = migratePhotos(tx); err != nil {
		return nil, err
	}
	for _, statement := range []string{
		"CREATE INDEX IF NOT EXISTS idx_report_photos_hash ON report_photos(photo_hash)",
		"CREATE UNIQUE INDEX IF NOT EXISTS idx_reports_request_id ON reports(request_id) WHERE request_id<>''",
		"CREATE INDEX IF NOT EXISTS idx_reports_user ON reports(user_id)",
		"CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)",
		"CREATE INDEX IF NOT EXISTS idx_user_emails_user ON user_emails(user_id)",
		"CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status,id)",
		"CREATE INDEX IF NOT EXISTS idx_reports_ai ON reports(ai_state,ai_next)",
		"CREATE INDEX IF NOT EXISTS idx_reports_event ON reports(event_id)",
		// 舊回報也交給 AI 整理一次（reportKeep 慢慢做）
		"UPDATE reports SET ai_state='queued' WHERE ai_state=''",
		// 生態與死魚的舊回報也看一次相片裡的生物（bio.go:bioPhotoStep）
		"UPDATE reports SET photo_bio='queued' WHERE photo_bio='' AND category IN ('生態','死魚')",
		// v121 取消「錄到人聲就不公開」：以前因人聲被辨識設成不公開的改回公開；管理員自己設為不公開的（操作紀錄有 report.audio）不動
		"UPDATE report_audio SET public=1 WHERE public=0 AND human=1 AND CAST(report_id AS TEXT) NOT IN (SELECT target FROM audit_log WHERE action='report.audio')",
	} {
		if _, err = tx.Exec(statement); err != nil {
			return nil, err
		}
	}
	// 這些表只包含內嵌的水利署參照資料，不是使用者資料；啟動時刷新，修復舊版部分匯入。
	for _, table := range []string{"wr_camera", "wr_alert", "wr_station", "wr_watername", "wr_drainage", "wr_basin", "wr_river"} {
		if _, err = tx.Exec("DELETE FROM " + table); err != nil {
			return nil, err
		}
	}
	writer := &seedWriter{tx: tx, statements: map[string]*sql.Stmt{}}
	if err = seedWater(writer); err != nil {
		return nil, fmt.Errorf("河川參照資料：%w", err)
	}
	ref, err := embeddedHydroRef()
	if err != nil {
		return nil, fmt.Errorf("水情參照資料：%w", err)
	}
	if err = seedWaterHydro(writer, ref); err != nil {
		return nil, fmt.Errorf("水情參照資料：%w", err)
	}
	var users int
	if err = tx.QueryRow("SELECT COUNT(*) FROM users").Scan(&users); err != nil {
		return nil, err
	}
	// 只有全新空庫建立初始管理員。改名、改密碼或重啟均不得復活預設憑證。
	if users == 0 {
		user := strings.TrimSpace(os.Getenv("ADMIN_USER"))
		if user == "" {
			user = adminUser
		}
		pass := strings.TrimSpace(os.Getenv("ADMIN_PASS"))
		generated := false
		if pass == "" {
			pass = newToken()[:16]
			generated = true
		}
		passwordHash, e := hashPass(pass)
		if e != nil {
			return nil, e
		}
		if _, err = tx.Exec("INSERT INTO users(username,phone,pass_hash,is_admin,created_at) VALUES(?,?,?,1,?)", user, "", passwordHash, time.Now().Unix()); err != nil {
			return nil, err
		}
		if generated {
			log.Printf("首次啟動已建立初始管理員：%s / %s（請登入後立即更換密碼，或啟動前以 ADMIN_PASS 指定）", user, pass)
		}
	}
	if err = migrateTags(tx); err != nil {
		return nil, fmt.Errorf("標籤：%w", err)
	}
	if err = seedTags(tx); err != nil {
		return nil, fmt.Errorf("標籤：%w", err)
	}
	if err = migrateStories(tx); err != nil {
		return nil, fmt.Errorf("河川故事：%w", err)
	}
	if err = seedStories(tx); err != nil {
		return nil, fmt.Errorf("河川故事：%w", err)
	}
	// 每週河川的出處照工具結果標（weekly.go:weekSrcOf）；推導不回來的舊期數（固定標成本站統計的）用通用的出處
	if _, err = tx.Exec(`UPDATE weekly SET doc=replace(replace(replace(replace(doc,
		'"src":{"t":"河眼回報統計","u":"/stats"}','"src":{"t":"聽見河唱整理的資料","u":"/data"}'),
		'"src":{"t":"聽見河唱回報統計","u":"/stats"}','"src":{"t":"聽見河唱整理的資料","u":"/data"}'),
		'"src":{"t":"河眼","u":"/stats"}','"src":{"t":"聽見河唱整理的資料","u":"/data"}'),
		'"src":{"t":"聽見河唱","u":"/stats"}','"src":{"t":"聽見河唱整理的資料","u":"/data"}')
		WHERE doc LIKE '%"u":"/stats"}%'`); err != nil {
		return nil, fmt.Errorf("每週河川：%w", err)
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	if err = loadTags(db); err != nil {
		return nil, fmt.Errorf("標籤：%w", err)
	}
	return db, nil
}

// migrateSessions：舊版 sessions 以明碼 token 為鍵。改成只存 sha256（資料庫外流也冒用不了），
// 在同一個交易裡重建資料表、逐列算雜湊搬過去（已過期的不搬），使用者不會被登出。
func migrateSessions(tx *sql.Tx) error {
	cols, err := tableCols(tx, "sessions")
	if err != nil || !cols["token"] {
		return err
	}
	rows, err := tx.Query("SELECT token,user_id,created_at,expires_at FROM sessions WHERE expires_at>?", time.Now().Unix())
	if err != nil {
		return err
	}
	type session struct {
		hash                     string
		user, created, expiresAt int64
	}
	var keep []session
	for rows.Next() {
		var token string
		var s session
		if err = rows.Scan(&token, &s.user, &s.created, &s.expiresAt); err != nil {
			rows.Close()
			return err
		}
		s.hash = tokenHash(token)
		keep = append(keep, s)
	}
	if err = rows.Close(); err != nil {
		return err
	}
	if err = rows.Err(); err != nil {
		return err
	}
	for _, statement := range []string{
		"DROP TABLE sessions",
		"CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)",
	} {
		if _, err = tx.Exec(statement); err != nil {
			return err
		}
	}
	for _, s := range keep {
		if _, err = tx.Exec("INSERT OR IGNORE INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)", s.hash, s.user, s.created, s.expiresAt); err != nil {
			return err
		}
	}
	log.Printf("登入憑證改存雜湊：搬了 %d 筆", len(keep))
	return nil
}

// normalizeEmails：舊資料的郵箱改成與 normEmail 相同的形式（Go 的 Unicode 小寫，與比對規則一致）。
// 若正規化後與另一筆相同（舊資料裡早已重複），保留原樣，不刪任何帳號的聯絡資料。
func normalizeEmails(tx *sql.Tx) error {
	rows, err := tx.Query("SELECT id,email FROM user_emails")
	if err != nil {
		return err
	}
	type pending struct {
		id    int64
		email string
	}
	var updates []pending
	for rows.Next() {
		var id int64
		var email string
		if err = rows.Scan(&id, &email); err != nil {
			rows.Close()
			return err
		}
		if clean := normEmail(email); clean != email {
			updates = append(updates, pending{id, clean})
		}
	}
	if err = rows.Close(); err != nil {
		return err
	}
	if err = rows.Err(); err != nil {
		return err
	}
	for _, u := range updates {
		res, err := tx.Exec("UPDATE OR IGNORE user_emails SET email=? WHERE id=?", u.email, u.id)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			log.Printf("郵箱正規化後與既有資料重複，保留原樣（user_emails.id=%d）：請在後台確認是哪兩個帳號共用", u.id)
		}
	}
	return nil
}

func migratePhotos(tx *sql.Tx) error {
	cols, err := tableCols(tx, "reports")
	if err != nil {
		return err
	}
	if cols["photo_blob"] {
		name := "''"
		if cols["photo_name"] {
			name = "COALESCE(r.photo_name,'')"
		}
		if _, err = tx.Exec("INSERT INTO report_photos(report_id,photo_name,photo_blob,photo_hash,created_at) SELECT r.id," + name + ",r.photo_blob,'',r.created_at FROM reports r WHERE length(r.photo_blob)>0 AND NOT EXISTS (SELECT 1 FROM report_photos p WHERE p.report_id=r.id AND p.photo_blob=r.photo_blob)"); err != nil {
			return err
		}
		if _, err = tx.Exec("ALTER TABLE reports DROP COLUMN photo_blob"); err != nil {
			return err
		}
	}
	if cols["photo_name"] {
		if _, err = tx.Exec("ALTER TABLE reports DROP COLUMN photo_name"); err != nil {
			return err
		}
	}
	update, err := tx.Prepare("UPDATE report_photos SET photo_hash=? WHERE id=?")
	if err != nil {
		return err
	}
	defer update.Close()
	// 分批收集小型 hash，不把整個舊庫的相片一起讀進記憶體。
	for {
		rows, e := tx.Query("SELECT id,photo_blob FROM report_photos WHERE photo_hash='' ORDER BY id LIMIT 64")
		if e != nil {
			return e
		}
		type hashRow struct {
			id   int64
			hash string
		}
		var batch []hashRow
		for rows.Next() {
			var id int64
			var blob []byte
			if e = rows.Scan(&id, &blob); e != nil {
				break
			}
			sum := sha256.Sum256(blob)
			batch = append(batch, hashRow{id, hex.EncodeToString(sum[:])})
		}
		if e == nil {
			e = rows.Err()
		}
		_ = rows.Close()
		if e != nil {
			return e
		}
		if len(batch) == 0 {
			return nil
		}
		for _, row := range batch {
			if _, e = update.Exec(row.hash, row.id); e != nil {
				return e
			}
		}
	}
}
