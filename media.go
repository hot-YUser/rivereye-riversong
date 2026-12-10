package main

// media.go：故事與公告的相片。以內容的 sha256 為鍵存在 media（同一張只存一份）；後台編輯器先把相片轉成
// 長邊 2560 的 JPEG 再上傳，伺服器只收 JPEG／PNG（看內容標頭，不看副檔名），並拿掉 EXIF、XMP、IPTC 與文字區塊
// （位置、相機、作者這類中繼資料不跟著公開）。GET /api/media/{sha} 永久快取；?w=640|1280 是由原圖推導的縮小版，
// 只放記憶體。沒有被任何故事、歷史版本或公告用到的相片可以在後台清掉。

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"image"
	"image/jpeg"
	"io"
	"net/http"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	mediaMaxBytes = 12 << 20
	mediaMaxEdge  = 8192
	mediaMaxPix   = 40_000_000
)

var (
	reMediaGet   = regexp.MustCompile(`^/api/media/([0-9a-f]{64})$`)
	reMediaAdmin = regexp.MustCompile(`^/api/admin/media/([0-9a-f]{64})$`)
	mediaWidths  = map[string]int{"640": 640, "1280": 1280}
)

// mediaStrip：拿掉 JPEG 的 APP1（EXIF／XMP）、APP13（IPTC）與註解；PNG 的 eXIf 與文字區塊。
// JPEG 帶著轉向（Orientation≠1）時改成轉正後重新編碼，拿掉 EXIF 之後方向才不會錯。
func mediaStrip(blob []byte, kind string) ([]byte, error) {
	if kind == "png" {
		out := append([]byte{}, blob[:8]...)
		for i := 8; i+12 <= len(blob); {
			n := int(binary.BigEndian.Uint32(blob[i:]))
			end := i + 12 + n
			if n < 0 || end > len(blob) {
				return nil, errors.New("PNG 結構不完整")
			}
			switch string(blob[i+4 : i+8]) {
			case "eXIf", "tEXt", "zTXt", "iTXt", "tIME":
			default:
				out = append(out, blob[i:end]...)
			}
			i = end
		}
		return out, nil
	}
	if o := jpegOrientation(blob); o > 1 {
		img, err := jpeg.Decode(bytes.NewReader(blob))
		if err != nil {
			return nil, err
		}
		full := shrink(img, min(img.Bounds().Dx(), img.Bounds().Dy())) // 原尺寸轉成 RGBA
		var buf bytes.Buffer
		if err := jpeg.Encode(&buf, orient(full, o), &jpeg.Options{Quality: 88}); err != nil {
			return nil, err
		}
		return buf.Bytes(), nil
	}
	out := []byte{0xFF, 0xD8}
	for i := 2; i+4 <= len(blob); {
		if blob[i] != 0xFF {
			return nil, errors.New("JPEG 結構不完整")
		}
		marker := blob[i+1]
		if marker == 0xDA { // 影像資料開始：其後原樣保留
			return append(out, blob[i:]...), nil
		}
		size := int(binary.BigEndian.Uint16(blob[i+2:]))
		if size < 2 || i+2+size > len(blob) {
			return nil, errors.New("JPEG 結構不完整")
		}
		if marker != 0xE1 && marker != 0xED && marker != 0xFE {
			out = append(out, blob[i:i+2+size]...)
		}
		i += 2 + size
	}
	return nil, errors.New("JPEG 結構不完整")
}

// mediaPut：驗證、去除中繼資料後存入（已有同一張就沿用）。回傳 sha 與寬高。
func mediaPut(db execer, blob []byte, name string, user any) (sha string, width, height int, err error) {
	kind := sniffImageKind(blob)
	if kind != "jpg" && kind != "png" {
		return "", 0, 0, richFail("只收 JPEG 或 PNG 相片")
	}
	if blob, err = mediaStrip(blob, kind); err != nil {
		return "", 0, 0, richFail("相片檔案不完整")
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(blob))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 {
		return "", 0, 0, richFail("相片讀不出來")
	}
	if cfg.Width > mediaMaxEdge || cfg.Height > mediaMaxEdge || cfg.Width*cfg.Height > mediaMaxPix {
		return "", 0, 0, richFail("相片太大（長邊上限 8192 像素）")
	}
	sum := sha256.Sum256(blob)
	sha = hex.EncodeToString(sum[:])
	_, err = db.Exec("INSERT OR IGNORE INTO media(sha,blob,kind,width,height,name,user_id,created_at) VALUES(?,?,?,?,?,?,?,?)",
		sha, blob, kind, cfg.Width, cfg.Height, truncRunes(name, 120), user, time.Now().Unix())
	return sha, cfg.Width, cfg.Height, err
}

