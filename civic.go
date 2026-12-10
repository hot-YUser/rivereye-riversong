package main

// civic.go：民間與公民科學資料（命題子題二「整合民間觀測點位」）。
//   GET /api/gov/iriver            台灣河溪守護網的環境紀錄與進階紀錄（台灣河溪網協會；CC BY-NC 4.0，標示作者與來源）
//   GET /api/gov/ebird             河邊的 eBird 賞鳥熱點（金鑰 EBIRD_KEY）
//   GET /api/civic/birds?lat=&lon= 三公里內近 30 天的鳥況（eBird）
//   GET /api/civic/hotspot?id=     某個賞鳥熱點近 30 天的鳥種（eBird）
//   GET /api/civic/sounds?lat=&lon= 附近的自然聲音：iNaturalist 有錄音的觀察（三公里內）＋xeno-canto 錄音（十公里內，金鑰 XC_KEY）
//   GET /api/civic/osm?bbox=       河邊的親水設施（開放街圖：廁所、飲水、休憩亭、自行車租借、觀景點、野餐區、下水坡道）
// iNaturalist 的觀察與物種、維基百科與維基共享資源由瀏覽器直連（開放跨來源、免金鑰），不經本站。
// 各來源的授權不同：只播放、只顯示 CC 授權的錄音與相片，其餘只給連結；卡片標示作者與來源。

