package main

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"modernc.org/sqlite"
)

const (
	queryMaxRows        = 200
	queryBudgetBytes    = 256 << 10
	querySQLLengthBytes = 64 << 10
	queryValueChars     = 4096 // 單一文字值暫存上限（字元）
	queryTimeout        = 3 * time.Second
)

type sqlRejectedError struct{ message string }

func (e *sqlRejectedError) Error() string { return e.message }
func rejectSQL(message string) error      { return &sqlRejectedError{message} }
func sqlRejectReason(err error) (string, bool) {
	rejected, ok := err.(*sqlRejectedError)
	if !ok {
		return "", false
	}
	return rejected.message, true
}

// skipSQLNoise 只略過空白與註解；不重寫 SQL，也不把字串或識別字當成關鍵字。
func skipSQLNoise(s string, i int) (int, error) {
	for i < len(s) {
		if s[i] == ' ' || s[i] == '\t' || s[i] == '\n' || s[i] == '\r' || s[i] == '\v' || s[i] == '\f' {
			i++
			continue
		}
		if strings.HasPrefix(s[i:], "--") {
			if end := strings.IndexByte(s[i:], '\n'); end >= 0 {
				i += end + 1
				continue
			}
			return len(s), nil
		}
		if strings.HasPrefix(s[i:], "/*") {
			end := strings.Index(s[i+2:], "*/")
			if end < 0 {
				return i, rejectSQL("註解尚未結束")
			}
			i += end + 4
			continue
		}
		break
	}
	return i, nil
}
func sqlWordByte(c byte) bool {
	return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_'
}

// 唯讀由 SQLite mode=ro／query_only 強制；此處只收單一 SELECT/WITH 並拒絕外部擴充執行。
func readOnlyStatement(s string) (string, error) {
	if len(s) > querySQLLengthBytes {
		return "", rejectSQL("查詢超過 64 KiB")
	}
	start, err := skipSQLNoise(s, 0)
	if err != nil {
		return "", err
	}
	end := start
	for end < len(s) && sqlWordByte(s[end]) {
		end++
	}
	word := strings.ToLower(s[start:end])
	if word != "select" && word != "with" {
		return "", rejectSQL("只接受 SELECT / WITH 開頭的唯讀查詢")
	}
	for i := end; i < len(s); {
		i, err = skipSQLNoise(s, i)
		if err != nil {
			return "", err
		}
		if i == len(s) {
			break
		}
		switch s[i] {
		case '\'', '"', '`', '[':
			quote := s[i]
			close := quote
			if quote == '[' {
				close = ']'
			}
			i++
			closed := false
			for i < len(s) {
				if s[i] == close {
					if quote != '[' && i+1 < len(s) && s[i+1] == close {
						i += 2
						continue
					}
					i++
					closed = true
					break
				}
				i++
			}
			if !closed {
				return "", rejectSQL("字串或識別字尚未結束")
			}
		case ';':
			rest, err := skipSQLNoise(s, i+1)
			if err != nil {
				return "", err
			}
			if rest != len(s) {
				return "", rejectSQL("一次只准一句（禁分號堆疊）")
			}
			return strings.TrimSpace(s[:i]), nil
		case 0:
			return "", rejectSQL("查詢含不合法的零字元")
		default:
			if !sqlWordByte(s[i]) {
				i++
				continue
			}
			begin := i
			for i < len(s) && sqlWordByte(s[i]) {
				i++
			}
			if strings.EqualFold(s[begin:i], "load_extension") {
				next, err := skipSQLNoise(s, i)
				if err != nil {
					return "", err
				}
				if next < len(s) && s[next] == '(' {
					return "", rejectSQL("不允許載入外部擴充")
				}
			}
		}
	}
	return strings.TrimSpace(s), nil
}

