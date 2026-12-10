package main

// meta.go：全站社群分享預覽（Open Graph／Twitter Card／canonical／<title>／description）。
// 社群爬蟲不執行 JS，也不帶登入身分；static.go 送出 HTML 前依原始路徑即時組出對應標題、摘要與封面圖：
//   - 河川故事 /story/{slug} 與總覽 /story：只讀 published，必經 richPublic 濾掉「先不公開」區塊
//   - 河川名片 /river/{name}：只讀本機水利表、已發布故事與公開紀錄，不打外部 API（避免拖慢頁面與爬蟲逾時）
//   - 時光 /time/{id}、/time/@lat,lon 與總覽 /time：沿用 placesOf(0)（已隔離示範帳號與含人臉／車牌相片）
//   - 單筆紀錄 /r/{id}：嚴格 pubWhere(..., 0)，不洩露待審查／不通過／示範紀錄、聯絡方式、時光膠囊與含人臉／車牌相片
//   - 每週河川 /week、/week/{YYYY-WNN}：只讀 published 週報與核對過的相片
//   - 統計 /stats、公告 /notice、圖鑑 /collect、地圖 /map、問問河 /chat、認識秧仔 /mascot 等各頁各有對應預覽

import (
	"fmt"
	"html"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type pageMeta struct {
	title, desc, ogType, path, query string
	img, imgAlt                      string // 站內相對路徑（如 /api/media/{sha}?w=1280、/api/reports/{id}/thumb?w=720、/og-collect.jpg）
	imgW, imgH                       int    // 確知精準尺寸才填（避免 EXIF 轉向圖回錯寬高）
	publishedAt                      int64
}

var (
	metaSlotRe = regexp.MustCompile(`<title>[^<]*</title>(?:\r?\n<meta name="description" content="[^"]*">)?`)
	reHostOK   = regexp.MustCompile(`^[A-Za-z0-9.\-:\[\]]+$`)
	reTimeAt   = regexp.MustCompile(`^/time/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$`)
	reSpaceRun = regexp.MustCompile(`\s+`)
)

const (
	siteName    = "聽見河唱"
	defaultDesc = "錄下河邊的聲音，立刻聽出是什麼生物；記錄到地圖上，和大家一起畫出河川的聲景地圖。"
)

// reqOrigin：推導對外完整來源（反向代理後端多為 http，非本機網域一律 https 以免社群爬蟲拒收圖片）。
func reqOrigin(r *http.Request) string {
	host := strings.TrimSpace(r.Host)
	if host == "" || !reHostOK.MatchString(host) {
		if o := publicOrigin(); o != "" {
			return o
		}
		port := strings.TrimSpace(os.Getenv("PORT"))
		if port == "" {
			port = "8472"
		}
		return "http://127.0.0.1:" + port
	}
	hOnly := host
	if h, _, err := net.SplitHostPort(host); err == nil {
		hOnly = h
	}
	local := strings.EqualFold(hOnly, "localhost") || hOnly == "127.0.0.1" || hOnly == "::1"
	scheme := "https"
	if local && r.TLS == nil && !strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") {
		scheme = "http"
	}
	return scheme + "://" + host
}

func absURL(origin, p, rawQuery string) string {
	if p == "" {
		p = "/"
	}
	u := &url.URL{Path: p, RawQuery: rawQuery}
	return origin + u.RequestURI()
}

func cleanMetaLine(s string, maxRunes int) string {
	s = strings.TrimSpace(reSpaceRun.ReplaceAllString(cleanStr(s), " "))
	if maxRunes > 0 && utf8.RuneCountInString(s) > maxRunes {
		return strings.TrimRight(truncRunes(s, maxRunes-1), " 、，；：") + "…"
	}
	return s
}

func setStaticCard(m *pageMeta, img, alt string) {
	m.img, m.imgW, m.imgH, m.imgAlt = img, 1200, 630, alt
}

// setMediaImg：把故事或公告的 media 相片設為預覽圖（?w=1280，並由資料庫算出精準縮圖寬高）。
func setMediaImg(m *pageMeta, img map[string]any) bool {
	if img == nil {
		return false
	}
	src, _ := img["src"].(string)
	if !reMediaSrc.MatchString(src) {
		return false
	}
	sha := strings.TrimPrefix(src, "/api/media/")
	m.img = src + "?w=1280"
	m.imgW, m.imgH = 0, 0
	var w, h int
	if appDB != nil && appDB.QueryRow("SELECT width,height FROM media WHERE sha=?", sha).Scan(&w, &h) == nil && w > 0 && h > 0 {
		if w > 1280 {
			short := min(w, h)
			edge := max(1, short*1280/w)
			scale := float64(edge) / float64(short)
			w = max(1, int(float64(w)*scale+.5))
			h = max(1, int(float64(h)*scale+.5))
		}
		m.imgW, m.imgH = w, h
	}
	alt, _ := img["alt"].(string)
	if alt == "" {
		alt, _ = img["cap"].(string)
	}
	m.imgAlt = cleanMetaLine(alt, 120)
	return true
}