import (
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

// ---- 台灣河溪守護網（iriver.tw，Drupal JSON:API）----
// rows：[代碼, 標題, 緯度, 經度, 類別, 拍攝日期, 作者, 相片, 原頁, 流域, 說明, [[項目, 內容]…]]
// 只用 fields 指定的欄位：上傳者的電話與 email 不在其中，根本不會抓下來。

const iriverSite = "https://iriver.tw"

type jaRes struct {
	ID            string                     `json:"id"`
	Attributes    map[string]any             `json:"attributes"`
	Relationships map[string]json.RawMessage `json:"relationships"`
}

type jaDoc struct {
	Data     []jaRes `json:"data"`
	Included []jaRes `json:"included"`
	Links    struct {
		Next struct {
			Href string `json:"href"`
		} `json:"next"`
	} `json:"links"`
}

// jaRel：關聯到的 id（單筆或多筆）。
func jaRel(raw json.RawMessage) []string {
	var r struct {
		Data json.RawMessage `json:"data"`
	}
	if json.Unmarshal(raw, &r) != nil {
		return nil
	}
	var one struct {
		ID string `json:"id"`
	}
	if json.Unmarshal(r.Data, &one) == nil && one.ID != "" {
		return []string{one.ID}
	}
	var many []struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(r.Data, &many)
	ids := make([]string, 0, len(many))
	for _, m := range many {
		ids = append(ids, m.ID)
	}
	return ids
}

// iriverAll：分頁讀完一種內容（每頁 50 筆，最多 40 頁）。
func iriverAll(kind string, fields []string, include []string, terms []string) ([]jaRes, map[string]jaRes, error) {
	q := url.Values{"page[limit]": {"50"}, "sort": {"-created"}, "include": {strings.Join(include, ",")}}
	q.Set("fields[node--"+kind+"]", strings.Join(fields, ","))
	q.Set("fields[file--file]", "uri")
	for _, t := range terms {
		q.Set("fields[taxonomy_term--"+t+"]", "name")
	}
	next := iriverSite + "/jsonapi/node/" + kind + "?" + q.Encode()
	var all []jaRes
	inc := map[string]jaRes{}
	for page := 0; next != "" && page < 40; page++ {
		var d jaDoc
		if err := govJSON(next, 8<<20, &d); err != nil {
			return nil, nil, err
		}
		all = append(all, d.Data...)
		for _, x := range d.Included {
			inc[x.ID] = x
		}
		next = d.Links.Next.Href
		if next != "" && !strings.HasPrefix(next, iriverSite+"/") {
			next = iriverSite + strings.TrimPrefix(strings.TrimPrefix(next, "http://iriver.tw"), "https://iriver.tw")
		}
	}
	return all, inc, nil
}

// sitePath：站內路徑轉成網址（中文路徑逐段編碼，已編碼的不重複編碼）。
func sitePath(p string) string {
	if u, err := url.PathUnescape(p); err == nil {
		p = u
	}
	return iriverSite + (&url.URL{Path: p}).EscapedPath()
}

func termNames(inc map[string]jaRes, raw json.RawMessage) []string {
	var names []string
	for _, id := range jaRel(raw) {
		if n := str(inc[id].Attributes["name"]); n != "" {
			names = append(names, n)
		}
	}
	return names
}

// iriverImage：第一張相片的 large 樣式（原圖動輒數 MB，large 約 100 KB）。
func iriverImage(inc map[string]jaRes, raw json.RawMessage) string {
	for _, id := range jaRel(raw) {
		uri, _ := inc[id].Attributes["uri"].(map[string]any)
		p := str(uri["url"])
		if rest, ok := strings.CutPrefix(p, "/sites/default/files/"); ok {
			return sitePath("/sites/default/files/styles/large/public/" + rest)
		}
	}
	return ""
}

var tagRe = regexp.MustCompile(`<[^>]*>`)

func plainText(s string, n int) string {
	s = strings.Join(strings.Fields(html.UnescapeString(tagRe.ReplaceAllString(s, " "))), " ")
	if utf8.RuneCountInString(s) > n {
		s = string([]rune(s)[:n]) + "…"
	}
	return s
}

var iriverBase = []string{"drupal_internal__nid", "title", "created", "field_listing_take_photo_date", "field_listing_map", "body", "field_listing_author", "path",
	"field_listing_image", "field_basin_name"}

// 進階紀錄（河川構造物與水質的結構化調查）：類別代碼、文字備註、是否、數值與分類詞的中文。
var (
	advCategory = map[string]string{"river_style": "河溪樣貌", "river_structure": "河川構造物", "river_structure_left_side": "河川構造物（左岸）",
		"river_structure_right_side": "河川構造物（右岸）", "river_structure_vertical_side": "河川構造物（縱向）", "water_quality_conditions": "水質狀況"}
	advNotes = [][2]string{{"field_river_notes", "河溪"}, {"field_lateral_structures_notes", "橫向構造物"}, {"field_left_longitudinal_notes", "左岸"},
		{"field_right_longitudinal_notes", "右岸"}, {"field_vertical_structures_notes", "縱向構造物"}, {"field_left_slope", "左岸坡度"},
		{"field_right_slope", "右岸坡度"}, {"field_left_highest_drop", "左岸落差"}, {"field_right_highest_drop", "右岸落差"}}
	advFlags = [][2]string{{"field_man_made_structures", "有人工構造物"}, {"field_damages_transverse_structu", "橫向構造物損壞"},
		{"field_left_longitudinal_damages", "左岸構造物損壞"}, {"field_right_longitudinal_damages", "右岸構造物損壞"},
		{"field_surface_water_interruption", "表面水流中斷"}, {"field_sealing_bottom_cement", "河床水泥封底"},
		{"field_riverbed_covers_culverts", "河道加蓋或箱涵"}, {"field_residual_puddle", "殘留水窪"}, {"field_green_cover_plants", "有植生覆蓋"}}
	advValues = [][3]string{{"field_do_value", "溶氧", "mg/L"}, {"field_bod_value", "生化需氧量", "mg/L"}, {"field_cod_value", "化學需氧量", "mg/L"},
		{"field_ec_value", "導電度", "μS/cm"}, {"field_ammonia_nitrogen_value", "氨氮", "mg/L"}, {"field_jtu", "濁度", "JTU"}, {"field_cfu_value", "大腸桿菌群", "CFU/100mL"}}
	advTerms = [][2]string{{"field_major_streambed_substrate", "主要底質"}, {"field_secondary_streambed", "次要底質"},
		{"field_riverside_vegetation_left", "左岸植被"}, {"field_riverside_vegetation_right", "右岸植被"},
		{"field_main_land_cover_left", "左岸土地利用"}, {"field_main_land_cover_right", "右岸土地利用"}}
)

func iriverRow(n jaRes, inc map[string]jaRes, category string, items [][2]string) []any {
	a := n.Attributes
	m, _ := a["field_listing_map"].(map[string]any)
	lat, ok1 := num(m["lat"])
	lon, ok2 := num(m["lon"])
	if !ok1 || !ok2 || !inTaiwan(lat, lon) {
		return nil
	}
	date := str(a["field_listing_take_photo_date"])
	if date == "" && len(str(a["created"])) >= 10 {
		date = str(a["created"])[:10]
	}
	page := "" // 有別名用別名（中文路徑），沒有就用節點編號
	if p, _ := a["path"].(map[string]any); str(p["alias"]) != "" {
		page = sitePath(str(p["alias"]))
	} else if nid, ok := num(a["drupal_internal__nid"]); ok {
		page = iriverSite + "/node/" + strconv.Itoa(int(nid))
	}
	body, _ := a["body"].(map[string]any)
	if items == nil {
		items = [][2]string{}
	}
	return []any{"ir:" + n.ID, str(a["title"]), round5(lat), round5(lon), category, date, str(a["field_listing_author"]),
		iriverImage(inc, n.Relationships["field_listing_image"]), page, strings.Join(termNames(inc, n.Relationships["field_basin_name"]), "、"),
		plainText(str(body["processed"]), 200), items}
}

var feedIRiver = &feed{name: "IRiver", ttl: 6 * time.Hour, retry: 30 * time.Minute, load: func() (any, error) {
	rows := [][]any{}
	list, inc, err := iriverAll("listing", append(append([]string{}, iriverBase...), "field_listing_category"),
		[]string{"field_listing_category", "field_listing_image", "field_basin_name"}, []string{"listing_category", "basin_name"})
	if err != nil {
		return nil, err
	}
	for _, n := range list {
		if r := iriverRow(n, inc, strings.Join(termNames(inc, n.Relationships["field_listing_category"]), "、"), nil); r != nil {
			rows = append(rows, r)
		}
	}
	fields := append(append([]string{}, iriverBase...), "field_advance_listing_category")
	for _, x := range advNotes {
		fields = append(fields, x[0])
	}
	for _, x := range advFlags {
		fields = append(fields, x[0])
	}
	for _, x := range advValues {
		fields = append(fields, x[0])
	}
	include := []string{"field_listing_image", "field_basin_name"}
	for _, x := range advTerms {
		fields = append(fields, x[0])
		include = append(include, x[0])
	}
	adv, ainc, err := iriverAll("advance_listing", fields, include, []string{"basin_name", "advance_streambed_substr", "vegetation_belt", "land_use_type"})
	if err != nil {
		return nil, err
	}
	for _, n := range adv {
		a := n.Attributes
		var items [][2]string
		for _, x := range advValues {
			if v, ok := num(a[x[0]]); ok {
				items = append(items, [2]string{x[1], strconv.FormatFloat(v, 'f', -1, 64) + " " + x[2]})
			}
		}
		for _, x := range advTerms {
			if names := termNames(ainc, n.Relationships[x[0]]); len(names) > 0 {
				items = append(items, [2]string{x[1], strings.Join(names, "、")})
			}
		}
		var flags []string
		for _, x := range advFlags {
			if str(a[x[0]]) == "true" {
				flags = append(flags, x[1])
			}
		}
		if len(flags) > 0 {
			items = append(items, [2]string{"現況", strings.Join(flags, "、")})
		}
		for _, x := range advNotes {
			if v := plainText(str(a[x[0]]), 80); v != "" {
				items = append(items, [2]string{x[1], v})
			}
		}
		cat := advCategory[str(a["field_advance_listing_category"])]
		if cat == "" {
			cat = "進階紀錄"
		}
		if r := iriverRow(n, ainc, cat, items); r != nil {
			rows = append(rows, r)
		}
	}
	if len(rows) == 0 {
		return nil, errors.New("台灣河溪守護網沒有資料")
	}
	return rows, nil
}}

// ---- eBird（康乃爾大學鳥類學研究室；金鑰放在標頭）----

func ebirdKey() string { return strings.TrimSpace(os.Getenv("EBIRD_KEY")) }

func ebirdJSON(path string, limit int64, v any) error {
	k := ebirdKey()
	if k == "" {
		return errNoKey
	}
	b, err := govGetH("https://api.ebird.org/v2/"+path, map[string]string{"X-eBirdApiToken": k}, limit)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, v)
}

