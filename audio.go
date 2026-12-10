package main

// audio.go：回報的環境錄音（report_audio，一則一段）。瀏覽器以原生取樣率錄成 16 位元單聲道 WAV（關掉降噪、回音消除與自動增益，
// 聽得到真的環境聲），最長 60 秒、6 MiB；跟相片在同一個送件交易寫入，送件指紋含錄音的雜湊。
// 送出後由背景的物種辨識（bio.go）聽；人聲只記下來給後台參考，不影響公開，管理員可以設成不公開。
//   GET  /api/reports/{id}/audio          錄音本身（公開回報且錄音公開；或本人、管理員），支援 Range
//   POST /api/admin/reports/{id}/audio    管理員設定公開與否 {public}

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"time"
)

const maxAudioBytes = 6 << 20

var (
	reRepAudio   = regexp.MustCompile(`^/api/reports/(\d+)/audio$`)
	reAdminAudio = regexp.MustCompile(`^/api/admin/reports/(\d+)/audio$`)
)

type audioItem struct {
	blob []byte
	hash string
	rate int
	secs float64
}

// wavInfo：只收 16 位元 PCM、單聲道、16–48 kHz、最長 61 秒的 WAV（資料塊的長度以實際內容為準）。
func wavInfo(b []byte) (rate int, secs float64, err error) {
	bad := errors.New("錄音格式不對")
	if len(b) < 44 || string(b[0:4]) != "RIFF" || string(b[8:12]) != "WAVE" {
		return 0, 0, bad
	}
	var channels, bits, format int
	data := -1
	for off := 12; off+8 <= len(b); {
		id, size := string(b[off:off+4]), int(binary.LittleEndian.Uint32(b[off+4:off+8]))
		body := off + 8
		if size < 0 || body+size > len(b) {
			size = len(b) - body
		}
		switch id {
		case "fmt ":
			if size < 16 {
				return 0, 0, bad
			}
			format = int(binary.LittleEndian.Uint16(b[body:]))
			channels = int(binary.LittleEndian.Uint16(b[body+2:]))
			rate = int(binary.LittleEndian.Uint32(b[body+4:]))
			bits = int(binary.LittleEndian.Uint16(b[body+14:]))
			if format == 0xfffe && size >= 26 { // WAVE_FORMAT_EXTENSIBLE：子格式的前兩個位元組
				format = int(binary.LittleEndian.Uint16(b[body+24:]))
			}
		case "data":
			data = size
		}
		if data >= 0 {
			break
		}
		off = body + size + size%2
	}
	if format != 1 || channels != 1 || bits != 16 || rate < 16000 || rate > 48000 || data <= 0 {
		return 0, 0, bad
	}
	secs = math.Round(float64(data)/float64(rate*2)*10) / 10
	if secs > 61 {
		return 0, 0, errors.New("錄音最長 60 秒")
	}
	return rate, secs, nil
}

// readAudio：multipart 的 audio（選填，一段）。
func readAudio(r *http.Request) (*audioItem, string) {
	if r.MultipartForm == nil || len(r.MultipartForm.File["audio"]) == 0 {
		return nil, ""
	}
	if len(r.MultipartForm.File["audio"]) > 1 {
		return nil, "一則紀錄只能附一段錄音"
	}
	f, err := r.MultipartForm.File["audio"][0].Open()
	if err != nil {
		return nil, "錄音讀取失敗"
	}
	blob, err := io.ReadAll(io.LimitReader(f, maxAudioBytes+1))
	f.Close()
	if err != nil {
		return nil, "錄音讀取失敗"
	}
	if len(blob) > maxAudioBytes {
		return nil, "錄音超過 6 MB"
	}
	rate, secs, err := wavInfo(blob)
	if err != nil {
		return nil, err.Error()
	}
	sum := sha256.Sum256(blob)
	return &audioItem{blob, hex.EncodeToString(sum[:]), rate, secs}, ""
}

