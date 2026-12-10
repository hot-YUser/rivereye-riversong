package main

// gis.go：精簡 GIS 讀取＋空間查詢（零第三方依賴，手寫）。
// 資料：gis/river.gis（build-time 由 GIC SHP 經 DP 50m 精簡，TWD97 座標，單位公尺）。
//   RVG2：names[]＋3 層（1=河川線 riverlin／2=河道面 riverpoly／3=流域面 basin）。
// 查詢：bbox 粗排＋精確幾何（點到線段距離／ray casting 含點）。啟動載入一次，常駐記憶體。
// TWD97↔WGS84：GRS80 TM2 zone121 手寫正反算（roundtrip 誤差 ~0m）。

import (
	"database/sql"
	_ "embed"
	"encoding/binary"
	"errors"
	"math"
	"net/http"
	"strconv"
	"sync"
)

// gisSourceDate：內嵌圖資的來源版本（水利署 GIS 2022-11-28 版，建置時精簡）。
const gisSourceDate = "2022-11-28"

//go:embed gis/river.gis
var gisBlob []byte

//go:embed gis/riverx.gis
var gisBlobX []byte

type gisPt struct{ x, y float64 }

type gisFeat struct {
	name  string
	code  string // riverpoly 的 RIVER_CODE／斷面的 RV_NO／堤防 Side／界點 RIVER
	from  string // riverpoly 的 RIVER_FROM／堤防 Type
	extra string // 堤防 River（第三 extra）
	pts   []gisPt
	minx  float64
	miny  float64
	maxx  float64
	maxy  float64
}

type gisLayer struct {
	kind  int // 1=線 2=河道面 3=流域面 4=斷面線 5=堤防 6=界點
	feats []gisFeat
}

var gisOnce sync.Once
var gisLayers []gisLayer
var gisErr string

func gisLoad() {
	gisOnce.Do(func() {
		gisLayers = append(gisLayers, gisParse(gisBlob, false)...)
		gisLayers = append(gisLayers, gisParse(gisBlobX, true)...)
		if len(gisLayers) < 3 {
			gisErr = "gis blob 損毀"
		}
	})
}

// gisParse 解析 RVG2（river.gis）／RVG3（riverx.gis）。
func gisParse(b []byte, isX bool) []gisLayer {
	var layers []gisLayer
	if len(b) < 8 {
		return layers
	}
	off := 4
	rd := func(n int) []byte {
		if off+n > len(b) {
			return nil
		}
		s := b[off : off+n]
		off += n
		return s
	}
	u32 := func() uint32 { v := binary.LittleEndian.Uint32(rd(4)); return v }
	u16 := func() uint16 { v := binary.LittleEndian.Uint16(rd(2)); return v }
	f32 := func() float64 { v := binary.LittleEndian.Uint32(rd(4)); return float64(math.Float32frombits(v)) }
	nn := int(u32())
	names := make([]string, nn)
	for i := range names {
		names[i] = string(rd(int(u16())))
	}
	nl := int(u32())
	for li := 0; li < nl; li++ {
		kind := int(b[off])
		off++
		nf := int(u32())
		ly := gisLayer{kind: kind}
		for fi := 0; fi < nf; fi++ {
			var f gisFeat
			f.name = names[int(u16())]
			if !isX && kind == 2 && len(layers) == 1 { // riverpoly 層帶 code/from
				f.code = string(rd(int(u16())))
				f.from = string(rd(int(u16())))
			}
			// RVG3 extra 數按層不同：L4 斷面 1 個（RV_NO→code）、L5 堤防 3 個（Side→code/Type→from/River→extra）、L6 界點 1 個（RIVER→code）
			if isX && (kind == 4 || kind == 5 || kind == 6) {
				f.code = string(rd(int(u16())))
				if kind == 5 {
					f.from = string(rd(int(u16())))
					f.extra = string(rd(int(u16())))
				}
			}
			np := int(u32())
			f.pts = make([]gisPt, np)
			for i := range f.pts {
				x, y := f32(), f32()
				f.pts[i] = gisPt{x, y}
			}
			// bbox（檔內預算，載入直接讀）
			f.minx = f32()
			f.miny = f32()
			f.maxx = f32()
			f.maxy = f32()
			ly.feats = append(ly.feats, f)
		}
		layers = append(layers, ly)
	}
	return layers
}

