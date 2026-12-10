package main

// speech.go：按住講話的最後一條退路——瀏覽器沒有語音辨識（Firefox、iPhone 主畫面版、各家 App 內建瀏覽器）時，
// 前端錄 16 kHz 的 WAV，放開後交給這裡轉給 Azure 語音服務（REST 短語音：一段最長 60 秒，一次辨識完）。
//   GET  /api/speech/status   {on}：設了 AZURE_SPEECH_KEY 與 AZURE_SPEECH_REGION、這個月的用量還沒到九成
//   POST /api/speech/azure    audio/wav（16 kHz、單聲道、16 位元、60 秒內）→ {text}
// 免費層 F0 每月 5 小時、同時只能一個請求：伺服器一次只送一則（忙線回 429），先記帳再送（speech_usage，以 UTC 月份，
// 到 4.5 小時就停），每個身分（帳號或匿名識別碼＋IP）每天最多 5 分鐘。錄音不保存。

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

const (
	speechMonthSecs = 5 * 3600 * 0.9 // 免費額度的九成
	speechDaySecs   = 300            // 每個身分每天
)

func azureKey() string    { return strings.TrimSpace(os.Getenv("AZURE_SPEECH_KEY")) }
func azureRegion() string { return strings.TrimSpace(os.Getenv("AZURE_SPEECH_REGION")) }

var speechBusy sync.Mutex

func speechUsed(month, who string) float64 {
	var s float64
	_ = appDB.QueryRow("SELECT secs FROM speech_usage WHERE month=? AND who=?", month, who).Scan(&s)
	return s
}

func speechOn() bool {
	return azureKey() != "" && azureRegion() != "" && speechUsed(time.Now().UTC().Format("2006-01"), "all") < speechMonthSecs
}

func (h *handler) getSpeech(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/speech/status" {
		return false
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, js{"on": speechOn()})
	return true
}

func (h *handler) postSpeech(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/speech/azure" {
		return false
	}
	if !speechOn() {
		writeErr(w, 503, "語音辨識目前沒有開放", nil)
		return true
	}
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 2100<<10))
	if err != nil {
		writeErr(w, 413, "錄音太長", nil)
		return true
	}
	rate, secs, err := wavInfo(b)
	if err != nil || rate != 16000 {
		writeErr(w, 400, "錄音格式不對", nil)
		return true
	}
	cost := math.Ceil(secs)
	who := chatIdentity(r).key() + "|" + clientIP(r)
	month, day := time.Now().UTC().Format("2006-01"), "d:"+time.Now().In(taipei).Format("2006-01-02")
	if speechUsed(day, who)+cost > speechDaySecs {
		writeErr(w, 429, "今天的語音辨識用完了，請用鍵盤上的麥克風", nil)
		return true
	}
	if speechUsed(month, "all")+cost > speechMonthSecs {
		writeErr(w, 429, "這個月的語音辨識額度用完了", nil)
		return true
	}
	if !speechBusy.TryLock() {
		writeErr(w, 429, "語音辨識忙線中，請再按一次", nil)
		return true
	}
	defer speechBusy.Unlock()
	for _, k := range [][2]string{{month, "all"}, {day, who}} { // 先記帳再送：送出去就算用了
		_, _ = appDB.Exec("INSERT INTO speech_usage(month,who,secs) VALUES(?,?,?) ON CONFLICT(month,who) DO UPDATE SET secs=secs+excluded.secs", k[0], k[1], cost)
	}
	u := fmt.Sprintf(azureSTT, url.PathEscape(azureRegion())) + "?language=zh-TW&format=simple&profanity=masked"
	req, _ := http.NewRequestWithContext(r.Context(), http.MethodPost, u, bytes.NewReader(b))
	req.Header.Set("Ocp-Apim-Subscription-Key", azureKey())
	req.Header.Set("Content-Type", "audio/wav; codecs=audio/pcm; samplerate=16000")
	req.Header.Set("Accept", "application/json")
	resp, err := (&http.Client{Timeout: 70 * time.Second}).Do(req)
	if err != nil {
		writeErr(w, 502, "語音辨識連不上", nil)
		return true
	}
	defer resp.Body.Close()
	var d struct {
		RecognitionStatus string
		DisplayText       string
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&d)
	switch {
	case resp.StatusCode == http.StatusTooManyRequests:
		writeErr(w, 429, "語音辨識忙線中，請再按一次", nil)
	case resp.StatusCode != http.StatusOK:
		writeErr(w, 502, "語音辨識失敗", nil)
	case d.RecognitionStatus == "Success":
		writeJSON(w, 200, js{"text": d.DisplayText})
	default:
		writeJSON(w, 200, js{"text": ""}) // 沒聽到說話（NoMatch、InitialSilenceTimeout）
	}
	return true
}
