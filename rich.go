package main

// rich.go：河川故事與公告共用的文件格式。就是後台編輯器（ProseMirror）的 JSON：
// {type, attrs, content, marks, text}。伺服器不信任編輯器——存檔前一律走 richClean：
// 只收已知的節點、mark 與屬性（未知屬性丟掉、未知節點或 mark 拒絕），連結只收 https 或站內路徑，
// 相片只收本站 media，YouTube 只收影片代碼，顏色只收預設色票，座標、年份、長度都有上限。
// 前台的 rich.js 照同一份規格渲染，再跳脫一次。

import (
	"encoding/json"
	"math"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

type richNode struct {
	Type    string         `json:"type"`
	Attrs   map[string]any `json:"attrs,omitempty"`
	Content []*richNode    `json:"content,omitempty"`
	Marks   []*richMark    `json:"marks,omitempty"`
	Text    string         `json:"text,omitempty"`
}

type richMark struct {
	Type  string         `json:"type"`
	Attrs map[string]any `json:"attrs,omitempty"`
}

const (
	richMaxBytes = 2 << 20 // 一篇文件的 JSON 上限
	richMaxNodes = 20000
	richMaxDepth = 14
	richMaxText  = 20000 // 一個文字節點的字數上限
)

var (
	reMediaSrc  = regexp.MustCompile(`^/api/media/[0-9a-f]{64}$`)
	reYouTube   = regexp.MustCompile(`^[A-Za-z0-9_-]{11}$`)
	reChapterID = regexp.MustCompile(`^[a-z0-9-]{1,24}$`)
	reBaseID    = regexp.MustCompile(`^(y:[A-Za-z0-9_:.-]{1,60}|[a-z0-9_-]{0,32})$`) // 底圖代碼，或 y:時間圖層（map.js 的時光機）
)

// ---- 屬性 ----

type richErr struct{ msg string }

func (e *richErr) Error() string { return e.msg }
func richFail(msg string) error  { return &richErr{msg} }

type attrFn func(v any, has bool) (any, error)

func cleanStr(s string) string {
	return strings.Map(func(r rune) rune {
		if r < 0x20 && r != '\n' || r == 0x7f || r >= 0x202a && r <= 0x202e || r >= 0x2066 && r <= 0x2069 {
			return -1 // 控制字元與方向覆寫字元（能讓文字看起來跟實際不同）
		}
		return r
	}, s)
}

func aStr(max int) attrFn {
	return func(v any, has bool) (any, error) {
		if !has || v == nil {
			return "", nil
		}
		s, ok := v.(string)
		if !ok {
			return nil, richFail("文字屬性的型別不對")
		}
		s = strings.ReplaceAll(cleanStr(s), "\n", " ")
		if utf8.RuneCountInString(s) > max {
			return nil, richFail("文字太長（上限 " + strconv.Itoa(max) + " 字）：" + truncRunes(s, 20) + "…")
		}
		return s, nil
	}
}

func aEnum(vals ...string) attrFn {
	return func(v any, has bool) (any, error) {
		if !has || v == nil || v == "" {
			return vals[0], nil
		}
		if s, ok := v.(string); ok && inList(s, vals) {
			return s, nil
		}
		return nil, richFail("選項不在清單裡")
	}
}

func aBool(v any, has bool) (any, error) {
	if !has || v == nil {
		return false, nil
	}
	b, ok := v.(bool)
	if !ok {
		return nil, richFail("開關屬性的型別不對")
	}
	return b, nil
}

func richNum(v any) (float64, bool) {
	f, ok := v.(float64)
	return f, ok && !math.IsNaN(f) && !math.IsInf(f, 0)
}

func aInt(min, max, def int) attrFn {
	return func(v any, has bool) (any, error) {
		if !has || v == nil {
			return def, nil
		}
		f, ok := richNum(v)
		if !ok || f != math.Trunc(f) || f < float64(min) || f > float64(max) {
			return nil, richFail("數字超出範圍")
		}
		return int(f), nil
	}
}

// safeHref：連結只收 https 或站內路徑（「//」開頭是別的網站）。
func safeHref(s string) bool {
	if strings.HasPrefix(s, "/") {
		return localPath(s)
	}
	u, err := url.Parse(s)
	return err == nil && u.Scheme == "https" && u.Host != "" && u.User == nil && len(s) <= 2000 && !strings.ContainsAny(s, " \t\r\n\"'<>`")
}

func aHref(required bool) attrFn {
	return func(v any, has bool) (any, error) {
		s, _ := v.(string)
		s = strings.TrimSpace(s)
		if s == "" {
			if required {
				return nil, richFail("連結不能是空的")
			}
			return "", nil
		}
		if !safeHref(s) {
			return nil, richFail("連結只能是 https:// 開頭或本站路徑：" + truncRunes(s, 40))
		}
		return s, nil
	}
}

// aImg：一張相片＝{src, alt, cap, by, lic, link, fx, fy, w, h}。src 只收本站 media；fx、fy 是裁切焦點（0–1）；w、h 是原圖寬高。
func aImg(required bool) attrFn {
	return func(v any, has bool) (any, error) {
		if !has || v == nil {
			if required {
				return nil, richFail("缺少相片")
			}
			return nil, nil
		}
		m, ok := v.(map[string]any)
		if !ok {
			return nil, richFail("相片的格式不對")
		}
		src, _ := m["src"].(string)
		if !reMediaSrc.MatchString(src) {
			return nil, richFail("相片只能用本站上傳的")
		}
		out := map[string]any{"src": src}
		for k, max := range map[string]int{"alt": 300, "cap": 500, "by": 120, "lic": 80} {
			s, err := aStr(max)(m[k], true)
			if err != nil {
				return nil, err
			}
			out[k] = s
		}
		link, err := aHref(false)(m["link"], true)
		if err != nil {
			return nil, err
		}
		out["link"] = link
		for _, k := range []string{"w", "h"} { // 原圖寬高（排版預留比例，畫面不跳動）；0＝不知道
			v, err := aInt(0, 20000, 0)(m[k], true)
			if err != nil {
				return nil, err
			}
			out[k] = v
		}
		for _, k := range []string{"fx", "fy"} {
			f, ok := richNum(m[k])
			if !ok {
				f = .5
			}
			out[k] = math.Round(math.Min(1, math.Max(0, f))*1000) / 1000
		}
		return out, nil
	}
}

func aImgs(min, max int) attrFn {
	one := aImg(true)
	return func(v any, has bool) (any, error) {
		list, _ := v.([]any)
		if len(list) < min || len(list) > max {
			return nil, richFail("相片張數要在 " + strconv.Itoa(min) + "–" + strconv.Itoa(max) + " 張之間")
		}
		out := make([]any, 0, len(list))
		for _, item := range list {
			img, err := one(item, true)
			if err != nil {
				return nil, err
			}
			out = append(out, img)
		}
		return out, nil
	}
}

// aMap：地圖狀態 {at:[緯度,經度,層級], year, base, river, pins:[{at:[緯度,經度], t}]}；null＝沿用上一步。
func aMap(v any, has bool) (any, error) {
	if !has || v == nil {
		return nil, nil
	}
	m, ok := v.(map[string]any)
	if !ok {
		return nil, richFail("地圖設定的格式不對")
	}
	at, ok := richLatLon(m["at"], 3)
	if !ok || at[2] < 6 || at[2] > 19 {
		return nil, richFail("地圖的位置或層級超出範圍")
	}
	at[2] = math.Round(at[2]*10) / 10
	year, err := aInt(0, 2100, 0)(m["year"], true)
	if err != nil || year.(int) != 0 && year.(int) < 1600 {
		return nil, richFail("地圖年份超出範圍")
	}
	base, _ := m["base"].(string)
	if !reBaseID.MatchString(base) {
		return nil, richFail("底圖代碼不對")
	}
	river, _ := m["river"].(bool)
	pins := []any{}
	list, _ := m["pins"].([]any)
	if len(list) > 20 {
		return nil, richFail("標記點最多 20 個")
	}
	for _, item := range list {
		p, _ := item.(map[string]any)
		ll, ok := richLatLon(p["at"], 2)
		if !ok {
			return nil, richFail("標記點的位置超出範圍")
		}
		t, err := aStr(40)(p["t"], true)
		if err != nil {
			return nil, err
		}
		pins = append(pins, map[string]any{"at": ll, "t": t})
	}
	return map[string]any{"at": at, "year": year, "base": base, "river": river, "pins": pins}, nil
}

// latLon：[緯度, 經度(, 層級)]，限臺灣與周邊（含金門馬祖）。
func richLatLon(v any, n int) ([]float64, bool) {
	list, _ := v.([]any)
	if len(list) != n {
		return nil, false
	}
	out := make([]float64, n)
	for i, x := range list {
		f, ok := richNum(x)
		if !ok {
			return nil, false
		}
		out[i] = f
	}
	if out[0] < 20 || out[0] > 27 || out[1] < 116 || out[1] > 124 {
		return nil, false
	}
	out[0], out[1] = math.Round(out[0]*1e6)/1e6, math.Round(out[1]*1e6)/1e6
	return out, true
}

// aSrc：一條出處 {t, u}（數字重點、圖表用）；null＝沒有。
func aSrc(v any, has bool) (any, error) {
	if !has || v == nil {
		return nil, nil
	}
	m, ok := v.(map[string]any)
	if !ok {
		return nil, richFail("出處的格式不對")
	}
	t, err := aStr(200)(m["t"], true)
	if err != nil {
		return nil, err
	}
	u, err := aHref(false)(m["u"], true)
	if err != nil {
		return nil, err
	}
	if t == "" && u == "" {
		return nil, nil
	}
	return map[string]any{"t": t, "u": u}, nil
}

func aSound(v any, has bool) (any, error) {
	if !has || v == nil {
		return nil, nil
	}
	m, ok := v.(map[string]any)
	if !ok {
		return nil, richFail("錄音的格式不對")
	}
	out := map[string]any{}
	for _, k := range []string{"audio", "page"} {
		s, err := aHref(k == "audio")(m[k], true)
		if err != nil {
			return nil, err
		}
		if strings.HasPrefix(s.(string), "/") {
			return nil, richFail("錄音要用 https 網址")
		}
		out[k] = s
	}
	for k, max := range map[string]int{"name": 80, "by": 120, "lic": 80} {
		s, err := aStr(max)(m[k], true)
		if err != nil {
			return nil, err
		}
		out[k] = s
	}
	return out, nil
}

func aStats(v any, has bool) (any, error) {
	list, _ := v.([]any)
	if len(list) < 1 || len(list) > 4 {
		return nil, richFail("數字重點要有 1–4 個")
	}
	out := []any{}
	for _, item := range list {
		m, _ := item.(map[string]any)
		row := map[string]any{}
		for k, max := range map[string]int{"v": 16, "unit": 12, "label": 80} {
			s, err := aStr(max)(m[k], true)
			if err != nil {
				return nil, err
			}
			row[k] = s
		}
		out = append(out, row)
	}
	return out, nil
}

func aRows(v any, has bool) (any, error) {
	list, _ := v.([]any)
	if len(list) > 40 {
		return nil, richFail("圖表最多 40 列")
	}
	out := []any{}
	for _, item := range list {
		row, _ := item.([]any)
		if len(row) != 2 {
			return nil, richFail("圖表每一列是［名稱, 數字］")
		}
		label, err := aStr(40)(row[0], true)
		if err != nil {
			return nil, err
		}
		f, ok := richNum(row[1])
		if !ok {
			return nil, richFail("圖表的數值不對")
		}
		out = append(out, []any{label, f})
	}
	return out, nil
}

func aQuestions(v any, has bool) (any, error) {
	list, _ := v.([]any)
	if len(list) < 1 || len(list) > 4 {
		return nil, richFail("問問河的問題要有 1–4 個")
	}
	out := []any{}
	for _, item := range list {
		s, err := aStr(80)(item, true)
		if err != nil {
			return nil, err
		}
		if s != "" {
			out = append(out, s)
		}
	}
	return out, nil
}

func aLabels(v any, has bool) (any, error) {
	list, _ := v.([]any)
	out := []any{"", ""}
	for i := 0; i < 2 && i < len(list); i++ {
		s, err := aStr(20)(list[i], true)
		if err != nil {
			return nil, err
		}
		out[i] = s
	}
	return out, nil
}

// ---- 節點 ----

type nodeSpec struct {
	attrs  map[string]attrFn
	head   []string // 開頭固定的子節點（依序各一個）
	kids   []string // 其後可以重複出現的子節點
	min    int      // kids 至少幾個
	inline bool     // 內容是行內（文字、註腳、換行）
	plain  bool     // 行內但只收純文字（標題類）
}

var (
	hidden = map[string]attrFn{"hidden": aBool}
	blocks = []string{"paragraph", "heading", "bullet_list", "ordered_list", "quote", "photo", "gallery", "compare", "overlay", "side",
		"timeline", "stats", "divider", "video", "chart", "live", "ask", "act"}
	storyBlocks = append([]string{"chapter", "scrolly"}, blocks...)
	noteBlocks  = []string{"paragraph", "heading", "bullet_list", "ordered_list", "quote", "photo", "gallery", "divider", "video"}
	weekBlocks  = []string{"paragraph", "heading", "bullet_list", "ordered_list", "quote", "stats", "chart", "divider", "rphoto", "ask"}
	sizes       = []string{"column", "wide", "full"}
)

func withHidden(m map[string]attrFn) map[string]attrFn {
	m["hidden"] = aBool
	return m
}

var richNodes = map[string]nodeSpec{
	// 故事：封面＋自由排列的區塊（像 Word 的段落）。章名（chapter）只是一種段落樣式，地圖敘事（scrolly）是可插入的區塊——
	// 都是選用的，不寫也是一篇完整的文章；地圖敘事由步組成，每步有自己的地圖狀態。
	"story":    {attrs: map[string]attrFn{"river": aStr(40), "basin": aStr(40), "rivers": aRivers, "sound": aSound}, head: []string{"cover"}, kids: storyBlocks},
	"cover":    {attrs: map[string]attrFn{"img": aImg(false), "map": aMap}, head: []string{"title", "subtitle"}},
	"title":    {plain: true},
	"subtitle": {plain: true},
	"chapter":  {attrs: withHidden(map[string]attrFn{"id": aStr(24), "era": aStr(12), "img": aImg(false)}), plain: true},
	"scrolly":  {attrs: hidden, kids: []string{"step"}, min: 1},
	"step":     {attrs: withHidden(map[string]attrFn{"map": aMap}), kids: blocks, min: 1},
	// 公告：只有文字與相片
	"note": {kids: noteBlocks},
	// 每週河川（weekly.go 由 AI 的內容組成）：文字、數字重點、圖、公開回報的相片、問問河
	"week":   {kids: weekBlocks},
	"rphoto": {attrs: withHidden(map[string]attrFn{"items": aReportPhotos})},
	// 文字
	"paragraph":    {attrs: withHidden(map[string]attrFn{"align": aEnum("left", "center")}), inline: true},
	"heading":      {attrs: withHidden(map[string]attrFn{"level": aInt(2, 3, 2), "align": aEnum("left", "center")}), inline: true},
	"bullet_list":  {attrs: hidden, kids: []string{"list_item"}, min: 1},
	"ordered_list": {attrs: withHidden(map[string]attrFn{"order": aInt(1, 9999, 1)}), kids: []string{"list_item"}, min: 1},
	"list_item":    {head: []string{"paragraph"}, kids: []string{"paragraph", "bullet_list", "ordered_list"}},
	"quote":        {attrs: withHidden(map[string]attrFn{"who": aStr(120)}), kids: []string{"paragraph"}, min: 1},
	// 相片：單張（欄寬／加寬／滿版／靠左或靠右繞文）、多張（並排、三張、拼貼、滑動）、今昔對比、疊字、圖文並排
	"photo":   {attrs: withHidden(map[string]attrFn{"img": aImg(true), "size": aEnum("column", "wide", "full", "left", "right"), "wrap": aEnum("m", "s", "l")})},
	"gallery": {attrs: withHidden(map[string]attrFn{"kind": aEnum("pair", "trio", "mosaic", "slide"), "items": aImgs(2, 24), "cap": aStr(500), "size": aEnum(sizes...)})},
	"compare": {attrs: withHidden(map[string]attrFn{"a": aImg(true), "b": aImg(true), "labels": aLabels, "cap": aStr(500), "size": aEnum(sizes...)})},
	"overlay": {attrs: withHidden(map[string]attrFn{"img": aImg(true), "pos": aEnum("bottom", "middle", "top")}), kids: []string{"paragraph"}, min: 1},
	"side":    {attrs: withHidden(map[string]attrFn{"img": aImg(true), "side": aEnum("left", "right")}), kids: []string{"paragraph", "heading", "bullet_list", "ordered_list", "quote"}, min: 1},
	// 其他版型
	"timeline": {attrs: hidden, kids: []string{"moment"}, min: 1},
	"moment":   {attrs: map[string]attrFn{"when": aStr(20)}, kids: []string{"paragraph"}, min: 1},
	"stats":    {attrs: withHidden(map[string]attrFn{"items": aStats, "src": aSrc})},
	"divider":  {attrs: withHidden(map[string]attrFn{"kind": aEnum("line", "space", "dots")})},
	"video":    {attrs: withHidden(map[string]attrFn{"yt": aYouTube, "start": aInt(0, 86400, 0), "cap": aStr(300)})},
	"chart":    {attrs: withHidden(map[string]attrFn{"title": aStr(80), "unit": aStr(12), "kind": aEnum("bar", "line"), "rows": aRows, "src": aSrc})},
	// 沿用網站既有的元素：河川名片的即時資料、問問河的問題、行動按鈕
	"live": {attrs: withHidden(map[string]attrFn{"part": aEnum("now", "quality", "eco", "sound", "people")})},
	"ask":  {attrs: withHidden(map[string]attrFn{"q": aQuestions})},
	"act":  {attrs: hidden},
}

// aReportPhotos：公開回報的相片（1–6 則）：[{id, t}]，前台以 /api/reports/{id}/thumb 顯示、點了開那則回報。
func aReportPhotos(v any, has bool) (any, error) {
	list, _ := v.([]any)
	if len(list) < 1 || len(list) > 6 {
		return nil, richFail("紀錄的相片要有 1–6 則")
	}
	out := []any{}
	for _, item := range list {
		m, _ := item.(map[string]any)
		f, ok := richNum(m["id"])
		if !ok || f < 1 || f != math.Trunc(f) || f > 1e12 {
			return nil, richFail("紀錄編號不對")
		}
		t, err := aStr(60)(m["t"], true)
		if err != nil {
			return nil, err
		}
		out = append(out, map[string]any{"id": int64(f), "t": t})
	}
	return out, nil
}

// aRivers：多條河川標籤（最多 8 個，去重、去空白；每個最多 40 字）。
func aRivers(v any, has bool) (any, error) {
	if !has || v == nil {
		return []string{}, nil
	}
	list, _ := v.([]any)
	if len(list) > 8 {
		return nil, richFail("河川標籤最多 8 個")
	}
	seen := map[string]bool{}
	out := []string{}
	for _, item := range list {
		s, err := aStr(40)(item, true)
		if err != nil {
			return nil, err
		}
		name := s.(string)
		if name == "" || seen[name] {
			continue
		}
		seen[name] = true
		out = append(out, name)
	}
	return out, nil
}

func aYouTube(v any, has bool) (any, error) {
	s, _ := v.(string)
	if !reYouTube.MatchString(s) {
		return nil, richFail("YouTube 影片代碼不對")
	}
	return s, nil
}

var richMarks = map[string]map[string]attrFn{
	"strong":    nil,
	"em":        nil,
	"underline": nil,
	"strike":    nil,
	"link":      {"href": aHref(true)},
	"mark":      {"color": aEnum("yellow", "green", "blue", "pink")},
	"color":     {"color": aEnum("red", "orange", "green", "blue", "gray")},
}

// ---- 驗證 ----

type richCleaner struct {
	nodes    int
	chapters map[string]bool
}

// richClean：驗證並重建一份文件（只留已知的屬性，缺的補預設值）。root 是 "story"、"note" 或 "week"。
func richClean(raw []byte, root string) (*richNode, error) {
	if len(raw) > richMaxBytes {
		return nil, richFail("文件太大（上限 2 MB）")
	}
	var doc richNode
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, richFail("文件格式不對")
	}
	if doc.Type != root {
		return nil, richFail("文件類型不對")
	}
	if root == "story" && storyOld(&doc) {
		return nil, richFail("故事的格式已經更新，請重新整理頁面再編輯")
	}
	c := &richCleaner{chapters: map[string]bool{}}
	out, err := c.node(&doc, 0)
	if err != nil {
		return nil, err
	}
	return out, nil
}

