package main

// river.go：水利署靜態四表（河川基本／河川代碼／流域基本／排水基本）＋查詢 API。
// 資料來源：opendata.wra.gov.tw（UUID 見指南附錄），快照凍結於 seed/*.json，開箱即用。
// 主鍵語義（指南 §7）：river_code 是 canonical ID，river_name 只當顯示名（同名 22 組）。

import (
	"database/sql"
	_ "embed"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

//go:embed seed/river_basic.json
var seedRiverBasic []byte

//go:embed seed/river_code.json
var seedRiverCode []byte

//go:embed seed/basin_basic.json
var seedBasinBasic []byte

//go:embed seed/drainage_basic.json
var seedDrainageBasic []byte

const wrSourceDate = "2026-09-29" // seed 快照日（provenance 出處用）
// wrNum：seed JSON 數字欄可能是 string 或 number，統一轉 float64。
// 轉不動／NaN／Inf 一律跳過找下一個 key（NaN 會污染 JSON 輸出與比較，必須擋）。
func wrNum(m map[string]any, keys ...string) float64 {
	for _, key := range keys {
		var f float64
		var ok bool
		switch v := m[key].(type) {
		case float64:
			f, ok = v, true
		case string:
			if strings.TrimSpace(v) == "" {
				continue
			}
			var err error
			f, err = strconv.ParseFloat(strings.TrimSpace(v), 64)
			ok = err == nil
		case json.Number:
			var err error
			f, err = v.Float64()
			ok = err == nil
		}
		if !ok || math.IsNaN(f) || math.IsInf(f, 0) {
			continue
		}
		return f
	}
	return 0
}

func wrStr(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if s, _ := m[k].(string); strings.TrimSpace(s) != "" {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

// wrFixXY：指南 §6 實測坑——managestart/end x_3826 有 16+11 筆 x/y 對調（x>1e6 即 swap）。
func wrFixXY(x, y float64) (float64, float64) {
	if x > 1000000 && y < 1000000 {
		return y, x
	}
	return x, y
}

// seedWater：四表為空才匯入（冪等；openDB 每次呼叫都會跑，不能重複插）。
// wr_river：同 code 多筆（左右岸／多縣市）合併成一列，counties 用 ＋串。
// wr_watername：code 表所有出現過的名字（主／支／次支／次次支）＋排水名，name→code 倒排（含同名多碼）。
// wr_basin：流域 27 筆直存。wr_drainage：64 筆直存（typo 欄名相容）。
func seedWater(db *seedWriter) error {

	var rivers []map[string]any
	if err := json.Unmarshal(seedRiverBasic, &rivers); err != nil {
		return err
	}
	type agg struct {
		row      map[string]any
		counties map[string]bool
	}
	byCode := map[string]*agg{}
	var order []string
	for _, r := range rivers {
		code := wrStr(r, "rivercode")
		if code == "" {
			continue
		}
		a := byCode[code]
		if a == nil {
			a = &agg{row: r, counties: map[string]bool{}}
			byCode[code] = a
			order = append(order, code)
		}
		if c := wrStr(r, "passingcountyname"); c != "" {
			a.counties[c] = true
		}
	}
	for _, code := range order {
		r := byCode[code].row
		sx, sy := wrFixXY(wrNum(r, "managestartx_3826"), wrNum(r, "managestarty_3826"))
		ex, ey := wrFixXY(wrNum(r, "manageendx_3826"), wrNum(r, "manageendy_3826"))
		var counties []string
		for c := range byCode[code].counties {
			counties = append(counties, c)
		}
		sort.Strings(counties)
		if _, err := db.Exec(`INSERT INTO wr_river(code,name,en_name,estuary,main_length,managestart,start_x,start_y,
			manageend,end_x,end_y,manage_length,counties,authority,source_date) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			code, wrStr(r, "rivername"), wrStr(r, "englishrivername"), wrStr(r, "estuary"),
			wrNum(r, "lengthofmainriver"), wrStr(r, "managestart"), sx, sy,
			wrStr(r, "manageend"), ex, ey, wrNum(r, "managelength"),
			strings.Join(counties, "、"), wrStr(r, "responsibleauthority"), wrSourceDate); err != nil {
			return err
		}
	}
	// code 表：名字倒排（四階）＋ drainage
	var codes []map[string]any
	if err := json.Unmarshal(seedRiverCode, &codes); err != nil {
		return err
	}
	for _, r := range codes {
		pairs := [][2]string{
			{wrStr(r, "basinname"), wrStr(r, "basinrivercode")},
			{wrStr(r, "subsidiarybasinname"), wrStr(r, "subsidiarybasinrivercode")},
			{wrStr(r, "subsubsidiarybasinname"), wrStr(r, "subsubsidiarybasinrivercode")},
			{wrStr(r, "subsubsubsidiarybasinname"), wrStr(r, "subsubsubsidiarybasinrivercode")},
		}
		lv := 0
		for i := 1; i < 4; i++ {
			if pairs[i][0] != "" && pairs[i][1] != "" {
				lv = i
			}
		}
		name, code := pairs[lv][0], pairs[lv][1]
		if name == "" || code == "" {
			continue
		}
		parent := ""
		if lv > 0 {
			parent = pairs[lv-1][1]
		}
		basin := pairs[0][1]
		if _, err := db.Exec(`INSERT OR IGNORE INTO wr_watername(name,code,parent_code,basin_code,level,kind,source_date)
				VALUES(?,?,?,?,?,?,?)`, name, code, parent, basin, lv, "river", wrSourceDate); err != nil {
			return err
		}
	}

	var basins []map[string]any
	if err := json.Unmarshal(seedBasinBasic, &basins); err != nil {
		return err
	}
	for _, b := range basins {
		if _, err := db.Exec(`INSERT OR IGNORE INTO wr_basin(code,name,en_name,length,area_ha,origin,runoff,slope,source_date)
				VALUES(?,?,?,?,?,?,?,?,?)`, wrStr(b, "rivercode"), wrStr(b, "basinname"), wrStr(b, "englishbasinname"),
			wrNum(b, "basinlength"), wrNum(b, "drainageareaha"), wrStr(b, "descriptionoforigin"),
			wrNum(b, "annualrunoff"), wrNum(b, "riverbedslope"), wrSourceDate); err != nil {
			return err
		}
	}

	var drains []map[string]any
	if err := json.Unmarshal(seedDrainageBasic, &drains); err != nil {
		return err
	}
	for _, d := range drains {
		code := wrStr(d, "drainagecode")
		name := wrStr(d, "dainagename", "drainagename")
		if code == "" || name == "" {
			continue
		}
		sx, sy := wrFixXY(wrNum(d, "dainagestartx_3826", "drainagestartx_3826"), wrNum(d, "dainagestarty_3826", "drainagestarty_3826"))
		ex, ey := wrFixXY(wrNum(d, "dainageendx_3826", "drainageendx_3826"), wrNum(d, "dainageendy_3826", "drainageendy_3826"))
		if _, err := db.Exec(`INSERT OR IGNORE INTO wr_drainage(code,name,outlet,start_pt,end_pt,
				start_x,start_y,end_x,end_y,main_length,area,counties,authority,source_date) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			code, name, wrStr(d, "drainageoutlet"), wrStr(d, "dainagestart", "drainagestart"), wrStr(d, "dainageend", "drainageend"),
			sx, sy, ex, ey, wrNum(d, "ddrainageroadtotallengthofmainriver"), wrNum(d, "drainageroadwatershedarea"),
			wrStr(d, "passingcountyname"), wrStr(d, "responsibleauthority"), wrSourceDate); err != nil {
			return err
		}
		if _, err := db.Exec(`INSERT OR IGNORE INTO wr_watername(name,code,parent_code,basin_code,level,kind,source_date)
				VALUES(?,?,?,?,?,?,?)`, name, code, "", "", 0, "drainage", wrSourceDate); err != nil {
			return err
		}
	}

	return nil
}

// wrSuggest：GET /api/rivers?q=… 自動完成。name LIKE 前綴優先＋包含；回傳 code/階層/流域/權責。
// kind=river|drainage|all（預設 all）。limit 夾 1–20，預設 8。
func (h *handler) getRivers(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/rivers" {
		return false
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	// 空字串 LIKE '%%' 會回全表：直接回空（前端輸入兩個字以上才打 API）
	if q == "" {
		writeJSON(w, 200, map[string]any{"items": []any{}, "q": q})
		return true
	}
	kind := strings.TrimSpace(r.URL.Query().Get("kind"))
	limit := 8
	if s := r.URL.Query().Get("limit"); s != "" {
		if n, err := strconv.Atoi(s); err == nil && n >= 1 && n <= 20 {
			limit = n
		}
	}
	db := appDB
	like := "%" + likeEsc(q) + "%"
	pre := likeEsc(q) + "%"
	// 佔位符順序：LIKE ?／LIKE ?／(kind ?)／前綴排序 LIKE ?／LIMIT ?，參數必須同序。
	qargs := []any{like, pre}
	if kind == "river" || kind == "drainage" {
		qargs = append(qargs, kind)
	} else {
		kind = ""
	}
	where := ""
	if kind != "" {
		where = " AND n.kind=?"
	}
	rows, err := db.Query(`SELECT n.name,n.code,n.parent_code,n.basin_code,n.level,n.kind,
		b.name AS basin_name, v.name AS parent_name,
		COALESCE(rv.authority, pr.authority, bv.authority) AS authority,
		rv.main_length AS main_length, rv.estuary AS estuary
		FROM wr_watername n
		LEFT JOIN wr_basin b ON b.code=n.basin_code
		LEFT JOIN wr_watername v ON v.code=n.parent_code
		LEFT JOIN wr_river rv ON rv.code=n.code
		LEFT JOIN wr_river pr ON pr.code=n.parent_code
		LEFT JOIN wr_river bv ON bv.code=n.basin_code
		WHERE (n.name LIKE ? ESCAPE '\' OR n.name LIKE ? ESCAPE '\')`+where+`
		ORDER BY CASE WHEN n.name LIKE ? ESCAPE '\' THEN 0 ELSE 1 END, n.level, n.name LIMIT ?`,
		append(qargs, pre, limit)...,
	)

	if err != nil {
		writeErr(w, 500, "DB 錯誤", nil)
		return true
	}
	defer rows.Close()
	// 手動掃（rowsToMaps 會把 []byte 轉 string，這裡要保留數字型別）
	type sug struct {
		Name    string  `json:"name"`
		Code    string  `json:"code"`
		Parent  string  `json:"parent_code"`
		Basin   string  `json:"basin_code"`
		Level   int     `json:"level"`
		Kind    string  `json:"kind"`
		BasinN  string  `json:"basin_name"`
		ParentN string  `json:"parent_name"`
		Auth    string  `json:"authority"`
		MainLen float64 `json:"main_length"`
		Estuary string  `json:"estuary"`
		Src     string  `json:"source"`
		SrcDate string  `json:"source_date"`
	}
	var out []sug
	for rows.Next() {
		var s sug
		var basinN, parentN, auth, estuary sql.NullString
		var mainLen sql.NullFloat64
		if err := rows.Scan(&s.Name, &s.Code, &s.Parent, &s.Basin, &s.Level, &s.Kind,
			&basinN, &parentN, &auth, &mainLen, &estuary); err != nil {
			continue
		}
		s.BasinN, s.ParentN, s.Auth, s.Estuary = basinN.String, parentN.String, auth.String, estuary.String
		s.MainLen = mainLen.Float64
		s.Src, s.SrcDate = "WRA", wrSourceDate
		out = append(out, s)
	}
	if out == nil {
		out = []sug{}
	}
	writeJSON(w, 200, map[string]any{"items": out, "q": q})
	return true
}

var (
	coordTokenRe = regexp.MustCompile(`(?i)twd\s*97|wgs\s*84|tm2|epsg:?\s*\d+`)
	coordNumRe   = regexp.MustCompile(`[-+]?\d+(?:\.\d+)?`)
	coordSepRe   = regexp.MustCompile(`[\s,，;；/、()（）]+`)
	coordDMSRe   = regexp.MustCompile(`([NSEWnsew]|北緯|南緯|東經|西經)?\s*(\d+(?:\.\d+)?)\s*[°度]\s*(?:(\d+(?:\.\d+)?)\s*['′’分]\s*)?(?:(\d+(?:\.\d+)?)\s*(?:''|["″”秒])\s*)?([NSEWnsew]|北|南|東|西)?`)
)

// parseCoord：座標字串 → 經緯度。認十進位（緯度在前；經度在前也認）、度分秒（含 N／E、北緯／東經）
// 與 TWD97（x y，公尺）。twd 表示輸入是 TWD97。
func parseCoord(s string) (lat, lon float64, twd, ok bool) {
	if m := coordDMSRe.FindAllStringSubmatch(s, -1); len(m) == 2 {
		var v [2]float64
		latAt := -1
		for i, g := range m {
			deg, _ := strconv.ParseFloat(g[2], 64)
			min, _ := strconv.ParseFloat(g[3], 64)
			sec, _ := strconv.ParseFloat(g[4], 64)
			v[i] = deg + min/60 + sec/3600
			hemi := strings.ToUpper(g[1] + g[5])
			if strings.ContainsAny(hemi, "SW南西") {
				v[i] = -v[i]
			}
			if strings.ContainsAny(hemi, "NS北南") {
				latAt = i
			} else if strings.ContainsAny(hemi, "EW東西") && latAt < 0 {
				latAt = 1 - i
			}
		}
		if latAt < 0 {
			latAt = 0
		}
		lat, lon = v[latAt], v[1-latAt]
		ok = lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180 && (lat != 0 || lon != 0)
		return
	}
	t := coordTokenRe.ReplaceAllString(s, " ")
	nums := coordNumRe.FindAllString(t, -1)
	if len(nums) != 2 || coordSepRe.ReplaceAllString(coordNumRe.ReplaceAllString(t, ""), "") != "" {
		return
	}
	a, _ := strconv.ParseFloat(nums[0], 64)
	b, _ := strconv.ParseFloat(nums[1], 64)
	inX := func(v float64) bool { return v >= 100000 && v <= 400000 }
	inY := func(v float64) bool { return v >= 2400000 && v <= 2850000 }
	switch {
	case inX(a) && inY(b):
		lat, lon = gisTo4326(a, b)
		twd = true
	case inX(b) && inY(a):
		lat, lon = gisTo4326(b, a)
		twd = true
	case math.Abs(a) > 90 && math.Abs(b) <= 90:
		lat, lon = b, a
	default:
		lat, lon = a, b
	}
	ok = lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180 && (lat != 0 || lon != 0)
	return
}

// getFind：GET /api/find?q= 地圖的本站搜尋。座標就只回座標；否則回河川（可定位的河川線分組）、水位站、
// 河川監視影像各至多五筆，完全相同的名字優先、再來是開頭相同、較長的河優先。
func (h *handler) getFind(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/find" {
		return false
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	items := []map[string]any{}
	if n := utf8.RuneCountInString(q); n == 0 || n > 80 {
		writeJSON(w, 200, map[string]any{"items": items})
		return true
	}
	if lat, lon, twd, ok := parseCoord(q); ok {
		x, y := gisTo3826(lat, lon)
		sub := fmt.Sprintf("TWD97 %.0f, %.0f", x, y)
		if twd {
			sub = "TWD97 → WGS84"
		}
		items = append(items, map[string]any{"kind": "coord", "main": fmt.Sprintf("%.6f, %.6f", lat, lon), "sub": sub,
			"lat": math.Round(lat*1e6) / 1e6, "lon": math.Round(lon*1e6) / 1e6})
		writeJSON(w, 200, map[string]any{"items": items})
		return true
	}
	groups := riverGroupsLoad()
	type hit struct {
		g    *riverGroup
		rank int
		size float64
	}
	var hits []hit
	for i := range groups {
		g := &groups[i]
		if !strings.Contains(g.name, q) {
			continue
		}
		rank := 2
		if g.name == q {
			rank = 0
		} else if strings.HasPrefix(g.name, q) {
			rank = 1
		}
		hits = append(hits, hit{g, rank, (g.maxx - g.minx) + (g.maxy - g.miny)})
	}
	sort.Slice(hits, func(i, j int) bool {
		if hits[i].rank != hits[j].rank {
			return hits[i].rank < hits[j].rank
		}
		return hits[i].size > hits[j].size
	})
	for i, x := range hits {
		if i == 5 {
			break
		}
		box := x.g.box()
		items = append(items, map[string]any{"kind": "river", "main": x.g.name, "sub": x.g.basin, "name": x.g.name, "basin": x.g.basin,
			"box": box, "lat": round5((box[0] + box[2]) / 2), "lon": round5((box[1] + box[3]) / 2)})
	}
	like, pre := "%"+likeEsc(q)+"%", likeEsc(q)+"%"
	db := appDB
	if rows, err := db.Query(`SELECT sid,name,river,st_x,st_y FROM wr_station WHERE stype='wl' AND name LIKE ? ESCAPE '\'
		ORDER BY CASE WHEN name LIKE ? ESCAPE '\' THEN 0 ELSE 1 END, name LIMIT 5`, like, pre); err == nil {
		for rows.Next() {
			var sid, name, river string
			var x, y float64
			if rows.Scan(&sid, &name, &river, &x, &y) != nil || x == 0 || y == 0 {
				continue
			}
			lat, lon := gisTo4326(x, y)
			items = append(items, map[string]any{"kind": "station", "id": sid, "main": name, "sub": river, "lat": round5(lat), "lon": round5(lon)})
		}
		rows.Close()
	}
	// 監視影像與水庫來自 gov.go（監視影像已合併水利署河川監視影像）；物聯網影像還沒載入時先只找內嵌的河川監視影像
	cams, res := govSearch(q, 5)
	if cams == nil {
		if rows, err := db.Query(`SELECT cid,name,river,lat,lon FROM wr_camera WHERE name LIKE ? ESCAPE '\'
			ORDER BY CASE WHEN name LIKE ? ESCAPE '\' THEN 0 ELSE 1 END, name LIMIT 5`, like, pre); err == nil {
			for rows.Next() {
				var cid, name, river string
				var lat, lon float64
				if rows.Scan(&cid, &name, &river, &lat, &lon) != nil || !inTaiwan(lat, lon) {
					continue
				}
				items = append(items, map[string]any{"kind": "camera", "id": "w:" + cid, "main": name, "sub": river, "lat": round5(lat), "lon": round5(lon)})
			}
			rows.Close()
		}
	}
	for _, c := range cams {
		items = append(items, map[string]any{"kind": "camera", "id": c[0], "main": c[1], "sub": c[6], "lat": c[2], "lon": c[3]})
	}
	for _, r := range res {
		items = append(items, map[string]any{"kind": "reservoir", "id": r[0], "main": r[1], "sub": r[11], "lat": r[2], "lon": r[3]})
	}
	writeJSON(w, 200, map[string]any{"items": items})
	return true
}