// twd97→wgs84（GRS80，中央經線 121，k0=0.9999，E0=250000）。與 ETL 同公式，roundtrip ~0m。
func gisTo4326(x, y float64) (lat, lon float64) {
	const a = 6378137.0
	const rf = 298.257222101
	f := 1 / rf
	e2 := 2*f - f*f
	ep2 := e2 / (1 - e2)
	const k0 = 0.9999
	const lon0 = 121 * math.Pi / 180
	const fe = 250000.0
	m := y / k0
	mu := m / (a * (1 - e2/4 - 3*e2*e2/64 - 5*e2*e2*e2/256))
	e1 := (1 - math.Sqrt(1-e2)) / (1 + math.Sqrt(1-e2))
	j1 := 3*e1/2 - 27*e1*e1*e1/32
	j2 := 21*e1*e1/16 - 55*e1*e1*e1*e1/32
	j3 := 151 * e1 * e1 * e1 / 96
	j4 := 1097 * e1 * e1 * e1 * e1 / 512
	fp := mu + j1*math.Sin(2*mu) + j2*math.Sin(4*mu) + j3*math.Sin(6*mu) + j4*math.Sin(8*mu)
	c1 := ep2 * math.Cos(fp) * math.Cos(fp)
	t1 := math.Tan(fp) * math.Tan(fp)
	n1 := a / math.Sqrt(1-e2*math.Sin(fp)*math.Sin(fp))
	r1 := a * (1 - e2) / math.Pow(1-e2*math.Sin(fp)*math.Sin(fp), 1.5)
	d := (x - fe) / (n1 * k0)
	lat = fp - (n1*math.Tan(fp)/r1)*(d*d/2-(5+3*t1+10*c1-4*c1*c1-9*ep2)*d*d*d*d/24+
		(61+90*t1+298*c1+45*t1*t1-252*ep2-3*c1*c1)*d*d*d*d*d*d/720)
	lon = lon0 + (d-(1+2*t1+c1)*d*d*d/6+(5-2*c1+28*t1-3*c1*c1+8*ep2+24*t1*t1)*d*d*d*d*d/120)/
		math.Cos(fp)
	return lat * 180 / math.Pi, lon * 180 / math.Pi
}

// wgs84→twd97（查詢入口轉換用）。
func gisTo3826(lat, lon float64) (x, y float64) {
	const a = 6378137.0
	const rf = 298.257222101
	f := 1 / rf
	e2 := 2*f - f*f
	ep2 := e2 / (1 - e2)
	const k0 = 0.9999
	const lon0 = 121 * math.Pi / 180
	const fe = 250000.0
	la, lo := lat*math.Pi/180, lon*math.Pi/180
	n := a / math.Sqrt(1-e2*math.Sin(la)*math.Sin(la))
	t := math.Tan(la) * math.Tan(la)
	c := ep2 * math.Cos(la) * math.Cos(la)
	A := (lo - lon0) * math.Cos(la)
	M := a * ((1-e2/4-3*e2*e2/64-5*e2*e2*e2/256)*la -
		(3*e2/8+3*e2*e2/32+45*e2*e2*e2/1024)*math.Sin(2*la) +
		(15*e2*e2/256+45*e2*e2*e2/1024)*math.Sin(4*la) -
		35*e2*e2*e2/3072*math.Sin(6*la))
	x = k0*n*(A+(1-t+c)*A*A*A/6+(5-18*t+t*t+72*c-58*ep2)*A*A*A*A*A/120) + fe
	y = k0 * (M + n*math.Tan(la)*(A*A/2+(5-t+9*c+4*c*c)*A*A*A*A/24+
		(61-58*t+t*t+600*c-330*ep2)*A*A*A*A*A*A/720))
	return x, y
}

func ptSegDist(px, py, ax, ay, bx, by float64) float64 {
	dx, dy := bx-ax, by-ay
	l2 := dx*dx + dy*dy
	if l2 == 0 {
		return math.Hypot(px-ax, py-ay)
	}
	t := ((px-ax)*dx + (py-ay)*dy) / l2
	if t < 0 {
		t = 0
	} else if t > 1 {
		t = 1
	}
	return math.Hypot(px-(ax+t*dx), py-(ay+t*dy))
}