// 河邊的賞鳥熱點：[地點代碼, 名稱, 緯度, 經度, 累計物種, 最近紀錄, 河川]（全臺約六千處，只留離河川 500 公尺內的）
var feedEbirdSpots = &feed{name: "EbirdHotspots", ttl: 24 * time.Hour, retry: 30 * time.Minute, load: func() (any, error) {
	var list []struct {
		LocID   string  `json:"locId"`
		Name    string  `json:"locName"`
		Lat     float64 `json:"lat"`
		Lng     float64 `json:"lng"`
		Latest  string  `json:"latestObsDt"`
		Species int     `json:"numSpeciesAllTime"`
	}
	if err := ebirdJSON("ref/hotspot/TW?fmt=json", 16<<20, &list); err != nil {
		return nil, err
	}
	gisLoad()
	rows := [][]any{}
	for _, h := range list {
		if !inTaiwan(h.Lat, h.Lng) || h.LocID == "" {
			continue
		}
		x, y := gisTo3826(h.Lat, h.Lng)
		river, dist := nearestRiver(x, y)
		if river == "" || dist < 0 || dist > 500 {
			continue
		}
		rows = append(rows, []any{h.LocID, h.Name, round5(h.Lat), round5(h.Lng), h.Species, h.Latest, river})
	}
	if len(rows) == 0 {
		return nil, errors.New("沒有賞鳥熱點")
	}
	return rows, nil
}}