func (c *richCleaner) node(n *richNode, depth int) (*richNode, error) {
	if n == nil {
		return nil, richFail("文件裡有空的節點")
	}
	c.nodes++
	if c.nodes > richMaxNodes || depth > richMaxDepth {
		return nil, richFail("文件太複雜")
	}
	spec, ok := richNodes[n.Type]
	if !ok {
		return nil, richFail("不認識的區塊：" + truncRunes(n.Type, 20))
	}
	out := &richNode{Type: n.Type}
	if len(spec.attrs) > 0 {
		out.Attrs = map[string]any{}
		for k, fn := range spec.attrs {
			v, has := n.Attrs[k]
			clean, err := fn(v, has)
			if err != nil {
				return nil, err
			}
			out.Attrs[k] = clean
		}
	}
	if n.Type == "chapter" {
		id, _ := out.Attrs["id"].(string)
		if !reChapterID.MatchString(id) || c.chapters[id] {
			return nil, richFail("章的代碼重複或格式不對：" + truncRunes(id, 24))
		}
		c.chapters[id] = true
	}
	if spec.inline || spec.plain {
		for _, child := range n.Content {
			inl, err := c.inline(child, spec.plain)
			if err != nil {
				return nil, err
			}
			out.Content = append(out.Content, inl)
		}
		return out, nil
	}
	kids := n.Content
	if len(kids) < len(spec.head) {
		return nil, richFail("「" + n.Type + "」缺少必要的內容")
	}
	for i, want := range spec.head {
		if kids[i] == nil || kids[i].Type != want {
			return nil, richFail("「" + n.Type + "」的結構不對")
		}
	}
	if len(kids)-len(spec.head) < spec.min {
		return nil, richFail("「" + n.Type + "」不能是空的")
	}
	for i, child := range kids {
		if i >= len(spec.head) && (child == nil || !inList(child.Type, spec.kids)) {
			name := "?"
			if child != nil {
				name = truncRunes(child.Type, 20)
			}
			return nil, richFail("「" + n.Type + "」裡不能放「" + name + "」")
		}
		clean, err := c.node(child, depth+1)
		if err != nil {
			return nil, err
		}
		out.Content = append(out.Content, clean)
	}
	return out, nil
}