// inPoly：ray casting（邊界算內，專題定位夠用；法定判定一律再確認）。
func inPoly(pts []gisPt, x, y float64) bool {
	inside := false
	j := len(pts) - 1
	for i := 0; i < len(pts); i++ {
		xi, yi := pts[i].x, pts[i].y
		xj, yj := pts[j].x, pts[j].y
		if (yi > y) != (yj > y) && x < (xj-xi)*(y-yi)/(yj-yi)+xi {
			inside = !inside
		}
		j = i
	}
	return inside
}

// nearestLine：bbox 擴張粗排（初版全掃；75k feats 精簡點少，單次查詢 ms 級）。
// 回傳（名，距離 m，投影點 TWD97）。
func nearestLine(x, y float64) (string, float64, float64, float64) {
	best, bestD := "", 1e18
	var bx, by float64
	if len(gisLayers) < 1 {
		return "", -1, 0, 0
	}
	for _, f := range gisLayers[0].feats {
		// bbox 粗排：框外距離已超最佳直接跳
		dx := 0.0
		if x < f.minx {
			dx = f.minx - x
		} else if x > f.maxx {
			dx = x - f.maxx
		}
		dy := 0.0
		if y < f.miny {
			dy = f.miny - y
		} else if y > f.maxy {
			dy = y - f.maxy
		}
		if dx*dx+dy*dy >= bestD*bestD {
			continue
		}
		for i := 0; i+1 < len(f.pts); i++ {
			d := ptSegDist(x, y, f.pts[i].x, f.pts[i].y, f.pts[i+1].x, f.pts[i+1].y)
			if d < bestD {
				bestD = d
				best = f.name
				bx, by = (f.pts[i].x+f.pts[i+1].x)/2, (f.pts[i].y+f.pts[i+1].y)/2
			}
		}
	}
	if best == "" {
		return "", -1, 0, 0
	}
	return best, bestD, bx, by
}

// layerByKind：按 kind 取層（gisLayers 順序是載入序，riverx 層在後）。
func layerByKind(kind int) *gisLayer {
	for i := range gisLayers {
		if gisLayers[i].kind == kind {
			return &gisLayers[i]
		}
	}
	return nil
}

// containingKind：第 kind 層含點的所有 names（去重保序；按 kind 查，不依賴載入序）。
func containingKind(kind int, x, y float64) []string {
	var out []string
	seen := map[string]bool{}
	ly := layerByKind(kind)
	if ly == nil {
		return out
	}
	for _, f := range ly.feats {
		if x < f.minx || x > f.maxx || y < f.miny || y > f.maxy {
			continue
		}
		if inPoly(f.pts, x, y) && !seen[f.name] {
			seen[f.name] = true
			out = append(out, f.name)
		}
	}
	return out
}

// nearestFeat：任意線層最近筆（斷面／堤防共用）。回傳（feat 指標，距離 m）。
func nearestFeat(ly *gisLayer, x, y float64) (*gisFeat, float64) {
	if ly == nil {
		return nil, -1
	}
	var best *gisFeat
	bestD := 1e18
	for i := range ly.feats {
		f := &ly.feats[i]
		dx := 0.0
		if x < f.minx {
			dx = f.minx - x
		} else if x > f.maxx {
			dx = x - f.maxx
		}
		dy := 0.0
		if y < f.miny {
			dy = f.miny - y
		} else if y > f.maxy {
			dy = y - f.maxy
		}
		if dx*dx+dy*dy >= bestD*bestD {
			continue
		}
		if len(f.pts) == 1 {
			if d := math.Hypot(x-f.pts[0].x, y-f.pts[0].y); d < bestD {
				bestD = d
				best = f
			}
			continue
		}
		for j := 0; j+1 < len(f.pts); j++ {
			if d := ptSegDist(x, y, f.pts[j].x, f.pts[j].y, f.pts[j+1].x, f.pts[j+1].y); d < bestD {
				bestD = d
				best = f
			}
		}
	}
	if best == nil {
		return nil, -1
	}
	return best, bestD
}