// firstRichImg：從已過濾（richPublic）的文件找第一張本站 media 相片。
func firstRichImg(doc *richNode) map[string]any {
	var found map[string]any
	richImgs(doc, func(img map[string]any) {
		if found != nil {
			return
		}
		if src, _ := img["src"].(string); reMediaSrc.MatchString(src) {
			found = img
		}
	})
	return found
}

// richBodySnippet：取正文第一段起算的純文字摘要（跳過封面與章名，避免重複標題）。
func richBodySnippet(doc *richNode, maxRunes int) string {
	if doc == nil {
		return ""
	}
	var parts []string
	total := 0
	var walk func(*richNode)
	walk = func(n *richNode) {
		if n == nil || total >= maxRunes+20 {
			return
		}
		switch n.Type {
		case "cover", "chapter":
			return
		case "paragraph", "quote":
			if t := cleanMetaLine(richText(n, nil), 0); t != "" {
				parts = append(parts, t)
				total += utf8.RuneCountInString(t) + 1
			}
			return
		}
		for _, c := range n.Content {
			walk(c)
		}
	}
	walk(doc)
	return cleanMetaLine(strings.Join(parts, " "), maxRunes)
}

func injectPageMeta(body []byte, r *http.Request, origPath string) []byte {
	if origPath == "/admin" || strings.HasPrefix(origPath, "/admin/") {
		return body
	}
	m := buildPageMeta(r, origPath)
	block := renderPageMeta(m, reqOrigin(r))
	loc := metaSlotRe.FindIndex(body)
	if loc == nil {
		return body
	}
	out := make([]byte, 0, len(body)-(loc[1]-loc[0])+len(block))
	out = append(out, body[:loc[0]]...)
	out = append(out, block...)
	out = append(out, body[loc[1]:]...)
	return out
}

func renderPageMeta(m pageMeta, origin string) string {
	title := cleanMetaLine(m.title, 120)
	if title == "" {
		title = "聽見河唱～共創河川聲景地圖"
	}
	desc := cleanMetaLine(m.desc, 160)
	if desc == "" {
		desc = defaultDesc
	}
	ogType := m.ogType
	if ogType == "" {
		ogType = "website"
	}
	if m.img == "" {
		setStaticCard(&m, "/og-home.jpg", "聽見河唱～共創河川聲景地圖")
	}
	pageURL := absURL(origin, m.path, m.query)
	ip, iq, _ := strings.Cut(m.img, "?")
	imgURL := absURL(origin, ip, iq)
	esc := html.EscapeString

	var b strings.Builder
	b.WriteString("<title>")
	b.WriteString(esc(title))
	b.WriteString("</title>\n<meta name=\"description\" content=\"")
	b.WriteString(esc(desc))
	b.WriteString("\">\n<link rel=\"canonical\" href=\"")
	b.WriteString(esc(pageURL))
	b.WriteString("\">\n<meta property=\"og:site_name\" content=\"")
	b.WriteString(siteName)
	b.WriteString("\">\n<meta property=\"og:locale\" content=\"zh_TW\">\n<meta property=\"og:type\" content=\"")
	b.WriteString(esc(ogType))
	b.WriteString("\">\n<meta property=\"og:title\" content=\"")
	b.WriteString(esc(title))
	b.WriteString("\">\n<meta property=\"og:description\" content=\"")
	b.WriteString(esc(desc))
	b.WriteString("\">\n<meta property=\"og:url\" content=\"")
	b.WriteString(esc(pageURL))
	b.WriteString("\">\n<meta property=\"og:image\" content=\"")
	b.WriteString(esc(imgURL))
	b.WriteString("\">")
	if m.imgW > 0 && m.imgH > 0 {
		b.WriteString("\n<meta property=\"og:image:width\" content=\"")
		b.WriteString(strconv.Itoa(m.imgW))
		b.WriteString("\">\n<meta property=\"og:image:height\" content=\"")
		b.WriteString(strconv.Itoa(m.imgH))
		b.WriteString("\">")
	}
	if m.imgAlt != "" {
		b.WriteString("\n<meta property=\"og:image:alt\" content=\"")
		b.WriteString(esc(m.imgAlt))
		b.WriteString("\">")
	}
	if ogType == "article" && m.publishedAt > 0 {
		b.WriteString("\n<meta property=\"article:published_time\" content=\"")
		b.WriteString(time.Unix(m.publishedAt, 0).In(taipei).Format(time.RFC3339))
		b.WriteString("\">")
	}
	b.WriteString("\n<meta name=\"twitter:card\" content=\"summary_large_image\">\n<meta name=\"twitter:title\" content=\"")
	b.WriteString(esc(title))
	b.WriteString("\">\n<meta name=\"twitter:description\" content=\"")
	b.WriteString(esc(desc))
	b.WriteString("\">\n<meta name=\"twitter:image\" content=\"")
	b.WriteString(esc(imgURL))
	b.WriteString("\">")
	return b.String()
}

