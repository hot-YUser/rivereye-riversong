package main

// export.go：後台的 CSV 匯出（GET /api/admin/export/{名稱}.csv）。伺服器一次產生完整資料，不受畫面只載入一頁的限制。
// UTF-8 加 BOM（Excel 才認得中文）；時間一律臺北時間。民眾寫的文字可能以 = + - @ 開頭：在 Excel 會被當成公式，
// 一律在前面加單引號（CSV 公式注入）。不匯出密碼雜湊、相片與頭像本體、登入憑證與問問河對話。

import (
	"encoding/csv"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var reExport = regexp.MustCompile(`^/api/admin/export/([a-z]+)\.csv$`)

type csvSpec struct {
	file    string
	header  []string
	query   string
	columns []string // 每欄的型別：s 文字、n 數字、t 時間（unix 秒）
}

var csvExports = map[string]csvSpec{
	"reports": {"紀錄", []string{"編號", "狀態", "標籤", "河川", "河川代碼", "流域", "管理機關", "地標", "說明", "緯度", "經度", "拍攝時間", "建立時間", "帳號", "審查備註", "審查時間", "審查者", "相片數", "錄音秒數", "聯絡方式"},
		`SELECT r.id,r.status,COALESCE((SELECT GROUP_CONCAT(t.tag,'、') FROM report_tags t WHERE t.report_id=r.id AND t.state='on'),''),r.river,r.river_code,r.basin,r.authority,r.location,r.description,r.photo_lat,r.photo_lon,r.taken_at,r.created_at,
		COALESCE(u.username,''),r.note,r.reviewed_at,COALESCE((SELECT username FROM users WHERE id=r.reviewed_by),''),
		(SELECT COUNT(*) FROM report_photos p WHERE p.report_id=r.id),COALESCE((SELECT secs FROM report_audio a WHERE a.report_id=r.id),0),r.contact
		FROM reports r LEFT JOIN users u ON u.id=r.user_id ORDER BY r.id`,
		[]string{"n", "s", "s", "s", "s", "s", "s", "s", "s", "n", "n", "t", "t", "s", "s", "t", "s", "n", "n", "s"}},
	"users": {"帳號", []string{"編號", "用戶名", "手機", "郵箱", "管理員", "示範", "紀錄數", "建立時間"},
		`SELECT u.id,u.username,u.phone,COALESCE((SELECT GROUP_CONCAT(email,' ') FROM user_emails e WHERE e.user_id=u.id),''),u.is_admin,u.demo,
		(SELECT COUNT(*) FROM reports r WHERE r.user_id=u.id),u.created_at FROM users u ORDER BY u.id`,
		[]string{"n", "s", "s", "s", "n", "n", "n", "t"}},
	"stories": {"故事", []string{"編號", "網址代碼", "標題", "河川", "流域", "草稿版本", "發布時間", "最後修改", "修改者", "排序"},
		`SELECT s.id,s.slug,s.title,s.river,s.basin,s.draft_rev,s.published_at,s.updated_at,COALESCE(u.username,''),s.sort FROM stories s LEFT JOIN users u ON u.id=s.updated_by ORDER BY s.sort,s.id`,
		[]string{"n", "s", "s", "s", "s", "n", "t", "t", "s", "n"}},
	"notices": {"公告", []string{"編號", "標籤", "標題", "狀態", "置頂", "發布時間", "最後修改", "修改者"},
		`SELECT n.id,n.tag,n.title,n.status,n.pinned,n.published_at,n.updated_at,COALESCE(u.username,'') FROM notices n LEFT JOIN users u ON u.id=n.updated_by ORDER BY n.id`,
		[]string{"n", "s", "s", "s", "n", "t", "t", "s"}},
	"audit": {"操作紀錄", []string{"編號", "時間", "帳號", "動作", "對象", "內容"},
		`SELECT id,at,username,action,target,detail FROM audit_log ORDER BY id`,
		[]string{"n", "t", "s", "s", "s", "s"}},
	// 用量：Google 各計費項目（日、月）、TDX（月）、問問河每天的提問數與聆聽次數（只有總數；chat_usage 的 IP 鍵不匯出）
	"usage": {"用量", []string{"來源", "期間", "項目", "數量"},
		`SELECT 'Google',period,sku,count FROM google_usage
		UNION ALL SELECT 'TDX',month,'呼叫次數',calls FROM tdx_usage
		UNION ALL SELECT 'TDX',month,'位元組',bytes FROM tdx_usage
		UNION ALL SELECT '問問河',day,'提問',SUM(n) FROM chat_usage WHERE who LIKE 'u:%' OR who LIKE 'a:%' GROUP BY day
		UNION ALL SELECT '聆聽',day,'辨識',SUM(n) FROM chat_usage WHERE who LIKE 'ls:u:%' OR who LIKE 'ls:a:%' GROUP BY day
		ORDER BY 1,2,3`,
		[]string{"s", "s", "s", "n"}},
}

// csvCell：公式注入防護——= + - @ 與 tab、CR 開頭的文字前面加單引號。
func csvCell(s string) string {
	if s != "" && strings.ContainsRune("=+-@\t\r", rune(s[0])) {
		return "'" + s
	}
	return s
}

func (h *handler) getExport(w http.ResponseWriter, r *http.Request, p string) bool {
	m := reExport.FindStringSubmatch(p)
	if m == nil {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	spec, ok := csvExports[m[1]]
	if !ok {
		writeErr(w, 404, "沒有這份匯出", nil)
		return true
	}
	rows, err := appDB.Query(spec.query)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	// 先全部讀進記憶體再寫出：資料庫只有一條連線，邊讀邊寫給慢速的瀏覽器會卡住其他請求
	var table [][]string
	values := make([]any, len(spec.columns))
	ptrs := make([]any, len(values))
	for i := range values {
		ptrs[i] = &values[i]
	}
	for rows.Next() {
		if err := rows.Scan(ptrs...); err != nil {
			rows.Close()
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		line := make([]string, len(values))
		for i, v := range values {
			line[i] = csvValue(v, spec.columns[i])
		}
		table = append(table, line)
	}
	rows.Close()
	if rows.Err() != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	name := "聽見河唱" + spec.file + "-" + time.Now().In(taipei).Format("20060102") + ".csv"
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="rivereye-`+m[1]+`.csv"; filename*=UTF-8''`+urlPathEscape(name))
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(200)
	_, _ = w.Write([]byte{0xEF, 0xBB, 0xBF}) // BOM
	out := csv.NewWriter(w)
	out.UseCRLF = true
	_ = out.Write(spec.header)
	_ = out.WriteAll(table)
	if err := logAudit(appDB, currentUser(r), "export", m[1], strconv.Itoa(len(table))+" 筆"); err != nil {
		return true
	}
	return true
}

func csvValue(v any, kind string) string {
	switch x := v.(type) {
	case nil:
		return ""
	case int64:
		if kind == "t" {
			if x <= 0 {
				return ""
			}
			return time.Unix(x, 0).In(taipei).Format("2006-01-02 15:04:05")
		}
		return strconv.FormatInt(x, 10)
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	case []byte:
		return csvCell(string(x))
	case string:
		return csvCell(x)
	}
	return ""
}

func urlPathEscape(s string) string {
	var b strings.Builder
	for _, c := range []byte(s) {
		if c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-' || c == '.' || c == '_' {
			b.WriteByte(c)
		} else {
			b.WriteString("%" + strings.ToUpper(strconv.FormatInt(int64(c)|0x100, 16)[1:]))
		}
	}
	return b.String()
}