func (c *richCleaner) inline(n *richNode, plain bool) (*richNode, error) {
	if n == nil {
		return nil, richFail("文件裡有空的節點")
	}
	c.nodes++
	if c.nodes > richMaxNodes {
		return nil, richFail("文件太複雜")
	}
	switch {
	case n.Type == "text":
		text := cleanStr(n.Text)
		if text == "" || utf8.RuneCountInString(text) > richMaxText {
			return nil, richFail("文字是空的或太長")
		}
		out := &richNode{Type: "text", Text: text}
		if len(n.Marks) > 0 && plain {
			return nil, richFail("標題不能加格式")
		}
		seen := map[string]bool{}
		for _, m := range n.Marks {
			if m == nil {
				return nil, richFail("文字格式不對")
			}
			spec, ok := richMarks[m.Type]
			if !ok || seen[m.Type] {
				return nil, richFail("不認識的文字格式：" + truncRunes(m.Type, 20))
			}
			seen[m.Type] = true
			mark := &richMark{Type: m.Type}
			if len(spec) > 0 {
				mark.Attrs = map[string]any{}
				for k, fn := range spec {
					v, has := m.Attrs[k]
					clean, err := fn(v, has)
					if err != nil {
						return nil, err
					}
					mark.Attrs[k] = clean
				}
			}
			out.Marks = append(out.Marks, mark)
		}
		return out, nil
	case n.Type == "hard_break" && !plain:
		return &richNode{Type: "hard_break"}, nil
	case n.Type == "footnote" && !plain:
		t, err := aStr(200)(n.Attrs["t"], true)
		if err != nil {
			return nil, err
		}
		if t == "" {
			return nil, richFail("註腳要寫出處名稱")
		}
		u, err := aHref(false)(n.Attrs["u"], true)
		if err != nil {
			return nil, err
		}
		return &richNode{Type: "footnote", Attrs: map[string]any{"t": t, "u": u}}, nil
	}
	return nil, richFail("不認識的行內元素：" + truncRunes(n.Type, 20))
}