func buildPageMeta(r *http.Request, origPath string) pageMeta {
	if origPath == "" {
		origPath = "/"
	}
	switch {
	case strings.HasPrefix(origPath, "/story/"):
		if m, ok := metaStory(strings.TrimPrefix(origPath, "/story/")); ok {
			return m
		}
		return metaStoryIndex()
	case origPath == "/story":
		return metaStoryIndex()
	case strings.HasPrefix(origPath, "/river/"):
		if m, ok := metaRiver(strings.TrimPrefix(origPath, "/river/"), r.URL.Query().Get("basin")); ok {
			return m
		}
	case strings.HasPrefix(origPath, "/time/"):
		if m, ok := metaTimePlace(origPath); ok {
			return m
		}
		return metaTimeIndex()
	case origPath == "/time":
		return metaTimeIndex()
	case strings.HasPrefix(origPath, "/r/"):
		if m, ok := metaReport(strings.TrimPrefix(origPath, "/r/")); ok {
			return m
		}
	case strings.HasPrefix(origPath, "/week/"):
		if m, ok := metaWeek(strings.TrimPrefix(origPath, "/week/")); ok {
			return m
		}
		m, _ := metaWeek("")
		return m
	case origPath == "/week":
		m, _ := metaWeek("")
		return m
	case origPath == "/stats":
		return metaStats(r)
	case origPath == "/notice":
		return metaNotice()
	case origPath == "/collect":
		m := pageMeta{
			title: "河川聲音集章冊｜圖鑑｜聽見河唱",
			desc:  "把河邊聽見的生物、流水與時段收進集章冊，解開剪影謎題、蒐集紀念章與隊伍接力，一起收集臺灣河川的聲音。",
			path:  "/collect",
		}
		setStaticCard(&m, "/og-collect.jpg", "聽見河唱：河川聲音集章冊圖鑑")
		return m
	case origPath == "/map":
		m := pageMeta{
			title: "河川聲景地圖｜聽見河唱",
			desc:  "探索全臺河川公開紀錄、聲音點位、即時水位、水質監測、賞鳥熱點與百年歷史地圖。",
			path:  "/map",
		}
		setStaticCard(&m, "/og-map.jpg", "聽見河唱：河川聲景地圖")
		return m
	case origPath == "/chat":
		m := pageMeta{
			title: "問問河｜聽見河唱",
			desc:  "對身邊的河川有疑問嗎？直接問問河，整合公開紀錄、水位水質、生態觀察與在地河川故事即時查證回答。",
			path:  "/chat",
		}
		setStaticCard(&m, "/og-chat.jpg", "聽見河唱：問問河")
		return m
	case origPath == "/mascot":
		m := pageMeta{
			title: "認識秧仔｜聽見河唱",
			desc:  "認識聽見河唱的白腹秧雞嚮導「秧仔」：河邊互動指南、小動作彩蛋與外觀顯示設定。",
			path:  "/mascot",
		}
		setStaticCard(&m, "/og-mascot.jpg", "聽見河唱：白腹秧雞嚮導秧仔")
		return m
	case origPath == "/report":
		m := pageMeta{
			title: "記錄這一刻｜聽見河唱",
			desc:  "錄下河邊的聲音即時辨識生物，或拍下河岸景象與位置，送進共創河川聲景地圖。",
			path:  "/report",
		}
		setStaticCard(&m, "/og-home.jpg", "聽見河唱：記錄這一刻")
		return m
	case origPath == "/data":
		m := pageMeta{
			title: "資料來源與開放資料｜聽見河唱",
			desc:  "整理聽見河唱整合的水利署、環境部、氣象署、eBird、iNaturalist 與公民科學資料來源與授權說明。",
			path:  "/data",
		}
		setStaticCard(&m, "/og-home.jpg", "聽見河唱：資料來源與開放資料")
		return m
	case origPath == "/faq":
		m := pageMeta{
			title: "常見問題｜聽見河唱",
			desc:  "了解聽見河唱如何運作：聲音物種辨識、定位與麥克風權限、時光追蹤、圖鑑規則與隱私保護。",
			path:  "/faq",
		}
		setStaticCard(&m, "/og-home.jpg", "聽見河唱：常見問題")
		return m
	case origPath == "/login":
		m := pageMeta{
			title: "登入｜聽見河唱",
			desc:  "登入聽見河唱帳號，管理你的河川紀錄、時光追蹤與圖鑑隊伍。",
			path:  "/login",
		}
		setStaticCard(&m, "/og-home.jpg", "聽見河唱：登入")
		return m
	case origPath == "/join":
		m := pageMeta{
			title: "建立帳號｜聽見河唱",
			desc:  "建立聽見河唱帳號，累積屬於你的河川聲音集章冊與長期追蹤紀錄。",
			path:  "/join",
		}
		setStaticCard(&m, "/og-home.jpg", "聽見河唱：建立帳號")
		return m
	case origPath == "/account":
		m := pageMeta{
			title: "我的帳號｜聽見河唱",
			desc:  "管理聽見河唱個人資料、紀錄清單與帳號設定。",
			path:  "/account",
		}
		setStaticCard(&m, "/og-home.jpg", "聽見河唱：我的帳號")
		return m
	}
	m := pageMeta{
		title: "聽見河唱～共創河川聲景地圖",
		desc:  defaultDesc,
		path:  "/",
	}
	setStaticCard(&m, "/og-home.jpg", "聽見河唱～共創河川聲景地圖")
	return m
}

