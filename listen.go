package main

// listen.go：聆聽——錄下或上傳的一段聲音，立刻告訴使用者聽到什麼（記錄 v3 的主角）。
//   POST /api/listen?lat=&lon=&mode=chunk|clip   本體是 WAV（16 位元單聲道、16–48 kHz、最長 60 秒；前端一律換成 32 kHz）。
//       chunk＝聆聽時每 5 秒的一段（手機上的模型還沒好時）；clip＝停下來或上傳後的整段確認。
//       交給 bio 服務常駐的 BirdNET＋Perch（5 秒約 0.25 秒、60 秒約 3 秒），分級沿用 bio.go:soundTiers（附近有沒有紀錄要座標）。
//       回 {seconds, species:[{sci, zh, group, bn, pe, tier, near, t0, times}], events:[{label, zh, icon, bn, pe, t0, times}], sounds, share,
//       human, tags, models}；events 是模型認出的非生物類別（人聲、引擎、狗……，events.go），tags 是建議的標籤，
//       models 是「詳細」用的兩個模型原始結果 {birdnet:[[名稱, 學名或類別, 分數, sp|ev, 類群或圖示]], perch:[…]}。
//       錄音不存：只把 bio 的結果以錄音的 sha256 為鍵放在記憶體一小時，送出紀錄後 bioStep 直接用、不再重算。
//   POST /api/listen/warm   打開聆聽畫面時先把模型載入（bio 的 /v1/warm，立刻回）。
// 限流（chat.go:usageAllow，前綴 ls:）：每分鐘 20 次、每天登入 1500／匿名 400／同 IP 的匿名合計 800（5 秒一段，約一小時的聆聽）。
// 有人在聆聽時（listenAt 之後 20 秒內），背景的物種辨識先讓路（bio.go）。沒設 BIO_URL 時回 {off:true}，前端只靠手機上的模型。

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

var listenAt atomic.Int64 // 最近一次聆聽的時間（unix 秒）

// listenBusy：有人正在聆聽（背景的辨識讓路，bio 服務一次只做一件）。
func listenBusy() bool { return time.Now().Unix()-listenAt.Load() < 20 }

var listenCache = struct {
	sync.Mutex
	m map[string]listenHit
}{m: map[string]listenHit{}}

type listenHit struct {
	res bioAudio
	at  time.Time
}

func listenPut(hash string, res bioAudio) {
	listenCache.Lock()
	defer listenCache.Unlock()
	if len(listenCache.m) > 2000 {
		for k, v := range listenCache.m {
			if time.Since(v.at) > time.Hour {
				delete(listenCache.m, k)
			}
		}
		if len(listenCache.m) > 2000 {
			listenCache.m = map[string]listenHit{}
		}
	}
	listenCache.m[hash] = listenHit{res, time.Now()}
}

// listenGot：這段錄音一小時內聽過（送出紀錄時 bioStep 用）。
func listenGot(hash string) (bioAudio, bool) {
	listenCache.Lock()
	defer listenCache.Unlock()
	h, ok := listenCache.m[hash]
	if !ok || time.Since(h.at) > time.Hour {
		return bioAudio{}, false
	}
	return h.res, true
}

// listenOut：bio 的結果整理成給前端的樣子。
func listenOut(res bioAudio, lat, lon float64) js {
	rows := soundTiers(res, lat, lon)
	species := []js{}
	for _, x := range rows {
		o := js{"sci": x.sci, "zh": x.zh, "group": x.group, "tier": x.tier, "bn": x.bn, "pe": x.pe, "t0": x.t0, "times": x.times}
		if x.near {
			o["near"] = true
		}
		species = append(species, o)
	}
	out := js{"seconds": res.Seconds, "species": species, "events": eventsOf(res, rows, 6), "human": humanIn(res), "tags": tagsFromSound(rows, res.Sounds),
		"models": js{"birdnet": modelRows(res.BirdNET, res.BirdNETEvents), "perch": modelRows(res.Perch, res.PerchEvents)}}
	if len(res.Sounds) > 0 {
		out["sounds"] = res.Sounds
	}
	if len(res.Share) > 0 {
		out["share"] = res.Share
	}
	return out
}