// ---- 公開版本與文字 ----

// richPublic：拿掉「先不公開」的區塊；拿掉之後空掉的容器（步、段落、章）也一起拿掉。回傳新樹，原樹不動。
func richPublic(n *richNode) *richNode {
	if n == nil {
		return nil
	}
	if h, _ := n.Attrs["hidden"].(bool); h {
		return nil
	}
	out := &richNode{Type: n.Type, Marks: n.Marks, Text: n.Text}
	if n.Attrs != nil {
		out.Attrs = make(map[string]any, len(n.Attrs))
		for k, v := range n.Attrs {
			if k != "hidden" {
				out.Attrs[k] = v
			}
		}
	}
	spec := richNodes[n.Type]
	for i, child := range n.Content {
		kept := richPublic(child)
		if kept == nil && i < len(spec.head) {
			return nil // 必要的開頭（例如清單項目的第一段）不公開，整個容器就不公開
		}
		if kept != nil {
			out.Content = append(out.Content, kept)
		}
	}
	if len(out.Content)-len(spec.head) < spec.min {
		return nil
	}
	return out
}

// richText：整段的純文字（段落之間換行）；footnotes 收集出處名稱（依出現順序、不重複）。
func richText(n *richNode, footnotes *[]string) string {
	var b strings.Builder
	var walk func(*richNode)
	walk = func(n *richNode) {
		switch n.Type {
		case "text":
			b.WriteString(n.Text)
			return
		case "hard_break":
			b.WriteString(" ")
			return
		case "footnote":
			if t, _ := n.Attrs["t"].(string); t != "" && footnotes != nil && !inList(t, *footnotes) {
				*footnotes = append(*footnotes, t)
			}
			return
		}
		for _, key := range []string{"img", "a", "b"} {
			if img, ok := n.Attrs[key].(map[string]any); ok {
				if s, _ := img["cap"].(string); s != "" {
					b.WriteString(s + "\n")
				}
			}
		}
		if s, _ := n.Attrs["cap"].(string); s != "" {
			b.WriteString(s + "\n")
		}
		for _, child := range n.Content {
			walk(child)
		}
		if n.Type == "quote" {
			if who, _ := n.Attrs["who"].(string); who != "" {
				b.WriteString("——" + who)
			}
		}
		if spec := richNodes[n.Type]; spec.inline || spec.plain {
			b.WriteString("\n")
		}
	}
	walk(n)
	return strings.TrimSpace(b.String())
}

