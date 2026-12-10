package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"html"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// 後台守門說明：瀏覽器 GET 後台頁不帶 Authorization，服務端無法辨識管理員，
// 故頁面一律 200 直出、由 admin.js 驗 Bearer＋is_admin 再決定留或跳轉。
// 真正的資料權限仍由各 API 的 requireAdmin 在服務端強制執行。

// 版本單一來源：main.go:shellVersion。HTML 與 sw.js 的 __SHELL_VERSION__ 在送出時替換；
// HTML 內同源 .js/.css 自動補 ?v=版本，該網址內容永不改變，可長期快取。
var assetVerRe = regexp.MustCompile(`((?:src|href)=")(/[^"?]*\.(?:js|css))(")`)

// 搶先版：RC_HOST 來的請求改用 rc/public 的前端與 rc/shell 記的版本（rc.sh 同步，不重啟服務）；
// API、資料與背景工作仍是同一個程序。沒設 RC_HOST 或 rc/shell 讀不到就與正式站相同。
var rcHost = strings.TrimSpace(os.Getenv("RC_HOST"))
var androidAppID = strings.TrimSpace(os.Getenv("ANDROID_APP_ID"))
var shellNameRe = regexp.MustCompile(`^rivereye-v\d+$`)

type shell struct{ dir, version string }

func shellOf(r *http.Request) shell {
	if rcHost != "" && strings.EqualFold(r.Host, rcHost) {
		if b, err := os.ReadFile(filepath.Join(rootDir, "rc", "shell")); err == nil {
			if v := strings.TrimSpace(string(b)); shellNameRe.MatchString(v) {
				return shell{filepath.Join(rootDir, "rc", "public"), v}
			}
		}
	}
	return shell{publicDir, shellVersion}
}

func injectShellVersion(body []byte, version string) []byte {
	s := strings.ReplaceAll(string(body), "__SHELL_VERSION__", version)
	// 標籤（tags.go 的快照）：頁面一打開就有，離線時 worker 存的這份也能用
	s = strings.Replace(s, "<!--TAGS-->", `<script type="application/json" id="tags">`+tagJSON()+`</script>`, 1)
	s = assetVerRe.ReplaceAllString(s, "${1}${2}?v="+version+"${3}")
	return []byte(s)
}

// 舊版曾以 /sw.vNN.js 註冊 worker；同一份 worker 回給舊註冊，瀏覽器更新檢查即完成遷移。
func isLegacySWPath(p string) bool {
	if len(p) < 9 || !strings.HasPrefix(p, "/sw.v") || !strings.HasSuffix(p, ".js") {
		return false
	}
	for _, c := range p[5 : len(p)-3] {
		if c < '0' || c > '9' {
			return false
		}
	}
	return true
}

// 同一份文件的別名：首頁、相片回報與地圖是同一頁的三個畫面，選圖後不必跨頁交接照片。
var pageAlias = map[string]string{"/report": "/index.html", "/map": "/index.html", "/data": "/index.html", "/chat": "/index.html", "/story": "/index.html", "/stats": "/index.html", "/week": "/index.html", "/faq": "/index.html", "/time": "/index.html", "/mascot": "/index.html", "/collect": "/index.html"} // /story：河川故事總覽；/stats 回報統計；/week 每週河川；/faq 常見問題；/time 時光；/mascot 秧仔互動指南；/collect 圖鑑

var adminMoved = map[string]string{"/users": "/admin/users", "/sql": "/admin/tools", "/meta": "/admin/tools", "/users.html": "/admin/users", "/sql.html": "/admin/tools", "/meta.html": "/admin/tools"}

