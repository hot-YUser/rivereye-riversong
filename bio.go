package main

// bio.go：物種辨識（report_species）。物種只來自專門模型（bio/ 的服務 rivereye-bio，見 bio/server.py）；大型語言模型不辨識物種（aitext.go）。
//   聲音：BirdNET v2.4 與 Perch v2 各聽一次。分級依 1,722 段臺灣生物錄音大規模實測校準（v2.2）：
//     鳥（Aves）：likely＝兩個模型都 ≥ 0.3 且 eBird 三公里內近 30 天有紀錄（雙模型共識精確率 85.8%）；
//       maybe＝兩個都 ≥ 0.3（附近沒紀錄），或 BirdNET ≥ 0.5，或 Perch ≥ 0.8（Perch 單側 0.5–0.79 鳥類誤報率達七成）。
//     蛙（Amphibia）：likely＝Perch ≥ 0.85（精確率 82.2%，避免都會區 TBIA 單頁截斷誤殺）或 Perch ≥ 0.7 且 TBIA 五公里有紀錄；maybe＝Perch ≥ 0.5。
//     昆蟲（Insecta）：僅給 maybe（Perch ≥ 0.75，不升 likely）；哺乳類（Mammalia）：聲音種級準確率僅 7.7%，不出種名。
//     其他類群：likely＝Perch ≥ 0.7 且 TBIA 五公里有紀錄；maybe＝Perch ≥ 0.5。
//     人聲：BirdNET 的 Human vocal ≥ 0.5 或 Perch 說話類別原始分數 ≥ 6.0（2,013 段實測：野生誤報率 2.9%），記在 report_audio.human 給後台參考，不影響公開（audio.go）。
//   相片：BioCLIP 2（生態、死魚的前兩張相片，短邊縮至 448 px）。依 999 張正樣本＋200 張河岸非生物負樣本實測：
//     第一名 ≥ 0.30 且 19,483 類預測熵 ≤ 4.5 bits 才留（非生物負樣本誤報由 9.0% 降至 4.0%）；
//     其中 ≥ 0.85 且熵 ≤ 1.5 bits 給 likely（實測精確率 95.3%、負樣本誤報 1.5%），其餘給 maybe。
// 審查時管理員可以確認（confirmed）或否定（rejected）。bio 服務連不上或回 503（記憶體不夠被砍）就重試兩次，再不行標 skipped，回報照常審查。
// 沒設 BIO_URL／BIO_TOKEN 時標 off（之後設了，重啟時重新排隊）。
// 辨識出的類群與聲景只寫成「建議標籤」（tags.go:tagSuggest），蓋不過使用者勾的。有人正在聆聽時（listen.go:listenBusy）背景的辨識先讓路；
// 聆聽時聽過的同一段錄音（sha256 相同）直接用那份結果，不再重算。

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

func bioURL() string   { return strings.TrimRight(strings.TrimSpace(os.Getenv("BIO_URL")), "/") }
func bioToken() string { return strings.TrimSpace(os.Getenv("BIO_TOKEN")) }
func bioOn() bool      { return bioURL() != "" && bioToken() != "" }

type bioHit struct {
	Sci   string    `json:"sci"`
	Zh    string    `json:"zh"`
	Group string    `json:"group"`
	Score float64   `json:"score"`
	T0    float64   `json:"t0"`
	Times []float64 `json:"times"` // 聽到的那幾個窗的開始時間（秒）
}

type bioAudio struct {
	Seconds       float64            `json:"seconds"`
	BirdNET       []bioHit           `json:"birdnet"`
	Perch         []bioHit           `json:"perch"`
	BirdNETEvents []bioEvent         `json:"birdnet_events"` // 不是物種的類別（events.go）
	PerchEvents   []bioEvent         `json:"perch_events"`
	HumanBirdNET  float64            `json:"human_birdnet"`
	HumanPerch    float64            `json:"human_perch"`
	Sounds        map[string]float64 `json:"sounds"`
	Share         map[string]float64 `json:"share"` // 聲景佔整段的比例
}

var bioHTTP = &http.Client{Timeout: 200 * time.Second}

// bioPost：送一個檔給 bio 服務。status 0＝連不上。
func bioPost(path string, body []byte, v any) (int, error) {
	return bioPostWithin(path, body, v, 200*time.Second)
}

