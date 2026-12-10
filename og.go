package main

// og.go：動態社群預覽圖（Open Graph）與站台公開網址設定。
// public/og-*.jpg 為不含網址水印的乾淨底圖；請求抵達時依當下網域（或 PUBLIC_URL）
// 即時以純 Go 標準庫抗鋸齒字形圖集（Carlito，SIL OFL 1.1）合成頁尾網址並快取。
// 無額外外部依賴、不需系統字型，亦適用 scratch 容器；Fork 後自動印出部署方自己的網域。

import (
	"bytes"
	_ "embed"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

//go:embed seed/ogfont.png
var ogFontPNG []byte

type ogGlyph struct {
	x, y, w, h, ox, oy, adv int // adv 以 1/16 像素為單位
}

// ASCII 32..126 抗鋸齒字形量度（Carlito Regular 25px，4x 超取樣生成）。
var ogGlyphs = [95]ogGlyph{
	{0, 0, 0, 0, 0, 0, 90},       // 32 ' '
	{1, 1, 9, 22, 0, -20, 130},   // 33 '!'
	{12, 1, 11, 11, 0, -20, 160}, // 34 '"'
	{25, 1, 17, 22, -2, -20, 199},
	{44, 1, 15, 24, -1, -19, 203},
	{61, 1, 22, 23, -2, -20, 286},
	{85, 1, 21, 23, -2, -20, 273},
	{108, 1, 8, 11, -1, -20, 88},
	{118, 1, 10, 27, -1, -21, 121},
	{130, 1, 10, 27, -1, -21, 121},
	{142, 1, 13, 13, 0, -21, 199},
	{157, 1, 17, 17, -2, -17, 199},
	{176, 1, 9, 11, -1, -6, 100},
	{187, 1, 12, 7, -2, -11, 122},
	{201, 1, 9, 8, -1, -6, 101},
	{212, 1, 15, 23, -2, -20, 154},
	{229, 1, 17, 22, -2, -19, 203},
	{248, 1, 14, 21, 0, -19, 203},
	{264, 1, 15, 21, -1, -19, 203},
	{281, 1, 16, 22, -1, -19, 203},
	{299, 1, 17, 21, -2, -19, 203},
	{318, 1, 15, 22, -1, -19, 203},
	{335, 1, 16, 23, -1, -20, 203},
	{353, 1, 16, 21, -1, -19, 203},
	{371, 1, 17, 23, -2, -20, 203},
	{390, 1, 16, 21, -1, -19, 203},
	{408, 1, 9, 16, -1, -14, 107},
	{419, 1, 9, 19, -1, -14, 107},
	{430, 1, 14, 15, -1, -16, 199},
	{446, 1, 15, 11, -1, -14, 199},
	{463, 1, 14, 15, 0, -16, 199},
	{479, 1, 14, 22, -1, -20, 185},
	{495, 1, 23, 24, 0, -19, 358},
	{520, 1, 19, 21, -2, -19, 231},
	{541, 1, 17, 21, -1, -19, 218},
	{560, 1, 18, 22, -2, -19, 213},
	{580, 1, 19, 21, -1, -19, 246},
	{601, 1, 15, 21, -1, -19, 195},
	{618, 1, 15, 21, -1, -19, 184},
	{635, 1, 19, 22, -2, -19, 252},
	{656, 1, 18, 21, -1, -19, 249},
	{676, 1, 7, 21, 0, -19, 101},
	{685, 1, 11, 22, -2, -19, 128},
	{698, 1, 16, 21, -1, -19, 208},
	{716, 1, 14, 21, -1, -19, 168},
	{732, 1, 23, 21, -1, -19, 342},
	{757, 1, 19, 21, -1, -19, 258},
	{778, 1, 21, 22, -2, -19, 265},
	{801, 1, 16, 21, -1, -19, 207},
	{819, 1, 22, 25, -2, -19, 269},
	{843, 1, 17, 21, -1, -19, 217},
	{862, 1, 16, 22, -2, -19, 184},
	{880, 1, 17, 21, -2, -19, 195},
	{899, 1, 18, 22, -1, -19, 257},
	{919, 1, 19, 21, -2, -19, 227},
	{940, 1, 27, 21, -2, -19, 356},
	{969, 1, 17, 21, -2, -19, 208},
	{988, 1, 17, 21, -2, -19, 195},
	{1007, 1, 16, 21, -2, -19, 187},
	{1025, 1, 10, 27, -1, -21, 123},
	{1037, 1, 14, 24, -2, -20, 154},
	{1053, 1, 10, 27, -1, -21, 123},
	{1065, 1, 15, 14, -1, -20, 199},
	{1082, 1, 15, 7, -1, -1, 199},
	{1099, 1, 9, 8, 0, -20, 116},
	{1110, 1, 15, 18, -2, -15, 192},
	{1127, 1, 16, 23, -1, -20, 210},
	{1145, 1, 15, 18, -2, -15, 169},
	{1162, 1, 17, 23, -2, -20, 210},
	{1181, 1, 17, 18, -2, -15, 199},
	{1200, 1, 12, 22, -2, -20, 122},
	{1214, 1, 16, 22, -2, -15, 188},
	{1232, 1, 16, 22, -1, -20, 210},
	{1250, 1, 8, 22, -1, -20, 92},
	{1260, 1, 10, 27, -3, -20, 96},
	{1272, 1, 15, 22, -1, -20, 182},
	{1289, 1, 8, 22, -1, -20, 92},
	{1299, 1, 22, 17, -1, -15, 320},
	{1323, 1, 16, 17, -1, -15, 210},
	{1341, 1, 18, 18, -2, -15, 211},
	{1361, 1, 16, 21, -1, -15, 210},
	{1379, 1, 17, 21, -2, -15, 210},
	{1398, 1, 12, 17, -1, -15, 139},
	{1412, 1, 13, 18, -1, -15, 156},
	{1427, 1, 13, 22, -2, -19, 134},
	{1442, 1, 16, 18, -1, -15, 210},
	{1460, 1, 16, 17, -2, -15, 181},
	{1478, 1, 22, 17, -2, -15, 286},
	{1502, 1, 15, 17, -2, -15, 173},
	{1519, 1, 16, 21, -2, -15, 181},
	{1537, 1, 14, 17, -2, -15, 158},
	{1553, 1, 11, 27, -2, -21, 126},
	{1566, 1, 8, 27, 2, -21, 184},
	{1576, 1, 11, 27, -1, -21, 126},
	{1589, 1, 17, 10, -2, -12, 199},
}

type ogCardSpec struct {
	suffix string
	col    color.NRGBA
}

var ogCardSpecs = map[string]ogCardSpec{
	"/og-home.jpg":    {"", color.NRGBA{90, 114, 132, 235}},
	"/og-collect.jpg": {"/collect", color.NRGBA{118, 110, 96, 235}},
	"/og-map.jpg":     {"/map", color.NRGBA{95, 111, 125, 235}},
	"/og-chat.jpg":    {"/chat", color.NRGBA{95, 111, 125, 235}},
	"/og-mascot.jpg":  {"/mascot", color.NRGBA{95, 111, 125, 235}},
}

var (
	ogAtlasOnce sync.Once
	ogAtlasImg  *image.Gray
	ogCacheMu   sync.Mutex
	ogCache     = map[string][]byte{}
)

func ogAtlas() *image.Gray {
	ogAtlasOnce.Do(func() {
		img, err := png.Decode(bytes.NewReader(ogFontPNG))
		if err != nil {
			return
		}
		if g, ok := img.(*image.Gray); ok {
			ogAtlasImg = g
			return
		}
		b := img.Bounds()
		g := image.NewGray(b)
		draw.Draw(g, b, img, b.Min, draw.Src)
		ogAtlasImg = g
	})
	return ogAtlasImg
}

// publicOrigin：從 PUBLIC_URL 環境變數解析預設公開網址（例如 https://example.org），未設則回空字串。
func publicOrigin() string {
	raw := strings.TrimSpace(os.Getenv("PUBLIC_URL"))
	if raw == "" {
		return ""
	}
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || !reHostOK.MatchString(u.Host) {
		return ""
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		scheme = "https"
	}
	return scheme + "://" + u.Host
}

func publicHost() string {
	o := publicOrigin()
	if o == "" {
		return ""
	}
	if _, host, ok := strings.Cut(o, "://"); ok {
		return host
	}
	return ""
}

// siteUserAgent：對外部開放資料 API 發送請求時的 User-Agent，若設 PUBLIC_URL 則附上站台網址。
func siteUserAgent() string {
	if o := publicOrigin(); o != "" {
		return "RiverEye/1 (+" + o + ")"
	}
	return "RiverEye/1"
}

func ogHostOf(r *http.Request) string {
	host := strings.TrimSpace(r.Host)
	if host == "" || !reHostOK.MatchString(host) {
		host = publicHost()
	}
	host = strings.ToLower(host)
	host = strings.TrimSuffix(host, ":443")
	host = strings.TrimSuffix(host, ":80")
	return host
}

func ogDrawText(dst *image.RGBA, x, baseline int, text string, col color.NRGBA) {
	atlas := ogAtlas()
	if atlas == nil || text == "" {
		return
	}
	bounds := dst.Bounds()
	pen := x * 16
	cr, cg, cb, ca := uint32(col.R), uint32(col.G), uint32(col.B), uint32(col.A)
	for i := 0; i < len(text); i++ {
		c := text[i]
		if c < 32 || c > 126 {
			continue
		}
		g := ogGlyphs[c-32]
		if g.w > 0 && g.h > 0 {
			gx0 := (pen+8)/16 + g.ox
			gy0 := baseline + g.oy
			for row := 0; row < g.h; row++ {
				dy := gy0 + row
				if dy < bounds.Min.Y || dy >= bounds.Max.Y {
					continue
				}
				for colIdx := 0; colIdx < g.w; colIdx++ {
					dx := gx0 + colIdx
					if dx < bounds.Min.X || dx >= bounds.Max.X {
						continue
					}
					ga := uint32(atlas.GrayAt(g.x+colIdx, g.y+row).Y)
					if ga == 0 {
						continue
					}
					a := (ga * ca) / 255
					inv := 255 - a
					off := dst.PixOffset(dx, dy)
					dst.Pix[off+0] = uint8((cr*a + uint32(dst.Pix[off+0])*inv + 127) / 255)
					dst.Pix[off+1] = uint8((cg*a + uint32(dst.Pix[off+1])*inv + 127) / 255)
					dst.Pix[off+2] = uint8((cb*a + uint32(dst.Pix[off+2])*inv + 127) / 255)
				}
			}
		}
		pen += g.adv
	}
}

func renderOGCard(fullPath string, modUnix int64, label string, col color.NRGBA) ([]byte, bool) {
	key := fullPath + "|" + strconv.FormatInt(modUnix, 10) + "|" + label
	ogCacheMu.Lock()
	if cached, ok := ogCache[key]; ok {
		ogCacheMu.Unlock()
		return cached, true
	}
	ogCacheMu.Unlock()

	raw, err := os.ReadFile(fullPath)
	if err != nil {
		return nil, false
	}
	if label == "" {
		return raw, true
	}
	src, err := jpeg.Decode(bytes.NewReader(raw))
	if err != nil {
		return raw, true
	}
	b := src.Bounds()
	canvas := image.NewRGBA(b)
	draw.Draw(canvas, b, src, b.Min, draw.Src)
	ogDrawText(canvas, 80, 581, label, col)

	var out bytes.Buffer
	if err := jpeg.Encode(&out, canvas, &jpeg.Options{Quality: 92}); err != nil {
		return raw, true
	}
	data := out.Bytes()

	ogCacheMu.Lock()
	if len(ogCache) >= 48 {
		ogCache = map[string][]byte{}
	}
	ogCache[key] = data
	ogCacheMu.Unlock()
	return data, true
}

// serveOGCard：處理 /og-*.jpg，將當前請求網域動態印在預覽圖左下角後送出。
func (h *handler) serveOGCard(w http.ResponseWriter, r *http.Request, sh shell, p string) bool {
	spec, ok := ogCardSpecs[p]
	if !ok {
		return false
	}
	full := filepath.Join(sh.dir, filepath.FromSlash(strings.TrimPrefix(p, "/")))
	info, err := os.Stat(full)
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	label := ""
	if host := ogHostOf(r); host != "" {
		label = host + spec.suffix
		if len(label) > 52 {
			label = label[:49] + "..."
		}
	}
	body, ok := renderOGCard(full, info.ModTime().UnixNano(), label, spec.col)
	if !ok {
		return false
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Vary", "Host")
	w.Header().Set("Cache-Control", "public, max-age=86400")
	w.Header().Set("X-RiverEye-Shell", sh.version)
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(body)
	}
	return true
}