func (h *handler) postListen(w http.ResponseWriter, r *http.Request, p string) bool {
	switch p {
	case "/api/listen/warm":
		if bioOn() {
			if msg := usageAllow(chatIdentity(r), "lw:", 6, 300, 100, 200, "聆聽"); msg == "" {
				listenAt.Store(time.Now().Unix())
				go func() { var v js; _, _ = bioPost("/v1/warm", nil, &v) }()
			}
		}
		writeJSON(w, 200, js{"on": bioOn()})
		return true
	case "/api/listen":
	default:
		return false
	}
	if !bioOn() {
		writeJSON(w, 200, js{"off": true})
		return true
	}
	if msg := usageAllow(chatIdentity(r), "ls:", 20, 1500, 400, 800, "聆聽"); msg != "" {
		writeErr(w, 429, msg, nil)
		return true
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxAudioBytes))
	if err != nil {
		writeErr(w, 413, "錄音超過 6 MB", nil)
		return true
	}
	if _, _, err := wavInfo(body); err != nil {
		writeErr(w, 400, err.Error(), nil)
		return true
	}
	q := r.URL.Query()
	lat, _ := strconv.ParseFloat(q.Get("lat"), 64)
	lon, _ := strconv.ParseFloat(q.Get("lon"), 64)
	if !inTaiwan(lat, lon) {
		lat, lon = 0, 0
	}
	sum := sha256.Sum256(body)
	hash := hex.EncodeToString(sum[:])
	listenAt.Store(time.Now().Unix())
	res, ok := listenGot(hash)
	if !ok {
		var status int
		status, err = bioPostWithin("/v1/audio", body, &res, 40*time.Second)
		body = nil
		if err != nil {
			if status == http.StatusBadRequest {
				writeErr(w, 400, "錄音格式不對", nil)
			} else {
				writeErr(w, 503, "辨識暫時忙不過來，稍後再試", nil)
			}
			return true
		}
		listenPut(hash, res)
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, listenOut(res, lat, lon))
	return true
}

// ---- 手機上的辨識（v119）：模型與執行環境由伺服器提供 ----
// MODELS_DIR（正式站＝bio 服務的 models 資料夾，唯讀掛進來；bio/deploy.sh 依 models.json 下載並核對雜湊）裡有
// BirdNET（與 bio 服務同一個檔）、標籤、臺灣物種清單與 onnxruntime-web 的 wasm。都沒有就關掉手機上的辨識（前端只走伺服器）。
//   GET /api/listen/meta  {model, size, wasm, labels:[[索引, 中文名, 學名, 類群]]}：labels 是臺灣有紀錄的物種（由標籤與清單推導），
//                         加上 BirdNET 的非生物類別 [索引, 中文名, 類別, "Event", 圖示]
//   GET /models/birdnet-<雜湊>.onnx、/models/ort-<雜湊>/ort-wasm-simd-threaded.{wasm,mjs}：網址帶內容雜湊、immutable 快取
// 檔案換了（大小或時間不同）就重算，不必重啟。

const birdnetFile = "BirdNET_v2.4_int8_arm_dfttrunc.onnx"

type listenMeta struct {
	sig   string
	body  []byte
	files map[string]string // 網址 → 檔案
}

var listenMetaMu sync.Mutex
var listenMetaNow *listenMeta

func modelsDir() string { return strings.TrimSpace(os.Getenv("MODELS_DIR")) }

func fileSum(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil))[:12], nil
}