// localPath：只允許轉址到本站路徑。「//」開頭、反斜線或控制字元會被瀏覽器解讀成其他網站。
func localPath(p string) bool {
	if !strings.HasPrefix(p, "/") || strings.HasPrefix(p, "//") || strings.Contains(p, `\`) {
		return false
	}
	for _, c := range p {
		if c < 0x20 || c == 0x7f {
			return false
		}
	}
	return true
}

func (h *handler) serveStatic(w http.ResponseWriter, r *http.Request, p string) {
	sh := shellOf(r)
	origPath := p
	if p == "/sw.js" || isLegacySWPath(p) {
		h.serveSW(w, sh)
		return
	}
	if h.serveOGCard(w, r, sh, p) {
		return
	}
	if p == "/manifest.webmanifest" && androidAppID != "" {
		if h.serveManifest(w, r, sh) {
			return
		}
	}
	if to, ok := adminMoved[p]; ok { // 舊後台的分頁併進 /admin
		http.Redirect(w, r, to, http.StatusMovedPermanently)
		return
	}
	// 乾淨網址：/notice 等價 /notice.html；舊 .html 永久轉址到無副檔名
	if strings.HasSuffix(p, ".html") {
		target := strings.TrimSuffix(p, ".html")
		if target == "/index" {
			target = "/"
		}
		if !localPath(target) {
			http.NotFound(w, r)
			return
		}
		if r.URL.RawQuery != "" {
			target += "?" + r.URL.RawQuery
		}
		w.Header().Set("Location", target)
		w.WriteHeader(http.StatusMovedPermanently)
		return
	}
	if alias, ok := pageAlias[p]; ok {
		p = alias
	} else if strings.HasPrefix(p, "/admin/") { // 後台是單頁：/admin/故事/3 這類網址都回 admin.html
		p = "/admin.html"
	} else if strings.HasPrefix(p, "/river/") || strings.HasPrefix(p, "/story/") || strings.HasPrefix(p, "/r/") || strings.HasPrefix(p, "/week/") || strings.HasPrefix(p, "/time/") { // 河川名片 /river/河名、河川故事 /story/網址代碼、回報 /r/編號、時光 /time/編號 是首頁文件的畫面
		p = "/index.html"
	} else if p != "/" && p != "" && !strings.Contains(p, ".") {
		if _, err := os.Stat(filepath.Join(sh.dir, filepath.FromSlash(path.Clean(p))+".html")); err == nil {
			p += ".html"
		}
	}
	rel := "index.html"
	if p != "/" && p != "" {
		var err error
		if rel, err = url.PathUnescape(strings.TrimPrefix(p, "/")); err != nil {
			http.NotFound(w, r)
			return
		}
	}
	if strings.Contains(rel, "..") || strings.HasPrefix(rel, "api/") || strings.HasPrefix(rel, "data") {
		http.NotFound(w, r)
		return
	}
	full := filepath.Join(sh.dir, filepath.FromSlash(path.Clean("/"+rel)))
	file, err := os.Open(full)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	ext := strings.ToLower(filepath.Ext(full))
	ctype := map[string]string{
		".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
		".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".wasm": "application/wasm",
		".apk": "application/vnd.android.package-archive",
	}[ext]
	if ctype == "" {
		if ctype = mime.TypeByExtension(ext); ctype == "" {
			ctype = "application/octet-stream"
		}
	}
	w.Header().Set("Content-Type", ctype)
	w.Header().Set("X-RiverEye-Shell", sh.version)
	switch {
	case ext == ".html":
		w.Header().Set("Cache-Control", "no-cache")
	case (ext == ".js" || ext == ".css" || ext == ".json") && r.URL.Query().Get("v") == sh.version:
		// 帶本版號的資源內容固定不變；其他版號（舊頁面）或無版號一律不快取，避免新舊混搭。
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	case strings.HasPrefix(rel, "libheif/") || strings.HasPrefix(rel, "leaflet/") || strings.HasPrefix(rel, "vendor/") || ext == ".png" || ext == ".jpg" || ext == ".jpeg" || ext == ".svg":
		w.Header().Set("Cache-Control", "public, max-age=86400")
	default:
		// 用 no-store 而非 no-cache：Cloudflare 會把 no-cache 的 .js／.css 改寫成瀏覽器快取四小時並存進邊緣。
		w.Header().Set("Cache-Control", "no-store")
	}
	if ext == ".html" {
		body, err := os.ReadFile(full)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		body = injectShellVersion(body, sh.version)
		body = injectPageMeta(body, r, origPath)
		if androidAppID != "" {
			tag := `<meta name="rivereye-app-id" content="` + html.EscapeString(androidAppID) + `">` + "\n</head>"
			body = []byte(strings.Replace(string(body), "</head>", tag, 1))
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(body)))
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			_, _ = w.Write(body)
		}
		return
	}
	// 大型 WASM 與圖片串流送出；Range／HEAD 由標準庫處理，不整檔配置到 RAM。
	http.ServeContent(w, r, info.Name(), info.ModTime(), file)
}

// sw.js 以單引號列出的殼層檔案（ASSETS、FILES）；雜湊依修改時間與大小沿用，不必每次重讀。
var swFileRe = regexp.MustCompile(`'(/[\w./-]+\.(?:js|css|png|svg|webmanifest|json))'`)
var fileHashes sync.Map

type fileHash struct {
	mod  time.Time
	size int64
	sum  string
}

// shellHashes：sw.js 列出的每個檔的內容雜湊（JSON）。新版安裝時雜湊沒變的檔從舊版快取複製，不必重抓。
func shellHashes(sw []byte, dir string) string {
	out := map[string]string{}
	for _, m := range swFileRe.FindAllSubmatch(sw, -1) {
		p := string(m[1])
		full := filepath.Join(dir, filepath.FromSlash(p))
		info, err := os.Stat(full)
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		if v, ok := fileHashes.Load(full); ok {
			if h := v.(fileHash); h.mod.Equal(info.ModTime()) && h.size == info.Size() {
				out[p] = h.sum
				continue
			}
		}
		b, err := os.ReadFile(full)
		if err != nil {
			continue
		}
		sum := sha256.Sum256(b)
		h := fileHash{info.ModTime(), info.Size(), hex.EncodeToString(sum[:8])}
		fileHashes.Store(full, h)
		out[p] = h.sum
	}
	j, _ := json.Marshal(out)
	return string(j)
}

// serveManifest：設定 ANDROID_APP_ID 時動態補上 related_applications，讓瀏覽器偵測已安裝的 App。
func (h *handler) serveManifest(w http.ResponseWriter, r *http.Request, sh shell) bool {
	raw, err := os.ReadFile(filepath.Join(sh.dir, "manifest.webmanifest"))
	if err != nil {
		return false
	}
	var m map[string]any
	if json.Unmarshal(raw, &m) != nil {
		return false
	}
	m["related_applications"] = []map[string]string{{"platform": "play", "id": androidAppID}}
	body, err := json.Marshal(m)
	if err != nil {
		return false
	}
	w.Header().Set("Content-Type", "application/manifest+json")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-RiverEye-Shell", sh.version)
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(body)
	}
	return true
}

// serveSW：worker 本體一律 no-store（CDN 邊緣曾硬快取舊殼），版本與雜湊佔位符在此替換。
func (h *handler) serveSW(w http.ResponseWriter, sh shell) {
	body, err := os.ReadFile(filepath.Join(sh.dir, "sw.js"))
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	s := strings.ReplaceAll(string(body), "__SHELL_VERSION__", sh.version)
	body = []byte(strings.Replace(s, "__SHELL_HASHES__", shellHashes(body, sh.dir), 1))
	w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Service-Worker-Allowed", "/")
	w.Header().Set("X-RiverEye-Shell", sh.version)
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}