// 鳥種的中文名（eBird 分類表，臺灣慣用名）：學名 → 中文。xeno-canto 只有學名與英文名，靠它翻。
var feedEbirdTaxa = &feed{name: "EbirdTaxa", ttl: 30 * 24 * time.Hour, retry: time.Hour, load: func() (any, error) {
	var list []struct {
		Sci  string `json:"sciName"`
		Com  string `json:"comName"`
		Code string `json:"speciesCode"`
	}
	if err := ebirdJSON("ref/taxonomy/ebird?fmt=json&locale=zh&cat=species", 16<<20, &list); err != nil {
		return nil, err
	}
	m := make(map[string]string, len(list))
	codes := make(map[string]string, len(list))
	for _, t := range list {
		m[t.Sci] = t.Com
		codes[t.Sci] = t.Code
	}
	ebirdCodes.Store(&codes)
	return m, nil
}}

// ebirdCodes：學名 → eBird 物種代碼（問問河查某種鳥最近在哪裡出現用；與 feedEbirdTaxa 同一次載入）。
var ebirdCodes atomic.Pointer[map[string]string]

type birdSeen struct {
	Name string `json:"name"`
	Sci  string `json:"sci"`
	When string `json:"when"`
	N    any    `json:"n,omitempty"`
}

type birdsNear struct {
	Species int        `json:"species"`
	Items   []birdSeen `json:"items"`
	at      time.Time
}

// civicCache：以字串為鍵的短期快取（格子、熱點），上限五千筆，滿了就清空。
type civicCache struct {
	mu  sync.Mutex
	ttl time.Duration
	m   map[string]civicEntry
}

type civicEntry struct {
	v  any
	at time.Time
}

func (c *civicCache) get(key string) (any, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.m[key]
	return e.v, ok && time.Since(e.at) < c.ttl
}

func (c *civicCache) drop(key string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.m, key)
}