// ---- 河川故事 ----

func metaStory(slug string) (pageMeta, bool) {
	if appDB == nil || slug == "" || strings.Contains(slug, "/") {
		return pageMeta{}, false
	}
	var js string
	var pubAt int64
	if err := appDB.QueryRow("SELECT published,published_at FROM stories WHERE slug=? AND published<>''", slug).Scan(&js, &pubAt); err != nil {
		return pageMeta{}, false
	}
	doc, err := parseDoc(js)
	if err != nil {
		return pageMeta{}, false
	}
	pub := richPublic(doc)
	if pub == nil {
		return pageMeta{}, false
	}
	sm := metaOf(pub)
	title := strings.TrimSpace(sm.title)
	if title == "" {
		title = slug
	}
	sub := cleanMetaLine(sm.sub, 160)
	lead := richBodySnippet(pub, 160)
	desc := sub
	if desc == "" {
		desc = lead
	} else if utf8.RuneCountInString(desc) < 30 && lead != "" {
		sep := "。"
		if strings.HasSuffix(desc, "。") || strings.HasSuffix(desc, "！") || strings.HasSuffix(desc, "？") || strings.HasSuffix(desc, "…") {
			sep = ""
		}
		desc = cleanMetaLine(desc+sep+lead, 160)
	}
	m := pageMeta{
		title:       title + "｜聽見河唱",
		desc:        desc,
		ogType:      "article",
		path:        "/story/" + slug,
		publishedAt: pubAt,
	}
	if !setMediaImg(&m, sm.img) {
		setMediaImg(&m, firstRichImg(pub))
	}
	return m, true
}

func metaStoryIndex() pageMeta {
	m := pageMeta{
		title: "河川故事｜聽見河唱",
		desc:  "沿著臺灣河川與守河人展開的在地報導與地圖敘事。",
		path:  "/story",
	}
	if appDB == nil {
		setStaticCard(&m, "/og-home.jpg", "聽見河唱：河川故事")
		return m
	}
	rows, err := appDB.Query("SELECT published FROM stories WHERE published<>'' ORDER BY sort,published_at DESC,id LIMIT 8")
	if err != nil {
		setStaticCard(&m, "/og-home.jpg", "聽見河唱：河川故事")
		return m
	}
	var rawDocs []string
	for rows.Next() {
		var s string
		if rows.Scan(&s) == nil {
			rawDocs = append(rawDocs, s)
		}
	}
	rows.Close()
	var titles []string
	var coverImg map[string]any
	for _, s := range rawDocs {
		doc, err := parseDoc(s)
		if err != nil {
			continue
		}
		pub := richPublic(doc)
		if pub == nil {
			continue
		}
		sm := metaOf(pub)
		if t := strings.TrimSpace(sm.title); t != "" && len(titles) < 3 {
			titles = append(titles, "〈"+t+"〉")
		}
		if coverImg == nil {
			if sm.img != nil {
				coverImg = sm.img
			} else {
				coverImg = firstRichImg(pub)
			}
		}
	}
	if len(titles) > 0 {
		m.desc = "沿著臺灣河川與守河人展開的在地報導與地圖敘事：" + strings.Join(titles, "、") + "等故事。"
	}
	if !setMediaImg(&m, coverImg) {
		setStaticCard(&m, "/og-home.jpg", "聽見河唱：河川故事")
	}
	return m
}

// ---- 河川名片 ----