func bioPostWithin(path string, body []byte, v any, within time.Duration) (int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), within)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, bioURL()+path, bytes.NewReader(body))
	if err != nil {
		return 0, err
	}
	req.Header.Set("Authorization", "Bearer "+bioToken())
	resp, err := bioHTTP.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return resp.StatusCode, fmt.Errorf("bio %d", resp.StatusCode)
	}
	return resp.StatusCode, json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(v)
}

// ---- 附近有沒有紀錄 ----

var nearCache = &civicCache{ttl: time.Hour} // 聆聽時每 5 秒一段，附近有沒有紀錄不必每次問

// birdsSeenNear：eBird 三公里內近 30 天的鳥種（學名）；沒有金鑰或查不到回 nil。
func birdsSeenNear(lat, lon float64) map[string]bool {
	if !keyOn("ebird") || !inTaiwan(lat, lon) {
		return nil
	}
	path := fmt.Sprintf("data/obs/geo/recent?lat=%.2f&lng=%.2f&dist=3&back=30&sppLocale=zh", lat, lon)
	if v, ok := nearCache.get(path); ok {
		m, _ := v.(map[string]bool)
		return m
	}
	b, err := ebirdRecent(path)
	if err != nil {
		return nil
	}
	out := map[string]bool{}
	for _, it := range b.Items {
		out[it.Sci] = true
	}
	nearCache.put(path, out)
	return out
}

var tbiaGroup = map[string]string{"Amphibia": "兩棲類", "Reptilia": "爬蟲類", "Insecta": "昆蟲", "Mammalia": "哺乳類", "Actinopterygii": "魚類"}

// seenNear：TBIA 五公里內這個類群有紀錄的學名（每個類群查一次）。
func seenNear(lat, lon float64, group string) map[string]bool {
	bg := tbiaGroup[group]
	if bg == "" || !inTaiwan(lat, lon) {
		return nil
	}
	key := fmt.Sprintf("tbia:%s:%.2f,%.2f", bg, lat, lon)
	if v, ok := nearCache.get(key); ok {
		m, _ := v.(map[string]bool)
		return m
	}
	_, recs, err := tbiaQuery(lat, lon, url.Values{"circle": {fmt.Sprintf("%.4f,%.4f,5", lon, lat)}, "bioGroup": {bg}, "limit": {"1000"}})
	if err != nil {
		return nil
	}
	out := map[string]bool{}
	defer nearCache.put(key, out)
	for _, r := range recs {
		out[r.Sci] = true
		if r.SourceSci != "" {
			out[r.SourceSci] = true
		}
	}
	return out
}

type speciesRow struct {
	sci, zh, group, tier string
	bn, pe, t0           float64
	times                []float64 // 兩個模型聽到的時間合起來（秒）
	near                 bool
}