func (c *civicCache) put(key string, v any) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.m == nil || len(c.m) > 5000 {
		c.m = map[string]civicEntry{}
	}
	c.m[key] = civicEntry{v, time.Now()}
}

var birdCache = &civicCache{ttl: time.Hour}

// ebirdRecent：eBird 近期紀錄（每種一筆、最新的）整理成鳥種清單，新的在前。
func ebirdRecent(path string) (*birdsNear, error) {
	var list []struct {
		Com  string `json:"comName"`
		Sci  string `json:"sciName"`
		When string `json:"obsDt"`
		N    any    `json:"howMany"`
	}
	if err := ebirdJSON(path, 4<<20, &list); err != nil {
		return nil, err
	}
	sort.SliceStable(list, func(i, j int) bool { return list[i].When > list[j].When })
	out := &birdsNear{Species: len(list), Items: []birdSeen{}}
	for i, b := range list {
		if i == 30 {
			break
		}
		out.Items = append(out.Items, birdSeen{b.Com, b.Sci, b.When, b.N})
	}
	return out, nil
}

// ---- 自然聲音：iNaturalist 有錄音的觀察＋xeno-canto 錄音 ----

type natSound struct {
	Src   string  `json:"src"` // inat｜xc
	Name  string  `json:"name"`
	Sci   string  `json:"sci"`
	By    string  `json:"by"`
	Lic   string  `json:"lic"` // 空＝保留所有權利：不給音檔，只給頁面
	Page  string  `json:"page"`
	Audio string  `json:"audio,omitempty"`
	Sono  string  `json:"sono,omitempty"` // 聲譜圖（xeno-canto）
	Type  string  `json:"type,omitempty"`
	Date  string  `json:"date"`
	Dist  float64 `json:"dist"`
	lat   float64
	lon   float64
	q     string // xeno-canto 的錄音品質 A–E
	river string // 一公里內最近的河（xeno-canto 載入時算好，河川名片用）
}

func xcKey() string { return strings.TrimSpace(os.Getenv("XC_KEY")) }

// ccName：CC 授權網址或代碼轉成簡稱（cc-by-nc → CC BY-NC；//creativecommons.org/licenses/by-nc-sa/4.0/ → CC BY-NC-SA 4.0）。
func ccName(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	if s == "" {
		return ""
	}
	if i := strings.Index(s, "/licenses/"); i >= 0 {
		parts := strings.Split(strings.Trim(s[i+len("/licenses/"):], "/"), "/")
		name := "CC " + strings.ToUpper(parts[0])
		if len(parts) > 1 {
			name += " " + parts[1]
		}
		return name
	}
	if strings.Contains(s, "publicdomain") || s == "cc0" {
		return "CC0"
	}
	return "CC " + strings.ToUpper(strings.TrimPrefix(s, "cc-"))
}

// xeno-canto：每週抓一次臺灣全部錄音（約 4,500 筆，每頁 500），依距離就地篩選，不必每次查詢都打它。
var feedXC = &feed{name: "XenoCanto", ttl: 7 * 24 * time.Hour, retry: time.Hour, load: func() (any, error) {
	k := xcKey()
	if k == "" {
		return nil, errNoKey
	}
	var out []natSound
	for page, pages := 1, 1; page <= pages && page <= 30; page++ {
		var d struct {
			NumPages any `json:"numPages"`
			Recs     []struct {
				Gen, Sp, En, Rec, Lat, Lon, Type, File, Lic, Q, Date, URL string
				Sono                                                      struct {
					Small string `json:"small"`
				} `json:"sono"`
			} `json:"recordings"`
		}
		q := url.Values{"query": {"cnt:taiwan"}, "per_page": {"500"}, "page": {strconv.Itoa(page)}, "key": {k}}
		if err := govJSON("https://xeno-canto.org/api/3/recordings?"+q.Encode(), 16<<20, &d); err != nil {
			return nil, err
		}
		if n, ok := num(d.NumPages); ok {
			pages = int(n)
		}
		for _, r := range d.Recs {
			lat, ok1 := num(r.Lat)
			lon, ok2 := num(r.Lon)
			if !ok1 || !ok2 || !inTaiwan(lat, lon) || !strings.HasPrefix(r.File, "https://") || r.Gen == "Mystery" {
				continue // 未鑑定的（Identity unknown）不列
			}
			out = append(out, natSound{Src: "xc", Name: r.En, Sci: strings.TrimSpace(r.Gen + " " + r.Sp), By: r.Rec, Lic: ccName(r.Lic),
				Page: r.URL, Audio: r.File, Sono: r.Sono.Small, Type: r.Type, Date: r.Date, lat: lat, lon: lon, q: r.Q})
		}
	}
	if len(out) == 0 {
		return nil, errors.New("xeno-canto 沒有臺灣的錄音")
	}
	gisLoad()
	for i := range out {
		x, y := gisTo3826(out[i].lat, out[i].lon)
		if n, d := nearestRiver(x, y); n != "" && d >= 0 && d <= 1000 {
			out[i].river = n
		}
	}
	return out, nil
}}