// riverCoverImg：依序找與該河直接相關的已發布故事封面、公開非問題類乾淨相片、公開任意乾淨相片、公開錄音聲譜。
func riverCoverImg(m *pageMeta, name string) bool {
	if appDB == nil || name == "" {
		return false
	}
	// 1. 已發布故事的封面圖（slug 同名優先，再來主河川，最後多河標籤）
	rows, err := appDB.Query("SELECT slug,published FROM stories WHERE published<>'' ORDER BY sort,published_at DESC,id")
	if err == nil {
		type storyRow struct{ slug, js string }
		var list []storyRow
		for rows.Next() {
			var x storyRow
			if rows.Scan(&x.slug, &x.js) == nil {
				list = append(list, x)
			}
		}
		rows.Close()
		var bestImg map[string]any
		bestRank := 0
		for _, x := range list {
			doc, err := parseDoc(x.js)
			if err != nil {
				continue
			}
			pub := richPublic(doc)
			if pub == nil {
				continue
			}
			sm := metaOf(pub)
			rank := 0
			switch {
			case x.slug == name:
				rank = 3
			case sm.river == name:
				rank = 2
			case inList(name, sm.rivers):
				rank = 1
			}
			if rank > bestRank {
				img := sm.img
				if img == nil {
					img = firstRichImg(pub)
				}
				if img != nil {
					bestImg, bestRank = img, rank
				}
			}
		}
		if bestImg != nil && setMediaImg(m, bestImg) {
			return true
		}
	}
	// 2. 本河公開且無隱私標記的相片（優先非問題類）
	var photoID int64
	if appDB.QueryRow(`SELECT r.id FROM reports r WHERE `+pubWhere("r.", 0)+` AND r.river=?
		AND EXISTS(SELECT 1 FROM report_photos p WHERE p.report_id=r.id)
		AND CASE WHEN json_valid(r.ai) THEN COALESCE(json_extract(r.ai,'$.privacy.faces'),0)+COALESCE(json_extract(r.ai,'$.privacy.plates'),0) ELSE 0 END=0
		ORDER BY CASE WHEN r.category IN ('死魚','垃圾','油污','污水','需要關注') THEN 1 ELSE 0 END, r.id DESC LIMIT 1`, name).Scan(&photoID) == nil && photoID > 0 {
		m.img = fmt.Sprintf("/api/reports/%d/thumb?w=720", photoID)
		m.imgAlt = name + "現場紀錄相片"
		return true
	}
	// 3. 本河公開錄音聲譜
	var audioID int64
	if appDB.QueryRow(`SELECT r.id FROM reports r JOIN report_audio a ON a.report_id=r.id WHERE `+pubWhere("r.", 0)+` AND r.river=? AND `+audioPubSQL("a")+` ORDER BY r.id DESC LIMIT 1`, name).Scan(&audioID) == nil && audioID > 0 {
		m.img = fmt.Sprintf("/api/reports/%d/thumb", audioID)
		m.imgAlt = name + "現場錄音聲譜"
		return true
	}
	return false
}

func metaRiver(name, basin string) (pageMeta, bool) {
	name = strings.TrimSpace(name)
	if name == "" || strings.Contains(name, "/") || utf8.RuneCountInString(name) > 40 {
		return pageMeta{}, false
	}
	basin = strings.TrimSpace(basin)
	basinTrim := strings.TrimSuffix(basin, "流域")
	var foundGroup *riverGroup
	for _, g := range riverGroupsLoad() {
		if g.name == name && (basinTrim == "" || g.basin == basinTrim) {
			gg := g
			foundGroup = &gg
			break
		}
	}
	info := riverBasic(name, basinTrim)
	if info.Basin == "" && foundGroup != nil {
		info.Basin = foundGroup.basin
	}
	var nRep, nRec int
	var species []string
	if appDB != nil {
		_ = appDB.QueryRow(`SELECT COUNT(*) FROM reports WHERE `+pubWhere("", 0)+` AND river=?`, name).Scan(&nRep)
		_ = appDB.QueryRow(`SELECT COUNT(*) FROM reports r JOIN report_audio a ON a.report_id=r.id WHERE `+pubWhere("r.", 0)+` AND r.river=? AND `+audioPubSQL("a"), name).Scan(&nRec)
		if rows, err := appDB.Query(`SELECT DISTINCT s.zh FROM report_species s JOIN reports r ON r.id=s.report_id
			WHERE `+pubWhere("r.", 0)+` AND r.river=? AND s.src='sound' AND s.tier IN ('confirmed','likely','maybe') AND s.zh<>''
			ORDER BY CASE s.tier WHEN 'confirmed' THEN 0 WHEN 'likely' THEN 1 ELSE 2 END, s.id DESC LIMIT 4`, name); err == nil {
			for rows.Next() {
				var zh string
				if rows.Scan(&zh) == nil && zh != "" {
					species = append(species, zh)
				}
			}
			rows.Close()
		}
	}
	if foundGroup == nil && info.Basin == "" && info.Parent == "" && info.Length == 0 && nRep == 0 {
		return pageMeta{}, false
	}

	var head []string
	if info.Basin != "" && info.Basin != name {
		head = append(head, info.Basin+"流域")
	}
	if info.Parent != "" && info.Parent != name {
		head = append(head, "注入"+info.Parent)
	}
	if info.Length > 0 {
		head = append(head, fmt.Sprintf("長 %.1f 公里", info.Length))
	}
	var parts []string
	if len(head) > 0 {
		parts = append(parts, strings.Join(head, "・"))
	}
	if nRep > 0 {
		recPart := fmt.Sprintf("已累積 %d 則現場紀錄", nRep)
		if nRec > 0 {
			recPart += fmt.Sprintf("（含 %d 段錄音）", nRec)
		}
		if len(species) > 0 {
			if len(species) > 3 {
				species = species[:3]
			}
			recPart += "，聽見" + strings.Join(species, "、") + "等生物"
		}
		parts = append(parts, recPart)
	}
	parts = append(parts, "整合即時水位、水質、生態觀察與百年歷史地圖。")

	q := ""
	if basin != "" {
		q = url.Values{"basin": {basin}}.Encode()
	}
	m := pageMeta{
		title: name + "｜河川名片｜聽見河唱",
		desc:  strings.Join(parts, "。"),
		path:  "/river/" + name,
		query: q,
	}
	if !riverCoverImg(&m, name) {
		setStaticCard(&m, "/og-map.jpg", name+"河川名片")
	}
	return m, true
}