// ---- 存取白名單 ----
// 後台 SQL 看得到營運資料，但看不到別人的問問河對話（chat_*）與登入憑證（sessions）；
// 密碼雜湊與大型影像 BLOB 只能取 length()／typeof()。驅動沒有開放 SQLite 的 authorizer，
// 所以先 EXPLAIN：OpenRead 的 p2（root page）對回 sqlite_schema 得到讀了哪張表或索引，
// Column 的 p2 對回第幾欄。對不上的一律拒絕；虛擬表（sqlite_dbpage 能讀出整個資料庫的原始頁面）全部不收。

func sqlHiddenTable(name string) bool {
	return strings.HasPrefix(strings.ToLower(name), "chat_") || strings.EqualFold(name, "sessions")
}

var sqlHiddenCols = map[string]map[string]bool{
	"users":         {"pass_hash": true, "avatar_blob": true},
	"report_photos": {"photo_blob": true},
	"media":         {"blob": true},
	"photo_blocks":  {"thumb": true},
	"report_audio":  {"wav": true},
	"reports":       {"capsule": true}, // 給未來的話：開啟前誰都不該讀到（審查卡片另外給管理員看）
}

func sqlHiddenCol(table, col string) bool {
	return sqlHiddenCols[strings.ToLower(table)][strings.ToLower(col)]
}

// sqlObject：一個 root page 上的資料表或索引。cols 依記錄裡的位置：資料表＝第幾欄，索引＝索引記錄的第幾格
// 對到的資料表欄名（"" 是 rowid，"?" 是運算式）。
type sqlObject struct {
	table string
	index bool
	cols  []string
}