// soundTiers：兩個模型的結果合併成物種與等級（規則見檔頭）。
func soundTiers(res bioAudio, lat, lon float64) []speciesRow {
	by := map[string]*speciesRow{}
	add := func(h bioHit, perch bool) {
		x := by[h.Sci]
		if x == nil {
			x = &speciesRow{sci: h.Sci, zh: h.Zh, group: h.Group, t0: h.T0}
			by[h.Sci] = x
		}
		if perch { // 同一個模型可能有兩個標籤對到同一個物種（tw_species.tsv 的別名）：取高的
			x.pe = max(x.pe, h.Score)
		} else {
			x.bn = max(x.bn, h.Score)
		}
		if h.Score > max(x.bn, x.pe)-1e-9 {
			x.t0 = h.T0
		}
		for _, t := range h.Times {
			if !slices.Contains(x.times, t) {
				x.times = append(x.times, t)
			}
		}
		slices.Sort(x.times)
	}
	for _, h := range res.BirdNET {
		add(h, false)
	}
	for _, h := range res.Perch {
		add(h, true)
	}
	var birds map[string]bool
	near := map[string]map[string]bool{}
	var out []speciesRow
	for _, x := range by {
		switch x.group {
		case "Aves":
			if birds == nil {
				birds = birdsSeenNear(lat, lon)
				if birds == nil {
					birds = map[string]bool{}
				}
			}
			x.near = birds[x.sci]
			switch {
			case x.bn >= 0.3 && x.pe >= 0.3 && x.near:
				x.tier = "likely"
			case (x.bn >= 0.3 && x.pe >= 0.3) || x.bn >= 0.5 || x.pe >= 0.8:
				x.tier = "maybe"
			}
		case "Amphibia":
			if x.pe >= 0.5 {
				if _, ok := near[x.group]; !ok {
					near[x.group] = seenNear(lat, lon, x.group)
				}
				x.near = near[x.group][x.sci]
				x.tier = "maybe"
				if x.pe >= 0.85 || (x.pe >= 0.7 && x.near) {
					x.tier = "likely"
				}
			}
		case "Insecta":
			if x.pe >= 0.75 {
				if _, ok := near[x.group]; !ok {
					near[x.group] = seenNear(lat, lon, x.group)
				}
				x.near = near[x.group][x.sci]
				x.tier = "maybe"
			}
		case "Mammalia":
			// Perch 聲音對哺乳類種級準確率僅 7.7%，不輸出種級建議（相片辨識不受影響）
		default:
			if x.pe >= 0.5 {
				if _, ok := near[x.group]; !ok {
					near[x.group] = seenNear(lat, lon, x.group)
				}
				x.near = near[x.group][x.sci]
				x.tier = "maybe"
				if x.pe >= 0.7 && x.near {
					x.tier = "likely"
				}
			}
		}
		if x.tier != "" {
			if x.times == nil {
				x.times = []float64{x.t0}
			}
			out = append(out, *x)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if (out[i].tier == "likely") != (out[j].tier == "likely") {
			return out[i].tier == "likely"
		}
		return max(out[i].bn, out[i].pe) > max(out[j].bn, out[j].pe)
	})
	if len(out) > 8 {
		out = out[:8]
	}
	return out
}

func humanIn(res bioAudio) bool { return res.HumanBirdNET >= 0.5 || res.HumanPerch >= 6.0 }

// ---- worker 的一步（reportai.go 的迴圈呼叫）----

var bioFail = struct {
	sync.Mutex
	m map[int64]bioTry
}{m: map[int64]bioTry{}}

type bioTry struct {
	n    int
	last time.Time
}

// bioStep：聽一則回報的錄音；沒有可做的回 false。
func bioStep() bool {
	var id int64
	var lat, lon float64
	rows, err := appDB.Query("SELECT id,COALESCE(photo_lat,0),COALESCE(photo_lon,0) FROM reports WHERE bio_state IN ('queued','retry') ORDER BY id LIMIT 20")
	if err != nil {
		return false
	}
	found := false
	for rows.Next() && !found {
		var i int64
		var la, lo float64
		if rows.Scan(&i, &la, &lo) != nil {
			continue
		}
		bioFail.Lock()
		t := bioFail.m[i]
		bioFail.Unlock()
		if t.n == 0 || time.Since(t.last) > bioRetryGap {
			id, lat, lon, found = i, la, lo, true
		}
	}
	rows.Close()
	if !found {
		return false
	}
	if !bioOn() {
		_, _ = appDB.Exec("UPDATE reports SET bio_state='off' WHERE id=?", id)
		return true
	}
	var wav []byte
	var hash string
	if appDB.QueryRow("SELECT wav,hash FROM report_audio WHERE report_id=?", id).Scan(&wav, &hash) != nil {
		_, _ = appDB.Exec("UPDATE reports SET bio_state='' WHERE id=?", id) // 沒有錄音（被刪了）
		return true
	}
	res, cached := listenGot(hash)
	if !cached && listenBusy() {
		return false // 有人在聆聽：bio 一次只做一件，背景的晚點再做
	}
	ndsi, okN := ndsiOf(wav)
	var status int
	err = nil
	if !cached {
		status, err = bioPost("/v1/audio", wav, &res)
	}
	wav = nil
	if err != nil {
		bioFail.Lock()
		t := bioFail.m[id]
		t.n++
		t.last = time.Now()
		bioFail.m[id] = t
		bioFail.Unlock()
		state := "retry"
		if t.n >= 3 || status == http.StatusBadRequest {
			state = "skipped"
		}
		log.Printf("回報 %d 的聲音辨識失敗（%d）：%v", id, status, err)
		_, _ = appDB.Exec("UPDATE reports SET bio_state=? WHERE id=?", state, id)
		return true
	}
	rowsOut := soundTiers(res, lat, lon)
	sounds := ""
	if len(res.Sounds) > 0 {
		keep := map[string]float64{}
		for k, v := range res.Sounds {
			if v >= 0.5 {
				keep[k] = v
			}
		}
		if len(keep) > 0 {
			b, _ := json.Marshal(keep)
			sounds = string(b)
		}
	}
	share := ""
	if len(res.Share) > 0 {
		b, _ := json.Marshal(res.Share)
		share = string(b)
	}
	var ndsiV any
	if okN {
		ndsiV = ndsi
	}
	tx, err := appDB.Begin()
	if err != nil {
		return true
	}
	defer tx.Rollback()
	now := time.Now().Unix()
	_, _ = tx.Exec("DELETE FROM report_species WHERE report_id=? AND src='sound' AND tier IN ('likely','maybe')", id)
	for _, x := range rowsOut {
		times, _ := json.Marshal(x.times)
		if _, err := tx.Exec("INSERT INTO report_species(report_id,src,sci,zh,birdnet,perch,t0,times,near,tier,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
			id, "sound", x.sci, x.zh, x.bn, x.pe, x.t0, string(times), boolToInt(x.near), x.tier, now); err != nil {
			return true
		}
	}
	human := boolToInt(humanIn(res))
	_, _ = tx.Exec("UPDATE report_audio SET human=?,sounds=?,share=?,ndsi=? WHERE report_id=?", human, sounds, share, ndsiV, id) // 人聲只記下來（v121 起不影響公開）
	_ = tagSuggest(tx, id, tagsFromSound(rowsOut, res.Sounds), "sound")
	_, _ = tx.Exec("UPDATE reports SET bio_state='done' WHERE id=?", id)
	if tx.Commit() == nil {
		bioFail.Lock()
		delete(bioFail.m, id)
		bioFail.Unlock()
		statsDrop()
	}
	return true
}