// ---- 時光 ----

func metaPlaceObj(p *place, reqPath string) pageMeta {
	sum := p.summary()
	name, _ := sum["name"].(string)
	river, _ := sum["river"].(string)
	n, _ := sum["n"].(int)
	first, _ := sum["first"].(int64)
	cover, _ := sum["cover"].(int64)
	if name == "" {
		name = river
	}
	if name == "" {
		name = "河邊時光點"
	}
	var nPhoto, nAudio int
	ids := make([]int64, 0, len(p.recs))
	for _, rec := range p.recs {
		ids = append(ids, rec.id)
		if rec.photo {
			nPhoto++
		}
		if rec.audio {
			nAudio++
		}
	}
	var species []string
	if appDB != nil && len(ids) > 0 {
		if rows, err := appDB.Query(`SELECT DISTINCT zh FROM report_species WHERE report_id IN (` + idList(ids) + `) AND tier IN ('confirmed','likely','maybe') AND zh<>''
			ORDER BY CASE tier WHEN 'confirmed' THEN 0 WHEN 'likely' THEN 1 ELSE 2 END, id DESC LIMIT 3`); err == nil {
			for rows.Next() {
				var zh string
				if rows.Scan(&zh) == nil && zh != "" {
					species = append(species, zh)
				}
			}
			rows.Close()
		}
	}
	var desc strings.Builder
	if river != "" && !strings.Contains(name, river) {
		desc.WriteString(river)
		desc.WriteString("・")
	}
	if first > 0 {
		desc.WriteString("自 ")
		desc.WriteString(time.Unix(first, 0).In(taipei).Format("2006/1/2"))
		desc.WriteString(" 起")
	}
	mediaKind := "現場"
	switch {
	case nPhoto > 0 && nAudio > 0:
		mediaKind = "現場相片與聲音"
	case nPhoto > 0:
		mediaKind = "現場相片"
	case nAudio > 0:
		mediaKind = "現場聲音"
	}
	desc.WriteString(fmt.Sprintf("累積 %d 則%s紀錄", n, mediaKind))
	if len(species) > 0 {
		desc.WriteString("，記錄到")
		desc.WriteString(strings.Join(species, "、"))
		desc.WriteString("等生物")
	}
	desc.WriteString("，串起百年歷史地圖與河川時光回放。")

	m := pageMeta{
		title:       name + "｜時光｜聽見河唱",
		desc:        desc.String(),
		ogType:      "article",
		path:        reqPath,
		publishedAt: first,
	}
	if cover > 0 {
		m.img = fmt.Sprintf("/api/reports/%d/thumb?w=720", cover)
		m.imgAlt = name + "時光紀錄封面"
	} else {
		setStaticCard(&m, "/og-home.jpg", name+"時光")
	}
	return m
}

func metaTimePlace(origPath string) (pageMeta, bool) {
	if appDB == nil {
		return pageMeta{}, false
	}
	if sm := reTimeAt.FindStringSubmatch(origPath); sm != nil {
		lat, err1 := strconv.ParseFloat(sm[1], 64)
		lon, err2 := strconv.ParseFloat(sm[2], 64)
		if err1 != nil || err2 != nil || lat < -90 || lat > 90 || lon < -180 || lon > 180 {
			return pageMeta{}, false
		}
		if x, err := placesOf(0); err == nil {
			if p := x.near(lat, lon, placeRadius); p != nil {
				return metaPlaceObj(p, fmt.Sprintf("/time/%d", p.id)), true
			}
		}
		title := "河邊時光｜聽見河唱"
		desc := "串起百年歷史地圖與現場紀錄，見證這個地點的河川變遷。"
		gisLoad()
		if gisErr == "" {
			if rv, d := nearestRiver(gisTo3826(lat, lon)); rv != "" && d >= 0 && d <= 2000 {
				title = rv + "附近｜時光｜聽見河唱"
				desc = rv + "沿岸地點的百年歷史地圖與長期追蹤時間軸。"
			}
		}
		m := pageMeta{title: title, desc: desc, path: origPath}
		setStaticCard(&m, "/og-map.jpg", title)
		return m, true
	}
	idStr := strings.TrimPrefix(origPath, "/time/")
	id, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil || id <= 0 {
		return pageMeta{}, false
	}
	x, err := placesOf(0)
	if err != nil {
		return pageMeta{}, false
	}
	p := x.of[id]
	if p == nil {
		return pageMeta{}, false
	}
	return metaPlaceObj(p, fmt.Sprintf("/time/%d", id)), true
}