// ---- 縮小版（只放記憶體）----

type mediaKey struct {
	sha string
	w   int
}

var (
	mediaMu    sync.Mutex
	mediaCache = map[mediaKey][]byte{}
	mediaBytes int
)

const mediaCacheBytes = 24 << 20

func mediaResized(sha string, blob []byte, width int) []byte {
	key := mediaKey{sha, width}
	mediaMu.Lock()
	out, ok := mediaCache[key]
	mediaMu.Unlock()
	if ok {
		return out
	}
	img, _, err := image.Decode(bytes.NewReader(blob))
	if err != nil {
		return nil
	}
	b := img.Bounds()
	if b.Dx() <= width {
		return nil
	}
	short := min(b.Dx(), b.Dy())
	small := shrink(img, max(1, short*width/b.Dx()))
	var buf bytes.Buffer
	if jpeg.Encode(&buf, small, &jpeg.Options{Quality: 80}) != nil {
		return nil
	}
	out = buf.Bytes()
	mediaMu.Lock()
	for k, v := range mediaCache {
		if mediaBytes+len(out) <= mediaCacheBytes {
			break
		}
		mediaBytes -= len(v)
		delete(mediaCache, k)
	}
	mediaCache[key] = out
	mediaBytes += len(out)
	mediaMu.Unlock()
	return out
}

// mediaDims：補上文件裡沒寫寬高的相片（舊資料或手寫的種子），前台才能預留比例、畫面不跳動。
func mediaDims(doc *richNode) {
	richImgs(doc, func(img map[string]any) {
		if w, _ := img["w"].(float64); w > 0 {
			return
		}
		if w, _ := img["w"].(int); w > 0 {
			return
		}
		src, _ := img["src"].(string)
		var width, height int
		if appDB.QueryRow("SELECT width,height FROM media WHERE sha=?", strings.TrimPrefix(src, "/api/media/")).Scan(&width, &height) == nil {
			img["w"], img["h"] = width, height
		}
	})
}