var soundCache = &civicCache{ttl: 24 * time.Hour}

// inatSounds：三公里內有錄音的 iNaturalist 觀察（最新二十筆）。
func inatSounds(lat, lon float64) ([]natSound, error) {
	q := url.Values{"lat": {fmt.Sprintf("%.4f", lat)}, "lng": {fmt.Sprintf("%.4f", lon)}, "radius": {"3"}, "sounds": {"true"}, "per_page": {"20"},
		"locale": {"zh-TW"}, "order_by": {"observed_on"},
		"fields": {"(id:!t,uri:!t,observed_on:!t,location:!t,user:(login:!t,name:!t),taxon:(name:!t,preferred_common_name:!t),sounds:(file_url:!t,license_code:!t))"}}
	var d struct {
		Results []struct {
			URI      string `json:"uri"`
			Observed string `json:"observed_on"`
			Location string `json:"location"`
			User     struct{ Login, Name string }
			Taxon    struct {
				Name   string `json:"name"`
				Common string `json:"preferred_common_name"`
			} `json:"taxon"`
			Sounds []struct {
				File string `json:"file_url"`
				Lic  string `json:"license_code"`
			} `json:"sounds"`
		} `json:"results"`
	}
	if err := govJSON("https://api.inaturalist.org/v2/observations?"+q.Encode(), 4<<20, &d); err != nil {
		return nil, err
	}
	var out []natSound
	for _, o := range d.Results {
		ll := strings.Split(o.Location, ",")
		if len(ll) != 2 || len(o.Sounds) == 0 {
			continue
		}
		la, ok1 := num(ll[0])
		lo, ok2 := num(ll[1])
		if !ok1 || !ok2 {
			continue
		}
		s := natSound{Src: "inat", Name: o.Taxon.Common, Sci: o.Taxon.Name, By: o.User.Name, Lic: ccName(o.Sounds[0].Lic), Page: o.URI, Date: o.Observed, lat: la, lon: lo}
		if s.By == "" {
			s.By = o.User.Login
		}
		if s.Name == "" {
			s.Name = s.Sci
		}
		if s.Lic != "" { // 保留所有權利的錄音不轉播，只給頁面
			s.Audio = o.Sounds[0].File
		}
		out = append(out, s)
	}
	return out, nil
}

