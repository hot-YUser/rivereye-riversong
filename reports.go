package main

import (
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const reportPhotoSummary = "COALESCE((SELECT photo_name FROM report_photos p WHERE p.report_id=r.id ORDER BY p.id LIMIT 1),'') AS photo_name," +
	"COALESCE((SELECT length(photo_blob) FROM report_photos p WHERE p.report_id=r.id ORDER BY p.id LIMIT 1),0) AS photo_size,"

func (h *handler) getReports(w http.ResponseWriter, r *http.Request, p string) bool {
	switch {
	case p == "/api/health":
		writeJSON(w, 200, map[string]any{"ok": true, "service": "rivereye", "shell": shellOf(r).version})
		return true
	case p == "/api/feed":
		// 公開動態：最新通過的回報（去識別，不含 contact/照片二進位），供前台秒開後補新；描述在詳情面板才讀。
		// 示範帳號看得到自己的示範回報（pubWhere），回應就不能被快取給別人。
		db := appDB
		demo := demoOf(r)
		rows, err := db.Query(
			"SELECT r.id,r.river,r.location,r.category," +
				reportPhotoSummary +
				"(SELECT COUNT(*) FROM report_photos p WHERE p.report_id=r.id) AS photo_count," +
				"r.taken_at,r.photo_lat,r.photo_lon," +
				"r.status,r.created_at,u.username AS username" +
				" FROM reports r LEFT JOIN users u ON u.id=r.user_id WHERE " + pubWhere("r.", demo) + " ORDER BY r.id DESC LIMIT 12")
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		defer rows.Close()
		list, err := rowsToMaps(rows)
		rows.Close()
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		listExtras(r, list, false)
		// 地圖與概況：公開回報的點位與計數。
		var total, rivers, recent int
		if err := db.QueryRow("SELECT COUNT(*),COUNT(DISTINCT river),COUNT(CASE WHEN created_at>=? THEN 1 END) FROM reports WHERE "+pubWhere("", demo),
			time.Now().Unix()-30*86400).Scan(&total, &rivers, &recent); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		points, err := feedPoints(db, demo)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		w.Header().Set("Vary", "Authorization")
		if demo != 0 {
			w.Header().Set("Cache-Control", "no-store")
		} else {
			w.Header().Set("Cache-Control", "public, max-age=30")
		}
		writeJSON(w, 200, map[string]any{"items": list, "points": points,
			"stats": map[string]int{"reports": total, "rivers": rivers, "recent": recent}, "ts": time.Now().Unix(), "demo": demo != 0})
		return true

	case p == "/api/reports":
		// 公開列表：僅限已通過審查；待審查／不通過需管理員（防越權窺看未公開回報）。
		// 另：contact／user_id 屬個資，只回管理員；公開讀只給去識別欄位（feed 同原則）。
		// mine=1：登入者自己的全部回報（含審查中、不通過），帳號頁用。
		me := currentUser(r)
		mine := r.URL.Query().Get("mine") == "1"
		if mine && me == nil {
			writeErr(w, 401, "請先登入", nil)
			return true
		}
		if s := r.URL.Query().Get("status"); s != "" && s != "通過" && !mine {
			if !requireAdmin(w, r) {
				return true
			}
		}
		_, isAdmin := adminOf(r)
		limit, offset, order := paging(r.URL.Query())
		var conds []string
		var args []any
		if mine {
			conds = append(conds, "r.user_id=?")
			args = append(args, me.id)
		} else if !isAdmin {
			conds = append(conds, pubWhere("r.", demoOf(r)))
		} else if s := r.URL.Query().Get("status"); inList(s, statuses) {
			conds = append(conds, "r.status=?")
			args = append(args, s)
		}
		if t, ok := tagKnown(r.URL.Query().Get("tag")); ok {
			conds = append(conds, "r.id IN (SELECT report_id FROM report_tags WHERE tag=? AND state='on')")
			args = append(args, t.Name)
		}
		if q := strings.TrimSpace(r.URL.Query().Get("q")); q != "" {
			like := "%" + likeEsc(q) + "%"
			conds = append(conds, "(r.river LIKE ? ESCAPE '\\' OR r.location LIKE ? ESCAPE '\\' OR r.description LIKE ? ESCAPE '\\')")
			args = append(args, like, like, like)
		}
		where := ""
		if len(conds) > 0 {
			where = " WHERE " + strings.Join(conds, " AND ")
		}
		args = append(args, limit, offset)
		db := appDB
		contactSel := "'' AS contact,"
		ownerSel := "NULL AS user_id,"
		if isAdmin {
			contactSel = "r.contact,"
			ownerSel = "r.user_id,"
		}
		rows, err := db.Query(
			"SELECT r.id,r.river,r.location,r.category,r.description,"+contactSel+
				reportPhotoSummary+
				"(SELECT COUNT(*) FROM report_photos p WHERE p.report_id=r.id) AS photo_count,"+
				"r.taken_at,r.photo_lat,r.photo_lon,r.river_code,r.basin,r.authority,"+
				"r.status,r.note,"+ownerSel+"u.username AS username,r.created_at"+
				" FROM reports r LEFT JOIN users u ON u.id=r.user_id"+where+" ORDER BY r.id "+order+" LIMIT ? OFFSET ?", args...)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		defer rows.Close()
		list, err := rowsToMaps(rows)
		rows.Close()
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		listExtras(r, list, mine)
		writeJSON(w, 200, list)
		return true
	case reRepThumb.MatchString(p):
		nid, _ := strconv.Atoi(reRepThumb.FindStringSubmatch(p)[1])
		if !reportVisible(appDB, r, nid, true) {
			writeErr(w, 404, "找不到該筆資料", nil)
			return true
		}
		serveThumb(w, r, nid)
		return true
	case reRepPhoto.MatchString(p):
		id := reRepPhoto.FindStringSubmatch(p)[1]
		nid, _ := strconv.Atoi(id)
		db := appDB
		if !reportVisible(db, r, nid, true) {
			writeErr(w, 404, "找不到該筆資料", nil)
			return true
		}
		var blob []byte
		var name sql.NullString
		err := db.QueryRow("SELECT photo_blob,photo_name FROM report_photos WHERE report_id=? ORDER BY id LIMIT 1", id).Scan(&blob, &name)
		if err != nil || blob == nil {
			w.WriteHeader(http.StatusNotFound)
			return true
		}
		nm := ""
		if name.Valid {
			nm = name.String
		}
		servePhotoBlob(w, blob, nm)
		return true
	case reRepPhotos.MatchString(p):
		id := reRepPhotos.FindStringSubmatch(p)[1]
		nid, _ := strconv.Atoi(id)
		db := appDB
		if !reportVisible(db, r, nid, false) {
			writeErr(w, 404, "找不到該筆資料", nil)
			return true
		}
		photos, err := photosOf(db, nid)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		writeJSON(w, 200, photos)
		return true
	case rePhotoBlob.MatchString(p):
		pid := rePhotoBlob.FindStringSubmatch(p)[1]
		db := appDB
		var reportID int
		var blob []byte
		var name sql.NullString
		if err := db.QueryRow("SELECT report_id,photo_blob,photo_name FROM report_photos WHERE id=?", pid).Scan(&reportID, &blob, &name); err != nil || blob == nil {
			w.WriteHeader(http.StatusNotFound)
			return true
		}
		if !reportVisible(db, r, reportID, true) {
			writeErr(w, 404, "找不到該筆資料", nil)
			return true
		}
		nm := ""
		if name.Valid {
			nm = name.String
		}
		servePhotoBlob(w, blob, nm)
		return true
	case reRepID.MatchString(p):
		id := reRepID.FindStringSubmatch(p)[1]
		nid, _ := strconv.Atoi(id)
		db := appDB
		if !reportVisible(db, r, nid, false) {
			writeErr(w, 404, "找不到該筆資料", nil)
			return true
		}
		// 單筆 contact／user_id 同列表原則：本人／管理員才回真值，路人 approved 只看去識別內容。
		var st string
		var owner sql.NullInt64
		_ = db.QueryRow("SELECT status,user_id FROM reports WHERE id=?", nid).Scan(&st, &owner)
		me := currentUser(r)
		_, isAdmin := adminOf(r)
		priv := isAdmin || (me != nil && owner.Valid && int64(me.id) == owner.Int64)
		contactSel := "'' AS contact,"
		ownerSel := "NULL AS user_id,"
		if priv {
			contactSel = "r.contact,"
			ownerSel = "r.user_id,"
		}
		rows, err := db.Query(
			"SELECT r.id,r.river,r.location,r.category,r.description,"+contactSel+
				reportPhotoSummary+
				"(SELECT COUNT(*) FROM report_photos p WHERE p.report_id=r.id) AS photo_count,"+
				"r.taken_at,r.photo_lat,r.photo_lon,r.river_code,r.basin,r.authority,"+
				"r.status,r.note,"+ownerSel+"u.username AS username,r.created_at,r.context,"+
				"r.ai,r.ai_ok,r.ai_state,r.other_what,r.town,r.village,r.event_id,r.align_to,r.bearing,r.capsule,r.capsule_at,"+
				"(SELECT COUNT(*) FROM reports e WHERE e.event_id=r.event_id AND e.event_id>0 AND "+pubWhere("e.", demoOf(r))+") AS event_n"+
				" FROM reports r LEFT JOIN users u ON u.id=r.user_id WHERE r.id=?", id)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		defer rows.Close()
		list, err := rowsToMaps(rows)
		rows.Close()
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if len(list) == 0 {
			writeErr(w, 404, "找不到該筆資料", nil)
			return true
		}
		photos, err := photosOf(db, nid)
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		list[0]["photos"] = photos
		if c, _ := list[0]["context"].(string); c != "" { // 送出時的環境快照（context.go）
			list[0]["context"] = json.RawMessage(c)
		} else {
			delete(list[0], "context")
		}
		reportV2(list[0], priv)
		list[0]["tags"] = reportTags(int64(nid), priv) // 本人與管理員另有建議與拒絕的（附來源）
		if sp := reportSpecies(int64(nid), false); len(sp) > 0 {
			list[0]["species"] = sp
		}
		if a := audioMeta(r, nid); a != nil {
			list[0]["audio"] = a
		}
		writeJSON(w, 200, list[0])
		return true
	}
	return false
}

// riverRef 依河川代碼＋名稱查流域與權責；名稱與代碼不相符時回 sql.ErrNoRows。
func riverRef(q queryRower, code, name string) (basin, authority string, err error) {
	err = q.QueryRow(`SELECT COALESCE(b.name,''),COALESCE(r.authority,p.authority,br.authority,d.authority,'')
   FROM wr_watername w LEFT JOIN wr_basin b ON b.code=w.basin_code LEFT JOIN wr_river r ON r.code=w.code
   LEFT JOIN wr_river p ON p.code=w.parent_code LEFT JOIN wr_river br ON br.code=w.basin_code LEFT JOIN wr_drainage d ON d.code=w.code
   WHERE w.code=? AND w.name=? LIMIT 1`, code, name).Scan(&basin, &authority)
	return basin, authority, err
}

func (h *handler) postReports(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/reports" {
		return false
	}
	// 慢速行動網路上傳數十 MB 會超過伺服器預設的五分鐘期限：只有這條路由放寬。
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Now().Add(30 * time.Minute))
	_ = rc.SetWriteDeadline(time.Now().Add(31 * time.Minute))
	user := currentUser(r)
	if len(r.Header.Values("Authorization")) != 0 && user == nil {
		writeErr(w, 401, "登入已失效，照片尚未送出", nil)
		return true
	}
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "multipart/form-data" {
		writeErr(w, 400, "請使用 multipart/form-data 上傳相片或錄音", map[string]string{"photo": "請上傳相片或錄音"})
		return true
	}
	if r.ContentLength > maxMultipartBytes {
		writeErr(w, 413, "相片、錄音與表單合計超過 52 MiB", nil)
		return true
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxMultipartBytes)
	if err = r.ParseMultipartForm(8 << 20); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeErr(w, 413, "相片、錄音與表單合計超過 52 MiB", nil)
		} else {
			writeErr(w, 400, "表單解析失敗", nil)
		}
		return true
	}
	defer r.MultipartForm.RemoveAll()
	payload := map[string]any{}
	for _, name := range []string{"river", "river_code", "basin", "authority", "location", "category", "description", "contact", "taken_at", "photo_lat", "photo_lon", "request_id"} {
		payload[name] = r.FormValue(name)
	}
	for _, name := range []string{"other_what", "capsule", "capsule_at", "align_to", "bearing", "tags", "tags_no"} { // v112 起：舊版送不來就不放，跟沒填一樣
		if v := r.FormValue(name); v != "" {
			payload[name] = v
		}
	}
	clean, problems := checkReport(payload, false)
	if len(problems) != 0 {
		writeErr(w, 400, joinErrs(problems, []string{"tags", "category", "photo_coord", "river", "taken_at", "request_id"}), problems)
		return true
	}
	photos, problem := readPhotos(r)
	if problem != "" {
		writeErr(w, 400, problem, map[string]string{"photo": problem})
		return true
	}
	audio, problem := readAudio(r)
	if problem != "" {
		writeErr(w, 400, problem, map[string]string{"audio": problem})
		return true
	}
	if len(photos) == 0 && audio == nil { // 一則紀錄是一段聲音或幾張相片（或兩者都有）
		writeErr(w, 400, "請附上相片或錄音", map[string]string{"photo": "請附上相片或錄音"})
		return true
	}
	if audio != nil {
		clean["audio"] = audio.hash // 進送件指紋
	}
	hashes := make([]string, len(photos))
	for i := range photos {
		hashes[i] = photos[i].hash
	}
	requestID, _ := clean["request_id"].(string)
	fingerprint := requestPrint(clean, hashes) // 冪等指紋只看使用者送出的內容，在推導之前
	if river, _ := clean["river"].(string); river == "" {
		lat, _ := clean["photo_lat"].(float64)
		lon, _ := clean["photo_lon"].(float64)
		name, code, err := riverAt(appDB, lat, lon)
		if err != nil {
			writeErr(w, 500, "河川參照資料無法讀取", nil)
			return true
		}
		clean["river"], clean["river_code"] = name, code
	}
	var owner sql.NullInt64
	var userID any
	if user != nil {
		owner = sql.NullInt64{Int64: int64(user.id), Valid: true}
		userID = user.id
	}
	tx, err := appDB.BeginTx(r.Context(), nil)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer tx.Rollback()
	// 單寫入連線＋BEGIN IMMEDIATE：識別碼、去重與寫入是同一個序列化決策。
	if requestID != "" {
		var id int64
		var previousHash string
		var previousOwner sql.NullInt64
		var count int
		var prevStatus string
		err = tx.QueryRow("SELECT id,request_hash,user_id,(SELECT COUNT(*) FROM report_photos p WHERE p.report_id=reports.id),status FROM reports WHERE request_id=?", requestID).Scan(&id, &previousHash, &previousOwner, &count, &prevStatus)
		if err == nil {
			if previousHash == fingerprint && previousOwner == owner {
				writeJSON(w, 200, map[string]any{"ok": true, "id": id, "photos": count, "dedup": true, "status": prevStatus})
			} else {
				writeErr(w, 409, "同一送件編號的內容或身分不一致", map[string]string{"request_id": "送件編號已使用"})
			}
			return true
		}
		if !errors.Is(err, sql.ErrNoRows) {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
	}
	if user != nil {
		var exists int
		if err = tx.QueryRow("SELECT COUNT(*) FROM users WHERE id=?", user.id).Scan(&exists); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if exists != 1 {
			writeErr(w, 401, "帳號已變更，請重新登入", nil)
			return true
		}
	}
	seen := make(map[string]bool, len(photos))
	for _, photo := range photos {
		if seen[photo.hash] {
			writeErr(w, 409, "「"+photo.name+"」選了兩次", map[string]string{"photo": "重複相片"})
			return true
		}
		seen[photo.hash] = true
		if blocked, err := photoBlocked(tx, photo.hash); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		} else if blocked {
			msg := "「" + photo.name + "」不能用來記錄"
			if user != nil && user.isAdmin {
				msg = "「" + photo.name + "」在相片黑名單裡（後台 › 工具 › 黑名單）"
			}
			writeErr(w, 409, msg, map[string]string{"photo": "黑名單"})
			return true
		}
		// 說出重複在哪一則（管理員與那則的主人才說；其他人只知道上傳過）：不然要改用這張相片時找不到該刪哪一則
		var dup int64
		var dupOwner sql.NullInt64
		var dupName, dupStatus string
		err = tx.QueryRow("SELECT p.report_id,r.user_id,COALESCE(u.username,''),COALESCE(r.status,'') FROM report_photos p LEFT JOIN reports r ON r.id=p.report_id LEFT JOIN users u ON u.id=r.user_id WHERE p.photo_hash=? ORDER BY p.report_id LIMIT 1", photo.hash).Scan(&dup, &dupOwner, &dupName, &dupStatus)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		where := "已經上傳過"
		if user != nil && user.isAdmin {
			if dupName == "" {
				dupName = "匿名"
			}
			where = "已經在第 " + strconv.FormatInt(dup, 10) + " 則（" + dupName + "・" + dupStatus + "）"
		} else if user != nil && dupOwner.Valid && dupOwner.Int64 == int64(user.id) {
			where = "已經在你的第 " + strconv.FormatInt(dup, 10) + " 則"
		}
		writeErr(w, 409, "「"+photo.name+"」"+where+"，不能重複記錄", map[string]string{"photo": "重複相片"})
		return true
	}
	code, _ := clean["river_code"].(string)
	basin, authority := "", ""
	if code != "" {
		river, _ := clean["river"].(string)
		basin, authority, err = riverRef(tx, code, river)
		if errors.Is(err, sql.ErrNoRows) {
			writeErr(w, 400, "河川名稱與代碼不一致，請重新選擇", map[string]string{"river_code": "河川代碼不正確"})
			return true
		}
		if err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
	}
	taken := clean["taken_at"]
	if taken == nil {
		taken = int64(0)
	}
	created, status, byAdmin := time.Now().Unix(), "待審查", false
	if user != nil && user.isAdmin { // 管理員送的紀錄不必審查（演示與現場記錄）：直接通過，記下是誰、何時
		status, byAdmin = "通過", true
	} else if user != nil && user.demo { // 示範帳號：直接公開（只有它自己看得到，見 pubWhere）；建立時間取拍攝時間，看起來是累積了一段時間的回報
		status = "通過"
		if t, ok := taken.(int64); ok && t > 0 && t < created {
			created = t
		}
	}
	// 標籤：使用者勾的＋舊版送的單一類別（換成同名標籤）；主要標籤寫進 category（tags.go:tagSync）
	tagsOn, _ := clean["tags"].([]string)
	tagsNo, _ := clean["tags_no"].([]string)
	if c, _ := clean["category"].(string); c != "" && !inList(c, tagsOn) {
		tagsOn = append(tagsOn, c)
	}
	category := tagPrimary(tagsOn)
	other, _ := clean["other_what"].(string)
	if !inList(tagOther, tagsOn) {
		other = ""
	}
	capsule, _ := clean["capsule"].(string)
	capsuleAt, _ := clean["capsule_at"].(int64)
	alignTo, _ := clean["align_to"].(int64)
	result, err := tx.Exec("INSERT INTO reports(river,river_code,basin,authority,location,category,description,contact,taken_at,photo_lat,photo_lon,user_id,request_id,request_hash,created_at,status,other_what,capsule,capsule_at,align_to,bearing,ai_state) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'queued')",
		clean["river"], code, basin, authority, clean["location"], category, clean["description"], clean["contact"], taken, clean["photo_lat"], clean["photo_lon"], userID, requestID, fingerprint, created, status,
		other, capsule, capsuleAt, alignTo, clean["bearing"])
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	id, err := result.LastInsertId()
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	statement, err := tx.Prepare("INSERT INTO report_photos(report_id,photo_name,photo_blob,photo_hash,created_at) VALUES(?,?,?,?,?)")
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer statement.Close()
	for _, photo := range photos {
		if _, err = statement.Exec(id, photo.name, photo.blob, photo.hash, created); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
	}
	if audio != nil {
		if _, err = tx.Exec("INSERT INTO report_audio(report_id,wav,hash,rate,secs,created_at) VALUES(?,?,?,?,?,?)", id, audio.blob, audio.hash, audio.rate, audio.secs, created); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if _, err = tx.Exec("UPDATE reports SET bio_state='queued' WHERE id=?", id); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
	}
	if err = tagSet(tx, id, tagsOn, tagsNo, "user"); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	lat, _ := clean["photo_lat"].(float64)
	lon, _ := clean["photo_lon"].(float64)
	if len(photos) > 0 { // 相片裡的生物（BioCLIP）：只給建議
		if _, err = tx.Exec("UPDATE reports SET photo_bio='queued' WHERE id=?", id); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
	}
	if err = eventAssign(tx, id, lat, lon, created, category, user != nil && user.demo); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if byAdmin {
		if _, err = tx.Exec("UPDATE reports SET reviewed_at=?,reviewed_by=? WHERE id=?", created, user.id, id); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
		if err = logAudit(tx, user, "report.review", strconv.FormatInt(id, 10), "管理員送件直接通過"); err != nil {
			writeErr(w, 500, "DB 錯誤", nil)
			return true
		}
	}
	if err = tx.Commit(); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	aiKick()
	statsDrop()
	if lat, ok1 := clean["photo_lat"].(float64); ok1 {
		if lon, ok2 := clean["photo_lon"].(float64); ok2 && inTaiwan(lat, lon) {
			go reportContext(id, lat, lon) // 當下的環境快照（context.go），寫入後在背景算
		}
	}
	writeJSON(w, 200, map[string]any{"ok": true, "id": id, "photos": len(photos), "status": status})
	return true
}