// 錄音公不公開（report_audio.public）：0＝管理員設為不公開、1＝公開（預設）、2＝管理員確認公開。
// v121 起取消「錄到人聲就不公開」：人聲照樣辨識、記在 human 給後台參考，不再影響公開。
// 讀公開錄音的地方（單筆、縮圖、聲音圖層、首頁的聽見）都用這一個判斷。
func audioPublic(public int) bool {
	return public != 0
}

// audioPubSQL：同 audioPublic，給 SQL 用（a＝report_audio 的別名）。
func audioPubSQL(a string) string {
	return "(" + a + ".public<>0)"
}

// audioOpen：這個請求聽不聽得到這則回報的錄音。
func audioOpen(r *http.Request, id int) (bool, error) {
	var public int
	var owner sql.NullInt64
	err := appDB.QueryRow("SELECT a.public,r.user_id FROM report_audio a JOIN reports r ON r.id=a.report_id WHERE a.report_id=?", id).Scan(&public, &owner)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	me := currentUser(r)
	_, isAdmin := adminOf(r)
	if isAdmin || (me != nil && owner.Valid && int64(me.id) == owner.Int64) {
		return true, nil
	}
	return audioPublic(public), nil
}

// audioMeta：單筆回報附的錄音資訊（聽得到才給；管理員另有人聲與公開與否）。
func audioMeta(r *http.Request, id int) map[string]any {
	var secs float64
	var human, public int
	var sounds string
	if appDB.QueryRow("SELECT secs,human,public,sounds FROM report_audio WHERE report_id=?", id).Scan(&secs, &human, &public, &sounds) != nil {
		return nil
	}
	if ok, _ := audioOpen(r, id); !ok {
		return nil
	}
	m := map[string]any{"secs": secs}
	open := audioPublic(public)
	if _, isAdmin := adminOf(r); isAdmin {
		m["human"], m["public"] = human == 1, open
	} else if !open {
		m["private"] = true // 本人聽得到，但沒有公開
	}
	if sounds != "" {
		m["sounds"] = json.RawMessage(sounds)
	}
	return m
}

func (h *handler) getAudio(w http.ResponseWriter, r *http.Request, p string) bool {
	m := reRepAudio.FindStringSubmatch(p)
	if m == nil {
		return false
	}
	id, _ := strconv.Atoi(m[1])
	if !reportVisible(appDB, r, id, false) {
		writeErr(w, 404, "找不到該筆資料", nil)
		return true
	}
	if ok, err := audioOpen(r, id); err != nil || !ok {
		writeErr(w, 404, "找不到該筆資料", nil)
		return true
	}
	var blob []byte
	if appDB.QueryRow("SELECT wav FROM report_audio WHERE report_id=?", id).Scan(&blob) != nil {
		writeErr(w, 404, "找不到該筆資料", nil)
		return true
	}
	w.Header().Set("Content-Type", "audio/wav")
	w.Header().Set("Cache-Control", "private, max-age=3600")
	w.Header().Set("Vary", "Authorization")
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(blob)) // 從某一秒開始播與 Safari 都要 Range
	return true
}

func (h *handler) postAudioAdmin(w http.ResponseWriter, r *http.Request, p string) bool {
	m := reAdminAudio.FindStringSubmatch(p)
	if m == nil {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	var in struct{ Public *bool }
	if !readBody(r, 4<<10, &in) || in.Public == nil {
		writeErr(w, 400, "要給 public", nil)
		return true
	}
	tx, err := appDB.BeginTx(r.Context(), nil)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer tx.Rollback()
	res, err := tx.Exec("UPDATE report_audio SET public=? WHERE report_id=?", 2*boolToInt(*in.Public), m[1]) // 2＝管理員確認公開（不再看人聲）
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if n, _ := res.RowsAffected(); n == 0 {
		writeErr(w, 404, "這則沒有錄音", nil)
		return true
	}
	detail := "不公開"
	if *in.Public {
		detail = "公開"
	}
	if err = logAudit(tx, currentUser(r), "report.audio", m[1], detail); err != nil {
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