func metaTimeIndex() pageMeta {
	m := pageMeta{
		title: "時光｜聽見河唱",
		desc:  "同一個河邊地點的長期追蹤與回放：串起百年歷史地圖、大家留下的相片與聲音，以及寫給未來的話。",
		path:  "/time",
	}
	if appDB != nil {
		if x, err := placesOf(0); err == nil {
			if top := placeTop(x, 1); len(top) > 0 {
				if cover, _ := top[0]["cover"].(int64); cover > 0 {
					m.img = fmt.Sprintf("/api/reports/%d/thumb?w=720", cover)
					if nm, _ := top[0]["name"].(string); nm != "" {
						m.imgAlt = nm + "時光紀錄"
					}
					return m
				}
			}
		}
	}
	setStaticCard(&m, "/og-home.jpg", "聽見河唱：時光")
	return m
}

// ---- 單筆公開紀錄 /r/{id} ----

func metaReport(idStr string) (pageMeta, bool) {
	if appDB == nil {
		return pageMeta{}, false
	}
	id, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil || id <= 0 {
		return pageMeta{}, false
	}
	var river, location, category, bodyDesc, town, village string
	var at int64
	var cleanPhoto, pubAudio bool
	err = appDB.QueryRow(`SELECT r.river,r.location,r.category,r.description,r.town,r.village,
		CASE WHEN r.taken_at>0 THEN r.taken_at ELSE r.created_at END,
		EXISTS(SELECT 1 FROM report_photos p WHERE p.report_id=r.id)
			AND CASE WHEN json_valid(r.ai) THEN COALESCE(json_extract(r.ai,'$.privacy.faces'),0)+COALESCE(json_extract(r.ai,'$.privacy.plates'),0) ELSE 0 END=0,
		EXISTS(SELECT 1 FROM report_audio a WHERE a.report_id=r.id AND `+audioPubSQL("a")+`)
		FROM reports r WHERE r.id=? AND `+pubWhere("r.", 0), id).Scan(
		&river, &location, &category, &bodyDesc, &town, &village, &at, &cleanPhoto, &pubAudio)
	if err != nil {
		return pageMeta{}, false
	}
	tags := tagsPublic([]int64{id})[id]
	spList := reportSpecies(id, false)
	var spNames []string
	seenSp := map[string]bool{}
	for _, s := range spList {
		zh, _ := s["zh"].(string)
		if zh != "" && !seenSp[zh] && len(spNames) < 3 {
			seenSp[zh] = true
			spNames = append(spNames, zh)
		}
	}

	place := river
	if location != "" && location != river {
		if place != "" {
			place += " " + location
		} else {
			place = location
		}
	} else if village != "" && place != "" {
		place += " " + village
	}
	subject := ""
	if len(spNames) > 0 {
		subject = spNames[0]
	} else if category != "" {
		subject = category
	} else if len(tags) > 0 {
		subject = tags[0]
	}

	var title string
	switch {
	case place != "" && subject != "":
		title = place + "・" + subject + "｜聽見河唱"
	case place != "":
		title = place + "的河川紀錄｜聽見河唱"
	case subject != "":
		title = subject + "｜河川紀錄｜聽見河唱"
	default:
		title = fmt.Sprintf("河川紀錄 #%d｜聽見河唱", id)
	}

	var descParts []string
	if at > 0 {
		descParts = append(descParts, time.Unix(at, 0).In(taipei).Format("2006/1/2"))
	}
	if loc := strings.TrimSpace(town + village); loc != "" && !strings.Contains(place, loc) {
		descParts = append(descParts, loc)
	}
	if len(spNames) > 0 {
		descParts = append(descParts, "記錄到"+strings.Join(spNames, "、"))
	}
	if len(tags) > 0 {
		descParts = append(descParts, strings.Join(tags, "、"))
	}
	prefix := strings.Join(descParts, "・")
	bodyClean := cleanMetaLine(bodyDesc, 120)
	desc := prefix
	switch {
	case prefix != "" && bodyClean != "":
		desc = prefix + "：" + bodyClean
	case bodyClean != "":
		desc = bodyClean
	case desc == "":
		desc = "民眾分享的河川現場紀錄。"
	}

	m := pageMeta{
		title:       title,
		desc:        desc,
		ogType:      "article",
		path:        fmt.Sprintf("/r/%d", id),
		publishedAt: at,
	}
	switch {
	case cleanPhoto:
		m.img = fmt.Sprintf("/api/reports/%d/thumb?w=720", id)
		m.imgAlt = cleanMetaLine(place+"現場紀錄相片", 100)
	case pubAudio:
		m.img = fmt.Sprintf("/api/reports/%d/thumb", id)
		m.imgAlt = cleanMetaLine(place+"現場錄音聲譜", 100)
	default:
		setStaticCard(&m, "/og-home.jpg", title)
	}
	return m, true
}

// ---- 每週河川 /week、/week/{YYYY-WNN} ----

func firstWeekPhoto(doc *richNode) int64 {
	if doc == nil {
		return 0
	}
	for _, n := range doc.Content {
		if n.Type != "rphoto" {
			continue
		}
		items, _ := n.Attrs["items"].([]any)
		for _, it := range items {
			if m, ok := it.(map[string]any); ok {
				if f, ok := num(m["id"]); ok && int64(f) > 0 {
					return int64(f)
				}
			}
		}
	}
	return 0
}