func (h *handler) putReports(w http.ResponseWriter, r *http.Request, p string) bool {
	if !reRepID.MatchString(p) {
		return false
	}
	if !requireAdmin(w, r) {
		return true
	}
	id := reRepID.FindStringSubmatch(p)[1]
	m, ok := readJSON(r, 2_000_000)
	if !ok {
		writeErr(w, 400, "JSON 解析失敗", nil)
		return true
	}
	clean, errs := checkReport(m, true)
	if len(errs) > 0 {
		writeErr(w, 400, joinErrs(errs, repFields), errs)
		return true
	}
	if bad := stringFields(m, "river", "river_code"); bad != "" { // 非字串不得被當成空值而解除綁定
		writeErr(w, 400, bad+" 須為字串", map[string]string{bad: "須為字串"})
		return true
	}
	// 寫入 allowlist 在 repFields（users.go）：request_id／request_hash 為送件冪等鍵，
	// 審查 PUT 不可改；photo_blob／user_id／created_at 同理不在更新面。
	// river_code／basin／authority 不直接採用輸入，由下方依河川名稱與代碼重新推導。
	var cols []string
	var args []any
	for _, k := range repFields {
		if k == "river_code" || k == "basin" || k == "authority" {
			continue
		}
		if v, ok := clean[k]; ok {
			cols = append(cols, k+"=?")
			args = append(args, v)
		}
	}
	_, hasRiver := m["river"]
	_, hasCode := m["river_code"]
	if len(cols) == 0 && !hasCode {
		writeErr(w, 400, "沒有可更新的欄位", nil)
		return true
	}
	tx, err := appDB.BeginTx(r.Context(), nil)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer tx.Rollback()
	var curRiver, curCode string
	if err = tx.QueryRow("SELECT river,river_code FROM reports WHERE id=?", id).Scan(&curRiver, &curCode); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeErr(w, 404, "找不到該筆資料", nil)
		} else {
			writeErr(w, 500, "DB 錯誤", nil)
		}
		return true
	}
	// 河川名稱、代碼、流域、權責一起決定（與新件同一套驗證）：指定的代碼必須與名稱相符；
	// 只改名稱時，舊代碼若不再相符即解除綁定；代碼給空字串表示解除綁定。
	if hasRiver || hasCode {
		river := curRiver
		if v, ok := clean["river"].(string); ok {
			river = v
		}
		code := curCode
		if hasCode {
			code = truncRunes(strings.TrimSpace(strOf(m, "river_code")), 16)
		}
		basin, authority := "", ""
		if code != "" {
			basin, authority, err = riverRef(tx, code, river)
			switch {
			case errors.Is(err, sql.ErrNoRows) && hasCode:
				writeErr(w, 400, "河川名稱與代碼不一致，請重新選擇", map[string]string{"river_code": "河川代碼不正確"})
				return true
			case errors.Is(err, sql.ErrNoRows):
				code = ""
			case err != nil:
				writeErr(w, 500, "DB 錯誤", nil)
				return true
			}
		}
		cols = append(cols, "river_code=?", "basin=?", "authority=?")
		args = append(args, code, basin, authority)
	}
	fields := []string{}
	for _, c := range cols {
		fields = append(fields, strings.TrimSuffix(c, "=?"))
	}
	if st, ok := clean["status"].(string); ok { // 審查紀錄：誰、何時
		cols = append(cols, "reviewed_at=?", "reviewed_by=?")
		args = append(args, time.Now().Unix(), currentUser(r).id)
		fields = append(fields, "→"+st)
	}
	args = append(args, id)
	if _, err = tx.Exec("UPDATE reports SET "+strings.Join(cols, ", ")+" WHERE id=?", args...); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if err = logAudit(tx, currentUser(r), "report.edit", id, strings.Join(fields, "、")); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if err = tx.Commit(); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	statsDrop()
	nid, _ := strconv.Atoi(id)
	writeJSON(w, 200, map[string]any{"ok": true, "id": nid})
	return true
}

