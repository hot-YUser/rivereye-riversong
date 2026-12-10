// 聽見河唱的後端：標準庫 HTTP＋SQLite，同包按帳號、回報、管理與水利領域分檔。
// 啟動參數：PORT、BIND、DATA_DIR；前端版本由 shellVersion 單一來源提供。
package main

import (
	"database/sql"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

var (
	rootDir   string
	publicDir string
	dataDir   string
	dbPath    string
	appDB     *sql.DB
)

const (
	adminUser = "admin" // 初始管理員帳號，可用 ADMIN_USER／ADMIN_PASS 環境變數自訂，空庫未設密碼時自動產生並印出
	// 前端殼層唯一版本來源；static.go 注入 HTML／service worker，health 與部署驗證共用。
	shellVersion = "rivereye-v197"
)

// 紀錄的標籤在 tags 表（tags.go）：生命、河的聲音、景象、需要關注與其他；一則可以有很多個（report_tags），
// 之後可由類別演化新增，只隱藏、不改名也不刪。reports.category 是由標籤推導的主要標籤。
var statuses = []string{"待審查", "通過", "不通過"}

// 相片上限：一次最多十張，單張 4MiB。小圖原檔直存，大圖由前端壓到 ~1.5MB／長邊 2560。
// 總量 40MiB（十張頂規原圖剛好塞下），加上最多 6MiB 的環境錄音（audio.go），multipart 上限 52MiB。
const maxPhotosPerReport = 10
const maxPhotoBytes = 4 << 20
const maxReportBytes = 40 << 20
const maxMultipartBytes = 52 << 20

const schemaSQL = `
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    phone TEXT NOT NULL DEFAULT '',
    pass_hash TEXT NOT NULL,
    avatar_name TEXT NOT NULL DEFAULT '',
    avatar_blob BLOB,
    is_admin INTEGER NOT NULL DEFAULT 0,
    demo INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS user_emails (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    river TEXT NOT NULL,
    location TEXT NOT NULL,
    category TEXT NOT NULL,
    description TEXT NOT NULL,
    contact TEXT NOT NULL DEFAULT '',
    taken_at INTEGER NOT NULL DEFAULT 0,
    river_code TEXT NOT NULL DEFAULT '',
    basin TEXT NOT NULL DEFAULT '',
    authority TEXT NOT NULL DEFAULT '',
    photo_lat REAL,
    photo_lon REAL,
    status TEXT NOT NULL DEFAULT '待審查',
    note TEXT NOT NULL DEFAULT '',
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    request_id TEXT NOT NULL DEFAULT '',
    request_hash TEXT NOT NULL DEFAULT '',
    context TEXT NOT NULL DEFAULT '',
    reviewed_at INTEGER NOT NULL DEFAULT 0,
    reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    ai TEXT NOT NULL DEFAULT '',
    ai_state TEXT NOT NULL DEFAULT '',
    ai_ok INTEGER NOT NULL DEFAULT 0,
    ai_tries INTEGER NOT NULL DEFAULT 0,
    ai_next INTEGER NOT NULL DEFAULT 0,
    other_what TEXT NOT NULL DEFAULT '',
    town_code TEXT NOT NULL DEFAULT '',
    town TEXT NOT NULL DEFAULT '',
    village TEXT NOT NULL DEFAULT '',
    event_id INTEGER NOT NULL DEFAULT 0,
    align_to INTEGER NOT NULL DEFAULT 0,
    bearing REAL,
    capsule TEXT NOT NULL DEFAULT '',
    capsule_at INTEGER NOT NULL DEFAULT 0,
    bio_state TEXT NOT NULL DEFAULT '',
    photo_bio TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS report_photos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    report_id INTEGER NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    photo_name TEXT NOT NULL DEFAULT '',
    photo_blob BLOB NOT NULL,
    photo_hash TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS wr_river (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    en_name TEXT NOT NULL DEFAULT '',
    estuary TEXT NOT NULL DEFAULT '',
    main_length REAL NOT NULL DEFAULT 0,
    managestart TEXT NOT NULL DEFAULT '',
    start_x REAL NOT NULL DEFAULT 0,
    start_y REAL NOT NULL DEFAULT 0,
    manageend TEXT NOT NULL DEFAULT '',
    end_x REAL NOT NULL DEFAULT 0,
    end_y REAL NOT NULL DEFAULT 0,
    manage_length REAL NOT NULL DEFAULT 0,
    counties TEXT NOT NULL DEFAULT '',
    authority TEXT NOT NULL DEFAULT '',
    source_date TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS wr_watername (
    name TEXT NOT NULL,
    code TEXT NOT NULL,
    parent_code TEXT NOT NULL DEFAULT '',
    basin_code TEXT NOT NULL DEFAULT '',
    level INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL DEFAULT 'river',
    source_date TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (name, code)
);
CREATE TABLE IF NOT EXISTS wr_basin (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    en_name TEXT NOT NULL DEFAULT '',
    length REAL NOT NULL DEFAULT 0,
    area_ha REAL NOT NULL DEFAULT 0,
    origin TEXT NOT NULL DEFAULT '',
    runoff REAL NOT NULL DEFAULT 0,
    slope REAL NOT NULL DEFAULT 0,
    source_date TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS wr_drainage (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    outlet TEXT NOT NULL DEFAULT '',
    start_pt TEXT NOT NULL DEFAULT '',
    end_pt TEXT NOT NULL DEFAULT '',
    start_x REAL NOT NULL DEFAULT 0,
    start_y REAL NOT NULL DEFAULT 0,
    end_x REAL NOT NULL DEFAULT 0,
    end_y REAL NOT NULL DEFAULT 0,
    main_length REAL NOT NULL DEFAULT 0,
    area REAL NOT NULL DEFAULT 0,
    counties TEXT NOT NULL DEFAULT '',
    authority TEXT NOT NULL DEFAULT '',
    source_date TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS wr_station (
    sid TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    river TEXT NOT NULL DEFAULT '',
    st_x REAL NOT NULL DEFAULT 0,
    st_y REAL NOT NULL DEFAULT 0,
    stype TEXT NOT NULL DEFAULT 'wl',
    source_date TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS wr_alert (
    station_name TEXT PRIMARY KEY,
    river TEXT NOT NULL DEFAULT '',
    basin TEXT NOT NULL DEFAULT '',
    l1 REAL NOT NULL DEFAULT 0,
    l2 REAL NOT NULL DEFAULT 0,
    l3 REAL NOT NULL DEFAULT 0,
    source_date TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS wr_camera (
    cid TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    lat REAL NOT NULL DEFAULT 0,
    lon REAL NOT NULL DEFAULT 0,
    river TEXT NOT NULL DEFAULT '',
    image_url TEXT NOT NULL DEFAULT '',
    source_date TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS google_usage (
    period TEXT NOT NULL,
    sku TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (period, sku)
);
CREATE TABLE IF NOT EXISTS tdx_usage (
    month TEXT PRIMARY KEY,
    calls INTEGER NOT NULL DEFAULT 0,
    bytes INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS tdx_cache (
    key TEXT PRIMARY KEY,
    saved INTEGER NOT NULL,
    data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    anon TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    leaf INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_conv_user ON chat_conversations(user_id, updated_at);
CREATE INDEX IF NOT EXISTS chat_conv_anon ON chat_conversations(anon, updated_at);
CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conv_id INTEGER NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
    parent_id INTEGER NOT NULL DEFAULT 0,
    role TEXT NOT NULL,
    text TEXT NOT NULL DEFAULT '',
    meta TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'done',
    usage TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_msg_conv ON chat_messages(conv_id, id);
CREATE TABLE IF NOT EXISTS chat_photos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conv_id INTEGER NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
    msg_id INTEGER NOT NULL DEFAULT 0,
    blob BLOB NOT NULL,
    lat REAL,
    lon REAL,
    taken_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_photo_conv ON chat_photos(conv_id);
CREATE TABLE IF NOT EXISTS chat_usage (
    day TEXT NOT NULL,
    who TEXT NOT NULL,
    n INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, who)
);
CREATE TABLE IF NOT EXISTS stories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    river TEXT NOT NULL DEFAULT '',
    basin TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    draft TEXT NOT NULL,
    draft_rev INTEGER NOT NULL DEFAULT 1,
    published TEXT NOT NULL DEFAULT '',
    published_at INTEGER NOT NULL DEFAULT 0,
    sort INTEGER NOT NULL DEFAULT 0,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS story_revs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    rev INTEGER NOT NULL,
    kind TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    doc TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS story_revs_story ON story_revs(story_id, id);
CREATE TABLE IF NOT EXISTS media (
    sha TEXT PRIMARY KEY,
    blob BLOB NOT NULL,
    kind TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS media_created ON media(created_at);
CREATE TABLE IF NOT EXISTS notices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tag TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    pinned INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'draft',
    published_at INTEGER NOT NULL DEFAULT 0,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    username TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_at ON audit_log(at);
CREATE TABLE IF NOT EXISTS photo_blocks (
    hash TEXT PRIMARY KEY,
    thumb BLOB,
    name TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    report_id INTEGER NOT NULL DEFAULT 0,
    by_name TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tags (
    name TEXT PRIMARY KEY,
    kind TEXT NOT NULL DEFAULT 'other',
    icon TEXT NOT NULL DEFAULT 'cat-more',
    sort INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active',
    origin TEXT NOT NULL DEFAULT 'seed',
    created_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS report_tags (
    report_id INTEGER NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    tag TEXT NOT NULL,
    src TEXT NOT NULL DEFAULT 'user',
    state TEXT NOT NULL DEFAULT 'on',
    at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (report_id, tag)
);
CREATE INDEX IF NOT EXISTS report_tags_tag ON report_tags(tag, state);
CREATE TABLE IF NOT EXISTS report_audio (
    report_id INTEGER PRIMARY KEY REFERENCES reports(id) ON DELETE CASCADE,
    wav BLOB NOT NULL,
    hash TEXT NOT NULL,
    rate INTEGER NOT NULL,
    secs REAL NOT NULL,
    human INTEGER NOT NULL DEFAULT 0,
    public INTEGER NOT NULL DEFAULT 1,
    sounds TEXT NOT NULL DEFAULT '',
    share TEXT NOT NULL DEFAULT '',
    ndsi REAL,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS report_species (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    report_id INTEGER NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    src TEXT NOT NULL,
    sci TEXT NOT NULL,
    zh TEXT NOT NULL DEFAULT '',
    birdnet REAL NOT NULL DEFAULT 0,
    perch REAL NOT NULL DEFAULT 0,
    bioclip REAL NOT NULL DEFAULT 0,
    t0 REAL NOT NULL DEFAULT 0,
    times TEXT NOT NULL DEFAULT '',
    photo_id INTEGER NOT NULL DEFAULT 0,
    near INTEGER NOT NULL DEFAULT 0,
    tier TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS report_species_report ON report_species(report_id);
CREATE TABLE IF NOT EXISTS daily (
    day TEXT PRIMARY KEY,
    doc TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS weekly (
    week TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    doc TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'running',
    note TEXT NOT NULL DEFAULT '',
    tries INTEGER NOT NULL DEFAULT 0,
    cost REAL NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    published_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS cat_proposals (
    norm TEXT PRIMARY KEY,
    kind TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT '',
    why TEXT NOT NULL DEFAULT '',
    ids TEXT NOT NULL DEFAULT '',
    n INTEGER NOT NULL DEFAULT 0,
    share REAL NOT NULL DEFAULT 0,
    days INTEGER NOT NULL DEFAULT 0,
    places INTEGER NOT NULL DEFAULT 0,
    streak INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'watch',
    checked_at INTEGER NOT NULL DEFAULT 0,
    decided_at INTEGER NOT NULL DEFAULT 0,
    decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    report_id INTEGER NOT NULL DEFAULT 0,
    sci TEXT NOT NULL DEFAULT '',
    zh TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL DEFAULT '',
    contact TEXT NOT NULL DEFAULT '',
    page TEXT NOT NULL DEFAULT '',
    ver TEXT NOT NULL DEFAULT '',
    ua TEXT NOT NULL DEFAULT '',
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'open',
    note TEXT NOT NULL DEFAULT '',
    done_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    done_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_status ON feedback(status, id);
CREATE INDEX IF NOT EXISTS report_audio_hash ON report_audio(hash);
CREATE TABLE IF NOT EXISTS dex_marks (
    report_id INTEGER NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    sci TEXT NOT NULL,
    yes INTEGER NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (report_id, sci)
);
CREATE TABLE IF NOT EXISTS teams (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    code TEXT NOT NULL UNIQUE,
    river TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS team_members (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    joined_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS team_members_team ON team_members(team_id);
CREATE INDEX IF NOT EXISTS teams_river ON teams(river);
CREATE TABLE IF NOT EXISTS speech_usage (
    month TEXT NOT NULL,
    who TEXT NOT NULL,
    secs REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (month, who)
);
`

var (
	rePhone      = regexp.MustCompile(`^09\d{8}$`)
	reEmail      = regexp.MustCompile(`^[^@\s]+@[^@\s]+\.[^@\s]+$`)
	reRepID      = regexp.MustCompile(`^/api/reports/(\d+)$`)
	reRepPhoto   = regexp.MustCompile(`^/api/reports/(\d+)/photo$`)
	reRepPhotos  = regexp.MustCompile(`^/api/reports/(\d+)/photos$`)
	reRepThumb   = regexp.MustCompile(`^/api/reports/(\d+)/thumb$`)
	rePhotoBlob  = regexp.MustCompile(`^/api/photos/(\d+)/blob$`)
	reUserID     = regexp.MustCompile(`^/api/users/(\d+)$`)
	reUserAvatar = regexp.MustCompile(`^/api/users/(\d+)/avatar$`)
	reUserRevoke = regexp.MustCompile(`^/api/admin/users/(\d+)/revoke$`)
)

type sessionUser struct {
	id       int
	username string
	isAdmin  bool
	demo     bool // 示範帳號（見 demoOf）
}

type handler struct{}

func (h *handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	security := w.Header()
	security.Set("X-Content-Type-Options", "nosniff")
	security.Set("X-Frame-Options", "DENY")
	security.Set("Referrer-Policy", "same-origin")
	var err error
	r, err = authenticate(r)
	if err != nil {
		writeErr(w, 500, "認證資料暫時無法讀取", nil)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead && currentUser(r) != nil {
		if value := r.Header.Get("Origin"); value != "" {
			origin, err := url.Parse(value)
			if err != nil || !strings.EqualFold(origin.Host, r.Host) || (origin.Scheme != "http" && origin.Scheme != "https") {
				writeErr(w, 403, "不接受跨來源的已登入寫入", nil)
				return
			}
		}
	}
	p := r.URL.Path
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		h.get(w, r, p)
	case http.MethodPost:
		h.post(w, r, p)
	case http.MethodPut:
		h.put(w, r, p)
	case http.MethodDelete:
		h.delete(w, r, p)
	default:
		w.Header().Set("Allow", "GET, HEAD, POST, PUT, DELETE")
		writeErr(w, http.StatusMethodNotAllowed, "不支援此 HTTP 方法", nil)
	}
}

func (h *handler) get(w http.ResponseWriter, r *http.Request, p string) {
	if h.getAuth(w, r, p) {
		return
	}
	if h.getRivers(w, r, p) {
		return
	}
	if h.getRiverInfo(w, r, p) {
		return
	}
	if h.getHydro(w, r, p) {
		return
	}
	if h.getHydroMap(w, r, p) {
		return
	}
	if h.getRiverShape(w, r, p) {
		return
	}
	if h.getFind(w, r, p) {
		return
	}
	if h.getHydroHistory(w, r, p) {
		return
	}
	if h.getGov(w, r, p) {
		return
	}
	if h.getAlerts(w, r, p) {
		return
	}
	if h.getCwa(w, r, p) {
		return
	}
	if h.getMoenv(w, r, p) {
		return
	}
	if h.getEco(w, r, p) {
		return
	}
	if h.getToday(w, r, p) {
		return
	}
	if h.getTdx(w, r, p) {
		return
	}
	if h.getCivic(w, r, p) {
		return
	}
	if h.getArea(w, r, p) {
		return
	}
	if h.getRiverProfile(w, r, p) {
		return
	}
	if h.getSources(w, r, p) {
		return
	}
	if h.getChat(w, r, p) {
		return
	}
	if h.getAgent(w, r, p) {
		return
	}
	if h.getGeo(w, r, p) {
		return
	}
	if h.getReports(w, r, p) {
		return
	}
	if h.getUsers(w, r, p) {
		return
	}
	if h.getAdmin(w, r, p) {
		return
	}
	if h.getStories(w, r, p) {
		return
	}
	if h.getNotices(w, r, p) {
		return
	}
	if h.getMedia(w, r, p) {
		return
	}
	if h.getReview(w, r, p) {
		return
	}
	if h.getBlocks(w, r, p) {
		return
	}
	if h.getAudit(w, r, p) {
		return
	}
	if h.getExport(w, r, p) {
		return
	}
	if h.getStats(w, r, p) {
		return
	}
	if h.getReportAI(w, r, p) {
		return
	}
	if h.getAudio(w, r, p) {
		return
	}
	if h.getWeekly(w, r, p) {
		return
	}
	if h.getCategoriesAdmin(w, r, p) {
		return
	}
	if h.getPlaces(w, r, p) {
		return
	}
	if h.getSpeech(w, r, p) {
		return
	}
	if h.getSpecies(w, r, p) {
		return
	}
	if h.getFeedback(w, r, p) {
		return
	}
	if h.getCollect(w, r, p) {
		return
	}
	if h.getListenModels(w, r, p) {
		return
	}
	if h.getHome(w, r, p) {
		return
	}
	h.serveStatic(w, r, p)
}

func (h *handler) post(w http.ResponseWriter, r *http.Request, p string) {
	if h.postAdmin(w, r, p) {
		return
	}
	if h.postAuth(w, r, p) {
		return
	}
	if h.postAvatar(w, r, p) {
		return
	}
	if h.postReports(w, r, p) {
		return
	}
	if h.postGeo(w, r, p) {
		return
	}
	if h.postChat(w, r, p) {
		return
	}
	if h.postAgent(w, r, p) {
		return
	}
	if h.postStories(w, r, p) {
		return
	}
	if h.postNotices(w, r, p) {
		return
	}
	if h.postMedia(w, r, p) {
		return
	}
	if h.postBlocks(w, r, p) {
		return
	}
	if h.postReview(w, r, p) {
		return
	}
	if h.postUserAdmin(w, r, p) {
		return
	}
	if h.postReportAI(w, r, p) {
		return
	}
	if h.postAudioAdmin(w, r, p) {
		return
	}
	if h.postWeekly(w, r, p) {
		return
	}
	if h.postCategoriesAdmin(w, r, p) {
		return
	}
	if h.postListen(w, r, p) {
		return
	}
	if h.postSpeech(w, r, p) {
		return
	}
	if h.postFeedback(w, r, p) {
		return
	}
	if h.postCollect(w, r, p) {
		return
	}
	if p == "/share" { // 分享進來時 service worker 尚未接手：相片無法暫存，導回回報頁說明（不讀上傳內容）
		http.Redirect(w, r, "/report?shared=0", http.StatusSeeOther)
		return
	}
	w.WriteHeader(http.StatusNotFound)
}

func (h *handler) put(w http.ResponseWriter, r *http.Request, p string) {
	if h.putReportTags(w, r, p) {
		return
	}
	if h.putReports(w, r, p) {
		return
	}
	if h.putUsers(w, r, p) {
		return
	}
	if h.putChat(w, r, p) {
		return
	}
	if h.putStories(w, r, p) {
		return
	}
	if h.putNotices(w, r, p) {
		return
	}
	w.WriteHeader(http.StatusNotFound)
}

func (h *handler) delete(w http.ResponseWriter, r *http.Request, p string) {
	if h.deleteReports(w, r, p) {
		return
	}
	if h.deleteBlocks(w, r, p) {
		return
	}
	if h.deleteChat(w, r, p) {
		return
	}
	if h.deleteStories(w, r, p) {
		return
	}
	if h.deleteNotices(w, r, p) {
		return
	}
	if h.deleteMedia(w, r, p) {
		return
	}
	w.WriteHeader(http.StatusNotFound)
}

func main() {
	exe, err := os.Executable()
	if err != nil {
		log.Fatal(err)
	}
	rootDir = filepath.Dir(exe)
	if _, err := os.Stat(filepath.Join(rootDir, "public")); err != nil {
		if cwd, err := os.Getwd(); err == nil {
			rootDir = cwd
		}
	}
	publicDir = filepath.Join(rootDir, "public")
	dataDir = filepath.Join(rootDir, "data")
	if d := os.Getenv("DATA_DIR"); d != "" {
		dataDir = d
	}
	dbPath = filepath.Join(dataDir, "rivereye.db")
	appDB, err = initDB()
	if err != nil {
		log.Fatalf("資料庫初始化失敗：%v", err)
	}
	defer appDB.Close()

	port := os.Getenv("PORT")
	if port == "" {
		port = "8472"
	}
	bind := os.Getenv("BIND")
	if bind == "" {
		bind = "127.0.0.1"
	}
	srv := &http.Server{
		Addr:              net.JoinHostPort(bind, port),
		Handler:           &handler{},
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       5 * time.Minute,
		WriteTimeout:      5 * time.Minute,
		IdleTimeout:       time.Minute,
	}
	log.Printf("聽見河唱啟動：http://%s/（後台 /admin）", srv.Addr)
	go govKeep()
	go chatKeep()
	go profileWarm()
	go demoSeed()
	go reportKeep()
	go dailyKeep()
	go weekKeep()
	log.Fatal(srv.ListenAndServe())
}