// ---- 對外 ----

// reportSpecies：一則回報的物種。all＝後台（含否定的與分數）；對外只給 likely、confirmed 與 maybe。
func reportSpecies(id int64, all bool) []js {
	rows, err := appDB.Query(`SELECT id,src,sci,zh,tier,birdnet,perch,bioclip,t0,photo_id,near FROM report_species WHERE report_id=?
		ORDER BY CASE tier WHEN 'confirmed' THEN 0 WHEN 'likely' THEN 1 WHEN 'maybe' THEN 2 ELSE 3 END, MAX(birdnet,perch,bioclip) DESC`, id)
	if err != nil {
		return []js{}
	}
	defer rows.Close()
	out := []js{}
	for rows.Next() {
		var sid, photo int64
		var src, sci, zh, tier string
		var bn, pe, bc, t0 float64
		var near int
		if rows.Scan(&sid, &src, &sci, &zh, &tier, &bn, &pe, &bc, &t0, &photo, &near) != nil {
			continue
		}
		if !all && tier == "rejected" {
			continue
		}
		o := js{"src": src, "sci": sci, "zh": zh, "tier": tier}
		if src == "sound" {
			o["t0"] = t0
		}
		if photo > 0 {
			o["photo"] = photo
		}
		if near == 1 {
			o["near"] = true
		}
		if all {
			o["id"] = sid
			o["birdnet"], o["perch"], o["bioclip"] = bn, pe, bc
		}
		out = append(out, o)
	}
	return out
}

// ---- 相片：BioCLIP 2（開集熵閘道＋超高信心 likely）----

const (
	photoEntropyMax       = 4.5  // 19,483 類 Softmax 預測熵上限（bits）：超過視為開集非生物背景
	photoLikelyScore      = 0.85 // 999 正＋200 負實測：≥ 0.85 且熵 ≤ 1.5 達 95.3% 精確率、1.5% 誤報
	photoLikelyEntropyMax = 1.5
)

type bioImage struct {
	BioCLIP []bioHit `json:"bioclip"`
	Entropy float64  `json:"entropy"` // 0 表舊版服務未回傳，向後相容不阻擋
}

