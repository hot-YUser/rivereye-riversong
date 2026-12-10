package main

// demo.go：示範帳號的資料匯入（隔離見 util.go 的 pubWhere）。
// DATA_DIR/demo-seed/seed.json 存在時，啟動後 90 秒（資料源暖好，環境快照才有內容）：把 seed.json 指名的既有帳號設成示範帳號
// （管理員不動），以它的身分把每則回報送進 postReports——驗證、推導河川、相片去重、環境快照與冪等（request_id）都和網頁送件
// 同一條路，示範回報直接通過、建立時間取拍攝時間；沒有頭像就以 postAvatar 補上。全部成功（或早已匯入）就把資料夾改名
// demo-seed.done，否則留著、下次啟動再試。帳號不存在只記 log：帳號由使用者自己註冊，伺服器不替人開帳號。

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

type demoSeedFile struct {
	User    string `json:"user"`
	Avatar  string `json:"avatar"` // 同資料夾的頭像檔
	Reports []struct {
		ID     string     `json:"id"` // request_id
		Cat    string     `json:"cat"`
		At     [2]float64 `json:"at"`
		Loc    string     `json:"loc"`
		Desc   string     `json:"desc"`
		Taken  int64      `json:"taken"` // 拍攝時間（unix 秒）
		Photos []string   `json:"photos"`
		Audio  string     `json:"audio"` // audio/ 裡的 WAV（16 位元單聲道）；只有錄音的紀錄可以沒有相片
	} `json:"reports"`
}

func demoSeed() {
	dir := filepath.Join(dataDir, "demo-seed")
	raw, err := os.ReadFile(filepath.Join(dir, "seed.json"))
	if err != nil {
		return
	}
	time.Sleep(90 * time.Second)
	var s demoSeedFile
	if err := json.Unmarshal(raw, &s); err != nil || s.User == "" {
		log.Printf("示範資料：seed.json 讀不懂，略過（%v）", err)
		return
	}
	var id, admin int
	if err := appDB.QueryRow("SELECT id,is_admin FROM users WHERE username=?", s.User).Scan(&id, &admin); err != nil {
		log.Printf("示範資料：找不到帳號 %s，略過（帳號由使用者自己註冊）", s.User)
		return
	}
	if admin == 1 {
		log.Printf("示範資料：%s 是管理員，不設成示範帳號", s.User)
		return
	}
	if _, err := appDB.Exec("UPDATE users SET demo=1 WHERE id=?", id); err != nil {
		log.Printf("示範資料：設定 %s 為示範帳號失敗：%v", s.User, err)
		return
	}
	me := &sessionUser{id: id, username: s.User, demo: true}
	h := &handler{}
	// 舊的先送：編號由舊到新，「最新回報」才照時間排
	sort.SliceStable(s.Reports, func(i, j int) bool { return s.Reports[i].Taken < s.Reports[j].Taken })
	made, had, bad := 0, 0, 0
	for _, x := range s.Reports {
		var body bytes.Buffer
		mw := multipart.NewWriter(&body)
		for k, v := range map[string]string{"category": x.Cat, "location": x.Loc, "description": x.Desc, "request_id": x.ID,
			"photo_lat": strconv.FormatFloat(x.At[0], 'f', -1, 64), "photo_lon": strconv.FormatFloat(x.At[1], 'f', -1, 64),
			"taken_at": strconv.FormatInt(x.Taken, 10)} {
			_ = mw.WriteField(k, v)
		}
		ok := true
		for i, f := range x.Photos {
			b, err := os.ReadFile(filepath.Join(dir, "photos", filepath.Base(f)))
			if err != nil {
				ok = false
				break
			}
			part, _ := mw.CreateFormFile("photo", fmt.Sprintf("photo%d.jpg", i+1))
			_, _ = part.Write(b)
		}
		if ok && x.Audio != "" {
			if b, err := os.ReadFile(filepath.Join(dir, "audio", filepath.Base(x.Audio))); err != nil {
				ok = false
			} else {
				part, _ := mw.CreateFormFile("audio", "audio.wav")
				_, _ = part.Write(b)
			}
		}
		_ = mw.Close()
		if !ok {
			bad++
			log.Printf("示範資料：%s 的相片或錄音讀不到", x.ID)
			continue
		}
		code, msg := demoCall(h.postReports, me, "/api/reports", mw.FormDataContentType(), &body)
		switch {
		case code == http.StatusOK && strings.Contains(msg, `"dedup":true`), code == http.StatusConflict: // 同一個送件編號早先匯入過
			had++
		case code == http.StatusOK:
			made++
		default:
			bad++
			log.Printf("示範資料：%s 匯入失敗 %d %s", x.ID, code, msg)
		}
	}
	var avatar int
	_ = appDB.QueryRow("SELECT COALESCE(length(avatar_blob),0) FROM users WHERE id=?", id).Scan(&avatar)
	if avatar == 0 && s.Avatar != "" {
		if b, err := os.ReadFile(filepath.Join(dir, filepath.Base(s.Avatar))); err == nil {
			var body bytes.Buffer
			mw := multipart.NewWriter(&body)
			part, _ := mw.CreateFormFile("avatar", "avatar.jpg")
			_, _ = part.Write(b)
			_ = mw.Close()
			if code, msg := demoCall(h.postAvatar, me, "/api/auth/avatar", mw.FormDataContentType(), &body); code != http.StatusOK {
				log.Printf("示範資料：頭像失敗 %d %s", code, msg)
			}
		}
	}
	log.Printf("示範資料：%s 匯入 %d 則（新 %d、早已匯入 %d、失敗 %d）", s.User, made+had, made, had, bad)
	if bad == 0 {
		done := dir + ".done"
		if _, err := os.Stat(done); err == nil { // 之前匯入過：留下時間，不覆蓋
			done += "-" + time.Now().Format("20060102-150405")
		}
		if err := os.Rename(dir, done); err != nil {
			log.Printf("示範資料：資料夾改名失敗：%v", err)
		}
	}
}

// demoCall：以示範帳號的身分在伺服器內部呼叫 handler（不經網路與登入），回狀態碼與回應內容。
func demoCall(fn func(http.ResponseWriter, *http.Request, string) bool, me *sessionUser, path, ctype string, body *bytes.Buffer) (int, string) {
	req := httptest.NewRequest(http.MethodPost, path, body)
	req.Header.Set("Content-Type", ctype)
	req = req.WithContext(context.WithValue(req.Context(), userContextKey{}, me))
	rec := httptest.NewRecorder()
	fn(rec, req, path)
	return rec.Code, rec.Body.String()
}