func sqlObjects(ctx context.Context, conn *sql.Conn) (map[int64]sqlObject, error) {
	rows, err := conn.QueryContext(ctx, "SELECT type,name,tbl_name,rootpage FROM sqlite_schema WHERE type IN ('table','index') AND rootpage>0")
	if err != nil {
		return nil, err
	}
	type entry struct {
		kind, name, table string
		root              int64
	}
	var list []entry
	for rows.Next() {
		var e entry
		if err := rows.Scan(&e.kind, &e.name, &e.table, &e.root); err != nil {
			rows.Close()
			return nil, err
		}
		list = append(list, e)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	names := func(query string, arg string, pick func(cid int64, name sql.NullString) string) ([]string, error) {
		rows, err := conn.QueryContext(ctx, query, arg)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		var out []string
		for rows.Next() {
			var seq, cid int64
			var name sql.NullString
			if err := rows.Scan(&seq, &cid, &name); err != nil {
				return nil, err
			}
			out = append(out, pick(cid, name))
		}
		return out, rows.Err()
	}
	objects := map[int64]sqlObject{1: {table: "sqlite_schema", cols: []string{"type", "name", "tbl_name", "rootpage", "sql"}}}
	for _, e := range list {
		obj := sqlObject{table: e.table, index: e.kind == "index"}
		if obj.index {
			obj.cols, err = names("SELECT seqno,cid,name FROM pragma_index_xinfo(?)", e.name, func(cid int64, name sql.NullString) string {
				switch {
				case cid == -1:
					return ""
				case cid < 0 || !name.Valid:
					return "?"
				}
				return name.String
			})
		} else {
			obj.cols, err = names("SELECT cid,cid,name FROM pragma_table_info(?)", e.name, func(_ int64, name sql.NullString) string { return name.String })
		}
		if err != nil {
			return nil, err
		}
		objects[e.root] = obj
	}
	return objects, nil
}

// sqlCheckAccess：EXPLAIN 使用者的句子，檢查它會讀到的每一張表與每一欄。
func sqlCheckAccess(ctx context.Context, conn *sql.Conn, statement string) error {
	objects, err := sqlObjects(ctx, conn)
	if err != nil {
		return err
	}
	rows, err := conn.QueryContext(ctx, "EXPLAIN "+statement)
	if err != nil {
		return err
	}
	type op struct {
		code       string
		p1, p2, p3 int64
		p5         int64
	}
	var program []op
	for rows.Next() {
		var addr int64
		var o op
		var p4, comment any
		if err := rows.Scan(&addr, &o.code, &o.p1, &o.p2, &o.p3, &p4, &o.p5, &comment); err != nil {
			rows.Close()
			return err
		}
		program = append(program, o)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	hiddenIn := func(obj sqlObject) string {
		for _, c := range obj.cols {
			if c == "?" && len(sqlHiddenCols[strings.ToLower(obj.table)]) > 0 {
				return obj.table + " 的運算式索引"
			}
			if sqlHiddenCol(obj.table, c) {
				return obj.table + "." + c
			}
		}
		return ""
	}
	cursors := map[int64][]sqlObject{}
	for _, o := range program {
		switch {
		case strings.HasPrefix(o.code, "V") && (o.code == "VOpen" || o.code == "VFilter" || o.code == "VColumn" || o.code == "VUpdate" || o.code == "VCreate" || o.code == "VInitIn"):
			return rejectSQL("不支援虛擬表（json_each、pragma_* 等）；資料表結構請看「資料表」")
		case o.code == "OpenWrite":
			return rejectSQL("只接受唯讀查詢")
		case o.code == "OpenRead" || o.code == "ReopenIdx":
			if o.p3 != 0 || o.p5&0x10 != 0 { // 只查主資料庫；p2 是暫存器的特殊開法不收
				return rejectSQL("只能查詢主資料庫")
			}
			obj, ok := objects[o.p2]
			if !ok {
				return rejectSQL("查詢讀到無法辨識的資料，已拒絕")
			}
			if sqlHiddenTable(obj.table) {
				return rejectSQL("「" + obj.table + "」不開放查詢（問問河對話與登入憑證）")
			}
			// 索引的鍵含有不開放的欄位：比大小（SeekGT）就能逐字猜出內容，不必讀欄位
			if obj.index {
				if h := hiddenIn(obj); h != "" {
					return rejectSQL("「" + h + "」不開放查詢")
				}
			}
			cursors[o.p1] = append(cursors[o.p1], obj)
		}
	}
	for _, o := range program {
		if o.code == "RowData" || o.code == "RowCell" { // 整列原樣複製：表裡有不開放的欄位就不收
			for _, obj := range cursors[o.p1] {
				if len(sqlHiddenCols[strings.ToLower(obj.table)]) > 0 {
					return rejectSQL("查詢讀到無法辨識的欄位，已拒絕")
				}
			}
		}
		if o.code != "Column" || o.p5&0xC0 != 0 { // OPFLAG_LENGTHARG／TYPEOFARG：只取長度或型別，不讀內容
			continue
		}
		for _, obj := range cursors[o.p1] {
			if o.p2 < 0 || int(o.p2) >= len(obj.cols) {
				if len(sqlHiddenCols[strings.ToLower(obj.table)]) > 0 {
					return rejectSQL("查詢讀到無法辨識的欄位，已拒絕")
				}
				continue
			}
			c := obj.cols[o.p2]
			if c == "?" && len(sqlHiddenCols[strings.ToLower(obj.table)]) > 0 {
				return rejectSQL("查詢讀到無法辨識的欄位，已拒絕")
			}
			if sqlHiddenCol(obj.table, c) {
				return rejectSQL("「" + obj.table + "." + c + "」不開放查詢（可以用 length()；用 * 時請改列出需要的欄位）")
			}
		}
	}
	return nil
}

func queryStringPrefix(s string, budget int) string {
	if len(s) <= budget {
		return s
	}
	for budget > 0 && !utf8.RuneStart(s[budget]) {
		budget--
	}
	return s[:budget]
}

// wrapAdminQuery 讓逾時真的有效：驅動只在第一次 step（取第一列）時響應逾時，之後逐列讀取無法中斷。
// 整句包成 MATERIALIZED CTE，查詢本體在第一次 step 內一次算完（3 秒到即中斷），之後只讀暫存的至多
// 201 列。暫存前文字截到 queryValueChars 字（多取一字，供判斷是否截斷）、BLOB 換成長度說明
// （typeof／length 不必讀出整個 BLOB），大欄位不會讓暫存結果膨脹。以換行收尾，句尾的 -- 註解不會吃掉外層括號。
func wrapAdminQuery(statement string, columns []string) string {
	list := make([]string, len(columns))
	for i, name := range columns {
		c := `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
		list[i] = "CASE typeof(" + c + ") WHEN 'blob' THEN '<blob '||length(" + c + ")||' bytes>' WHEN 'text' THEN substr(" + c + ",1," +
			strconv.Itoa(queryValueChars+1) + ") ELSE " + c + " END AS " + c
	}
	return "WITH rivereye_result AS MATERIALIZED (SELECT " + strings.Join(list, ",") + " FROM (\n" + statement + "\n) LIMIT " +
		strconv.Itoa(queryMaxRows+1) + ") SELECT * FROM rivereye_result"
}

// queryFailed 把逾時中斷換成可讀的原因，其他錯誤由呼叫端脫敏。
func queryFailed(ctx context.Context, err error) error {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return rejectSQL("查詢超過三秒已中止，請加上條件縮小範圍")
	}
	return err
}

func runAdminQuery(ctx context.Context, db *sql.DB, text string) (columns []string, out [][]any, truncated bool, err error) {
	statement, err := readOnlyStatement(text)
	if err != nil {
		return nil, nil, false, err
	}
	ctx, cancel := context.WithTimeout(ctx, queryTimeout)
	defer cancel()
	conn, err := db.Conn(ctx)
	if err != nil {
		return nil, nil, false, err
	}
	defer conn.Close()
	// sqlite3.h：LENGTH=0、SQL_LENGTH=1、COLUMN=2。限制先於執行，巨值不會先分配再截斷。
	// 使用者的句子已在 readOnlyStatement 限 64 KiB；SQL_LENGTH 另留空間給外層包裝。
	for _, limit := range [][2]int{{0, 8 << 20}, {1, 1 << 20}, {2, 64}} {
		if _, err = sqlite.Limit(conn, limit[0], limit[1]); err != nil {
			return nil, nil, false, err
		}
	}
	if err = sqlCheckAccess(ctx, conn, statement); err != nil {
		return nil, nil, false, queryFailed(ctx, err)
	}
	// 先以 LIMIT 0 取欄名（不會執行查詢本體），重複欄名由 SQLite 自動改成唯一。
	probe, err := conn.QueryContext(ctx, "SELECT * FROM (\n"+statement+"\n) LIMIT 0")
	if err != nil {
		return nil, nil, false, queryFailed(ctx, err)
	}
	columns, err = probe.Columns()
	probe.Close()
	if err != nil {
		return nil, nil, false, err
	}
	rows, err := conn.QueryContext(ctx, wrapAdminQuery(statement, columns))
	if err != nil {
		return nil, nil, false, queryFailed(ctx, err)
	}
	defer rows.Close()
	pointers := make([]any, len(columns))
	budget := queryBudgetBytes
	for rows.Next() {
		if len(out) == queryMaxRows {
			truncated = true
			break
		}
		row := make([]any, len(columns))
		for i := range row {
			pointers[i] = &row[i]
		}
		if err = rows.Scan(pointers...); err != nil {
			return nil, nil, false, err
		}
		for i, value := range row {
			switch value := value.(type) {
			case string:
				if utf8.RuneCountInString(value) > queryValueChars {
					value = string([]rune(value)[:queryValueChars])
					truncated = true
				}
				prefix := queryStringPrefix(value, budget)
				if len(prefix) != len(value) {
					truncated = true
				}
				row[i] = prefix
				budget -= len(prefix)
			case nil:
			default:
				if budget < 32 {
					truncated = true
					budget = 0
				} else {
					budget -= 32
				}
			}
		}
		out = append(out, row)
		if budget == 0 {
			truncated = true
			break
		}
	}
	if err = rows.Err(); err != nil {
		return nil, nil, false, queryFailed(ctx, err)
	}
	if out == nil {
		out = [][]any{}
	}
	return columns, out, truncated, nil
}
