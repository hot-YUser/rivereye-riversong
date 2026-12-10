package main

// stories.go：河川故事。一篇一列：draft 是後台正在寫的（draft_rev 是樂觀鎖：別處改過就回 409），
// published 是讀者看到的（發布當下的整份草稿；「先不公開」的區塊在送出時才拿掉，見 richPublic）。
// 每次存檔、發布、還原都留一份在 story_revs：發布、還原、手動留言（mark）與帶說明的版本全留，未寫說明的自動儲存只留最近 50 份。
// 標題、河川、流域由文件推導存成欄位（列表與搜尋用），網址代碼 slug 預設是河名。
// 內嵌種子放在 seed/stories/*.json：啟動時逐篇依 slug 匯入（資料庫還沒有該 slug 且沒有刪過紀錄時）。

import (
	"crypto/sha256"
	"database/sql"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

//go:embed seed/stories
var seedStoryFS embed.FS

const storySaveRevs = 50

var (
	reStoryPublic = regexp.MustCompile(`^/api/stories/([^/]+)$`)
	reStoryAdmin  = regexp.MustCompile(`^/api/admin/stories/(\d+)(?:/(draft|publish|unpublish|revs|restore)(?:/(\d+))?)?$`)
)

// storySlugOK：網址代碼。可以是中文（/story/筏子溪），不能有空白、斜線、問號、井號、百分號與控制字元。
func storySlugOK(s string) bool {
	if s == "" || utf8.RuneCountInString(s) > 40 || !localPath("/"+s) {
		return false
	}
	return !strings.ContainsAny(s, " /?#%&+\"'<>`")
}

// storyMeta：由文件推導的欄位。
type storyMeta struct {
	title, sub, river, basin string
	rivers                   []string
	img                      map[string]any
	chapters                 []map[string]any
}

func metaOf(doc *richNode) storyMeta {
	var m storyMeta
	m.river, _ = doc.Attrs["river"].(string)
	m.basin, _ = doc.Attrs["basin"].(string)
	seen := map[string]bool{}
	addRiver := func(name string) {
		name = strings.TrimSpace(name)
		if name == "" || seen[name] {
			return
		}
		seen[name] = true
		m.rivers = append(m.rivers, name)
	}
	addRiver(m.river)
	switch list := doc.Attrs["rivers"].(type) {
	case []string:
		for _, r := range list {
			addRiver(r)
		}
	case []any:
		for _, item := range list {
			if r, ok := item.(string); ok {
				addRiver(r)
			}
		}
	}
	if m.rivers == nil {
		m.rivers = []string{}
	}
	for _, n := range doc.Content {
		switch n.Type {
		case "cover":
			m.img, _ = n.Attrs["img"].(map[string]any)
			if len(n.Content) == 2 {
				m.title, m.sub = richPlain(n.Content[0]), richPlain(n.Content[1])
			}
		case "chapter":
			m.chapters = append(m.chapters, map[string]any{"id": n.Attrs["id"], "era": n.Attrs["era"], "title": richPlain(n)})
		}
	}
	if m.chapters == nil {
		m.chapters = []map[string]any{}
	}
	return m
}

func parseDoc(s string) (*richNode, error) {
	var doc richNode
	err := json.Unmarshal([]byte(s), &doc)
	return &doc, err
}

// ---- 公開版本的快取（發布、下架、刪除時清掉）----

var (
	storyMuPub  sync.Mutex
	storyPubGen int
	storyPubs   = map[int64]storyPub{}
)

type storyPub struct {
	at   int64
	body []byte
}

func storyChanged() {
	storyMuPub.Lock()
	storyPubGen++
	storyPubs = map[int64]storyPub{}
	storyMuPub.Unlock()
	idxMu.Lock()
	idxDocs = nil // 問問河的搜尋索引下次重建
	idxMu.Unlock()
}

// writeCached：內容雜湊當 ETag，沒變就回 304（讀者每次打開都問一下，發布後立刻看到新版）。
func writeCached(w http.ResponseWriter, r *http.Request, body []byte) {
	sum := sha256.Sum256(body)
	etag := `"` + hex.EncodeToString(sum[:8]) + `"`
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("ETag", etag)
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(200)
	if r.Method != http.MethodHead {
		_, _ = w.Write(body)
	}
}

// publicStories：已發布的故事（拿掉先不公開的區塊），依排序、發布時間。
func publicStories() ([]map[string]any, error) {
	rows, err := appDB.Query("SELECT id,slug,published,published_at FROM stories WHERE published<>'' ORDER BY sort,published_at DESC,id")
	if err != nil {
		return nil, err
	}
	type row struct {
		id       int64
		slug, js string
		at       int64
	}
	var list []row
	for rows.Next() {
		var x row
		if err := rows.Scan(&x.id, &x.slug, &x.js, &x.at); err != nil {
			rows.Close()
			return nil, err
		}
		list = append(list, x)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := []map[string]any{}
	for _, x := range list {
		doc, err := parseDoc(x.js)
		if err != nil {
			continue
		}
		pub := richPublic(doc)
		mediaDims(pub)
		m := metaOf(pub)
		out = append(out, map[string]any{"id": x.id, "slug": x.slug, "river": m.river, "basin": m.basin, "rivers": m.rivers, "title": m.title, "sub": m.sub,
			"img": m.img, "chapters": m.chapters, "published_at": x.at, "doc": pub})
	}
	return out, nil
}

func (h *handler) getStories(w http.ResponseWriter, r *http.Request, p string) bool {
	switch {
	case p == "/api/stories":
		list, err := publicStories()
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		cards := make([]map[string]any, 0, len(list))
		for _, s := range list {
			card := map[string]any{}
			for k, v := range s {
				if k != "doc" && k != "id" {
					card[k] = v
				}
			}
			cards = append(cards, card)
		}
		body, _ := json.Marshal(map[string]any{"stories": cards})
		writeCached(w, r, body)
		return true
	case reStoryPublic.MatchString(p):
		slug := reStoryPublic.FindStringSubmatch(p)[1]
		if r.URL.Query().Get("draft") == "1" { // 後台預覽：草稿（含先不公開的區塊）
			if !requireAdmin(w, r) {
				return true
			}
			var id, rev, at int64
			var js string
			if err := appDB.QueryRow("SELECT id,draft,draft_rev,published_at FROM stories WHERE slug=?", slug).Scan(&id, &js, &rev, &at); err != nil {
				writeErr(w, 404, "找不到這篇故事", nil)
				return true
			}
			doc, err := parseDoc(js)
			if err != nil {
				writeErr(w, 500, "故事資料讀不懂", nil)
				return true
			}
			mediaDims(doc)
			w.Header().Set("Cache-Control", "no-store")
			writeJSON(w, 200, map[string]any{"id": id, "slug": slug, "draft": true, "rev": rev, "published_at": at, "doc": doc})
			return true
		}
		var id, at int64
		var js string
		if err := appDB.QueryRow("SELECT id,published,published_at FROM stories WHERE slug=? AND published<>''", slug).Scan(&id, &js, &at); err != nil {
			writeErr(w, 404, "找不到這篇故事", nil)
			return true
		}
		storyMuPub.Lock()
		cached, ok := storyPubs[id]
		gen := storyPubGen
		storyMuPub.Unlock()
		if !ok || cached.at != at {
			doc, err := parseDoc(js)
			if err != nil {
				writeErr(w, 500, "故事資料讀不懂", nil)
				return true
			}
			pub := richPublic(doc)
			mediaDims(pub)
			body, _ := json.Marshal(map[string]any{"slug": slug, "published_at": at, "doc": pub})
			cached = storyPub{at: at, body: body}
			storyMuPub.Lock()
			if gen == storyPubGen {
				storyPubs[id] = cached
			}
			storyMuPub.Unlock()
		}
		writeCached(w, r, cached.body)
		return true
	case p == "/api/admin/stories":
		if !requireAdmin(w, r) {
			return true
		}
		rows, err := appDB.Query(`SELECT s.id,s.slug,s.river,s.basin,s.title,s.draft_rev,s.published_at,s.updated_at,s.sort,
			COALESCE(u.username,''),s.draft=s.published,s.draft FROM stories s LEFT JOIN users u ON u.id=s.updated_by ORDER BY s.sort,s.updated_at DESC`)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		defer rows.Close()
		list := []map[string]any{}
		for rows.Next() {
			var id, rev, pubAt, upAt, sort int64
			var slug, river, basin, title, by, draft string
			var same bool
			if err := rows.Scan(&id, &slug, &river, &basin, &title, &rev, &pubAt, &upAt, &sort, &by, &same, &draft); err != nil {
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
			hiddenN, img, rivers := 0, map[string]any(nil), []string{}
			if doc, err := parseDoc(draft); err == nil {
				m := metaOf(doc)
				hiddenN, img, rivers = richHidden(doc), m.img, m.rivers
			}
			list = append(list, map[string]any{"id": id, "slug": slug, "river": river, "basin": basin, "rivers": rivers, "title": title, "rev": rev,
				"published_at": pubAt, "updated_at": upAt, "updated_by": by, "sort": sort, "dirty": pubAt == 0 || !same, "hidden": hiddenN, "img": img})
		}
		writeJSON(w, 200, list)
		return true
	case reStoryAdmin.MatchString(p):
		if !requireAdmin(w, r) {
			return true
		}
		m := reStoryAdmin.FindStringSubmatch(p)
		id, _ := strconv.ParseInt(m[1], 10, 64)
		switch m[2] {
		case "":
			var slug, river, basin, title, draft, published, by string
			var rev, pubAt, upAt, sort int64
			err := appDB.QueryRow(`SELECT s.slug,s.river,s.basin,s.title,s.draft,s.published,s.draft_rev,s.published_at,s.updated_at,s.sort,COALESCE(u.username,'')
				FROM stories s LEFT JOIN users u ON u.id=s.updated_by WHERE s.id=?`, id).
				Scan(&slug, &river, &basin, &title, &draft, &published, &rev, &pubAt, &upAt, &sort, &by)
			if err != nil {
				writeErr(w, 404, "找不到這篇故事", nil)
				return true
			}
			rivers := []string{}
			if doc, err := parseDoc(draft); err == nil {
				rivers = metaOf(doc).rivers
			}
			w.Header().Set("Cache-Control", "no-store")
			writeJSON(w, 200, map[string]any{"id": id, "slug": slug, "river": river, "basin": basin, "rivers": rivers, "title": title, "rev": rev, "published_at": pubAt,
				"updated_at": upAt, "updated_by": by, "sort": sort, "dirty": pubAt == 0 || draft != published, "doc": json.RawMessage(draft)})
			return true
		case "revs":
			if m[3] != "" {
				rid, _ := strconv.ParseInt(m[3], 10, 64)
				var rev, at int64
				var kind, note, doc, by string
				err := appDB.QueryRow("SELECT r.rev,r.kind,r.note,r.doc,r.at,COALESCE(u.username,'') FROM story_revs r LEFT JOIN users u ON u.id=r.user_id WHERE r.id=? AND r.story_id=?", rid, id).
					Scan(&rev, &kind, &note, &doc, &at, &by)
				if err != nil {
					writeErr(w, 404, "找不到這個版本", nil)
					return true
				}
				writeJSON(w, 200, map[string]any{"id": rid, "rev": rev, "kind": kind, "note": note, "at": at, "by": by, "username": by, "doc": json.RawMessage(doc)})
				return true
			}
			rows, err := appDB.Query("SELECT r.id,r.rev,r.kind,r.note,r.at,length(r.doc) AS bytes,COALESCE(u.username,'') AS username FROM story_revs r LEFT JOIN users u ON u.id=r.user_id WHERE r.story_id=? ORDER BY r.id DESC LIMIT 300", id)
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
			if list == nil {
				list = []map[string]any{}
			}
			writeJSON(w, 200, list)
			return true
		}
	}
	return false
}

// readBody：讀完整個 JSON 主體到 v（有上限）。
func readBody(r *http.Request, limit int64, v any) bool {
	body, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil || int64(len(body)) > limit || len(body) == 0 {
		return false
	}
	return json.Unmarshal(body, v) == nil
}

func writeRichErr(w http.ResponseWriter, err error) {
	var re *richErr
	if errors.As(err, &re) {
		writeErr(w, 400, re.msg, nil)
		return
	}
	writeErr(w, 500, "DB 錯誤", nil)
}

// storySlug：由標題推導網址代碼（字母、數字、中文保留，其他換成 -），沒有剩下任何字就用 story。
func storySlug(title string) string {
	var b strings.Builder
	dash := false
	for _, r := range title {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_' {
			b.WriteRune(r)
			dash = false
		} else if !dash && b.Len() > 0 {
			b.WriteRune('-')
			dash = true
		}
	}
	slug := strings.Trim(truncRunes(strings.TrimRight(b.String(), "-"), 40), "-")
	if slug == "" {
		return "story"
	}
	return slug
}

// storyTemplate：新故事的起點——封面（有河川標籤時封面的地圖對準那條河，之後插入地圖敘事時用得到）＋一段空白內文。
// 章名、地圖敘事都不預設：要不要、放哪裡由寫的人決定。
func storyTemplate(title, river, basin string) []byte {
	var at []float64
	best := -1.0
	for _, g := range riverGroupsLoad() {
		if g.name != river || (basin != "" && g.basin != basin) {
			continue
		}
		b := g.box()
		if span := (b[2] - b[0]) + (b[3] - b[1]); span > best {
			best = span
			z := math.Floor(math.Log2(360 / (math.Max(b[3]-b[1], (b[2]-b[0])*1.1) / 360 * 256)))
			at = []float64{round5((b[0] + b[2]) / 2), round5((b[1] + b[3]) / 2), math.Max(9, math.Min(15, z))}
		}
	}
	var cmap any
	if at != nil {
		cmap = map[string]any{"at": at, "year": 0, "base": "", "river": true, "pins": []any{}}
	}
	rivers := []string{}
	if river != "" {
		rivers = []string{river}
	}
	doc := map[string]any{"type": "story", "attrs": map[string]any{"river": river, "basin": basin, "rivers": rivers, "sound": nil}, "content": []any{
		map[string]any{"type": "cover", "attrs": map[string]any{"img": nil, "map": cmap}, "content": []any{
			map[string]any{"type": "title", "content": []any{map[string]any{"type": "text", "text": title}}},
			map[string]any{"type": "subtitle"},
		}},
		map[string]any{"type": "paragraph"},
	}}
	b, _ := json.Marshal(doc)
	return b
}

// storyOld：v121 以前的格式（封面＋章；章＝章名＋地圖敘事或文章）。
func storyOld(doc *richNode) bool {
	for _, n := range doc.Content {
		if n != nil && n.Type == "chapter" && len(n.Content) > 0 && n.Content[0] != nil && n.Content[0].Type == "chapter_title" {
			return true
		}
	}
	return false
}

// storyFlatten：舊格式轉成扁平的：章名變成章名段落、文章裡的區塊攤到最上層、地圖敘事原樣保留；
// 設成先不公開的章或文章，把先不公開帶到裡面的每一塊（讀者看到的內容不變）。
func storyFlatten(doc *richNode) *richNode {
	hide := func(n *richNode, on bool) *richNode {
		if !on || n == nil {
			return n
		}
		attrs := map[string]any{}
		for k, v := range n.Attrs {
			attrs[k] = v
		}
		attrs["hidden"] = true
		return &richNode{Type: n.Type, Attrs: attrs, Content: n.Content, Marks: n.Marks, Text: n.Text}
	}
	out := &richNode{Type: doc.Type, Attrs: doc.Attrs}
	for i, n := range doc.Content {
		if i == 0 || n == nil || n.Type != "chapter" || len(n.Content) == 0 || n.Content[0] == nil || n.Content[0].Type != "chapter_title" {
			out.Content = append(out.Content, n)
			continue
		}
		chHid, _ := n.Attrs["hidden"].(bool)
		out.Content = append(out.Content, &richNode{Type: "chapter", Attrs: n.Attrs, Content: n.Content[0].Content})
		for _, sec := range n.Content[1:] {
			if sec == nil {
				continue
			}
			secHid, _ := sec.Attrs["hidden"].(bool)
			if sec.Type != "article" {
				out.Content = append(out.Content, hide(sec, chHid))
				continue
			}
			for _, b := range sec.Content {
				out.Content = append(out.Content, hide(b, chHid || secHid))
			}
		}
	}
	return out
}

// migrateStories：舊格式的草稿、發布版與歷史版本在 initDB 的交易裡轉成扁平的格式，轉完再驗一次規格
// （驗不過就停止啟動，不留打不開的故事；還原歷史版本也照樣可用）。
func migrateStories(tx *sql.Tx) error {
	type item struct {
		q  string
		id int64
		js string
	}
	var list []item
	for _, src := range [][2]string{
		{"SELECT id,draft FROM stories", "UPDATE stories SET draft=? WHERE id=?"},
		{"SELECT id,published FROM stories WHERE published<>''", "UPDATE stories SET published=? WHERE id=?"},
		{"SELECT id,doc FROM story_revs", "UPDATE story_revs SET doc=? WHERE id=?"},
	} {
		rows, err := tx.Query(src[0])
		if err != nil {
			return err
		}
		for rows.Next() {
			var x item
			if err = rows.Scan(&x.id, &x.js); err != nil {
				rows.Close()
				return err
			}
			if strings.Contains(x.js, `"chapter_title"`) {
				x.q = src[1]
				list = append(list, x)
			}
		}
		rows.Close()
		if err = rows.Err(); err != nil {
			return err
		}
	}
	for _, x := range list {
		doc, err := parseDoc(x.js)
		if err != nil || !storyOld(doc) {
			continue
		}
		raw, _ := json.Marshal(storyFlatten(doc))
		clean, err := richClean(raw, "story")
		if err != nil {
			return fmt.Errorf("第 %d 筆轉成新格式後不合規格：%w", x.id, err)
		}
		js, _ := json.Marshal(clean)
		if _, err = tx.Exec(x.q, string(js), x.id); err != nil {
			return err
		}
	}
	return nil
}

// storySaveTx：寫入一份草稿並留版本（kind＝save／mark／restore／publish）。
func storySaveTx(tx *sql.Tx, id int64, doc *richNode, js string, rev int64, kind, note string, u *sessionUser) error {
	meta := metaOf(doc)
	now := time.Now().Unix()
	var uid any
	if u != nil {
		uid = u.id
	}
	if _, err := tx.Exec("UPDATE stories SET draft=?,draft_rev=?,title=?,river=?,basin=?,updated_by=?,updated_at=? WHERE id=?",
		js, rev, truncRunes(meta.title, 120), meta.river, meta.basin, uid, now, id); err != nil {
		return err
	}
	if _, err := tx.Exec("INSERT INTO story_revs(story_id,rev,kind,note,doc,user_id,at) VALUES(?,?,?,?,?,?,?)", id, rev, kind, note, js, uid, now); err != nil {
		return err
	}
	_, err := tx.Exec("DELETE FROM story_revs WHERE story_id=? AND kind='save' AND note='' AND id NOT IN (SELECT id FROM story_revs WHERE story_id=? AND kind='save' AND note='' ORDER BY id DESC LIMIT ?)", id, id, storySaveRevs)
	return err
}

// missingMedia：文件引用了資料庫裡沒有的相片（發布前擋下，讀者不會看到破圖）。
func missingMedia(q queryRower, doc *richNode) string {
	used := map[string]bool{}
	richMedia(doc, used)
	for sha := range used {
		var n int
		if q.QueryRow("SELECT COUNT(*) FROM media WHERE sha=?", sha).Scan(&n); n == 0 {
			return sha
		}
	}
	return ""
}

func (h *handler) postStories(w http.ResponseWriter, r *http.Request, p string) bool {
	if p == "/api/admin/stories" {
		if !requireAdmin(w, r) {
			return true
		}
		var in struct{ Title, River, Basin, Slug string }
		if !readBody(r, 4096, &in) {
			writeErr(w, 400, "JSON 解析失敗", nil)
			return true
		}
		in.Title, in.River, in.Basin, in.Slug = strings.TrimSpace(cleanStr(in.Title)), strings.TrimSpace(in.River), strings.TrimSpace(in.Basin), strings.TrimSpace(in.Slug)
		if in.Title == "" || utf8.RuneCountInString(in.Title) > 120 {
			writeErr(w, 400, "請寫標題（120 字以內）", nil)
			return true
		}
		if utf8.RuneCountInString(in.River) > 40 || utf8.RuneCountInString(in.Basin) > 40 {
			writeErr(w, 400, "河川名稱太長", nil)
			return true
		}
		doc, err := richClean(storyTemplate(in.Title, in.River, in.Basin), "story")
		if err != nil {
			writeRichErr(w, err)
			return true
		}
		js, _ := json.Marshal(doc)
		tx, err := appDB.BeginTx(r.Context(), nil)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		defer tx.Rollback()
		slug := in.Slug
		if slug == "" { // 預設由標題推導；重複時加上序號
			first := storySlug(in.Title)
			slug = first
			for i := 2; ; i++ {
				var n int
				if err = tx.QueryRow("SELECT COUNT(*) FROM stories WHERE slug=?", slug).Scan(&n); err != nil || n == 0 {
					break
				}
				slug = first + "-" + strconv.Itoa(i)
			}
		}
		if !storySlugOK(slug) {
			writeErr(w, 400, "網址代碼不能有空白或符號", nil)
			return true
		}
		now := time.Now().Unix()
		u := currentUser(r)
		res, err := tx.Exec("INSERT INTO stories(slug,river,basin,title,draft,draft_rev,updated_by,updated_at,created_at,sort) VALUES(?,?,?,?,?,1,?,?,?,(SELECT COALESCE(MAX(sort),0)+1 FROM stories))",
			slug, in.River, in.Basin, in.Title, string(js), u.id, now, now)
		if err != nil {
			writeErr(w, 409, "這個網址代碼已經有故事了", nil)
			return true
		}
		id, _ := res.LastInsertId()
		if _, err = tx.Exec("INSERT INTO story_revs(story_id,rev,kind,note,doc,user_id,at) VALUES(?,1,'mark','建立故事',?,?,?)", id, string(js), u.id, now); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if err = logAudit(tx, u, "story.create", slug, in.Title); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if err = tx.Commit(); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		writeJSON(w, 200, map[string]any{"ok": true, "id": id, "slug": slug, "rev": 1})
		return true
	}
	if !reStoryAdmin.MatchString(p) {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	m := reStoryAdmin.FindStringSubmatch(p)
	id, _ := strconv.ParseInt(m[1], 10, 64)
	action := m[2]
	if action != "publish" && action != "unpublish" && !(action == "restore" && m[3] != "") {
		return false
	}
	var in struct {
		Rev  int64
		Note string
	}
	_ = readBody(r, 4096, &in)
	note := truncRunes(strings.TrimSpace(cleanStr(in.Note)), 200)
	u := currentUser(r)
	tx, err := appDB.BeginTx(r.Context(), nil)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer tx.Rollback()
	var slug, draft string
	var rev int64
	if err = tx.QueryRow("SELECT slug,draft,draft_rev FROM stories WHERE id=?", id).Scan(&slug, &draft, &rev); err != nil {
		writeErr(w, 404, "找不到這篇故事", nil)
		return true
	}
	if action != "unpublish" && in.Rev != rev {
		writeJSON(w, 409, map[string]any{"error": "這篇故事在別處改過了，請先重新載入", "rev": rev})
		return true
	}
	now := time.Now().Unix()
	switch action {
	case "publish":
		doc, err := richClean([]byte(draft), "story") // 規格可能在存檔之後收緊過：發布前再驗一次
		if err != nil {
			writeRichErr(w, err)
			return true
		}
		if sha := missingMedia(tx, doc); sha != "" {
			writeErr(w, 400, "有相片不見了，請重新上傳後再發布", nil)
			return true
		}
		if _, err = tx.Exec("UPDATE stories SET published=draft,published_at=? WHERE id=?", now, id); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if _, err = tx.Exec("INSERT INTO story_revs(story_id,rev,kind,note,doc,user_id,at) VALUES(?,?,'publish',?,?,?,?)", id, rev, note, draft, u.id, now); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		detail := "第 " + strconv.FormatInt(rev, 10) + " 版"
		if note != "" {
			detail += "：" + note
		}
		err = logAudit(tx, u, "story.publish", slug, detail)
	case "unpublish":
		if _, err = tx.Exec("UPDATE stories SET published='',published_at=0 WHERE id=?", id); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		err = logAudit(tx, u, "story.unpublish", slug, "")
	case "restore":
		rid, _ := strconv.ParseInt(m[3], 10, 64)
		var old string
		var oldRev int64
		if err = tx.QueryRow("SELECT doc,rev FROM story_revs WHERE id=? AND story_id=?", rid, id).Scan(&old, &oldRev); err != nil {
			writeErr(w, 404, "找不到這個版本", nil)
			return true
		}
		doc, err := richClean([]byte(old), "story")
		if err != nil {
			writeRichErr(w, err)
			return true
		}
		js, _ := json.Marshal(doc)
		rev++
		revNote := "還原自第 " + strconv.FormatInt(oldRev, 10) + " 版"
		if note != "" {
			revNote += "：" + note
		}
		if err = storySaveTx(tx, id, doc, string(js), rev, "restore", revNote, u); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		err = logAudit(tx, u, "story.restore", slug, revNote)
	}
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if err = tx.Commit(); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	storyChanged()
	writeJSON(w, 200, map[string]any{"ok": true, "rev": rev, "at": now})
	return true
}

func (h *handler) putStories(w http.ResponseWriter, r *http.Request, p string) bool {
	if !reStoryAdmin.MatchString(p) {
		return false
	}
	m := reStoryAdmin.FindStringSubmatch(p)
	isRevNote := m[2] == "revs" && m[3] != ""
	if !isRevNote && ((m[2] != "" && m[2] != "draft") || m[3] != "") {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	id, _ := strconv.ParseInt(m[1], 10, 64)
	u := currentUser(r)
	if isRevNote { // 幫歷史版本補寫或修改說明（類似 commit message）
		rid, _ := strconv.ParseInt(m[3], 10, 64)
		var in struct{ Note string }
		if !readBody(r, 4096, &in) {
			writeErr(w, 400, "JSON 解析失敗", nil)
			return true
		}
		note := truncRunes(strings.TrimSpace(cleanStr(in.Note)), 200)
		tx, err := appDB.BeginTx(r.Context(), nil)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		defer tx.Rollback()
		var slug string
		var rev int64
		if err = tx.QueryRow("SELECT s.slug,r.rev FROM story_revs r JOIN stories s ON s.id=r.story_id WHERE r.id=? AND r.story_id=?", rid, id).Scan(&slug, &rev); err != nil {
			writeErr(w, 404, "找不到這個版本", nil)
			return true
		}
		if _, err = tx.Exec("UPDATE story_revs SET note=? WHERE id=? AND story_id=?", note, rid, id); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		detail := "第 " + strconv.FormatInt(rev, 10) + " 版"
		if note != "" {
			detail += "：" + note
		} else {
			detail += "（清除說明）"
		}
		if err = logAudit(tx, u, "story.rev_note", slug, detail); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if err = tx.Commit(); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		writeJSON(w, 200, map[string]any{"ok": true, "id": rid, "note": note})
		return true
	}
	if m[2] == "draft" { // 自動儲存與手動留言存檔：帶著編輯器手上的版號，別處改過就 409
		var in struct {
			Rev  int64
			Doc  json.RawMessage
			Note string
			Mark bool
		}
		if !readBody(r, richMaxBytes+4096, &in) {
			writeErr(w, 400, "JSON 解析失敗或文件太大", nil)
			return true
		}
		note := truncRunes(strings.TrimSpace(cleanStr(in.Note)), 200)
		isMark := in.Mark || note != ""
		doc, err := richClean(in.Doc, "story")
		if err != nil {
			writeRichErr(w, err)
			return true
		}
		js, _ := json.Marshal(doc)
		tx, err := appDB.BeginTx(r.Context(), nil)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		defer tx.Rollback()
		var rev, at int64
		var slug, cur, by string
		if err = tx.QueryRow("SELECT s.slug,s.draft_rev,s.draft,s.updated_at,COALESCE(u.username,'') FROM stories s LEFT JOIN users u ON u.id=s.updated_by WHERE s.id=?", id).Scan(&slug, &rev, &cur, &at, &by); err != nil {
			writeErr(w, 404, "找不到這篇故事", nil)
			return true
		}
		if in.Rev != rev {
			writeJSON(w, 409, map[string]any{"error": "這篇故事在別處改過了", "rev": rev, "updated_by": by, "updated_at": at})
			return true
		}
		now := time.Now().Unix()
		if cur == string(js) { // 沒有內容變化：自動存檔不留版本；手動留言則升格剛剛的自動存檔或新增一筆節點
			if !isMark {
				writeJSON(w, 200, map[string]any{"ok": true, "rev": rev, "at": at})
				return true
			}
			var lastID, lastRev int64
			var lastUID sql.NullInt64
			var lastKind, lastNote string
			errLast := tx.QueryRow("SELECT id,rev,kind,note,user_id FROM story_revs WHERE story_id=? ORDER BY id DESC LIMIT 1", id).Scan(&lastID, &lastRev, &lastKind, &lastNote, &lastUID)
			if errLast == nil && lastRev == rev && lastKind == "save" && lastNote == "" && lastUID.Valid && lastUID.Int64 == int64(u.id) {
				if _, err = tx.Exec("UPDATE story_revs SET kind='mark',note=?,at=? WHERE id=?", note, now, lastID); err != nil {
					writeErr(w, 500, "DB 錯誤", nil)
					return true
				}
			} else {
				if _, err = tx.Exec("INSERT INTO story_revs(story_id,rev,kind,note,doc,user_id,at) VALUES(?,?,'mark',?,?,?,?)", id, rev, note, cur, u.id, now); err != nil {
					writeErr(w, 500, "DB 錯誤", nil)
					return true
				}
			}
			if _, err = tx.Exec("UPDATE stories SET updated_by=?,updated_at=? WHERE id=?", u.id, now, id); err != nil {
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
			detail := "第 " + strconv.FormatInt(rev, 10) + " 版"
			if note != "" {
				detail += "：" + note
			}
			if err = logAudit(tx, u, "story.mark", slug, detail); err != nil {
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
			if err = tx.Commit(); err != nil {
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
			writeJSON(w, 200, map[string]any{"ok": true, "rev": rev, "at": now})
			return true
		}
		rev++
		kind := "save"
		if isMark {
			kind = "mark"
		}
		if err = storySaveTx(tx, id, doc, string(js), rev, kind, note, u); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if isMark {
			detail := "第 " + strconv.FormatInt(rev, 10) + " 版"
			if note != "" {
				detail += "：" + note
			}
			if err = logAudit(tx, u, "story.mark", slug, detail); err != nil {
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
		}
		if err = tx.Commit(); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		writeJSON(w, 200, map[string]any{"ok": true, "rev": rev, "at": now})
		return true
	}
	// 網址代碼與排序
	var in struct {
		Slug *string
		Sort *int64
	}
	if !readBody(r, 4096, &in) || in.Slug == nil && in.Sort == nil {
		writeErr(w, 400, "沒有可更新的欄位", nil)
		return true
	}
	tx, err := appDB.BeginTx(r.Context(), nil)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer tx.Rollback()
	var slug string
	if err = tx.QueryRow("SELECT slug FROM stories WHERE id=?", id).Scan(&slug); err != nil {
		writeErr(w, 404, "找不到這篇故事", nil)
		return true
	}
	detail := []string{}
	if in.Slug != nil && *in.Slug != slug {
		next := strings.TrimSpace(*in.Slug)
		if !storySlugOK(next) {
			writeErr(w, 400, "網址代碼不能有空白或符號", nil)
			return true
		}
		if _, err = tx.Exec("UPDATE stories SET slug=? WHERE id=?", next, id); err != nil {
			writeErr(w, 409, "這個網址代碼已經有故事了", nil)
			return true
		}
		detail = append(detail, "網址 "+slug+" → "+next)
		slug = next
	}
	if in.Sort != nil {
		if _, err = tx.Exec("UPDATE stories SET sort=? WHERE id=?", *in.Sort, id); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		detail = append(detail, "排序 "+strconv.FormatInt(*in.Sort, 10))
	}
	if err = logAudit(tx, u, "story.meta", slug, strings.Join(detail, "、")); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if err = tx.Commit(); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	storyChanged()
	writeJSON(w, 200, map[string]any{"ok": true, "slug": slug})
	return true
}

func (h *handler) deleteStories(w http.ResponseWriter, r *http.Request, p string) bool {
	m := reStoryAdmin.FindStringSubmatch(p)
	if m == nil || m[2] != "" {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	id, _ := strconv.ParseInt(m[1], 10, 64)
	tx, err := appDB.BeginTx(r.Context(), nil)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer tx.Rollback()
	var slug, title string
	if err = tx.QueryRow("SELECT slug,title FROM stories WHERE id=?", id).Scan(&slug, &title); err != nil {
		writeErr(w, 404, "找不到這篇故事", nil)
		return true
	}
	if _, err = tx.Exec("DELETE FROM stories WHERE id=?", id); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if err = logAudit(tx, currentUser(r), "story.delete", slug, title); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if err = tx.Commit(); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	storyChanged()
	writeJSON(w, 200, map[string]any{"ok": true})
	return true
}

// ---- 種子 ----

// seedStories：依序掃描內嵌 seed/stories/*.json 與執行期 DATA_DIR/seed-stories/*.json。
// 若 audit_log 已有該 slug 的 story.delete 紀錄則永遠跳過；資料庫尚無該 slug 時匯入；
// 若已存在但尚未經任何管理員編輯（draft_rev=1 且 updated_by IS NULL）且種子內容已更新，則安全同步該筆未改過的種子。
// 種子頂層可寫 "slug"（未寫則沿用 attrs.river）；相片寫檔名（同資料夾），匯入時存進 media、換成 /api/media/{sha}。
func seedStories(tx *sql.Tx) error {
	if err := seedStoriesFrom(tx, seedStoryFS, "seed/stories"); err != nil {
		return err
	}
	extDir := filepath.Join(dataDir, "seed-stories")
	if info, err := os.Stat(extDir); err == nil && info.IsDir() {
		if err := seedStoriesFrom(tx, os.DirFS(extDir), "."); err != nil {
			return err
		}
	}
	return nil
}

func seedStoriesFrom(tx *sql.Tx, fsys fs.FS, dir string) error {
	pattern := "*.json"
	if dir != "" && dir != "." {
		pattern = path.Join(dir, "*.json")
	}
	files, err := fs.Glob(fsys, pattern)
	if err != nil {
		return err
	}
	now := time.Now().Unix()
	for _, file := range files {
		raw, err := fs.ReadFile(fsys, file)
		if err != nil {
			return err
		}
		var doc map[string]any
		if err = json.Unmarshal(raw, &doc); err != nil {
			return err
		}
		slug, _ := doc["slug"].(string)
		delete(doc, "slug")
		if slug == "" {
			if attrs, ok := doc["attrs"].(map[string]any); ok {
				slug, _ = attrs["river"].(string)
			}
		}
		slug = strings.TrimSpace(slug)
		if !storySlugOK(slug) {
			return errors.New(file + "：缺少有效的 slug")
		}
		var delN int
		if err := tx.QueryRow("SELECT COUNT(*) FROM audit_log WHERE action='story.delete' AND target=?", slug).Scan(&delN); err != nil {
			return err
		}
		if delN > 0 {
			continue
		}
		var existID, existRev int64
		var existBy sql.NullInt64
		var existPub string
		err = tx.QueryRow("SELECT id,draft_rev,updated_by,published FROM stories WHERE slug=?", slug).Scan(&existID, &existRev, &existBy, &existPub)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		exists := err == nil
		if exists && (existRev != 1 || existBy.Valid) {
			continue
		}
		var fix func(v any) error
		fix = func(v any) error {
			switch x := v.(type) {
			case map[string]any:
				if src, ok := x["src"].(string); ok && !strings.HasPrefix(src, "/") {
					imgPath := path.Base(src)
					if dir != "" && dir != "." {
						imgPath = path.Join(dir, imgPath)
					}
					blob, err := fs.ReadFile(fsys, imgPath)
					if err != nil {
						return err
					}
					sha, width, height, err := mediaPut(tx, blob, path.Base(src), nil)
					if err != nil {
						return err
					}
					x["src"], x["w"], x["h"] = "/api/media/"+sha, width, height
				}
				for _, y := range x {
					if err := fix(y); err != nil {
						return err
					}
				}
			case []any:
				for _, y := range x {
					if err := fix(y); err != nil {
						return err
					}
				}
			}
			return nil
		}
		if err = fix(doc); err != nil {
			return err
		}
		raw, _ = json.Marshal(doc)
		clean, err := richClean(raw, "story")
		if err != nil {
			return errors.New(file + "：" + err.Error())
		}
		js, _ := json.Marshal(clean)
		meta := metaOf(clean)
		if exists {
			if existPub == string(js) {
				continue
			}
			if _, err = tx.Exec("UPDATE stories SET river=?,basin=?,title=?,draft=?,published=?,published_at=?,updated_at=? WHERE id=?",
				meta.river, meta.basin, meta.title, string(js), string(js), now, now, existID); err != nil {
				return err
			}
			if _, err = tx.Exec("UPDATE story_revs SET doc=?,at=? WHERE story_id=? AND rev=1", string(js), now, existID); err != nil {
				return err
			}
			continue
		}
		var maxSort int
		if err := tx.QueryRow("SELECT COALESCE(MAX(sort),0) FROM stories").Scan(&maxSort); err != nil {
			return err
		}
		res, err := tx.Exec("INSERT INTO stories(slug,river,basin,title,draft,draft_rev,published,published_at,sort,updated_at,created_at) VALUES(?,?,?,?,?,1,?,?,?,?,?)",
			slug, meta.river, meta.basin, meta.title, string(js), string(js), now, maxSort+1, now, now)
		if err != nil {
			return err
		}
		id, _ := res.LastInsertId()
		if _, err = tx.Exec("INSERT INTO story_revs(story_id,rev,kind,note,doc,at) VALUES(?,1,'publish','系統匯入',?,?)", id, string(js), now); err != nil {
			return err
		}
	}
	return nil
}