// nearSounds：iNaturalist 三公里內（近的、新的在前）最多四筆，xeno-canto 十公里內（品質好、近的在前）補到六筆。
func nearSounds(lat, lon float64) ([]natSound, error) {
	key := fmt.Sprintf("%.2f,%.2f", lat, lon)
	var inat []natSound
	if v, ok := soundCache.get(key); ok {
		inat, _ = v.([]natSound)
	} else {
		var err error
		if inat, err = inatSounds(math.Round(lat*100)/100, math.Round(lon*100)/100); err != nil {
			return nil, err
		}
		soundCache.put(key, inat)
	}
	out := []natSound{}
	for _, s := range inat {
		s.Dist = math.Round(haversineM(lat, lon, s.lat, s.lon))
		if s.Dist <= 3000 && len(out) < 4 {
			out = append(out, s)
		}
	}
	var near []natSound
	if v, _ := feedXC.peek(); v != nil {
		taxa, _ := feedEbirdTaxa.value().(map[string]string)
		for _, s := range v.([]natSound) {
			s.Dist = math.Round(haversineM(lat, lon, s.lat, s.lon))
			if s.Dist > 10000 {
				continue
			}
			if zh := taxa[s.Sci]; zh != "" {
				s.Name = zh
			}
			near = append(near, s)
		}
	}
	sort.SliceStable(near, func(i, j int) bool {
		if ai, aj := near[i].q == "A", near[j].q == "A"; ai != aj {
			return ai
		}
		return near[i].Dist < near[j].Dist
	})
	for _, s := range near {
		if len(out) >= 6 {
			break
		}
		out = append(out, s)
	}
	return out, nil
}

// ---- 開放街圖：河邊的親水設施（Overpass，0.05° 格子快取七天，只留離河川 300 公尺內的）----
// rows：[代碼, 名稱, 緯度, 經度, 種類]

var osmCache = &civicCache{ttl: 7 * 24 * time.Hour}

// Overpass 公用伺服器忙時一次查詢要十幾秒：另用較長的逾時。
var overpassHTTP = &http.Client{Timeout: 60 * time.Second}

func overpassGet(u string) ([]byte, error) {
	req, err := http.NewRequest(http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", siteUserAgent())
	resp, err := overpassHTTP.Do(req)
	if err != nil {
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err
		}
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, 8<<20))
}

var osmMu sync.Mutex // Overpass 公用伺服器每個來源同時只給兩個名額：一次只送一個

const osmStep = 0.05 // 格子邊長（度，約 5 公里）

func osmCell(s, w float64) ([][]any, error) {
	key := fmt.Sprintf("%.2f,%.2f", s, w)
	if v, ok := osmCache.get(key); ok {
		return v.([][]any), nil
	}
	osmMu.Lock()
	defer osmMu.Unlock()
	if v, ok := osmCache.get(key); ok {
		return v.([][]any), nil
	}
	box := fmt.Sprintf("%.2f,%.2f,%.2f,%.2f", s, w, s+osmStep, w+osmStep)
	query := `[out:json][timeout:50];(node["amenity"~"^(toilets|drinking_water|shelter|bicycle_rental)$"](` + box + `);` +
		`node["tourism"~"^(viewpoint|picnic_site)$"](` + box + `);node["leisure"="slipway"](` + box + `););out 400;`
	var d struct {
		Elements []struct {
			ID   int64             `json:"id"`
			Lat  float64           `json:"lat"`
			Lon  float64           `json:"lon"`
			Tags map[string]string `json:"tags"`
		} `json:"elements"`
	}
	b, err := overpassGet("https://overpass-api.de/api/interpreter?data=" + url.QueryEscape(query))
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(b, &d); err != nil {
		return nil, err
	}
	gisLoad()
	rows := [][]any{}
	for _, e := range d.Elements {
		kind := e.Tags["amenity"]
		if kind == "" {
			kind = e.Tags["tourism"]
		}
		if kind == "" {
			kind = e.Tags["leisure"]
		}
		x, y := gisTo3826(e.Lat, e.Lon)
		if _, dist := nearestRiver(x, y); dist < 0 || dist > 300 {
			continue
		}
		name := e.Tags["name:zh"]
		if name == "" {
			name = e.Tags["name"]
		}
		rows = append(rows, []any{"osm:" + strconv.FormatInt(e.ID, 10), name, round5(e.Lat), round5(e.Lon), kind})
	}
	osmCache.put(key, rows)
	return rows, nil
}

// ---- 路由 ----

