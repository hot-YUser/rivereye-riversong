package main

// tags.go：標籤（記錄 v3 起取代單一類別）。一則紀錄可以有很多個標籤（拍水鳥時看到油污：鳥類＋油污）。
//   詞彙表 tags：名稱只能隱藏，不改名也不刪（舊紀錄與還在手機裡排隊的紀錄都用著；隱藏的送進來照收，只是表單不列出）。
//     kind：life 生命（鳥類、兩棲類…）／sound 河的聲音（流水、雨聲…）／view 景象（風景、活動）／issue 需要關注（垃圾、油污…）／other 其他。
//     啟動與每次變動時整份載入成快照（atomic）：驗證、問問河的列舉與系統提示、頁面注入（static.go 的 #tags）都讀它。
//   每則的標籤 report_tags(report_id, tag, src, state)：
//     src：最先提出這個標籤的——user（使用者）、admin（管理員）、sound（聲音辨識）、photo（相片辨識）、ai（AI 整理）；之後被接受或拒絕只改 state。
//     state：on＝算數（公開時顯示、進統計）；suggest＝模型的建議，還沒被接受（不公開）；no＝被使用者或管理員拒絕（模型不再建議）。
//     使用者的意志為準：送出前的建議由使用者勾選，送出後模型只能加 suggest，蓋不過 on 與 no（tagSuggest）。
//   reports.category＝由 on 的標籤推導的主要標籤（tagSync；需要關注 → 生命 → 聲音 → 景象 → 其他），只給地圖圖示與舊介面用，不是真相來源。

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf8"
)

type tagDef struct {
	Name   string `json:"name"`
	Kind   string `json:"kind"`
	Icon   string `json:"icon"`
	Hidden bool   `json:"hidden,omitempty"`
	Origin string `json:"-"`
	Sort   int    `json:"-"`
}

var tagSeed = []tagDef{
	{Name: "鳥類", Kind: "life", Icon: "bird"}, {Name: "兩棲類", Kind: "life", Icon: "frog"}, {Name: "昆蟲", Kind: "life", Icon: "bug"},
	{Name: "哺乳類", Kind: "life", Icon: "mammal"}, {Name: "魚類", Kind: "life", Icon: "fish"}, {Name: "爬蟲類", Kind: "life", Icon: "reptile"},
	{Name: "植物", Kind: "life", Icon: "plant"}, {Name: "生態", Kind: "life", Icon: "cat-eco", Hidden: true}, // 生態：v117 以前的類別，只留給舊紀錄
	{Name: "流水", Kind: "sound", Icon: "wave"}, {Name: "雨聲", Kind: "sound", Icon: "rain"}, {Name: "風聲", Kind: "sound", Icon: "wind"},
	{Name: "雷聲", Kind: "sound", Icon: "thunder"}, {Name: "引擎聲", Kind: "sound", Icon: "engine"}, {Name: "狗吠", Kind: "sound", Icon: "dog"},
	{Name: "風景", Kind: "view", Icon: "cat-view"}, {Name: "活動", Kind: "view", Icon: "cat-act"},
	{Name: "垃圾", Kind: "issue", Icon: "cat-trash"}, {Name: "油污", Kind: "issue", Icon: "cat-oil"}, {Name: "泡沫", Kind: "issue", Icon: "cat-foam"},
	{Name: "異味", Kind: "issue", Icon: "cat-odor"}, {Name: "死魚", Kind: "issue", Icon: "cat-fish"}, {Name: "噪音", Kind: "issue", Icon: "noise"},
	{Name: "其他", Kind: "other", Icon: "cat-more"},
}

// tagOther：「其他」是固定的兜底標籤（類別演化看的就是它的「是什麼」）。
const tagOther = "其他"

// tagKinds：依序也是主要標籤的優先順序（tagSync）。
var tagKinds = []string{"issue", "life", "sound", "view", "other"}