// nearestRiver：最近的河川（名，距離 m）。河川線層是支流與部分河段的中心線，淡水河（河口以外）、高屏溪這類主流
// 多半只有河道面；只看線會把主流旁的點判成幾公里外的支流。在河道面內＝距離 0（同時在幾個河道面內時，
// 優先與最近線同名的）；否則取線與河道面邊界較近的。
func nearestRiver(x, y float64) (string, float64) {
	line, lineD, _, _ := nearestLine(x, y)
	if in := containingKind(2, x, y); len(in) > 0 {
		for _, n := range in {
			if n == line {
				return n, 0
			}
		}
		return in[0], 0
	}
	if pf, pd := nearestFeat(layerByKind(2), x, y); pf != nil && pf.name != "" && (line == "" || pd < lineD) {
		return pf.name, pd
	}
	return line, lineD
}

type queryRower interface {
	QueryRow(string, ...any) *sql.Row
}

// waterCode：名稱在現行河川代碼表（wr_watername）的筆數；唯一時給代碼、類別與流域代碼。
// 同名多碼不自動綁定，由使用者從提示清單確認。
func waterCode(q queryRower, name string) (code, kind, basinCode string, matches int, err error) {
	if err = q.QueryRow("SELECT COUNT(*) FROM wr_watername WHERE name=?", name).Scan(&matches); err != nil || matches != 1 {
		return
	}
	err = q.QueryRow("SELECT code,kind,basin_code FROM wr_watername WHERE name=?", name).Scan(&code, &kind, &basinCode)
	return
}

// riverAt：座標一公里內最近的河川（與 river-suggest.js 自動帶入同一規則，再遠就不猜）。
// 新件沒填河川時由此推導，離線送出、沒等到提示的回報也有河川。
func riverAt(q queryRower, lat, lon float64) (name, code string, err error) {
	gisLoad()
	if gisErr != "" {
		return "", "", errors.New(gisErr)
	}
	x, y := gisTo3826(lat, lon)
	name, dist := nearestRiver(x, y)
	if name == "" || dist < 0 || dist > 1000 {
		return "", "", nil
	}
	code, _, _, _, err = waterCode(q, name)
	return name, code, err
}