// reportMine：這個請求是不是這則紀錄的發布者：登入的本人，或帶著送出時的送件編號（X-Report-Key，常數時間比對）。
func reportMine(r *http.Request, owner sql.NullInt64, rid string) bool {
	u := currentUser(r)
	key := r.Header.Get("X-Report-Key")
	return u != nil && owner.Valid && owner.Int64 == int64(u.id) ||
		len(key) >= 32 && len(rid) >= 32 && subtle.ConstantTimeCompare([]byte(key), []byte(rid)) == 1
}

// deleteReports：DELETE /api/reports/{id}。管理員刪除（report.delete），或發布者撤銷自己的（report.withdraw）：
// 登入的本人，或帶著送出時的送件編號（X-Report-Key；匿名送的只有送出的那台裝置記得，outbox.js 的 sent）。
// 審查中的撤銷就是取消送審；相片與錄音一起刪掉，同一張相片之後可以重送（黑名單裡的除外）。沒有權限一律 404，不透露這則存在。
func (h *handler) deleteReports(w http.ResponseWriter, r *http.Request, p string) bool {
	if !reRepID.MatchString(p) {
		return false
	}
	id, _ := strconv.ParseInt(reRepID.FindStringSubmatch(p)[1], 10, 64)
	u := currentUser(r)
	tx, err := appDB.BeginTx(r.Context(), nil)
	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer tx.Rollback()
	var owner sql.NullInt64
	var rid, status string
	err = tx.QueryRow("SELECT user_id,COALESCE(request_id,''),status FROM reports WHERE id=?", id).Scan(&owner, &rid, &status)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	mine := err == nil && reportMine(r, owner, rid)
	admin := u != nil && u.isAdmin
	if err != nil || !mine && !admin {
		writeErr(w, 404, "找不到這則紀錄", nil)
		return true
	}
	if _, err := deleteReportTx(tx, id); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	action, detail := "report.delete", ""
	if mine {
		action, detail = "report.withdraw", status
	}
	if err := logAudit(tx, u, action, strconv.FormatInt(id, 10), detail); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	if err := tx.Commit(); err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	statsDrop()
	writeJSON(w, 200, map[string]any{"ok": true})
	return true
}