var tagKindName = map[string]string{"life": "生命", "sound": "河的聲音", "view": "景象", "issue": "需要關注", "other": "其他"}

// tagIcons：新標籤可以用的圖示（styles.css 已有的 .i-名稱）。
var tagIcons = []string{"cat-view", "cat-eco", "cat-act", "cat-trash", "cat-oil", "cat-foam", "cat-odor", "cat-fish", "cat-more",
	"bird", "frog", "bug", "mammal", "fish", "reptile", "plant", "wind", "thunder", "engine", "dog", "noise",
	"drop", "wave", "flood", "dust", "sand", "soil", "outlet", "bench", "bike", "spot", "shelter", "dike", "gate", "alert",
	"rain", "mountain", "river", "sound", "team", "eco", "trash", "quality", "zone", "pin"}

// lifeTags：物種的類群（iNaturalist 的 iconic taxon，bio 服務與 BioCLIP 給的 group）→ 生命標籤。
var lifeTags = map[string]string{"Aves": "鳥類", "Amphibia": "兩棲類", "Insecta": "昆蟲", "Mammalia": "哺乳類",
	"Actinopterygii": "魚類", "Reptilia": "爬蟲類", "Plantae": "植物"}

// soundTags：聲景（bio 服務的 sounds）→ 河的聲音標籤。「噪音」是使用者的判斷，不自動建議。
var soundTags = map[string]string{"stream": "流水", "rain": "雨聲", "wind": "風聲", "thunder": "雷聲", "engine": "引擎聲", "dog": "狗吠"}

var tagSnap atomic.Pointer[[]tagDef]

func seedTags(tx *sql.Tx) error {
	now := time.Now().Unix()
	for i, t := range tagSeed {
		status := "active"
		if t.Hidden {
			status = "hidden"
		}
		if _, err := tx.Exec("INSERT OR IGNORE INTO tags(name,kind,icon,sort,status,origin,created_at) VALUES(?,?,?,?,?,'seed',?)",
			t.Name, t.Kind, t.Icon, (i+1)*10, status, now); err != nil {
			return err
		}
	}
	// 從 v117 搬過來的「生態」：生命改由物種推導、細分成類群，它只留給舊紀錄
	_, err := tx.Exec("UPDATE tags SET kind='life',status='hidden',sort=75 WHERE name='生態' AND origin='seed'")
	return err
}

// migrateTags：v117 以前的 categories 表搬成 tags，每則的類別寫成一個使用者選的標籤（只做一次：搬完就刪掉舊表）。
func migrateTags(tx *sql.Tx) error {
	var n int
	if err := tx.QueryRow("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='categories'").Scan(&n); err != nil || n == 0 {
		return err
	}
	for _, s := range []string{
		`INSERT OR IGNORE INTO tags(name,kind,icon,sort,status,origin,created_at)
			SELECT name,CASE grp WHEN 'good' THEN 'view' WHEN 'bad' THEN 'issue' ELSE 'other' END,icon,sort,status,origin,created_at FROM categories`,
		`INSERT OR IGNORE INTO report_tags(report_id,tag,src,state,at) SELECT id,category,'user','on',created_at FROM reports WHERE category<>''`,
		"DROP TABLE categories",
	} {
		if _, err := tx.Exec(s); err != nil {
			return err
		}
	}
	cols, err := tableCols(tx, "cat_proposals")
	if err != nil {
		return err
	}
	if cols["grp"] {
		for _, s := range []string{
			"ALTER TABLE cat_proposals RENAME COLUMN grp TO kind",
			"UPDATE cat_proposals SET kind=CASE kind WHEN 'good' THEN 'view' WHEN 'bad' THEN 'issue' ELSE kind END",
		} {
			if _, err := tx.Exec(s); err != nil {
				return err
			}
		}
	}
	return nil
}

// loadTags：重新載入快照（啟動、核准新標籤、後台改動之後）。依 kind 的順序，「其他」永遠排最後。
func loadTags(db *sql.DB) error { return loadTagsFrom(db) }