func latLon(r *http.Request) (float64, float64, bool) {
	lat, err1 := strconv.ParseFloat(r.URL.Query().Get("lat"), 64)
	lon, err2 := strconv.ParseFloat(r.URL.Query().Get("lon"), 64)
	return lat, lon, err1 == nil && err2 == nil && inTaiwan(lat, lon)
}

var locIDRe = regexp.MustCompile(`^L\d{1,12}$`)

func (h *handler) getCivic(w http.ResponseWriter, r *http.Request, p string) bool {
	rest, ok := strings.CutPrefix(p, "/api/civic/")
	if !ok {
		return false
	}
	w.Header().Set("Cache-Control", "no-cache")
	switch rest {
	case "birds":
		lat, lon, ok := latLon(r)
		if !ok {
			writeErr(w, http.StatusBadRequest, "經緯度不合法", nil)
			return true
		}
		if ebirdKey() == "" {
			writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "鳥類資料未啟用", "off": true})
			return true
		}
		key := fmt.Sprintf("%.2f,%.2f", lat, lon)
		v, hit := birdCache.get(key)
		if !hit {
			b, err := ebirdRecent(fmt.Sprintf("data/obs/geo/recent?lat=%.2f&lng=%.2f&dist=3&back=30&sppLocale=zh", lat, lon))
			if err != nil {
				log.Printf("eBird 鳥況：%v", err)
				writeErr(w, http.StatusBadGateway, "鳥況暫時無法取得", nil)
				return true
			}
			birdCache.put(key, b)
			v = b
		}
		writeJSON(w, http.StatusOK, v)
	case "hotspot":
		id := r.URL.Query().Get("id")
		if !locIDRe.MatchString(id) {
			writeErr(w, http.StatusBadRequest, "熱點代碼不合法", nil)
			return true
		}
		if ebirdKey() == "" {
			writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "鳥類資料未啟用", "off": true})
			return true
		}
		v, hit := birdCache.get(id)
		if !hit {
			b, err := ebirdRecent("data/obs/" + id + "/recent?back=30&sppLocale=zh")
			if err != nil {
				log.Printf("eBird 熱點：%v", err)
				writeErr(w, http.StatusBadGateway, "鳥況暫時無法取得", nil)
				return true
			}
			birdCache.put(id, b)
			v = b
		}
		writeJSON(w, http.StatusOK, v)
	case "sounds":
		lat, lon, ok := latLon(r)
		if !ok {
			writeErr(w, http.StatusBadRequest, "經緯度不合法", nil)
			return true
		}
		items, err := nearSounds(lat, lon)
		if err != nil {
			log.Printf("自然聲音：%v", err)
			writeErr(w, http.StatusBadGateway, "聲音暫時無法取得", nil)
			return true
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": items})
	case "osm":
		b := strings.Split(r.URL.Query().Get("bbox"), ",")
		var v [4]float64
		valid := len(b) == 4
		for i := 0; valid && i < 4; i++ {
			f, err := strconv.ParseFloat(b[i], 64)
			valid = err == nil
			v[i] = f
		}
		if !valid || !inTaiwan(v[0], v[1]) || v[2]-v[0] > 0.15 || v[3]-v[1] > 0.15 || v[2] < v[0] || v[3] < v[1] {
			writeErr(w, http.StatusBadRequest, "範圍不合法（最大 0.15 度）", nil)
			return true
		}
		rows, missing := [][]any{}, false
		for s := math.Floor(v[0]/osmStep) * osmStep; s < v[2]; s += osmStep {
			for wl := math.Floor(v[1]/osmStep) * osmStep; wl < v[3]; wl += osmStep {
				cell, err := osmCell(math.Round(s*100)/100, math.Round(wl*100)/100)
				if err != nil {
					log.Printf("開放街圖：%v", err)
					missing = true // 這一格這次拿不到：回 loading，前端稍後再要
					continue
				}
				rows = append(rows, cell...)
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"rows": rows, "loading": missing})
	default:
		writeErr(w, http.StatusNotFound, "沒有這項資料", nil)
	}
	return true
}