// deleteReportTx：相片先清再清主列（錄音、物種、標籤跟著外鍵刪），同一個交易，中途失敗 rollback 不留半刪殘件。
func deleteReportTx(tx *sql.Tx, id int64) (bool, error) {
	if _, err := tx.Exec("DELETE FROM report_photos WHERE report_id=?", id); err != nil {
		return false, err
	}
	res, err := tx.Exec("DELETE FROM reports WHERE id=?", id)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// feedPoints：公開紀錄的點位 [id, 緯度, 經度, 主要標籤, 建立時間, 媒體]，最新五百則；沒有座標的不列。demo 見 pubWhere。
// 媒體：1＝有相片、2＝有錄音（相加）；沒有主要標籤時前端依它畫相機或聲波。
// 座標取五位小數（約一公尺）：互動地圖放大到街道尺度仍在原處，詳情 API 本來就公開完整座標。
func feedPoints(db *sql.DB, demo int) ([][]any, error) {
	rows, err := db.Query("SELECT id,photo_lat,photo_lon,category,created_at," +
		"(CASE WHEN EXISTS (SELECT 1 FROM report_photos p WHERE p.report_id=reports.id) THEN 1 ELSE 0 END)+(CASE WHEN EXISTS (SELECT 1 FROM report_audio a WHERE a.report_id=reports.id) THEN 2 ELSE 0 END)" +
		" FROM reports WHERE " + pubWhere("", demo) + " AND photo_lat IS NOT NULL AND photo_lon IS NOT NULL" +
		" AND (photo_lat<>0 OR photo_lon<>0) ORDER BY id DESC LIMIT 500")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	points := [][]any{}
	for rows.Next() {
		var id, created, media int64
		var lat, lon float64
		var category string
		if err := rows.Scan(&id, &lat, &lon, &category, &created, &media); err != nil {
			return nil, err
		}
		points = append(points, []any{id, math.Round(lat*1e5) / 1e5, math.Round(lon*1e5) / 1e5, category, created, media})
	}
	return points, rows.Err()
}

// reportV2：單筆回報的 v112 欄位整理成對外的樣子。AI 的整理要審查確認過（ai_ok）才公開；
// 給未來的話在開啟時間之前只有本人與管理員看得到內容；其餘空值不送。
func reportV2(m map[string]any, priv bool) {
	ok, _ := m["ai_ok"].(int64)
	if raw, _ := m["ai"].(string); raw != "" && (ok == 1 || priv) {
		var d map[string]any
		if json.Unmarshal([]byte(raw), &d) == nil {
			if !priv {
				for _, k := range []string{"privacy", "mismatch", "tags", "other_norm", "by", "at"} {
					delete(d, k)
				}
			}
			m["ai"] = d
		} else {
			delete(m, "ai")
		}
	} else {
		delete(m, "ai")
	}
	if !priv {
		delete(m, "ai_ok")
		delete(m, "ai_state")
	}
	at, _ := m["capsule_at"].(int64)
	if at == 0 {
		delete(m, "capsule")
		delete(m, "capsule_at")
	} else if at > time.Now().Unix() && !priv {
		delete(m, "capsule")
	}
	if n, _ := m["event_n"].(int64); n <= 1 {
		delete(m, "event_id")
		delete(m, "event_n")
	}
	for _, k := range []string{"other_what", "town", "village"} {
		if s, _ := m[k].(string); s == "" {
			delete(m, k)
		}
	}
	if n, _ := m["align_to"].(int64); n == 0 {
		delete(m, "align_to")
	}
	if m["bearing"] == nil {
		delete(m, "bearing")
	}
}

// listExtras：動態與列表的每一則補上採用的標籤、錄音（這個人聽得到的才給秒數）與聽到的物種（最多三個，可信度高的在前）；
// mine＝本人的列表，另附模型建議、本人還沒接受的標籤（帳號頁讓本人決定要不要加）。
func listExtras(r *http.Request, list []map[string]any, mine bool) {
	if len(list) == 0 {
		return
	}
	ids := make([]int64, 0, len(list))
	for _, m := range list {
		if id, ok := m["id"].(int64); ok {
			ids = append(ids, id)
		}
	}
	tags := tagsPublic(ids)
	for _, m := range list {
		id, _ := m["id"].(int64)
		t := tags[id]
		if t == nil {
			t = []string{}
		}
		m["tags"] = t
		if mine {
			if s, err := tagsOf(appDB, id, "suggest"); err == nil && len(s) > 0 {
				m["tag_suggest"] = s
			}
		}
		if a := audioMeta(r, int(id)); a != nil {
			m["audio"] = js{"secs": a["secs"]}
		}
		if sp := reportSpecies(id, false); len(sp) > 0 {
			if len(sp) > 3 {
				sp = sp[:3]
			}
			for _, s := range sp {
				delete(s, "near")
				delete(s, "photo")
			}
			m["species"] = sp
		}
	}
}