// mediaUsed：所有故事（草稿、已發布、歷史版本）與公告用到的相片。
func mediaUsed() (map[string]bool, error) {
	used := map[string]bool{}
	var docs []string
	for _, q := range []string{
		"SELECT draft FROM stories", "SELECT published FROM stories WHERE published<>''",
		"SELECT doc FROM story_revs", "SELECT body FROM notices WHERE body<>''",
	} {
		rows, err := appDB.Query(q)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var s string
			if err := rows.Scan(&s); err != nil {
				rows.Close()
				return nil, err
			}
			docs = append(docs, s)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	for _, s := range docs {
		for _, m := range reMediaRef.FindAllStringSubmatch(s, -1) {
			used[m[1]] = true
		}
	}
	return used, nil
}

var reMediaRef = regexp.MustCompile(`/api/media/([0-9a-f]{64})`)

func (h *handler) getMedia(w http.ResponseWriter, r *http.Request, p string) bool {
	switch {
	case reMediaGet.MatchString(p):
		sha := reMediaGet.FindStringSubmatch(p)[1]
		var blob []byte
		var kind string
		if err := appDB.QueryRow("SELECT blob,kind FROM media WHERE sha=?", sha).Scan(&blob, &kind); err != nil {
			w.WriteHeader(http.StatusNotFound)
			return true
		}
		ctype := "image/jpeg"
		if width, ok := mediaWidths[r.URL.Query().Get("w")]; ok {
			if small := mediaResized(sha, blob, width); small != nil {
				blob = small
			} else if kind == "png" {
				ctype = "image/png"
			}
		} else if kind == "png" {
			ctype = "image/png"
		}
		w.Header().Set("Content-Type", ctype)
		w.Header().Set("Content-Length", strconv.Itoa(len(blob)))
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable") // 網址就是內容雜湊
		w.WriteHeader(200)
		if r.Method != http.MethodHead {
			_, _ = w.Write(blob)
		}
		return true
	case p == "/api/admin/media":
		if !requireAdmin(w, r) {
			return true
		}
		limit, offset, _ := paging(r.URL.Query())
		used, err := mediaUsed()
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		rows, err := appDB.Query("SELECT m.sha,m.width,m.height,length(m.blob),m.name,m.created_at,COALESCE(u.username,'') FROM media m LEFT JOIN users u ON u.id=m.user_id ORDER BY m.created_at DESC,m.sha LIMIT ? OFFSET ?", limit, offset)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		defer rows.Close()
		list := []map[string]any{}
		for rows.Next() {
			var sha, name, by string
			var width, height, size, at int64
			if err := rows.Scan(&sha, &width, &height, &size, &name, &at, &by); err != nil {
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
			list = append(list, map[string]any{"sha": sha, "src": "/api/media/" + sha, "w": width, "h": height, "size": size, "name": name, "at": at, "by": by, "used": used[sha]})
		}
		writeJSON(w, 200, list)
		return true
	}
	return false
}

func (h *handler) postMedia(w http.ResponseWriter, r *http.Request, p string) bool {
	switch p {
	case "/api/admin/media":
		if !requireAdmin(w, r) {
			return true
		}
		r.Body = http.MaxBytesReader(w, r.Body, mediaMaxBytes+1<<20)
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			writeErr(w, 413, "相片超過 12 MB", nil)
			return true
		}
		defer r.MultipartForm.RemoveAll()
		files := r.MultipartForm.File["file"]
		if len(files) != 1 {
			writeErr(w, 400, "一次上傳一張相片", nil)
			return true
		}
		f, err := files[0].Open()
		if err != nil {
			writeErr(w, 400, "相片讀取失敗", nil)
			return true
		}
		blob, err := io.ReadAll(io.LimitReader(f, mediaMaxBytes+1))
		f.Close()
		if err != nil || len(blob) == 0 || len(blob) > mediaMaxBytes {
			writeErr(w, 400, "相片讀取失敗或超過 12 MB", nil)
			return true
		}
		sha, width, height, err := mediaPut(appDB, blob, filepath.Base(files[0].Filename), currentUser(r).id)
		if err != nil {
			var re *richErr
			if errors.As(err, &re) {
				writeErr(w, 400, re.msg, nil)
			} else {
				writeErr(w, 500, "DB 錯誤", nil)
			}
			return true
		}
		writeJSON(w, 200, map[string]any{"ok": true, "sha": sha, "src": "/api/media/" + sha, "w": width, "h": height})
		return true
	case "/api/admin/media/prune": // 清掉沒有任何地方用到、超過一天的相片（剛上傳還沒存進草稿的不動）
		if !requireAdmin(w, r) {
			return true
		}
		used, err := mediaUsed()
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		rows, err := appDB.Query("SELECT sha FROM media WHERE created_at<?", time.Now().Unix()-86400)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		var drop []string
		for rows.Next() {
			var sha string
			if rows.Scan(&sha) == nil && !used[sha] {
				drop = append(drop, sha)
			}
		}
		rows.Close()
		tx, err := appDB.Begin()
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		defer tx.Rollback()
		for _, sha := range drop {
			if _, err = tx.Exec("DELETE FROM media WHERE sha=?", sha); err != nil {
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
		}
		if len(drop) > 0 {
			if err = logAudit(tx, currentUser(r), "media.prune", "", strconv.Itoa(len(drop))+" 張"); err != nil {
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
		}
		if err = tx.Commit(); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		writeJSON(w, 200, map[string]any{"ok": true, "removed": len(drop)})
		return true
	}
	return false
}

func (h *handler) deleteMedia(w http.ResponseWriter, r *http.Request, p string) bool {
	if !reMediaAdmin.MatchString(p) {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	sha := reMediaAdmin.FindStringSubmatch(p)[1]
	used, err := mediaUsed()
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if used[sha] {
		writeErr(w, 409, "這張相片還有故事或公告在用（含歷史版本）", nil)
		return true
	}
	tx, err := appDB.Begin()
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer tx.Rollback()
	res, err := tx.Exec("DELETE FROM media WHERE sha=?", sha)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if n, _ := res.RowsAffected(); n == 0 {
		writeErr(w, 404, "找不到這張相片", nil)
		return true
	}
	if err = logAudit(tx, currentUser(r), "media.delete", sha, ""); err != nil {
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
