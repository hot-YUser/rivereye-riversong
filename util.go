package main

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

func writeJSON(w http.ResponseWriter, status int, v any) {
	body, err := json.Marshal(v)
	if err != nil {
		http.Error(w, "encode error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

func writeErr(w http.ResponseWriter, status int, msg string, fields map[string]string) {
	obj := map[string]any{"error": msg}
	if fields != nil {
		obj["fields"] = fields
	}
	writeJSON(w, status, obj)
}

// readJSON 讀取 JSON 物件主體；以 LimitReader 判定上限（chunked 主體沒有 ContentLength）。
func readJSON(r *http.Request, limit int64) (map[string]any, bool) {
	body, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil || int64(len(body)) > limit {
		return nil, false
	}
	if len(body) == 0 {
		return nil, false
	}
	var m map[string]any
	dec := json.NewDecoder(bytes.NewReader(body))
	if err := dec.Decode(&m); err != nil {
		return nil, false
	}
	return m, true
}

func strOf(m map[string]any, key string) string {
	v, _ := m[key].(string)
	return v
}

// scalar：表單欄位是字串，審查 API 的 JSON 也可能給數字；統一成去空白的字串再驗證。
func scalar(m map[string]any, key string) string {
	switch v := m[key].(type) {
	case string:
		return strings.TrimSpace(v)
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	}
	return ""
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func likeEsc(s string) string {
	s = strings.ReplaceAll(s, "\\", "\\\\")
	s = strings.ReplaceAll(s, "%", "\\%")
	s = strings.ReplaceAll(s, "_", "\\_")
	return s
}

func inList(v string, list []string) bool {
	for _, x := range list {
		if v == x {
			return true
		}
	}
	return false
}

// ---------- 驗證（與 Python check_reg / check_report 同規則） ----------

func truncRunes(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}

func checkReport(m map[string]any, partial bool) (map[string]any, map[string]string) {
	clean := map[string]any{}
	errs := map[string]string{}
	has := func(k string) bool { _, ok := m[k]; return ok }

	// 河川可空：新件由座標推導（postReports），填了才檢查長度。
	if has("river") || !partial {
		v := truncRunes(strings.TrimSpace(strOf(m, "river")), 80)
		if v != "" && len([]rune(v)) < 2 {
			errs["river"] = "河川名稱至少 2 個字"
		} else {
			clean["river"] = v
		}
	}
	// 正規化三欄（前端 RiverSuggest 命中才帶）：river_code 只做長度截斷，
	// 有效性由 postReports 對 wr_watername 驗（要開 DB，checkReport 不碰 DB）。
	// 三欄皆空＝手寫原文（小溪 fallback），放行。
	if has("river_code") || has("basin") || has("authority") {
		if rc := truncRunes(strings.TrimSpace(strOf(m, "river_code")), 16); rc != "" {
			clean["river_code"] = rc
		}
		if b := truncRunes(strings.TrimSpace(strOf(m, "basin")), 40); b != "" {
			clean["basin"] = b
		}
		if a := truncRunes(strings.TrimSpace(strOf(m, "authority")), 40); a != "" {
			clean["authority"] = a
		}
	} else if !partial {
		clean["river_code"] = ""
		clean["basin"] = ""
		clean["authority"] = ""
	}
	// 地標與說明選填：位置由座標表達，說明是補充。
	if has("location") || !partial {
		clean["location"] = truncRunes(strings.TrimSpace(strOf(m, "location")), 120)
	}
	// 標籤（v118 起，tags.go）：tags＝使用者最後勾的、tags_no＝拒絕的建議，都選填。舊版送的單一類別（category）照收，
	// postReports 換成同名標籤；送件指紋分開記這兩種寫法，舊版排隊中的紀錄重送時指紋不變。
	if v := strings.TrimSpace(strOf(m, "category")); v != "" {
		if _, ok := tagKnown(v); !ok { // 隱藏的也收：還在手機裡排隊的舊回報
			errs["category"] = "請選擇有效的類別"
		} else {
			clean["category"] = v
		}
	} else if !partial {
		clean["category"] = ""
	}
	if !partial {
		on, bad := tagList(strOf(m, "tags"))
		no, bad2 := tagList(strOf(m, "tags_no"))
		if bad != "" || bad2 != "" {
			errs["tags"] = "標籤不正確"
		} else {
			clean["tags"], clean["tags_no"] = on, no
		}
	}
	// 勾「其他」時的「是什麼」（選填，類別演化看它）。
	if has("other_what") {
		clean["other_what"] = truncRunes(strings.Join(strings.Fields(strOf(m, "other_what")), " "), 20)
	}
	// 給未來的話（時空膠囊）：到 capsule_at 才公開；開啟時間至少一週後、最多三年多。
	if has("capsule") || has("capsule_at") {
		text := truncRunes(strings.TrimSpace(strings.ReplaceAll(strOf(m, "capsule"), "\r\n", "\n")), 500)
		at, _ := strconv.ParseInt(scalar(m, "capsule_at"), 10, 64)
		now := time.Now().Unix()
		switch {
		case text == "" && at == 0:
		case text == "" || at < now+6*86400 || at > now+1130*86400:
			errs["capsule"] = "給未來的話要寫內容並選開啟時間"
		default:
			clean["capsule"], clean["capsule_at"] = text, at
		}
	}
	// 時光：對準哪一則舊回報拍的、拍攝方向（度）。
	if v := scalar(m, "align_to"); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil && n > 0 {
			clean["align_to"] = n
		}
	}
	if v := scalar(m, "bearing"); v != "" {
		if f, err := strconv.ParseFloat(v, 64); err == nil && f >= 0 && f < 360 {
			clean["bearing"] = math.Round(f*10) / 10
		}
	}
	if has("description") || !partial {
		// multipart 會把換行送成 CRLF；統一存成 LF，後台比對與顯示才一致。
		clean["description"] = truncRunes(strings.TrimSpace(strings.ReplaceAll(strOf(m, "description"), "\r\n", "\n")), 2000)
	}
	if has("contact") {
		clean["contact"] = truncRunes(strings.TrimSpace(strOf(m, "contact")), 120)
	} else if !partial {
		clean["contact"] = ""
	}
	// 拍攝時間（EXIF 自動填入，可空）：unix 秒（2000–2100 年）。座標成對、範圍內；新件必填
	// （一則回報＝地圖上一個點），(0, 0) 是被系統清除的 GPS，不算位置。部分檢查時空字串視為未提供（不動）；
	// multipart 缺欄 get() 回空，行為一致。JSON 數字與字串同樣處理。
	if has("taken_at") {
		v := scalar(m, "taken_at")
		if v != "" {
			ts, err := strconv.ParseInt(v, 10, 64)
			if err != nil || ts < 946684800 || ts > 4102444800 {
				errs["taken_at"] = "拍攝時間不合法"
			} else {
				clean["taken_at"] = ts
			}
		}
	} else if !partial {
		clean["taken_at"] = int64(0)
	}
	if has("photo_lat") || has("photo_lon") || !partial {
		slat := scalar(m, "photo_lat")
		slon := scalar(m, "photo_lon")
		if slat == "" && slon == "" {
			if !partial {
				errs["photo_coord"] = "請標出位置"
			}
		} else if slat == "" || slon == "" {
			errs["photo_coord"] = "經緯度需成對提供"
		} else {
			lat, err1 := strconv.ParseFloat(slat, 64)
			lon, err2 := strconv.ParseFloat(slon, 64)
			// NaN 的範圍比較永遠為 false，必須另外擋，否則會存成 NULL 並讓送件指紋失效。
			if err1 != nil || err2 != nil || math.IsNaN(lat) || math.IsNaN(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180 {
				errs["photo_coord"] = "經緯度不合法"
			} else if lat == 0 && lon == 0 && !partial {
				errs["photo_coord"] = "請標出位置"
			} else {
				clean["photo_lat"] = lat
				clean["photo_lon"] = lon
			}
		}
	}
	if has("status") {
		v := strings.TrimSpace(strOf(m, "status"))
		if !inList(v, statuses) {
			errs["status"] = "狀態不合法"
		} else {
			clean["status"] = v
		}
	}
	if has("request_id") {
		v := strings.TrimSpace(strOf(m, "request_id"))
		if v != "" {
			okID := len(v) <= 64
			if okID {
				for _, c := range v {
					if !(c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-' || c == '_') {
						okID = false
						break
					}
				}
			}
			if !okID {
				errs["request_id"] = "請求識別碼格式不合法"
			} else {
				clean["request_id"] = v
			}
		}
	}
	if has("note") {
		clean["note"] = truncRunes(strings.ReplaceAll(strOf(m, "note"), "\r\n", "\n"), 500)
	}
	return clean, errs
}

func joinErrs(errs map[string]string, order []string) string {
	var parts []string
	for _, k := range order {
		if v, ok := errs[k]; ok {
			parts = append(parts, v)
		}
	}
	for k, v := range errs {
		found := false
		for _, o := range order {
			if o == k {
				found = true
				break
			}
		}
		if !found {
			parts = append(parts, v)
		}
	}
	return strings.Join(parts, "; ")
}

// ---------- 分頁 ----------

func paging(q url.Values) (limit, offset int, order string) {
	limit = 200
	if s := q.Get("limit"); s != "" {
		if n, err := strconv.Atoi(s); err == nil {
			limit = n
		}
	}
	if limit < 1 {
		limit = 1
	}
	if limit > 500 {
		limit = 500
	}
	if s := q.Get("offset"); s != "" {
		if n, err := strconv.Atoi(s); err == nil && n > 0 {
			offset = n
		}
	}
	if strings.ToLower(q.Get("order")) == "asc" {
		order = "ASC"
	} else {
		order = "DESC"
	}
	return limit, offset, order
}

// ---------- JSON 列掃描 ----------

func rowsToMaps(rows *sql.Rows) ([]map[string]any, error) {
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	var out []map[string]any
	vals := make([]any, len(cols))
	ptrs := make([]any, len(cols))
	for i := range vals {
		ptrs[i] = &vals[i]
	}
	for rows.Next() {
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		m := map[string]any{}
		for i, c := range cols {
			switch v := vals[i].(type) {
			case []byte:
				m[c] = string(v)
			case nil:
				m[c] = nil
			default:
				m[c] = v
			}
		}
		out = append(out, m)
	}
	if out == nil {
		out = []map[string]any{}
	}
	return out, rows.Err()
}

// ---------- 相片共用 ----------

type photoItem struct {
	name string
	blob []byte
	hash string // sha256 十六進位，全庫去重用
}

// sniffImageKind 只看魔術位元組判定真圖：jpeg/png/webp/gif/avif/heic。副檔名一律忽略。
// 回傳副檔名（jpg/png/webp/gif/avif/heic），非圖回空字串。
// AVIF 與 HEIC 同為 ftyp 容器：major brand 優先，否則掃相容品牌（offset 16 起最多 16 個，
// heic 家族優先——AVIF 相容列常帶 mif1）。品牌比對大小寫不敏感，只看前 84 位元組。
func sniffImageKind(blob []byte) string {
	if len(blob) >= 3 && blob[0] == 0xFF && blob[1] == 0xD8 && blob[2] == 0xFF {
		return "jpg"
	}
	if len(blob) >= 8 && blob[0] == 0x89 && blob[1] == 0x50 && blob[2] == 0x4E && blob[3] == 0x47 &&
		blob[4] == 0x0D && blob[5] == 0x0A && blob[6] == 0x1A && blob[7] == 0x0A {
		return "png"
	}
	if len(blob) >= 12 && blob[0] == 'R' && blob[1] == 'I' && blob[2] == 'F' && blob[3] == 'F' &&
		blob[8] == 'W' && blob[9] == 'E' && blob[10] == 'B' && blob[11] == 'P' {
		return "webp"
	}
	if len(blob) >= 6 && blob[0] == 'G' && blob[1] == 'I' && blob[2] == 'F' && blob[3] == '8' &&
		(blob[4] == '7' || blob[4] == '9') && blob[5] == 'a' {
		return "gif"
	}
	return ftypKind(blob)
}

// ftypKind：ftyp 容器判 avif／heic（major 優先＋相容品牌掃描）。非 ftyp 回空字串。
func ftypKind(blob []byte) string {
	if len(blob) < 20 || blob[4] != 'f' || blob[5] != 't' || blob[6] != 'y' || blob[7] != 'p' {
		return ""
	}
	lower4 := func(b []byte) string {
		c := []byte{b[0], b[1], b[2], b[3]}
		for i := range c {
			if c[i] >= 'A' && c[i] <= 'Z' {
				c[i] += 'a' - 'A'
			}
		}
		return string(c)
	}
	isHeic := func(s string) bool {
		switch s {
		case "heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1":
			return true
		}
		return false
	}
	isAvif := func(s string) bool {
		return s == "avif" || s == "avis"
	}
	if isHeic(lower4(blob[8:12])) {
		return "heic"
	}
	if isAvif(lower4(blob[8:12])) {
		return "avif"
	}
	// 相容品牌：offset 16 起每 4 位元組，最多 16 個，不超出 len。
	seenHeic, seenAvif := false, false
	for off := 16; off+4 <= len(blob) && off < 16+64; off += 4 {
		s := lower4(blob[off : off+4])
		if isHeic(s) {
			seenHeic = true
		} else if isAvif(s) {
			seenAvif = true
		}
	}
	if seenHeic {
		return "heic"
	}
	if seenAvif {
		return "avif"
	}
	return ""
}

// readPhotos 從 multipart 讀最多十張相片（欄位名 photo，可重複）。回傳驗證過的清單。
// 每張必過魔術位元組真圖檢查；附 sha256 hash 供全庫去重。
func readPhotos(r *http.Request) ([]photoItem, string) {
	if r.MultipartForm == nil || r.MultipartForm.File == nil {
		return nil, ""
	}
	var out []photoItem
	total := 0
	for _, fh := range r.MultipartForm.File["photo"] {
		if len(out) >= maxPhotosPerReport {
			return nil, "一次最多上傳十張相片"
		}
		f, err := fh.Open()
		if err != nil {
			return nil, "「" + fh.Filename + "」讀取失敗，未送出任何相片"
		}
		blob, err := io.ReadAll(io.LimitReader(f, int64(maxPhotoBytes+1)))
		f.Close()
		if err != nil || len(blob) == 0 {
			return nil, "「" + fh.Filename + "」內容為空或讀取失敗，未送出任何相片"
		}
		if len(blob) > maxPhotoBytes {
			return nil, "「" + fh.Filename + "」超過 4MB，請壓縮後再上傳"
		}
		kind := sniffImageKind(blob)
		if kind == "" || kind == "heic" {
			return nil, "「" + fh.Filename + "」不是圖片檔（僅接受 JPEG／PNG／WebP／GIF／AVIF）"
		}
		total += len(blob)
		if total > maxReportBytes {
			return nil, "相片總量超過 40MB，請減少張數後再試"
		}
		name := fh.Filename
		if i := strings.LastIndexAny(name, "/\\"); i >= 0 {
			name = name[i+1:]
		}
		name = truncRunes(name, 120)
		if name == "" {
			name = "photo." + kind
		}
		sum := sha256.Sum256(blob)
		out = append(out, photoItem{name: name, blob: blob, hash: hex.EncodeToString(sum[:])})
	}
	return out, ""
}

// servePhotoBlob 依內容魔術位元組送圖（副檔名零信任；非圖一律 octet-stream 下載）。
// 呼叫方已判 reportVisible；檔名只做內聯展示，不影響 Content-Type。
func servePhotoBlob(w http.ResponseWriter, blob []byte, name string) {
	kind := sniffImageKind(blob)
	ctype := "application/octet-stream"
	switch kind {
	case "jpg":
		ctype = "image/jpeg"
	case "png":
		ctype = "image/png"
	case "webp":
		ctype = "image/webp"
	case "gif":
		ctype = "image/gif"
	case "avif":
		ctype = "image/avif"
	case "heic":
		ctype = "image/heic"
	}
	safe := strings.Map(func(c rune) rune {
		if c == '"' || c == '\\' || c == '\r' || c == '\n' {
			return '_'
		}
		return c
	}, truncRunes(name, 120))
	if ctype == "application/octet-stream" || safe == "" {
		w.Header().Set("Content-Disposition", "attachment; filename=\"photo\"")
	} else {
		w.Header().Set("Content-Disposition", "inline; filename=\""+safe+"\"")
	}
	w.Header().Set("Content-Type", ctype)
	w.Header().Set("Content-Length", strconv.Itoa(len(blob)))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(200)
	_, _ = w.Write(blob)
}

// requestPrint：送件內容指紋（固定欄位 struct JSON marshal 後 sha256，照片 hash 有序併入）。
// 不同欄位分配不得互串（不用分隔符 join）；僅 hash 小 metadata，不碰 photo bytes。
func requestPrint(clean map[string]any, photoHashes []string) string {
	type printBody struct {
		River     string   `json:"river"`
		RiverCode string   `json:"river_code"`
		Basin     string   `json:"basin"`
		Authority string   `json:"authority"`
		Location  string   `json:"location"`
		Category  string   `json:"category"`
		Desc      string   `json:"description"`
		Contact   string   `json:"contact"`
		Taken     int64    `json:"taken_at"`
		Lat       *float64 `json:"photo_lat"`
		Lon       *float64 `json:"photo_lon"`
		Photos    []string `json:"photos"`
		// v112 起的欄位一律 omitempty：沒填時指紋與舊版一模一樣，舊版排隊中的回報重送仍是同一份
		OtherWhat string   `json:"other_what,omitempty"`
		Capsule   string   `json:"capsule,omitempty"`
		CapsuleAt int64    `json:"capsule_at,omitempty"`
		AlignTo   int64    `json:"align_to,omitempty"`
		Bearing   *float64 `json:"bearing,omitempty"`
		Audio     string   `json:"audio,omitempty"`
		// v118 起：標籤（排序過、逗號連起來）
		Tags   string `json:"tags,omitempty"`
		TagsNo string `json:"tags_no,omitempty"`
	}
	b := printBody{Photos: photoHashes}
	b.OtherWhat, _ = clean["other_what"].(string)
	b.Capsule, _ = clean["capsule"].(string)
	b.CapsuleAt, _ = clean["capsule_at"].(int64)
	b.AlignTo, _ = clean["align_to"].(int64)
	if v, ok := clean["bearing"].(float64); ok {
		b.Bearing = &v
	}
	b.Audio, _ = clean["audio"].(string)
	if v, ok := clean["tags"].([]string); ok {
		b.Tags = strings.Join(v, ",")
	}
	if v, ok := clean["tags_no"].([]string); ok {
		b.TagsNo = strings.Join(v, ",")
	}
	b.River, _ = clean["river"].(string)
	b.RiverCode, _ = clean["river_code"].(string)
	b.Basin, _ = clean["basin"].(string)
	b.Authority, _ = clean["authority"].(string)
	b.Location, _ = clean["location"].(string)
	b.Category, _ = clean["category"].(string)
	b.Desc, _ = clean["description"].(string)
	b.Contact, _ = clean["contact"].(string)
	switch t := clean["taken_at"].(type) {
	case int64:
		b.Taken = t
	case int:
		b.Taken = int64(t)
	case float64:
		b.Taken = int64(t)
	}
	if v, ok := clean["photo_lat"].(float64); ok {
		v := v
		b.Lat = &v
	}
	if v, ok := clean["photo_lon"].(float64); ok {
		v := v
		b.Lon = &v
	}
	raw, _ := json.Marshal(b)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

/* 示範帳號（users.demo，管理員在後台用戶頁勾選）：給團隊看「上線後滿是回報」的樣子。它的回報只有它自己看得到——
 * 公開動態、地圖點位、列表、這一帶、河川名片、問問河一律以 pubWhere 篩掉；登入示範帳號時把它自己的當成公開的，
 * 新回報直接通過（不進審查）。相片與縮圖以編號直取不擋（<img> 帶不了身分；只有影像、沒有回報內容與位置）。 */

// demoOf：看的人是示範帳號就回傳它的 id，否則 0。
func demoOf(r *http.Request) int {
	if me := currentUser(r); me != nil && me.demo {
		return me.id
	}
	return 0
}

// pubWhere：公開回報的 SQL 條件（a＝資料表前綴，例如 "r."；demo＝demoOf，自己的示範回報算公開）。
func pubWhere(a string, demo int) string {
	return a + "status='通過' AND (" + a + "user_id IS NULL OR " + a + "user_id=" + strconv.Itoa(demo) +
		" OR " + a + "user_id NOT IN (SELECT id FROM users WHERE demo=1))"
}

// reportVisible：回報是否可被此請求看見。公開（pubWhere）全可見；其餘僅本人或管理員。media＝相片與縮圖（示範回報也給）。
// 不存在回傳 false（呼叫方一律 404，不透露是「不存在」還是「無權」）。
func reportVisible(db *sql.DB, r *http.Request, reportID int, media bool) bool {
	var st string
	var owner sql.NullInt64
	var demo int
	if err := db.QueryRow("SELECT status,user_id,COALESCE((SELECT demo FROM users WHERE id=reports.user_id),0) FROM reports WHERE id=?", reportID).Scan(&st, &owner, &demo); err != nil {
		return false
	}
	if st == "通過" && (demo == 0 || media) {
		return true
	}
	me := currentUser(r)
	_, isAdmin := adminOf(r)
	return (me != nil && owner.Valid && int64(me.id) == owner.Int64) || isAdmin
}

// photosOf 查某回報的相片清單（id、檔名、大小，不含 blob）。
func photosOf(db *sql.DB, reportID int) ([]map[string]any, error) {
	rows, err := db.Query("SELECT id,photo_name,length(photo_blob) AS photo_size FROM report_photos WHERE report_id=? ORDER BY id", reportID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return rowsToMaps(rows)
}