func metaWeek(code string) (pageMeta, bool) {
	fallback := pageMeta{
		title: "每週河川｜聽見河唱",
		desc:  "每週一發布的河川週報，彙整全臺公開紀錄、聲景物種與水情氣象變化。",
		path:  "/week",
	}
	setStaticCard(&fallback, "/og-home.jpg", "聽見河唱：每週河川")
	if appDB == nil {
		return fallback, code == ""
	}
	var week, title, rawDoc string
	var pubAt int64
	var err error
	if code != "" {
		if !reWeekCode.MatchString(code) {
			return pageMeta{}, false
		}
		err = appDB.QueryRow("SELECT week,title,doc,published_at FROM weekly WHERE week=? AND status='published'", code).Scan(&week, &title, &rawDoc, &pubAt)
	} else {
		err = appDB.QueryRow("SELECT week,title,doc,published_at FROM weekly WHERE status='published' ORDER BY week DESC LIMIT 1").Scan(&week, &title, &rawDoc, &pubAt)
	}
	if err != nil {
		if code == "" {
			return fallback, true
		}
		return pageMeta{}, false
	}
	from, to, _ := weekFrom(week)
	rng := weekLabel(from, to)
	pageTitle := title
	if rng != "" {
		pageTitle += "（" + rng + "）"
	}
	pageTitle += "｜每週河川｜聽見河唱"
	desc := fallback.desc
	var photoID int64
	if doc, err := parseDoc(rawDoc); err == nil {
		if lead := richBodySnippet(doc, 160); lead != "" {
			desc = lead
		}
		photoID = firstWeekPhoto(doc)
	}
	reqPath := "/week"
	if code != "" {
		reqPath = "/week/" + week
	}
	m := pageMeta{
		title:       pageTitle,
		desc:        desc,
		ogType:      "article",
		path:        reqPath,
		publishedAt: pubAt,
	}
	if photoID > 0 {
		m.img = fmt.Sprintf("/api/reports/%d/thumb?w=720", photoID)
		m.imgAlt = title
	} else {
		setStaticCard(&m, "/og-home.jpg", title)
	}
	return m, true
}

// ---- 統計 /stats ----

func metaStats(r *http.Request) pageMeta {
	f := statFilterOf(r.URL.Query())
	m := pageMeta{
		title: "紀錄統計｜聽見河唱",
		desc:  "彙整全臺通過審查的河川公開紀錄、錄音聲景指數、聽見的物種與月趨勢統計。",
		path:  "/stats",
	}
	if f.River != "" {
		m.title = f.River + "紀錄統計｜聽見河唱"
		m.query = url.Values{"river": {f.River}}.Encode()
	}
	if appDB != nil {
		var nRep, nRivers int
		if f.River != "" {
			_ = appDB.QueryRow("SELECT COUNT(*) FROM reports WHERE "+pubWhere("", 0)+" AND river=?", f.River).Scan(&nRep)
			if nRep > 0 {
				m.desc = fmt.Sprintf("%s累計 %d 則通過審查的公開紀錄，彙整錄音聲景指數、聽見的物種與月趨勢變化。", f.River, nRep)
			} else {
				m.desc = f.River + "的公開紀錄統計、錄音聲景分析與月趨勢變化。"
			}
		} else {
			_ = appDB.QueryRow("SELECT COUNT(*),COUNT(DISTINCT CASE WHEN river<>'' THEN river END) FROM reports WHERE "+pubWhere("", 0)).Scan(&nRep, &nRivers)
			if nRep > 0 {
				m.desc = fmt.Sprintf("累計 %d 則通過審查的公開紀錄、涵蓋 %d 條河川，彙整聽見的物種、聲景指數與月趨勢變化。", nRep, nRivers)
			}
		}
	}
	if f.River == "" || !riverCoverImg(&m, f.River) {
		setStaticCard(&m, "/og-home.jpg", m.title)
	}
	return m
}

// ---- 最新公告 /notice ----

func metaNotice() pageMeta {
	m := pageMeta{
		title: "最新公告｜聽見河唱",
		desc:  "聽見河唱最新平台公告、更新紀錄與活動資訊。",
		path:  "/notice",
	}
	if appDB != nil {
		var tag, title, rawBody string
		if appDB.QueryRow("SELECT tag,title,body FROM notices WHERE status='published' ORDER BY pinned DESC,published_at DESC,id DESC LIMIT 1").Scan(&tag, &title, &rawBody) == nil && title != "" {
			head := title
			if tag != "" {
				head = "【" + tag + "】" + title
			}
			var excerpt string
			if doc, err := parseDoc(rawBody); err == nil {
				if pub := richPublic(doc); pub != nil {
					excerpt = richBodySnippet(pub, 120)
					setMediaImg(&m, firstRichImg(pub))
				}
			}
			if excerpt != "" {
				m.desc = head + "：" + excerpt
			} else {
				m.desc = head + "｜聽見河唱最新平台公告與更新資訊。"
			}
		}
	}
	if m.img == "" {
		setStaticCard(&m, "/og-home.jpg", "聽見河唱：最新公告")
	}
	return m
}