// loadListenMeta：模型資料夾的現況（沒有設定或缺檔回 nil）。
func loadListenMeta() *listenMeta {
	dir := modelsDir()
	if dir == "" {
		return nil
	}
	names := []string{birdnetFile, "birdnet_labels.txt", "tw_species.tsv", "ort-wasm-simd-threaded.wasm", "ort-wasm-simd-threaded.mjs"}
	sig := ""
	var size int64
	for _, n := range names {
		st, err := os.Stat(filepath.Join(dir, n))
		if err != nil {
			return nil
		}
		if n == birdnetFile {
			size = st.Size()
		}
		sig += fmt.Sprintf("%s:%d:%d;", n, st.Size(), st.ModTime().UnixNano())
	}
	listenMetaMu.Lock()
	defer listenMetaMu.Unlock()
	if listenMetaNow != nil && listenMetaNow.sig == sig {
		return listenMetaNow
	}
	model, err := fileSum(filepath.Join(dir, birdnetFile))
	if err != nil {
		return nil
	}
	wasmA, err1 := fileSum(filepath.Join(dir, "ort-wasm-simd-threaded.wasm"))
	wasmB, err2 := fileSum(filepath.Join(dir, "ort-wasm-simd-threaded.mjs"))
	if err1 != nil || err2 != nil {
		return nil
	}
	runtime := (wasmA + wasmB)[:12]
	tw := twSpecies() // 學名 → 中文名、類群（與 bio/infer.py:taiwan 同一份清單、同一個取法）
	b, err := os.ReadFile(filepath.Join(dir, "birdnet_labels.txt"))
	if err != nil || len(tw) == 0 {
		return nil
	}
	labels := [][]any{}
	for i, line := range strings.Split(strings.TrimRight(string(b), "\n"), "\n") {
		sci := strings.SplitN(strings.TrimRight(line, "\r"), "_", 2)[0]
		if t, ok := tw[sci]; ok && eventZh[sci] == "" {
			labels = append(labels, []any{i, t[0], t[2], t[1]})
		} else if zh := eventZh[sci]; zh != "" { // 非生物類別（人聲、引擎、狗……）也照模型顯示
			labels = append(labels, []any{i, zh, sci, "Event", eventIcon(sci)})
		}
	}
	m := &listenMeta{sig: sig, files: map[string]string{
		"/models/birdnet-" + model + ".onnx":                      filepath.Join(dir, birdnetFile),
		"/models/ort-" + runtime + "/ort-wasm-simd-threaded.wasm": filepath.Join(dir, "ort-wasm-simd-threaded.wasm"),
		"/models/ort-" + runtime + "/ort-wasm-simd-threaded.mjs":  filepath.Join(dir, "ort-wasm-simd-threaded.mjs"),
	}}
	m.body, _ = json.Marshal(js{"model": "/models/birdnet-" + model + ".onnx", "size": size, "wasm": "/models/ort-" + runtime + "/", "labels": labels})
	listenMetaNow = m
	return m
}

func (h *handler) getListenModels(w http.ResponseWriter, r *http.Request, p string) bool {
	if p == "/api/listen/meta" {
		m := loadListenMeta()
		if m == nil {
			writeJSON(w, 200, js{"off": true})
			return true
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Content-Length", strconv.Itoa(len(m.body)))
		_, _ = w.Write(m.body)
		return true
	}
	if !strings.HasPrefix(p, "/models/") {
		return false
	}
	m := loadListenMeta()
	path := ""
	if m != nil {
		path = m.files[p] // 只有目前這幾個網址：沒有路徑可以走出資料夾
	}
	if path == "" {
		writeErr(w, 404, "找不到", nil)
		return true
	}
	f, err := os.Open(path)
	if err != nil {
		writeErr(w, 404, "找不到", nil)
		return true
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		writeErr(w, 404, "找不到", nil)
		return true
	}
	switch {
	case strings.HasSuffix(p, ".wasm"):
		w.Header().Set("Content-Type", "application/wasm")
	case strings.HasSuffix(p, ".mjs"):
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	default:
		w.Header().Set("Content-Type", "application/octet-stream")
	}
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable") // 網址帶內容雜湊：內容永遠不變
	http.ServeContent(w, r, "", st.ModTime(), f)
	return true
}

// twSpecies：臺灣物種清單（MODELS_DIR 的 tw_species.tsv，與 bio 服務同一份）學名 → 中文名、類群、清單上的學名；
// 模型用別的學名稱呼清單上的物種時（第 8 欄的別名，bio/twlist.py），別名也對到同一筆。沒有清單回 nil。
var twList struct {
	sync.Mutex
	sig string
	m   map[string][3]string
}

func twSpecies() map[string][3]string {
	dir := modelsDir()
	if dir == "" {
		return nil
	}
	path := filepath.Join(dir, "tw_species.tsv")
	st, err := os.Stat(path)
	if err != nil {
		return nil
	}
	sig := fmt.Sprintf("%d:%d", st.Size(), st.ModTime().UnixNano())
	twList.Lock()
	defer twList.Unlock()
	if twList.m != nil && twList.sig == sig {
		return twList.m
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	m, alias := map[string][3]string{}, map[string][3]string{}
	for _, line := range strings.Split(string(b), "\n") {
		p := strings.Split(strings.TrimRight(line, "\r"), "\t")
		if len(p) >= 4 {
			m[p[1]] = [3]string{strings.SplitN(strings.SplitN(p[2], " ", 2)[0], "(", 2)[0], p[3], p[1]}
			if len(p) > 7 && p[7] != "" {
				for _, a := range strings.Split(p[7], ",") {
					alias[a] = m[p[1]]
				}
			}
		}
	}
	for a, v := range alias {
		if _, ok := m[a]; !ok {
			m[a] = v
		}
	}
	twList.sig, twList.m = sig, m
	return m
}