// bioPhotoStep：辨識一則回報前兩張相片裡的生物；沒有可做的回 false。
func bioPhotoStep() bool {
	var id int64
	var lat, lon float64
	rows, err := appDB.Query("SELECT id,COALESCE(photo_lat,0),COALESCE(photo_lon,0) FROM reports WHERE photo_bio IN ('queued','retry') ORDER BY id LIMIT 20")
	if err != nil {
		return false
	}
	found := false
	for rows.Next() && !found {
		var i int64
		var la, lo float64
		if rows.Scan(&i, &la, &lo) != nil {
			continue
		}
		bioFail.Lock()
		t := bioFail.m[-i]
		bioFail.Unlock()
		if t.n == 0 || time.Since(t.last) > bioRetryGap {
			id, lat, lon, found = i, la, lo, true
		}
	}
	rows.Close()
	if !found || listenBusy() { // 相片要先卸下常駐的聲音模型：有人在聆聽就晚點再做
		return false
	}
	if !bioOn() {
		_, _ = appDB.Exec("UPDATE reports SET photo_bio='off' WHERE id=?", id)
		return true
	}
	var pids []int64
	if prow, err := appDB.Query("SELECT id FROM report_photos WHERE report_id=? ORDER BY id LIMIT 2", id); err == nil {
		for prow.Next() {
			var p int64
			if prow.Scan(&p) == nil {
				pids = append(pids, p)
			}
		}
		prow.Close()
	}
	best := map[string]*speciesRow{}
	for _, pid := range pids {
		var blob []byte
		if appDB.QueryRow("SELECT photo_blob FROM report_photos WHERE id=?", pid).Scan(&blob) != nil {
			continue
		}
		thumbSlots <- struct{}{}
		small, err := makeThumbEdge(blob, 448) // 縮小再送：辨識服務的記憶體很緊
		<-thumbSlots
		blob = nil
		if err != nil {
			continue
		}
		var res bioImage
		status, err := bioPost("/v1/image", small, &res)
		if err != nil {
			bioFail.Lock()
			t := bioFail.m[-id]
			t.n++
			t.last = time.Now()
			bioFail.m[-id] = t
			bioFail.Unlock()
			state := "retry"
			if t.n >= 3 {
				state = "skipped"
			}
			log.Printf("回報 %d 的相片辨識失敗（%d）：%v", id, status, err)
			_, _ = appDB.Exec("UPDATE reports SET photo_bio=? WHERE id=?", state, id)
			return true
		}
		if res.BioCLIP == nil { // 這台沒有裝相片模型
			_, _ = appDB.Exec("UPDATE reports SET photo_bio='off' WHERE id=?", id)
			return true
		}
		if len(res.BioCLIP) > 0 && res.BioCLIP[0].Score >= 0.3 && (res.Entropy == 0 || res.Entropy <= photoEntropyMax) {
			h := res.BioCLIP[0]
			tier := "maybe"
			if h.Score >= photoLikelyScore && res.Entropy > 0 && res.Entropy <= photoLikelyEntropyMax {
				tier = "likely"
			}
			x := best[h.Sci]
			if x == nil || (tier == "likely" && x.tier != "likely") || (tier == x.tier && h.Score > x.pe) {
				best[h.Sci] = &speciesRow{sci: h.Sci, zh: h.Zh, group: h.Group, pe: h.Score, t0: float64(pid), tier: tier}
			}
		}
	}
	tx, err := appDB.Begin()
	if err != nil {
		return true
	}
	defer tx.Rollback()
	now := time.Now().Unix()
	_, _ = tx.Exec("DELETE FROM report_species WHERE report_id=? AND src='photo' AND tier IN ('likely','maybe')", id)
	var birds map[string]bool
	var life []string
	for _, x := range best {
		if t := lifeTags[x.group]; t != "" && !inList(t, life) {
			life = append(life, t)
		}
		near := false
		if x.group == "Aves" {
			if birds == nil {
				birds = birdsSeenNear(lat, lon)
			}
			near = birds[x.sci]
		} else if seen := seenNear(lat, lon, x.group); seen != nil {
			near = seen[x.sci]
		}
		if _, err := tx.Exec("INSERT INTO report_species(report_id,src,sci,zh,bioclip,photo_id,near,tier,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
			id, "photo", x.sci, x.zh, x.pe, int64(x.t0), boolToInt(near), x.tier, now); err != nil {
			return true
		}
	}
	_ = tagSuggest(tx, id, life, "photo")
	_, _ = tx.Exec("UPDATE reports SET photo_bio='done' WHERE id=?", id)
	if tx.Commit() == nil {
		bioFail.Lock()
		delete(bioFail.m, -id)
		bioFail.Unlock()
	}
	return true
}