// loadTagsTx：交易裡先載入（核准新標籤時，同一個交易裡的 tagSync 要認得它；交易失敗時外面會再載一次）。
func loadTagsTx(tx *sql.Tx) error { return loadTagsFrom(tx) }

func loadTagsFrom(db interface {
	Query(string, ...any) (*sql.Rows, error)
}) error {
	rows, err := db.Query("SELECT name,kind,icon,sort,status,origin FROM tags ORDER BY CASE kind WHEN 'life' THEN 0 WHEN 'sound' THEN 1 WHEN 'view' THEN 2 WHEN 'issue' THEN 3 ELSE 4 END, sort, created_at, name")
	if err != nil {
		return err
	}
	defer rows.Close()
	var list []tagDef
	for rows.Next() {
		var t tagDef
		var status string
		if err := rows.Scan(&t.Name, &t.Kind, &t.Icon, &t.Sort, &status, &t.Origin); err != nil {
			return err
		}
		t.Hidden = status != "active"
		list = append(list, t)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	tagSnap.Store(&list)
	return nil
}

func tagAll() []tagDef {
	if p := tagSnap.Load(); p != nil {
		return *p
	}
	return tagSeed
}

// tagActive：表單、問問河的列舉與 AI 建議用的標籤（不含隱藏的）；給了 kind 就只列那幾種。
func tagActive(kinds ...string) []string {
	var out []string
	for _, t := range tagAll() {
		if !t.Hidden && (len(kinds) == 0 || inList(t.Kind, kinds)) {
			out = append(out, t.Name)
		}
	}
	return out
}

// tagKnown：存在的標籤（隱藏的也算：排隊中的舊紀錄照收）。
func tagKnown(name string) (tagDef, bool) {
	for _, t := range tagAll() {
		if t.Name == name {
			return t, true
		}
	}
	return tagDef{}, false
}

func tagKind(name string) string {
	if t, ok := tagKnown(name); ok {
		return t.Kind
	}
	return "other"
}

// tagLine：系統提示裡的標籤說明（依種類），新標籤核准後問問河就知道。
func tagLine() string {
	var parts []string
	for _, k := range tagKinds {
		var names []string
		for _, t := range tagAll() {
			if t.Kind == k && !t.Hidden {
				names = append(names, t.Name)
			}
		}
		if len(names) > 0 {
			parts = append(parts, tagKindName[k]+"："+strings.Join(names, "、"))
		}
	}
	return strings.Join(parts, "；") + "。一則可以有很多個標籤，都不是就用" + tagOther
}

// tagJSON：注入頁面的快照（含隱藏的，舊紀錄才畫得出圖示）。
func tagJSON() string {
	b, _ := json.Marshal(tagAll()) // json.Marshal 會把 < > & 轉成 <…，放進 <script> 安全
	return string(b)
}

// tagNameOK：新標籤名稱只收 2–6 個漢字（會進系統提示與頁面，不給標點、英文或空白）。
func tagNameOK(s string) bool {
	n := utf8.RuneCountInString(s)
	if n < 2 || n > 6 {
		return false
	}
	for _, r := range s {
		if !unicode.Is(unicode.Han, r) {
			return false
		}
	}
	return true
}

// tagList：送件的 tags／tags_no（逗號、頓號或空白分隔）→ 存在的標籤，去重、排序（送件指紋才穩定）。
func tagList(s string) (out []string, bad string) {
	seen := map[string]bool{}
	for _, f := range strings.FieldsFunc(s, func(r rune) bool { return r == ',' || r == '、' || r == '，' || unicode.IsSpace(r) }) {
		if _, ok := tagKnown(f); !ok {
			return nil, f
		}
		if !seen[f] {
			seen[f] = true
			out = append(out, f)
		}
	}
	if len(out) > 16 {
		return nil, "太多"
	}
	sort.Strings(out)
	return out, ""
}

type sqlRW interface {
	Exec(query string, args ...any) (sql.Result, error)
	QueryRow(query string, args ...any) *sql.Row
	Query(query string, args ...any) (*sql.Rows, error)
}

// tagSet：寫入使用者（或管理員）的選擇：on 的、no 的；其他狀態的不動（模型的 suggest 留著給人確認）。
func tagSet(q sqlRW, id int64, on, no []string, src string) error {
	now := time.Now().Unix()
	for _, t := range on {
		if _, err := q.Exec(`INSERT INTO report_tags(report_id,tag,src,state,at) VALUES(?,?,?,'on',?)
			ON CONFLICT(report_id,tag) DO UPDATE SET state='on',at=excluded.at`, id, t, src, now); err != nil {
			return err
		}
	}
	for _, t := range no {
		if inList(t, on) {
			continue
		}
		if _, err := q.Exec(`INSERT INTO report_tags(report_id,tag,src,state,at) VALUES(?,?,?,'no',?)
			ON CONFLICT(report_id,tag) DO UPDATE SET state='no',at=excluded.at`, id, t, src, now); err != nil {
			return err
		}
	}
	return tagSync(q, id)
}

// tagSuggest：模型的建議只能新增 suggest，已經有的（on、no、別的建議）一律不動——使用者的意志為準。
func tagSuggest(q sqlRW, id int64, names []string, src string) error {
	now := time.Now().Unix()
	for _, t := range names {
		if _, ok := tagKnown(t); !ok {
			continue
		}
		if _, err := q.Exec("INSERT OR IGNORE INTO report_tags(report_id,tag,src,state,at) VALUES(?,?,?,'suggest',?)", id, t, src, now); err != nil {
			return err
		}
	}
	return nil
}

// tagSync：由 on 的標籤推導 reports.category（主要標籤：需要關注 → 生命 → 聲音 → 景象 → 其他；沒有就空字串）。
func tagSync(q sqlRW, id int64) error {
	on, err := tagsOf(q, id, "on")
	if err != nil {
		return err
	}
	_, err = q.Exec("UPDATE reports SET category=? WHERE id=?", tagPrimary(on), id)
	return err
}

func tagPrimary(names []string) string {
	best, rank := "", len(tagKinds)
	for _, n := range names {
		for i, k := range tagKinds {
			if tagKind(n) == k && i < rank {
				best, rank = n, i
			}
		}
	}
	return best
}

// tagsOf：某一則某個狀態的標籤（依詞彙表的順序）。
func tagsOf(q sqlRW, id int64, state string) ([]string, error) {
	rows, err := q.Query("SELECT tag FROM report_tags WHERE report_id=? AND state=?", id, state)
	if err != nil {
		return nil, err
	}
	var got []string
	for rows.Next() {
		var t string
		if rows.Scan(&t) == nil {
			got = append(got, t)
		}
	}
	rows.Close()
	return tagOrder(got), rows.Err()
}

// tagOrder：依詞彙表的順序排（畫面與匯出一致）。
func tagOrder(names []string) []string {
	pos := map[string]int{}
	for i, t := range tagAll() {
		pos[t.Name] = i
	}
	sort.SliceStable(names, func(i, j int) bool {
		a, okA := pos[names[i]]
		b, okB := pos[names[j]]
		if !okA {
			a = 1 << 20
		}
		if !okB {
			b = 1 << 20
		}
		return a < b
	})
	return names
}

// reportTags：一則的標籤。all＝本人與管理員（含建議與拒絕，附來源）；對外只給 on 的名稱。
func reportTags(id int64, all bool) []js {
	q := "SELECT tag,src,state FROM report_tags WHERE report_id=?"
	if !all {
		q += " AND state='on'"
	}
	rows, err := appDB.Query(q, id)
	if err != nil {
		return []js{}
	}
	type row struct{ tag, src, state string }
	var list []row
	for rows.Next() {
		var x row
		if rows.Scan(&x.tag, &x.src, &x.state) == nil {
			list = append(list, x)
		}
	}
	rows.Close()
	names := make([]string, len(list))
	by := map[string]row{}
	for i, x := range list {
		names[i] = x.tag
		by[x.tag] = x
	}
	out := []js{}
	for _, n := range tagOrder(names) {
		x := by[n]
		o := js{"tag": n, "kind": tagKind(n)}
		if all {
			o["src"], o["state"] = x.src, x.state
		}
		out = append(out, o)
	}
	return out
}

// tagsPublic：一批紀錄的 on 標籤（動態、列表一次查完，不逐則查）。
func tagsPublic(ids []int64) map[int64][]string {
	out := map[int64][]string{}
	if len(ids) == 0 {
		return out
	}
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	rows, err := appDB.Query("SELECT report_id,tag FROM report_tags WHERE state='on' AND report_id IN (?"+strings.Repeat(",?", len(ids)-1)+")", args...)
	if err != nil {
		return out
	}
	for rows.Next() {
		var id int64
		var t string
		if rows.Scan(&id, &t) == nil {
			out[id] = append(out[id], t)
		}
	}
	rows.Close()
	for id := range out {
		out[id] = tagOrder(out[id])
	}
	return out
}

// tagsFromSound：聲音辨識結果 → 建議的標籤（物種的類群、聲景）。
func tagsFromSound(rows []speciesRow, sounds map[string]float64) []string {
	var out []string
	for _, x := range rows {
		if t := lifeTags[x.group]; t != "" && !inList(t, out) {
			out = append(out, t)
		}
	}
	for k, v := range sounds {
		if t := soundTags[k]; t != "" && v >= 0.5 && !inList(t, out) {
			out = append(out, t)
		}
	}
	return out
}

var reRepTags = regexp.MustCompile(`^/api/reports/(\d+)/tags$`)

// putReportTags：PUT /api/reports/{id}/tags {on:[…], no:[…]}——本人或管理員改標籤。on 是改完的整組（原本採用、這次沒列的變成拒絕，
// 模型不會再建議）；no 是拒絕的建議；其他的建議不動。不是本人也不是管理員一律 404（不透露這則存不存在）。
func (h *handler) putReportTags(w http.ResponseWriter, r *http.Request, p string) bool {
	m := reRepTags.FindStringSubmatch(p)
	if m == nil {
		return false
	}
	id, _ := strconv.ParseInt(m[1], 10, 64)
	me := currentUser(r)
	_, isAdmin := adminOf(r)
	var owner sql.NullInt64
	if err := appDB.QueryRow("SELECT user_id FROM reports WHERE id=?", id).Scan(&owner); err != nil || !(isAdmin || (me != nil && owner.Valid && owner.Int64 == int64(me.id))) {
		writeErr(w, 404, "找不到該筆資料", nil)
		return true
	}
	var in struct{ On, No []string }
	if !readBody(r, 16<<10, &in) {
		writeErr(w, 400, "JSON 解析失敗", nil)
		return true
	}
	on, bad := tagList(strings.Join(in.On, ","))
	no, bad2 := tagList(strings.Join(in.No, ","))
	if bad != "" || bad2 != "" {
		writeErr(w, 400, "標籤不正確", nil)
		return true
	}
	tx, err := appDB.BeginTx(r.Context(), nil)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer tx.Rollback()
	was, err := tagsOf(tx, id, "on")
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	for _, t := range was {
		if !inList(t, on) && !inList(t, no) {
			no = append(no, t)
		}
	}
	src := "user"
	if isAdmin && !(me != nil && owner.Valid && owner.Int64 == int64(me.id)) {
		src = "admin"
	}
	if err = tagSet(tx, id, on, no, src); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if err = logAudit(tx, me, "report.tags", strconv.FormatInt(id, 10), strings.Join(on, "、")); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if err = tx.Commit(); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	statsDrop()
	writeJSON(w, 200, js{"ok": true, "tags": reportTags(id, true)})
	return true
}