// getRiverInfo：GET /api/river-info?lat=&lon= 最近河川＋距離／所屬流域／是否在河道。
func (h *handler) getRiverInfo(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/river-info" {
		return false
	}
	lat, err1 := strconv.ParseFloat(r.URL.Query().Get("lat"), 64)
	lon, err2 := strconv.ParseFloat(r.URL.Query().Get("lon"), 64)
	// NaN 比較永遠 false，必須顯式擋，否則 gisTo3826 產 NaN 污染 JSON（encode error 500）
	if err1 != nil || err2 != nil || math.IsNaN(lat) || math.IsNaN(lon) ||
		math.IsInf(lat, 0) || math.IsInf(lon, 0) || lat < -90 || lat > 90 || lon < -180 || lon > 180 {
		writeErr(w, 400, "經緯度不合法", nil)
		return true
	}
	gisLoad()
	if gisErr != "" {
		writeErr(w, 500, "圖資載入失敗", nil)
		return true
	}
	x, y := gisTo3826(lat, lon)
	name, dist := nearestRiver(x, y)
	// 流域面 kind=3、河道面 kind=2：按 kind 取層（gisLayers 載入序不保證索引）
	basins := containingKind(3, x, y)
	chans := containingKind(2, x, y)
	// 名字→code：wr_watername 倒排（同名多碼取 level 最小＝主流優先）
	db := appDB
	var auth, warning string
	code, kind, basinCode, matches, err := waterCode(db, name)
	if err != nil {
		writeErr(w, 500, "河川參照資料無法讀取", nil)
		return true
	}
	if matches > 1 {
		warning = "此名稱有多筆河川代碼，請從提示清單確認所屬流域；空間結果未自動綁定代碼。"
	} else if matches == 1 {
		if err := db.QueryRow(`SELECT COALESCE((SELECT authority FROM wr_river WHERE code=?),(SELECT authority FROM wr_river WHERE code=(SELECT parent_code FROM wr_watername WHERE code=?)),(SELECT authority FROM wr_river WHERE code=?),'')`, code, code, basinCode).Scan(&auth); err != nil && !errors.Is(err, sql.ErrNoRows) {
			writeErr(w, 500, "河川權責資料無法讀取", nil)
			return true
		}
	} else if name != "" {
		warning = "空間推導名稱未在現行河川代碼表找到，請確認位置及河川名稱。"
	}
	conf := 0.0
	switch {
	case dist < 0:
		conf = 0
	case dist <= 50:
		conf = 0.95
	case dist <= 300:
		conf = 0.8
	case dist <= 1000:
		conf = 0.6
	default:
		conf = 0.4
	}
	// Phase 3：最近斷面／堤防／界點＋治理區間（DIST 全空，不做里程；segment 誠實標 heuristic）
	sec, secD := nearestFeat(layerByKind(4), x, y)
	dike, dikeD := nearestFeat(layerByKind(5), x, y)
	bp, bpD := nearestFeat(layerByKind(6), x, y)
	section := map[string]any{"name": "", "distance_m": -1}
	if sec != nil {
		section = map[string]any{"name": sec.name, "river_no": sec.code,
			"distance_m": math.Round(secD*10) / 10, "source_dataset": "河川斷面線 rcrossec"}
	}
	dikeM := map[string]any{"name": "", "distance_m": -1}
	if dike != nil {
		dikeM = map[string]any{"name": dike.name, "side": dike.code, "type": dike.from, "river": dike.extra,
			"distance_m": math.Round(dikeD*10) / 10, "source_dataset": "中央管河川河堤 rivdike"}
	}
	bpM := map[string]any{"name": "", "distance_m": -1}
	if bp != nil {
		bpM = map[string]any{"name": bp.name, "river": bp.code,
			"distance_m": math.Round(bpD*10) / 10, "source_dataset": "中央管河川界點 boundarypoint"}
	}
	var mgmt map[string]any
	if code != "" && db != nil {
		var ms, me string
		var ml float64
		_ = db.QueryRow("SELECT managestart,manageend,manage_length FROM wr_river WHERE code=?", code).Scan(&ms, &me, &ml)
		if ms == "" {
			_ = db.QueryRow(`SELECT managestart,manageend,manage_length FROM wr_river WHERE code=
				(SELECT parent_code FROM wr_watername WHERE code=? LIMIT 1)`, code).Scan(&ms, &me, &ml)
		}
		mgmt = map[string]any{"managestart": ms, "manageend": me, "manage_length_km": ml,
			"segment": "", "segment_method": "heuristic",
			"note": "斷面無里程欄（DIST 全空），不估距河口；以治理區間＋最近斷面/界點定位"}
	}
	// dist 理論上不該是 NaN/-1 以外；NaN 會污染 JSON（encode error），守成 -1
	distR := -1.0
	if !math.IsNaN(dist) && !math.IsInf(dist, 0) && dist >= 0 {
		distR = math.Round(dist*10) / 10
	}
	writeJSON(w, 200, map[string]any{
		"warning": warning,
		"query":   map[string]any{"lat": lat, "lon": lon, "crs": "EPSG:4326"},
		"river": map[string]any{"name": name, "code": code, "kind": kind, "authority": auth,
			"source": "WRA", "source_dataset": "河川(支流) RIVERLIN＋河道面 riverpoly", "source_date": gisSourceDate, "value_type": "derived"},
		"spatial": map[string]any{"distance_to_river_m": distR, "confidence": conf,
			"inside_channel": len(chans) > 0, "channel_names": chans},
		"basin":         map[string]any{"names": basins, "source_dataset": "河川流域範圍圖 BASIN", "value_type": "derived"},
		"cross_section": section, "dike": dikeM, "boundary_point": bpM, "management": mgmt,
		"twd97":      []float64{math.Round(x), math.Round(y)},
		"provenance": "河川名為空間推導（所在河道面，否則最近的河川線或河道面），非官方直接值；geometry 建置 2022，僅供參考",
	})
	return true
}

// riverGroup：河川線與河道面依「名稱＋所在流域」分組。不同流域的同名溪（例如各地的清水溪）是不同條河，
// 搜尋定位與整條河高亮都以組為單位。流域取要素中點所在的流域面；不在任何流域面內的歸成空流域。
// 主流多半只有河道面（見 nearestRiver），所以兩層都收，整條河才完整。
type riverGroup struct {
	name, basin            string
	feats                  []int // 河川線層的要素索引
	polys                  []int // 河道面層的要素索引
	minx, miny, maxx, maxy float64
}