// richPlain：標題類節點的純文字。
func richPlain(n *richNode) string {
	if n == nil {
		return ""
	}
	return strings.TrimSpace(richText(n, nil))
}

// richImgs：對文件裡每一張相片物件呼叫 fn（img、a、b 屬性與 items 清單）。
func richImgs(n *richNode, fn func(img map[string]any)) {
	if n == nil {
		return
	}
	for _, key := range []string{"img", "a", "b"} {
		if img, ok := n.Attrs[key].(map[string]any); ok {
			fn(img)
		}
	}
	if items, ok := n.Attrs["items"].([]any); ok {
		for _, item := range items {
			if img, ok := item.(map[string]any); ok {
				fn(img)
			}
		}
	}
	for _, child := range n.Content {
		richImgs(child, fn)
	}
}

// richMedia：文件用到的所有本站相片（sha）。
func richMedia(n *richNode, out map[string]bool) {
	richImgs(n, func(img map[string]any) {
		if src, _ := img["src"].(string); reMediaSrc.MatchString(src) {
			out[strings.TrimPrefix(src, "/api/media/")] = true
		}
	})
}

// richHidden：設成先不公開的區塊數。
func richHidden(n *richNode) int {
	if n == nil {
		return 0
	}
	if h, _ := n.Attrs["hidden"].(bool); h {
		return 1
	}
	count := 0
	for _, child := range n.Content {
		count += richHidden(child)
	}
	return count
}