var riverGroupsOnce sync.Once
var riverGroups []riverGroup

func riverGroupsLoad() []riverGroup {
	riverGroupsOnce.Do(func() {
		gisLoad()
		if gisErr != "" {
			return
		}
		index := map[string]int{}
		for _, kind := range []int{1, 2} {
			ly := layerByKind(kind)
			if ly == nil {
				continue
			}
			for i, f := range ly.feats {
				if f.name == "" || len(f.pts) == 0 {
					continue
				}
				mid := f.pts[len(f.pts)/2]
				if kind == 2 { // 面取框心（外框上的點可能落在流域界外）
					mid = gisPt{(f.minx + f.maxx) / 2, (f.miny + f.maxy) / 2}
				}
				basin := ""
				if b := containingKind(3, mid.x, mid.y); len(b) > 0 {
					basin = b[0]
				}
				key := f.name + "\x00" + basin
				g, ok := index[key]
				if !ok {
					g = len(riverGroups)
					index[key] = g
					riverGroups = append(riverGroups, riverGroup{name: f.name, basin: basin, minx: f.minx, miny: f.miny, maxx: f.maxx, maxy: f.maxy})
				}
				rg := &riverGroups[g]
				if kind == 1 {
					rg.feats = append(rg.feats, i)
				} else {
					rg.polys = append(rg.polys, i)
				}
				rg.minx, rg.miny = math.Min(rg.minx, f.minx), math.Min(rg.miny, f.miny)
				rg.maxx, rg.maxy = math.Max(rg.maxx, f.maxx), math.Max(rg.maxy, f.maxy)
			}
		}
	})
	return riverGroups
}

// box：組範圍換成經緯度 [南, 西, 北, 東]（TM2 方格與經緯線不平行，取四角的極值）。
func (g *riverGroup) box() []float64 {
	s, w, n, e := 90.0, 180.0, -90.0, -180.0
	for _, c := range [][2]float64{{g.minx, g.miny}, {g.minx, g.maxy}, {g.maxx, g.miny}, {g.maxx, g.maxy}} {
		lat, lon := gisTo4326(c[0], c[1])
		s, w, n, e = math.Min(s, lat), math.Min(w, lon), math.Max(n, lat), math.Max(e, lon)
	}
	return []float64{round5(s), round5(w), round5(n), round5(e)}
}

func round5(v float64) float64 { return math.Round(v*1e5) / 1e5 }

// getRiverShape：GET /api/rivers/shape?name=&basin= 整條河（同名同流域）的河道線與河道面外框（封閉線），經緯度。
// 圖資在建置時已以 DP 50 m 精簡，直接全給。
func (h *handler) getRiverShape(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/rivers/shape" {
		return false
	}
	name, basin := r.URL.Query().Get("name"), r.URL.Query().Get("basin")
	groups := riverGroupsLoad()
	if gisErr != "" {
		writeErr(w, 500, "圖資載入失敗", nil)
		return true
	}
	lineLy, polyLy := layerByKind(1), layerByKind(2)
	for i := range groups {
		g := &groups[i]
		if g.name != name || g.basin != basin {
			continue
		}
		lines := make([][][2]float64, 0, len(g.feats)+len(g.polys))
		add := func(pts []gisPt) {
			line := make([][2]float64, len(pts))
			for j, pt := range pts {
				lat, lon := gisTo4326(pt.x, pt.y)
				line[j] = [2]float64{round5(lat), round5(lon)}
			}
			lines = append(lines, line)
		}
		for _, fi := range g.feats {
			add(lineLy.feats[fi].pts)
		}
		for _, fi := range g.polys {
			add(polyLy.feats[fi].pts)
		}
		w.Header().Set("Cache-Control", "public, max-age=86400")
		writeJSON(w, 200, map[string]any{"name": g.name, "basin": g.basin, "box": g.box(), "lines": lines})
		return true
	}
	writeErr(w, 404, "找不到這條河", nil)
	return true
}
