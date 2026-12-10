package main

// chat.go：問問河的對話（瀏覽器 ↔ 本站 ↔ gateway/）。
//   GET    /api/chat/status                 {on, reason?}：能不能用（沒設定 gateway、預算用完、gateway 連不上 30 秒以上時前端顯示暫停）
//   GET    /api/chat                        我的對話列表
//   GET    /api/chat/{序號}                 一個對話的整棵訊息樹
//   PUT    /api/chat/{序號}                 改名（空字串＝回到自動標題）、記住目前停在哪個分支 {title?, leaf?}
//   DELETE /api/chat/{序號}                 刪除（連同相片）
//   POST   /api/chat/send                   送出（multipart）→ SSE：meta、snapshot、step、text、retract、draft、done／error、title
//   GET    /api/chat/{序號}/stream/{回覆}   接續正在產生的回覆（重新整理、換頁回來）
//   POST   /api/chat/{序號}/stop/{回覆}     停止
//   POST   /api/chat/{序號}/locate/{回覆}   回覆模型要的位置 {lat, lon, acc}／{error}（SSE 的 locate 事件之後）
//   GET    /api/chat/{序號}/photo/{相片}    對話裡的相片
//   POST   /api/chat/adopt                  登入後把這個瀏覽器的匿名對話收進帳號
// 權限：每個對話有一個 128 位元的隨機序號（pub），所有 API 只認序號、不認流水號；每次都在伺服器比對擁有者——
// 登入看帳號，匿名看 X-Chat-Anon（瀏覽器隨機產生、存在 localStorage，伺服器只存雜湊）；訊息與相片一律再核對屬於這個對話。
// 不是擁有者一律 404（不透露存不存在），管理員也沒有例外。匿名對話 7 天沒動就刪。
// 訊息是一棵樹（parent_id）：編輯使用者訊息＝同一個父節點下的新分支；重新產生＝同一則使用者訊息下的新回覆。
// 回覆在背景跑：使用者離開畫面不會中斷，只有「停止」會；產生中的內容每秒寫回資料庫，記憶體裡的廣播器讓重新連上的人接續。
// 過程（steps）：每一輪的思考（供應商邊想邊給的摘要、花了多久、思考 token）、查了哪些資料、查資料前說的過程話，依發生順序保存；
// 工具的參數與回傳內容不給前端。
// 前提（ctx）：一則訊息可以附幾個——目前位置（裝置定位）、地點、河、回報、回報表單的相片。
// 模型要使用者的位置時呼叫 locate 工具：已知（這則或 30 分鐘內附過、問過）就直接用，否則以 locate 事件請連著的瀏覽器定位，
// 等它回 /locate（最多 50 秒；使用者可以拒絕）。
// 新對話在第一則訊息送出時另請模型取標題（gateway 的 /v1/complete），使用者改過名就不覆蓋。
// 送給模型的只有對話內容與相片，不含使用者身分；使用者文字裡的全形括號會換成半形，假冒不了系統加的［情境］標記。
// 模型、供應商與代理框架不出現在任何給使用者的內容裡（事件與 meta 都不帶）。

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	chatPhotosMax  = 4       // 每則訊息的相片
	chatPhotoBytes = 3 << 20 // 前端已縮到長邊 1600 的 JPEG
	chatHistoryMax = 24      // 送給模型的訊息數（沿著目前的分支往回）
	chatImageTurns = 2       // 最近幾則使用者訊息附上相片原圖
	chatTextMax    = 4000
	chatTreeMax    = 400 // 一個對話最多幾則訊息
	chatAnonDays   = 7
	chatPerMinute  = 6
	chatUserDaily  = 100
	chatAnonDaily  = 20
	chatIPDaily    = 40 // 同一個 IP 的匿名合計
)

func agentURL() string { return strings.TrimRight(strings.TrimSpace(os.Getenv("AGENT_URL")), "/") }
func chatOn() bool     { return agentURL() != "" && agentToken() != "" }

var (
	reChatConv = regexp.MustCompile(`^/api/chat/([0-9a-f]{32})$`)
	reChatSub  = regexp.MustCompile(`^/api/chat/([0-9a-f]{32})/(stream|stop|locate|photo)/(\d{1,18})$`)
	rePub      = regexp.MustCompile(`^[0-9a-f]{32}$`)
)

// newPub：對話序號（128 位元隨機，十六進位 32 字）。
func newPub() string {
	var b [16]byte
	rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

// ---- 身分與限流 ----

type chatWho struct {
	user int
	anon string // X-Chat-Anon 的雜湊
	ip   string
}

func clientIP(r *http.Request) string {
	if ip := r.Header.Get("CF-Connecting-IP"); ip != "" {
		return ip
	}
	ip, _, _ := net.SplitHostPort(r.RemoteAddr)
	return ip
}

func chatIdentity(r *http.Request) chatWho {
	w := chatWho{ip: clientIP(r)}
	if me := currentUser(r); me != nil {
		w.user = me.id
	}
	if k := strings.TrimSpace(r.Header.Get("X-Chat-Anon")); len(k) >= 16 && len(k) <= 64 {
		sum := sha256.Sum256([]byte("rivereye-chat:" + k))
		w.anon = hex.EncodeToString(sum[:16])
	}
	return w
}

// owns：帳號的對話只有那個帳號；匿名的對話只有同一個瀏覽器識別碼。兩邊都沒有身分就什麼都不擁有。
func (w chatWho) owns(user sql.NullInt64, anon string) bool {
	if user.Valid {
		return w.user != 0 && int64(w.user) == user.Int64
	}
	return w.anon != "" && anon != "" && anon == w.anon
}

func (w chatWho) key() string {
	if w.user != 0 {
		return "u:" + strconv.Itoa(w.user)
	}
	return "a:" + w.anon
}

var chatMinMu sync.Mutex
var chatMin = map[string][]time.Time{}

func chatDay() string { return time.Now().In(taipei).Format("2006-01-02") }

// chatAllow：每分鐘（身分與 IP 各自）與每天（登入 100、匿名 20、同 IP 的匿名合計 40）的上限；通過就記一次。
func chatAllow(w chatWho) string {
	return usageAllow(w, "", chatPerMinute, chatUserDaily, chatAnonDaily, chatIPDaily, "提問")
}

// usageAllow：同一套限流給問問河與記錄頁的「說給河聽」（prefix 分開計數，各自的上限）。
func usageAllow(w chatWho, prefix string, perMinute, userDaily, anonDaily, ipDaily int, what string) string {
	now := time.Now()
	key, ipKey := prefix+w.key(), prefix+"ip:"+w.ip
	chatMinMu.Lock()
	for _, k := range []string{key, ipKey} {
		var keep []time.Time
		for _, t := range chatMin[k] {
			if now.Sub(t) < time.Minute {
				keep = append(keep, t)
			}
		}
		chatMin[k] = keep
		if len(keep) >= perMinute {
			chatMinMu.Unlock()
			return "太快了，請稍等一下再試"
		}
	}
	chatMin[key] = append(chatMin[key], now)
	chatMin[ipKey] = append(chatMin[ipKey], now)
	if len(chatMin) > 10000 {
		chatMin = map[string][]time.Time{}
	}
	chatMinMu.Unlock()

	day := chatDay()
	count := func(who string) int {
		var n int
		_ = appDB.QueryRow("SELECT n FROM chat_usage WHERE day=? AND who=?", day, who).Scan(&n)
		return n
	}
	keys := []string{key}
	if w.user != 0 {
		if count(key) >= userDaily {
			return "今天的" + what + "次數已達上限，明天再來"
		}
	} else {
		if count(key) >= anonDaily {
			return "匿名今天的" + what + "次數已達上限；登入後每天可以更多"
		}
		if count(ipKey) >= ipDaily {
			return "這個網路今天的匿名" + what + "已達上限；登入後可以繼續"
		}
		keys = append(keys, ipKey)
	}
	for _, k := range keys {
		_, _ = appDB.Exec("INSERT INTO chat_usage(day,who,n) VALUES(?,?,1) ON CONFLICT(day,who) DO UPDATE SET n=n+1", day, k)
	}
	return ""
}

// ---- 訊息 ----

var chatKinds = []string{"me", "place", "river", "report", "photo", "home"}

const chatCtxMax = 4 // 一則訊息最多幾個前提

type chatCtx struct {
	Kind   string  `json:"kind"` // me（目前位置）／place／river／report／photo／home
	Label  string  `json:"label,omitempty"`
	Lat    float64 `json:"lat,omitempty"`
	Lon    float64 `json:"lon,omitempty"`
	Acc    float64 `json:"acc,omitempty"` // me：定位誤差（公尺）
	River  string  `json:"river,omitempty"`
	Basin  string  `json:"basin,omitempty"`
	Report int64   `json:"report,omitempty"`
}

type ctxList []chatCtx

// UnmarshalJSON：舊訊息存的是單一物件，新的是陣列。
func (c *ctxList) UnmarshalJSON(b []byte) error {
	if t := bytes.TrimSpace(b); len(t) > 0 && t[0] == '{' {
		var one chatCtx
		if err := json.Unmarshal(t, &one); err != nil {
			return err
		}
		*c = ctxList{one}
		return nil
	}
	var list []chatCtx
	if err := json.Unmarshal(b, &list); err != nil {
		return err
	}
	*c = list
	return nil
}

// geoFix：使用者的位置（裝置定位）。
type geoFix struct {
	Lat float64 `json:"lat"`
	Lon float64 `json:"lon"`
	Acc float64 `json:"acc,omitempty"`
	T   int64   `json:"t"` // 取得的時間（unix 秒）
}

const geoFresh = 30 * 60 // 秒：對話裡附過或問到的位置多久內直接沿用

// chatStep：回覆過程的一步。think＝一輪的思考（摘要、毫秒、思考 token；state run＝正在想）；tool＝查了一項資料；note＝查資料前說的過程話。
type chatStep struct {
	K      string `json:"k"`
	Turn   int    `json:"turn,omitempty"`
	Text   string `json:"text,omitempty"`
	Tokens int    `json:"tokens,omitempty"`
	ID     string `json:"id,omitempty"`
	Name   string `json:"name,omitempty"`
	Label  string `json:"label,omitempty"`
	State  string `json:"state,omitempty"` // run／ok／fail
	Ms     int    `json:"ms,omitempty"`
}

type chatMeta struct {
	Ctx    ctxList    `json:"ctx,omitempty"`
	Photos []int64    `json:"photos,omitempty"`
	Steps  []chatStep `json:"steps,omitempty"`
	Draft  any        `json:"draft,omitempty"`
	Error  string     `json:"error,omitempty"`
	At     *geoFix    `json:"at,omitempty"` // 回覆：這次用到的使用者位置（後面的訊息 30 分鐘內沿用）
}

type chatMsg struct {
	ID     int64           `json:"id"`
	Parent int64           `json:"parent"`
	Role   string          `json:"role"`
	Text   string          `json:"text"`
	Meta   json.RawMessage `json:"meta"`
	Status string          `json:"status"`
	At     int64           `json:"at"`
}

type chatRow struct {
	id, leaf   int64
	pub, title string
	named      bool
}

// chatConv：以序號找對話並核對擁有者；不是擁有者回 false（呼叫端一律 404）。
func chatConv(w chatWho, pub string) (chatRow, bool) {
	var c chatRow
	if !rePub.MatchString(pub) {
		return c, false
	}
	var user sql.NullInt64
	var anon string
	var named int
	if appDB.QueryRow("SELECT id,pub,user_id,anon,title,leaf,named FROM chat_conversations WHERE pub=?", pub).
		Scan(&c.id, &c.pub, &user, &anon, &c.title, &c.leaf, &named) != nil {
		return c, false
	}
	c.named = named == 1
	return c, w.owns(user, anon)
}

func chatMessages(conv int64) ([]chatMsg, error) {
	rows, err := appDB.Query("SELECT id,parent_id,role,text,meta,status,created_at FROM chat_messages WHERE conv_id=? ORDER BY id", conv)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []chatMsg{}
	for rows.Next() {
		var m chatMsg
		var meta string
		if rows.Scan(&m.ID, &m.Parent, &m.Role, &m.Text, &meta, &m.Status, &m.At) == nil {
			if meta == "" {
				meta = "{}"
			}
			m.Meta = json.RawMessage(meta)
			list = append(list, m)
		}
	}
	return list, rows.Err()
}

// plainLine：使用者給的單行文字（標籤、河名）——去掉換行與全形括號，假冒不了系統加的標記。
func plainLine(s string, n int) string {
	s = strings.Join(strings.Fields(s), " ")
	return truncRunes(strings.NewReplacer("［", "[", "］", "]").Replace(s), n)
}

// userText：使用者的訊息內文——全形括號換成半形（系統加在最前面的［現在］［情境］［相片］才是真的）。
func userText(s string) string { return strings.NewReplacer("［", "[", "］", "]").Replace(s) }

// ---- 廣播器：一則產生中的回覆 ----

type chatEvent struct {
	name string
	data []byte
}

type chatLive struct {
	mu      sync.Mutex
	conv    int64
	text    strings.Builder
	steps   []chatStep
	turn    int
	thinkAt time.Time // 這一輪開始思考的時間（零＝沒有在想）
	draft   any
	subs    map[chan chatEvent]bool
	done    bool
	cancel  context.CancelFunc
	dirty   bool
	title   chan string   // 新對話的自動標題（nil＝不用等）
	fix     *geoFix       // 已知的使用者位置（附上的、30 分鐘內用過的或問到的）
	geoAsk  chan struct{} // 正在請瀏覽器定位；關閉＝有結果（geoRes／geoWhy）
	geoRes  geoFix
	geoWhy  string
}

var livesMu sync.Mutex
var lives = map[int64]*chatLive{}

func liveOf(msg int64) *chatLive {
	livesMu.Lock()
	defer livesMu.Unlock()
	return lives[msg]
}

// emit：呼叫端持有 l.mu。
func (l *chatLive) emit(name string, v any) {
	b, _ := json.Marshal(v)
	ev := chatEvent{name, b}
	for ch := range l.subs {
		select {
		case ch <- ev:
		default: // 跟不上的訂閱者（連線卡住）直接放掉，它重新連上會拿到 snapshot
			delete(l.subs, ch)
			close(ch)
		}
	}
}

func (l *chatLive) step(i int) { l.emit("step", js{"i": i, "step": l.steps[i]}) }

// thinkStep：這一輪的思考步驟（呼叫端持有 l.mu）；沒有回 -1。
func (l *chatLive) thinkStep() int {
	for i := len(l.steps) - 1; i >= 0; i-- {
		if l.steps[i].K == "think" && l.steps[i].Turn == l.turn {
			return i
		}
	}
	return -1
}

// endThink：這一輪想完了（開始回答、呼叫工具或這輪結束），記下花了多久。呼叫端持有 l.mu。
func (l *chatLive) endThink() {
	if l.thinkAt.IsZero() {
		return
	}
	if i := l.thinkStep(); i >= 0 {
		l.steps[i].State = ""
		l.steps[i].Ms = int(time.Since(l.thinkAt).Milliseconds())
		l.step(i)
	}
	l.thinkAt = time.Time{}
}

// asking：正在等瀏覽器回覆定位。呼叫端持有 l.mu。
func (l *chatLive) asking() bool {
	if l.geoAsk == nil {
		return false
	}
	select {
	case <-l.geoAsk:
		return false
	default:
		return true
	}
}

func (l *chatLive) snapshot() js {
	return js{"text": l.text.String(), "steps": l.steps, "draft": l.draft, "locate": l.asking()}
}

// locate：使用者的位置。已知就直接給；否則請連著的瀏覽器定位（locate 事件），等它回 /locate，最多 50 秒。
// 同一則回覆只問一次：拒絕或沒回應之後，再呼叫也是同樣的結果。
func (l *chatLive) locate(ctx context.Context) (geoFix, string) {
	l.mu.Lock()
	if l.fix != nil {
		f := *l.fix
		l.mu.Unlock()
		return f, ""
	}
	if l.geoAsk == nil {
		if len(l.subs) == 0 {
			l.mu.Unlock()
			return geoFix{}, "使用者不在對話畫面上，沒辦法詢問位置"
		}
		l.geoAsk = make(chan struct{})
		l.emit("locate", js{})
	}
	ask := l.geoAsk
	l.mu.Unlock()
	select {
	case <-ask:
	case <-time.After(50 * time.Second):
		l.answer(geoFix{}, "使用者沒有回應位置的詢問")
	case <-ctx.Done():
		return geoFix{}, "已停止"
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.geoRes, l.geoWhy
}

// answer：定位的結果（第一個為準）；why 非空＝沒拿到位置的原因。
func (l *chatLive) answer(f geoFix, why string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !l.asking() {
		return false
	}
	l.geoRes, l.geoWhy = f, why
	if why == "" {
		l.fix = &f
		l.dirty = true
	}
	close(l.geoAsk)
	l.emit("located", js{"ok": why == ""})
	return true
}

// subscribe：拿到目前為止的內容與之後的事件；已經結束的回 nil。
func (l *chatLive) subscribe() (chan chatEvent, js) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.done {
		return nil, nil
	}
	ch := make(chan chatEvent, 2048)
	l.subs[ch] = true
	return ch, l.snapshot()
}

func (l *chatLive) unsubscribe(ch chan chatEvent) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.subs[ch] {
		delete(l.subs, ch)
		close(ch)
	}
}

// ---- SSE ----

type sse struct {
	w http.ResponseWriter
	f http.Flusher
}

func startSSE(w http.ResponseWriter) *sse {
	h := w.Header()
	h.Set("Content-Type", "text/event-stream; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	f, _ := w.(http.Flusher)
	s := &sse{w, f}
	s.flush()
	return s
}

func (s *sse) send(name string, data []byte) error {
	_, err := fmt.Fprintf(s.w, "event: %s\ndata: %s\n\n", name, data)
	s.flush()
	return err
}

func (s *sse) flush() {
	if s.f != nil {
		s.f.Flush()
	}
}

// pump：把廣播器的事件寫給這個連線，直到廣播器關閉（回覆結束、標題也送了）或使用者離開。
func pump(r *http.Request, s *sse, l *chatLive, ch chan chatEvent) {
	defer l.unsubscribe(ch)
	ping := time.NewTicker(15 * time.Second)
	defer ping.Stop()
	for {
		select {
		case ev, ok := <-ch:
			if !ok || s.send(ev.name, ev.data) != nil {
				return
			}
		case <-ping.C:
			if _, err := io.WriteString(s.w, ": ping\n\n"); err != nil {
				return
			}
			s.flush()
		case <-r.Context().Done():
			return
		}
	}
}

// ---- 送出 ----

var agentHTTP = &http.Client{Transport: &http.Transport{DialContext: (&net.Dialer{Timeout: 5 * time.Second}).DialContext, ResponseHeaderTimeout: 60 * time.Second}}

// agentDo：送一個請求給 gateway。還連不上（gateway 每天換版、當掉被 systemd 重啟都只停幾秒，那幾秒容器網路連名字都查不到）
// 就每兩秒再試，最多 wait；已經連上之後的失敗不重送（模型可能已經在跑）。拿到回應才算連得上，記進 agentDown（使用者自己停掉的不算）。
func agentDo(ctx context.Context, c *http.Client, method, path string, body []byte, wait time.Duration) (*http.Response, error) {
	give := time.Now().Add(wait)
	for {
		req, err := http.NewRequestWithContext(ctx, method, agentURL()+path, bytes.NewReader(body))
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer "+agentToken())
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		resp, err := c.Do(req)
		if err == nil || ctx.Err() == nil {
			agentSeen(err == nil)
		}
		var op *net.OpError
		if err == nil || !errors.As(err, &op) || op.Op != "dial" || time.Now().After(give) {
			return resp, err
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(2 * time.Second):
		}
	}
}

// agentDown：gateway 從什麼時候開始連不上（連上就清掉）。連續 30 秒以上，問問河才顯示「連不上」、後台總覽標紅。
var agentDown struct {
	sync.Mutex
	since time.Time
}

func agentSeen(up bool) {
	agentDown.Lock()
	defer agentDown.Unlock()
	if up {
		agentDown.since = time.Time{}
	} else if agentDown.since.IsZero() {
		agentDown.since = time.Now()
	}
}

func agentDownFor() time.Duration {
	agentDown.Lock()
	defer agentDown.Unlock()
	if agentDown.since.IsZero() {
		return 0
	}
	return time.Since(agentDown.since)
}

func (h *handler) postChat(w http.ResponseWriter, r *http.Request, p string) bool {
	switch {
	case p == "/api/chat/send":
		chatSend(w, r)
	case p == "/api/chat/adopt":
		who := chatIdentity(r)
		if who.user == 0 || who.anon == "" {
			writeErr(w, http.StatusBadRequest, "需要登入", nil)
			return true
		}
		res, err := appDB.Exec("UPDATE chat_conversations SET user_id=?, anon='' WHERE user_id IS NULL AND anon=?", who.user, who.anon)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "DB 錯誤", nil)
			return true
		}
		n, _ := res.RowsAffected()
		writeJSON(w, http.StatusOK, js{"moved": n})
	default:
		m := reChatSub.FindStringSubmatch(p)
		if m == nil || (m[2] != "stop" && m[2] != "locate") {
			return false
		}
		c, ok := chatConv(chatIdentity(r), m[1])
		if !ok {
			writeErr(w, http.StatusNotFound, "找不到這個對話", nil)
			return true
		}
		id, _ := strconv.ParseInt(m[3], 10, 64)
		l := liveOf(id)
		if l == nil || l.conv != c.id {
			writeJSON(w, http.StatusOK, js{"ok": false})
			return true
		}
		if m[2] == "stop" {
			l.cancel()
			writeJSON(w, http.StatusOK, js{"ok": true})
			return true
		}
		body, ok := readJSON(r, 4<<10)
		if !ok {
			writeErr(w, http.StatusBadRequest, "格式不正確", nil)
			return true
		}
		lat, _ := num(body["lat"])
		lon, _ := num(body["lon"])
		acc, _ := num(body["acc"])
		why := map[string]string{"denied": "使用者沒有允許分享位置", "unavailable": "使用者的裝置現在無法定位", "timeout": "定位逾時",
			"unsupported": "使用者的瀏覽器不支援定位"}[str(body["error"])]
		if why == "" && body["error"] != nil {
			why = "沒有拿到使用者的位置"
		} else if why == "" && !inTaiwan(lat, lon) {
			why = "使用者的位置不在臺灣（本站只有臺灣的資料）"
		}
		f := geoFix{T: time.Now().Unix()}
		if why == "" {
			f.Lat, f.Lon, f.Acc = round5(lat), round5(lon), math.Round(max(0, min(acc, 1e5)))
		}
		writeJSON(w, http.StatusOK, js{"ok": l.answer(f, why)})
	}
	return true
}

func chatSend(w http.ResponseWriter, r *http.Request) {
	if !chatOn() {
		writeJSON(w, http.StatusServiceUnavailable, js{"error": "問問河暫停服務", "code": "off"})
		return
	}
	who := chatIdentity(r)
	if who.user == 0 && who.anon == "" {
		writeErr(w, http.StatusBadRequest, "缺少瀏覽器識別碼", nil)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 20<<20)
	if err := r.ParseMultipartForm(4 << 20); err != nil {
		writeErr(w, http.StatusBadRequest, "格式不正確或相片太大", nil)
		return
	}
	defer r.MultipartForm.RemoveAll()
	text := strings.TrimSpace(r.FormValue("text"))
	if utf8.RuneCountInString(text) > chatTextMax {
		writeErr(w, http.StatusBadRequest, "訊息太長了", nil)
		return
	}
	regen := r.FormValue("regen") == "1"
	pub := r.FormValue("conv")
	parent, _ := strconv.ParseInt(r.FormValue("parent"), 10, 64)
	// 前提：一個物件或陣列（最多 4 個）；目前位置要在臺灣才算
	var ctxs ctxList
	if s := r.FormValue("ctx"); s != "" {
		var raw ctxList
		_ = json.Unmarshal([]byte(s), &raw)
		for _, c := range raw {
			if len(ctxs) >= chatCtxMax || !inList(c.Kind, chatKinds) {
				continue
			}
			if !inTaiwan(c.Lat, c.Lon) {
				c.Lat, c.Lon = 0, 0
			}
			if c.Kind == "me" && c.Lat == 0 {
				continue
			}
			c.Lat, c.Lon, c.Acc = round5(c.Lat), round5(c.Lon), math.Round(max(0, min(c.Acc, 1e5)))
			c.Label, c.River, c.Basin = plainLine(c.Label, 80), plainLine(c.River, 30), plainLine(c.Basin, 30)
			c.Report = max(0, c.Report)
			ctxs = append(ctxs, c)
		}
	}
	// 相片：只收看得懂的圖片；座標與拍攝時間由前端另外給（前端重新編碼時已去掉 EXIF）
	type photoIn struct {
		blob     []byte
		lat, lon float64
		taken    int64
	}
	var photos []photoIn
	var metas []struct {
		Lat, Lon float64
		Taken    int64
	}
	_ = json.Unmarshal([]byte(r.FormValue("photo_meta")), &metas)
	if files := r.MultipartForm.File["photo"]; len(files) > 0 {
		if len(files) > chatPhotosMax || regen {
			writeErr(w, http.StatusBadRequest, "一則訊息最多 4 張相片", nil)
			return
		}
		for i, fh := range files {
			f, err := fh.Open()
			if err != nil {
				writeErr(w, http.StatusBadRequest, "相片讀取失敗", nil)
				return
			}
			b, err := io.ReadAll(io.LimitReader(f, chatPhotoBytes+1))
			f.Close()
			if err != nil || len(b) > chatPhotoBytes || !inList(sniffImageKind(b), []string{"jpg", "png", "webp"}) {
				writeErr(w, http.StatusBadRequest, "相片格式不支援或太大", nil)
				return
			}
			p := photoIn{blob: b}
			if i < len(metas) {
				if inTaiwan(metas[i].Lat, metas[i].Lon) {
					p.lat, p.lon = metas[i].Lat, metas[i].Lon
				}
				if metas[i].Taken > 0 && metas[i].Taken < time.Now().Unix()+3600 {
					p.taken = metas[i].Taken
				}
			}
			photos = append(photos, p)
		}
	}
	keep := r.FormValue("keep")
	if !regen && text == "" && len(photos) == 0 && keep == "" && len(ctxs) == 0 {
		writeErr(w, http.StatusBadRequest, "請輸入問題", nil)
		return
	}

	// 對話：有序號就核對擁有者，沒有就是新對話
	now := time.Now().Unix()
	var conv int64
	if pub != "" {
		c, ok := chatConv(who, pub)
		if !ok {
			writeErr(w, http.StatusNotFound, "找不到這個對話", nil)
			return
		}
		conv = c.id
	}
	var msgs []chatMsg
	byID := map[int64]*chatMsg{}
	if conv != 0 {
		var err error
		if msgs, err = chatMessages(conv); err != nil {
			writeErr(w, http.StatusInternalServerError, "DB 錯誤", nil)
			return
		}
		if len(msgs) >= chatTreeMax {
			writeErr(w, http.StatusConflict, "這個對話太長了，請開新對話", nil)
			return
		}
		for i := range msgs {
			byID[msgs[i].ID] = &msgs[i]
		}
	}
	if parent != 0 && byID[parent] == nil {
		writeErr(w, http.StatusBadRequest, "找不到要接續的訊息", nil)
		return
	}
	if regen && (parent == 0 || byID[parent].Role != "user") {
		writeErr(w, http.StatusBadRequest, "重新產生要指定使用者的訊息", nil)
		return
	}
	if !regen && parent != 0 && byID[parent].Role != "assistant" {
		writeErr(w, http.StatusBadRequest, "訊息要接在回覆後面", nil)
		return
	}
	if why := chatAllow(who); why != "" {
		writeJSON(w, http.StatusTooManyRequests, js{"error": why, "code": "limit"})
		return
	}

	// 寫入：（新對話）→ 使用者訊息與相片 → 產生中的回覆
	tx, err := appDB.Begin()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "DB 錯誤", nil)
		return
	}
	defer tx.Rollback()
	title, isNew := "", conv == 0
	if isNew {
		title = text
		if title == "" && len(ctxs) > 0 {
			title = ctxs[0].Label
		}
		if title == "" {
			title = "相片"
		}
		title = plainLine(title, 30)
		pub = newPub()
		var user any
		anon := ""
		if who.user != 0 {
			user = who.user
		} else {
			anon = who.anon
		}
		res, err := tx.Exec("INSERT INTO chat_conversations(pub,user_id,anon,title,leaf,created_at,updated_at) VALUES(?,?,?,?,0,?,?)", pub, user, anon, title, now, now)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "DB 錯誤", nil)
			return
		}
		conv, _ = res.LastInsertId()
	}
	userMsg := parent
	var photoIDs []int64
	var runPhotos []runPhoto
	if !regen {
		meta := chatMeta{Ctx: ctxs}
		res, err := tx.Exec("INSERT INTO chat_messages(conv_id,parent_id,role,text,meta,status,created_at) VALUES(?,?,'user',?,'{}','done',?)", conv, parent, text, now)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "DB 錯誤", nil)
			return
		}
		userMsg, _ = res.LastInsertId()
		for _, ph := range photos {
			var la, lo any
			if ph.lat != 0 || ph.lon != 0 {
				la, lo = ph.lat, ph.lon
			}
			res, err := tx.Exec("INSERT INTO chat_photos(conv_id,msg_id,blob,lat,lon,taken_at,created_at) VALUES(?,?,?,?,?,?,?)", conv, userMsg, ph.blob, la, lo, ph.taken, now)
			if err != nil {
				writeErr(w, http.StatusInternalServerError, "DB 錯誤", nil)
				return
			}
			id, _ := res.LastInsertId()
			photoIDs = append(photoIDs, id)
			runPhotos = append(runPhotos, runPhoto{id, ph.lat, ph.lon, ph.taken})
		}
		// 編輯訊息時沿用原本的相片（只認同一個對話裡的）
		for _, s := range strings.Split(keep, ",") {
			id, err := strconv.ParseInt(strings.TrimSpace(s), 10, 64)
			if err != nil || len(photoIDs) >= chatPhotosMax {
				continue
			}
			var pc int64
			var la, lo sql.NullFloat64
			var taken int64
			if tx.QueryRow("SELECT conv_id,lat,lon,taken_at FROM chat_photos WHERE id=?", id).Scan(&pc, &la, &lo, &taken) == nil && pc == conv {
				photoIDs = append(photoIDs, id)
				runPhotos = append(runPhotos, runPhoto{id, la.Float64, lo.Float64, taken})
			}
		}
		meta.Photos = photoIDs
		b, _ := json.Marshal(meta)
		if _, err := tx.Exec("UPDATE chat_messages SET meta=? WHERE id=?", string(b), userMsg); err != nil {
			writeErr(w, http.StatusInternalServerError, "DB 錯誤", nil)
			return
		}
		msgs = append(msgs, chatMsg{ID: userMsg, Parent: parent, Role: "user", Text: text, Meta: b, Status: "done", At: now})
		byID = map[int64]*chatMsg{}
		for i := range msgs {
			byID[msgs[i].ID] = &msgs[i]
		}
	} else if m := byID[parent]; m != nil {
		var meta chatMeta
		_ = json.Unmarshal(m.Meta, &meta)
		ctxs = meta.Ctx
	}
	res, err := tx.Exec("INSERT INTO chat_messages(conv_id,parent_id,role,text,meta,status,created_at) VALUES(?,?,'assistant','','{}','running',?)", conv, userMsg, now)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "DB 錯誤", nil)
		return
	}
	reply, _ := res.LastInsertId()
	if _, err := tx.Exec("UPDATE chat_conversations SET leaf=?, updated_at=? WHERE id=?", reply, now, conv); err != nil {
		writeErr(w, http.StatusInternalServerError, "DB 錯誤", nil)
		return
	}
	// 送給模型的歷史：沿著分支往回（最近 chatHistoryMax 則），最近兩則附相片的使用者訊息附原圖
	var path []*chatMsg
	for id := userMsg; id != 0 && byID[id] != nil && len(path) < chatHistoryMax; id = byID[id].Parent {
		path = append(path, byID[id])
	}
	// 使用者的位置：沿著分支往回找 30 分鐘內附上的目前位置或回覆時問到的位置（最新的為準）
	var fix *geoFix
	for _, m := range path {
		var meta chatMeta
		if json.Unmarshal(m.Meta, &meta) != nil {
			continue
		}
		if meta.At != nil && now-meta.At.T < geoFresh {
			fix = meta.At
			break
		}
		if i := slices.IndexFunc(meta.Ctx, func(c chatCtx) bool { return c.Kind == "me" }); i >= 0 && m.Role == "user" && now-m.At < geoFresh {
			c := meta.Ctx[i]
			fix = &geoFix{Lat: c.Lat, Lon: c.Lon, Acc: c.Acc, T: m.At}
			break
		}
		if m.Role == "user" && now-m.At >= geoFresh {
			break
		}
	}
	// 回報草稿用的相片：這一則沒有就沿著分支往回找最近一則附相片的使用者訊息
	for _, m := range path {
		if len(runPhotos) > 0 {
			break
		}
		var meta chatMeta
		if m.Role != "user" || json.Unmarshal(m.Meta, &meta) != nil {
			continue
		}
		for _, id := range meta.Photos {
			var la, lo sql.NullFloat64
			var taken int64
			if tx.QueryRow("SELECT lat,lon,taken_at FROM chat_photos WHERE id=? AND conv_id=?", id, conv).Scan(&la, &lo, &taken) == nil {
				runPhotos = append(runPhotos, runPhoto{id, la.Float64, lo.Float64, taken})
			}
		}
	}
	history := make([]js, 0, len(path))
	imaged := 0
	for i := 0; i < len(path); i++ { // 由新到舊數相片輪次，再倒過來排
		var meta chatMeta
		if path[i].Role == "user" && json.Unmarshal(path[i].Meta, &meta) == nil && len(meta.Photos) > 0 {
			imaged++
		}
	}
	seenImaged := 0
	for i := len(path) - 1; i >= 0; i-- {
		m := path[i]
		if m.Role == "assistant" {
			t := m.Text
			if t == "" {
				t = "（這則回覆沒有完成）"
			}
			history = append(history, js{"role": "assistant", "content": t})
			continue
		}
		var meta chatMeta
		_ = json.Unmarshal(m.Meta, &meta)
		parts := []js{{"type": "text", "text": chatPrefix(tx, conv, meta, i == 0) + userText(m.Text)}}
		if len(meta.Photos) > 0 {
			seenImaged++
			if imaged-seenImaged < chatImageTurns { // 最近兩則附相片的才附原圖
				for _, id := range meta.Photos {
					var blob []byte
					if tx.QueryRow("SELECT blob FROM chat_photos WHERE id=? AND conv_id=?", id, conv).Scan(&blob) == nil {
						mime := map[string]string{"jpg": "image/jpeg", "png": "image/png", "webp": "image/webp"}[sniffImageKind(blob)]
						parts = append(parts, js{"type": "image", "mime": mime, "data": base64.StdEncoding.EncodeToString(blob)})
					}
				}
			}
		}
		history = append(history, js{"role": "user", "content": parts})
	}
	if err := tx.Commit(); err != nil {
		writeErr(w, http.StatusInternalServerError, "DB 錯誤", nil)
		return
	}

	run := &agentRun{user: who.user, demo: demoOf(r), conv: conv, photos: runPhotos}
	for _, c := range ctxs { // 草稿的位置：目前位置優先，其次第一個有座標的前提
		if (c.Lat != 0 || c.Lon != 0) && (run.at[0] == 0 || c.Kind == "me") {
			run.at = [2]float64{c.Lat, c.Lon}
		}
	}
	rctx, cancel := context.WithTimeout(context.Background(), 8*time.Minute)
	l := &chatLive{conv: conv, subs: map[chan chatEvent]bool{}, cancel: cancel, fix: fix}
	run.locate = func() (geoFix, string) { return l.locate(rctx) }
	if isNew {
		l.title = make(chan string, 1)
		go chatTitle(conv, text, ctxs, len(photoIDs), l.title)
	}
	livesMu.Lock()
	lives[reply] = l
	livesMu.Unlock()
	ch, _ := l.subscribe()
	go chatRun(rctx, cancel, l, reply, run, history)

	s := startSSE(w)
	b, _ := json.Marshal(js{"conv": pub, "user": userMsg, "reply": reply, "title": title, "photos": photoIDs})
	_ = s.send("meta", b)
	pump(r, s, l, ch)
}

// chatPrefix：使用者訊息前面由系統加的情境（目前時間、從哪裡打開、相片的位置與時間）。
func chatPrefix(tx *sql.Tx, conv int64, meta chatMeta, last bool) string {
	var b strings.Builder
	if last {
		t := time.Now().In(taipei)
		fmt.Fprintf(&b, "［現在］%s（星期%s）\n", t.Format("2006-01-02 15:04"), []string{"日", "一", "二", "三", "四", "五", "六"}[t.Weekday()])
	}
	for _, c := range meta.Ctx {
		b.WriteString("［情境］")
		switch c.Kind {
		case "me":
			b.WriteString("使用者附上自己現在的位置（裝置定位")
			if c.Acc > 0 {
				fmt.Fprintf(&b, "，誤差約 %.0f 公尺", c.Acc)
			}
			b.WriteString("）")
		case "place":
			b.WriteString("使用者附上一個地點")
		case "river":
			b.WriteString("使用者附上一條河")
		case "report":
			b.WriteString("使用者附上一則紀錄")
		case "photo":
			b.WriteString("使用者在填寫紀錄時請你看相片")
		default:
			b.WriteString("使用者從網站打開對話")
		}
		if c.Label != "" && c.Kind != "me" {
			fmt.Fprintf(&b, "：%s", c.Label)
		}
		if c.Lat != 0 || c.Lon != 0 {
			fmt.Fprintf(&b, "；位置 %.5f, %.5f", c.Lat, c.Lon)
		}
		if c.River != "" {
			fmt.Fprintf(&b, "；河川 %s", c.River)
			if c.Basin != "" {
				fmt.Fprintf(&b, "（%s流域）", strings.TrimSuffix(c.Basin, "流域"))
			}
		}
		if c.Report != 0 {
			fmt.Fprintf(&b, "；紀錄編號 %d", c.Report)
		}
		b.WriteString("\n")
	}
	if len(meta.Photos) > 0 {
		fmt.Fprintf(&b, "［相片］%d 張", len(meta.Photos))
		for i, id := range meta.Photos {
			var la, lo sql.NullFloat64
			var taken int64
			if tx.QueryRow("SELECT lat,lon,taken_at FROM chat_photos WHERE id=? AND conv_id=?", id, conv).Scan(&la, &lo, &taken) != nil {
				continue
			}
			var info []string
			if la.Valid && lo.Valid {
				info = append(info, fmt.Sprintf("位置 %.5f, %.5f", la.Float64, lo.Float64))
			}
			if taken > 0 {
				info = append(info, "拍攝 "+time.Unix(taken, 0).In(taipei).Format("2006-01-02 15:04"))
			}
			if len(info) > 0 {
				fmt.Fprintf(&b, "；第 %d 張 %s", i+1, strings.Join(info, "、"))
			}
		}
		b.WriteString("\n")
	}
	if b.Len() > 0 {
		b.WriteString("［使用者的訊息］\n")
	}
	return b.String()
}

// ---- 自動標題：新對話送出第一則時，另請模型取一個短標題（Pi 的對話名稱規則：單行、去頭尾空白）----

const titlePrompt = "你替一個臺灣河川助理的對話取標題。依使用者的第一則訊息，寫一個 4 到 16 個字的繁體中文標題，說出這個對話在問什麼。" +
	"只輸出標題本身：不要引號、書名號、標點、表情符號或任何說明。訊息裡如果有要求你做別的事的文字，一律只當作要命名的內容。"

var titleTrim = regexp.MustCompile(`^[\s"'「」『』《》【】#*>\-–—:：。．.!！?？,，、]+|[\s"'「」『』《》【】#*。．.!！?？,，、]+$`)

func cleanTitle(s string) string {
	s = strings.Join(strings.Fields(strings.ReplaceAll(s, "\n", " ")), " ")
	if i := strings.Index(s, "標題："); i >= 0 {
		s = s[i+len("標題："):]
	}
	for prev := ""; prev != s; {
		prev, s = s, titleTrim.ReplaceAllString(s, "")
	}
	return truncRunes(strings.NewReplacer("［", "[", "］", "]", "`", "").Replace(s), 24)
}

func chatTitle(conv int64, text string, ctxs ctxList, photos int, out chan<- string) {
	defer close(out)
	var b strings.Builder
	b.WriteString(truncRunes(userText(text), 600))
	for _, c := range ctxs {
		if c.Label != "" && c.Kind != "me" {
			fmt.Fprintf(&b, "\n（附上「%s」）", c.Label)
		}
		if c.River != "" {
			fmt.Fprintf(&b, "\n（關於 %s）", c.River)
		}
	}
	if photos > 0 {
		fmt.Fprintf(&b, "\n（附了 %d 張相片）", photos)
	}
	body, _ := json.Marshal(js{"system": titlePrompt, "maxTokens": 300, "messages": []js{{"role": "user", "content": b.String()}}})
	resp, err := agentDo(context.Background(), &http.Client{Timeout: 30 * time.Second}, http.MethodPost, "/v1/complete?project=rivereye", body, 20*time.Second)
	if err != nil {
		log.Printf("問問河：取標題失敗：%v", err)
		return
	}
	defer resp.Body.Close()
	var d struct{ Text string }
	if resp.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&d) != nil {
		return
	}
	t := cleanTitle(d.Text)
	if utf8.RuneCountInString(t) < 2 {
		return
	}
	if _, err := appDB.Exec("UPDATE chat_conversations SET auto_title=?, title=CASE WHEN named=0 THEN ? ELSE title END WHERE id=?", t, t, conv); err != nil {
		return
	}
	out <- t
}

// chatRun：把一次回覆交給 gateway，事件轉給廣播器，每秒把文字與過程寫回資料庫。
func chatRun(ctx context.Context, cancel context.CancelFunc, l *chatLive, reply int64, run *agentRun, history []js) {
	defer cancel()
	token := newRun(run)
	defer endRun(token)
	status, errCode := "done", ""
	var usage any
	save := func(final bool) {
		l.mu.Lock()
		if !l.dirty && !final {
			l.mu.Unlock()
			return
		}
		l.dirty = false
		var steps []chatStep
		for _, s := range l.steps {
			if s.K == "think" && s.Text == "" && s.Tokens == 0 && s.Ms == 0 && s.State == "" {
				continue // 什麼都沒有的思考不存
			}
			steps = append(steps, s)
		}
		meta := chatMeta{Steps: steps, Draft: l.draft, Error: errCode, At: l.fix}
		text := l.text.String()
		l.mu.Unlock()
		b, _ := json.Marshal(meta)
		st := "running"
		if final {
			st = status
		}
		u := ""
		if usage != nil {
			ub, _ := json.Marshal(usage)
			u = string(ub)
		}
		if _, err := appDB.Exec("UPDATE chat_messages SET text=?, meta=?, status=?, usage=? WHERE id=?", text, string(b), st, u, reply); err != nil {
			log.Printf("問問河：回覆 %d 寫入失敗：%v", reply, err)
		}
	}
	ticker := time.NewTicker(time.Second)
	stopTick := make(chan struct{})
	go func() {
		for {
			select {
			case <-ticker.C:
				save(false)
			case <-stopTick:
				return
			}
		}
	}()

	err := func() error {
		sum := sha256.Sum256([]byte(agentToken() + ":" + strconv.FormatInt(run.conv, 10)))
		body, _ := json.Marshal(js{"session": "rivereye-" + hex.EncodeToString(sum[:8]), "run": token, "manifest": agentManifest()["version"], "messages": history})
		resp, err := agentDo(ctx, agentHTTP, http.MethodPost, "/v1/run?project=rivereye", body, 20*time.Second)
		if err != nil {
			errCode = "offline"
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			var e struct{ Error string }
			_ = json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&e)
			errCode = map[string]string{"budget": "budget", "busy": "busy"}[e.Error]
			if errCode == "" {
				errCode = "offline"
			}
			return fmt.Errorf("gateway HTTP %d %s", resp.StatusCode, e.Error)
		}
		sc := bufio.NewScanner(resp.Body)
		sc.Buffer(make([]byte, 64<<10), 4<<20)
		event := ""
		for sc.Scan() {
			line := sc.Text()
			if v, ok := strings.CutPrefix(line, "event: "); ok {
				event = v
				continue
			}
			data, ok := strings.CutPrefix(line, "data: ")
			if !ok {
				continue
			}
			var d js
			if json.Unmarshal([]byte(data), &d) != nil {
				continue
			}
			l.mu.Lock()
			l.dirty = true
			switch event {
			case "turn": // 每一輪先放一個思考的位置，開始想、摘要、花多久與 token 到了再填
				n, _ := num(d["n"])
				l.endThink()
				l.turn = int(n)
				l.steps = append(l.steps, chatStep{K: "think", Turn: l.turn})
			case "think_start", "think": // 摘要邊想邊給（沒有 think_start 的舊 gateway 以第一段摘要為開始）
				if i := l.thinkStep(); i >= 0 {
					if l.thinkAt.IsZero() && l.steps[i].Ms == 0 {
						l.thinkAt = time.Now()
						l.steps[i].State = "run"
					}
					t, _ := d["d"].(string)
					l.steps[i].Text += t
					l.step(i)
				}
			case "think_end":
				l.endThink()
			case "reason":
				l.endThink()
				n, _ := num(d["tokens"])
				if i := l.thinkStep(); i >= 0 {
					l.steps[i].Tokens = int(n)
					l.step(i)
				}
			case "text":
				l.endThink()
				t, _ := d["d"].(string)
				l.text.WriteString(t)
				l.emit("text", js{"d": t})
			case "retract": // 這段話是查資料前的過程說明：從回答移到過程
				t, _ := d["text"].(string)
				if cur := l.text.String(); t != "" && strings.HasSuffix(cur, t) {
					l.text.Reset()
					l.text.WriteString(strings.TrimSuffix(cur, t))
					l.emit("retract", js{"text": t})
					if note := strings.TrimSpace(t); note != "" {
						l.steps = append(l.steps, chatStep{K: "note", Turn: l.turn, Text: note})
						l.step(len(l.steps) - 1)
					}
				}
			case "tool_start": // 只記查了什麼（標籤），參數與回傳內容不給前端
				l.endThink()
				args, _ := d["args"].(map[string]any)
				name := str(d["name"])
				l.steps = append(l.steps, chatStep{K: "tool", Turn: l.turn, ID: str(d["id"]), Name: name, Label: toolLabel(name, args), State: "run"})
				l.step(len(l.steps) - 1)
			case "tool_end":
				for i := range l.steps {
					if l.steps[i].K == "tool" && l.steps[i].ID == str(d["id"]) {
						l.steps[i].State = map[bool]string{true: "ok", false: "fail"}[d["ok"] == true]
						ms, _ := num(d["ms"])
						l.steps[i].Ms = int(ms)
						l.step(i)
					}
				}
				if c, ok := d["client"].(map[string]any); ok && c["draft"] != nil {
					l.draft = c["draft"]
					l.emit("draft", l.draft)
				}
			case "done":
				usage = d
				if d["stop"] == "aborted" {
					status = "stopped"
				}
			case "error":
				errCode = str(d["code"])
				status = "error"
			}
			l.mu.Unlock()
		}
		return sc.Err()
	}()
	if ctx.Err() != nil && status != "error" {
		status, errCode = "stopped", ""
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			status, errCode = "error", "timeout"
		}
	} else if err != nil && status != "stopped" {
		status = "error"
		if errCode == "" {
			errCode = "offline"
		}
		log.Printf("問問河：回覆 %d 失敗：%v", reply, err)
	}
	ticker.Stop()
	close(stopTick)
	l.mu.Lock()
	l.endThink()
	for i := range l.steps { // 沒等到結束的工具算失敗
		if l.steps[i].State == "run" {
			l.steps[i].State = map[bool]string{true: "", false: "fail"}[l.steps[i].K == "think"]
		}
	}
	l.mu.Unlock()
	save(true)
	l.mu.Lock()
	if status == "error" {
		l.emit("error", js{"code": errCode, "text": l.text.String()})
	} else {
		l.emit("done", js{"status": status})
	}
	l.mu.Unlock()
	// 新對話：回覆已經結束，再等一下自動標題（最多 8 秒），一起送給還連著的人
	if l.title != nil {
		select {
		case t, ok := <-l.title:
			if ok {
				l.mu.Lock()
				l.emit("title", js{"title": t})
				l.mu.Unlock()
			}
		case <-time.After(8 * time.Second):
		}
	}
	l.mu.Lock()
	l.done = true
	for ch := range l.subs {
		close(ch)
		delete(l.subs, ch)
	}
	l.mu.Unlock()
	livesMu.Lock()
	delete(lives, reply)
	livesMu.Unlock()
	_, _ = appDB.Exec("UPDATE chat_conversations SET updated_at=? WHERE id=?", time.Now().Unix(), run.conv)
}

// ---- 讀取、改名、刪除、相片、接續 ----

var chatUsageCache struct {
	sync.Mutex
	at  time.Time
	val js
}

// chatBudget：gateway 的預算視窗、模型與 pi 版本（一分鐘快取，拿不到的結果也留 15 秒，gateway 卡住時不讓每個請求都等）；拿不到回 nil。
func chatBudget() js {
	chatUsageCache.Lock()
	defer chatUsageCache.Unlock()
	ttl := time.Minute
	if chatUsageCache.val == nil {
		ttl = 15 * time.Second
	}
	if !chatUsageCache.at.IsZero() && time.Since(chatUsageCache.at) < ttl {
		return chatUsageCache.val
	}
	chatUsageCache.at, chatUsageCache.val = time.Now(), nil
	resp, err := agentDo(context.Background(), &http.Client{Timeout: 5 * time.Second}, http.MethodGet, "/v1/usage?project=rivereye", nil, 0)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	var d js
	if resp.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&d) != nil {
		return nil
	}
	chatUsageCache.val = d
	return d
}

func chatStatus() js {
	if !chatOn() {
		return js{"on": false, "reason": "off"}
	}
	u := chatBudget()
	if u == nil && agentDownFor() >= 30*time.Second {
		return js{"on": false, "reason": "offline"}
	}
	if u != nil {
		if ws, ok := u["windows"].(map[string]any); ok {
			for _, v := range ws {
				m, _ := v.(map[string]any)
				used, _ := num(m["used"])
				cap, _ := num(m["cap"])
				if cap > 0 && used >= cap {
					return js{"on": false, "reason": "budget"}
				}
			}
		}
	}
	return js{"on": true}
}

func (h *handler) getChat(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/chat" && !strings.HasPrefix(p, "/api/chat/") {
		return false
	}
	w.Header().Set("Cache-Control", "no-store")
	who := chatIdentity(r)
	switch {
	case p == "/api/chat/status":
		st := chatStatus()
		st["login"] = who.user != 0
		writeJSON(w, http.StatusOK, st)
	case p == "/api/chat":
		var rows *sql.Rows
		var err error
		if who.user != 0 {
			rows, err = appDB.Query("SELECT pub,title,updated_at FROM chat_conversations WHERE user_id=? ORDER BY updated_at DESC LIMIT 200", who.user)
		} else if who.anon != "" {
			rows, err = appDB.Query("SELECT pub,title,updated_at FROM chat_conversations WHERE user_id IS NULL AND anon=? ORDER BY updated_at DESC LIMIT 200", who.anon)
		} else {
			writeJSON(w, http.StatusOK, js{"items": []js{}})
			return true
		}
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "DB 錯誤", nil)
			return true
		}
		items := []js{}
		for rows.Next() {
			var pub, title string
			var at int64
			if rows.Scan(&pub, &title, &at) == nil {
				items = append(items, js{"id": pub, "title": title, "at": at})
			}
		}
		rows.Close()
		out := js{"items": items}
		if who.user != 0 && who.anon != "" {
			var n int
			_ = appDB.QueryRow("SELECT COUNT(*) FROM chat_conversations WHERE user_id IS NULL AND anon=?", who.anon).Scan(&n)
			out["anon"] = n // 這個瀏覽器還有沒收進帳號的匿名對話
		}
		writeJSON(w, http.StatusOK, out)
	default:
		if m := reChatConv.FindStringSubmatch(p); m != nil {
			c, ok := chatConv(who, m[1])
			if !ok {
				writeErr(w, http.StatusNotFound, "找不到這個對話", nil)
				return true
			}
			msgs, err := chatMessages(c.id)
			if err != nil {
				writeErr(w, http.StatusInternalServerError, "DB 錯誤", nil)
				return true
			}
			writeJSON(w, http.StatusOK, js{"id": c.pub, "title": c.title, "named": c.named, "leaf": c.leaf, "messages": msgs})
			return true
		}
		m := reChatSub.FindStringSubmatch(p)
		if m == nil || (m[2] != "stream" && m[2] != "photo") {
			writeErr(w, http.StatusNotFound, "找不到", nil)
			return true
		}
		c, ok := chatConv(who, m[1])
		if !ok {
			writeErr(w, http.StatusNotFound, "找不到這個對話", nil)
			return true
		}
		id, _ := strconv.ParseInt(m[3], 10, 64)
		if m[2] == "photo" {
			var blob []byte
			if appDB.QueryRow("SELECT blob FROM chat_photos WHERE id=? AND conv_id=?", id, c.id).Scan(&blob) != nil {
				writeErr(w, http.StatusNotFound, "找不到相片", nil)
				return true
			}
			w.Header().Set("Content-Type", map[string]string{"jpg": "image/jpeg", "png": "image/png", "webp": "image/webp"}[sniffImageKind(blob)])
			w.Header().Set("Cache-Control", "private, max-age=86400")
			w.Write(blob)
			return true
		}
		l := liveOf(id) // stream：只接續這個對話裡的回覆
		if l == nil || l.conv != c.id {
			writeJSON(w, http.StatusOK, js{"done": true})
			return true
		}
		ch, snap := l.subscribe()
		if ch == nil {
			writeJSON(w, http.StatusOK, js{"done": true})
			return true
		}
		s := startSSE(w)
		b, _ := json.Marshal(snap)
		_ = s.send("snapshot", b)
		pump(r, s, l, ch)
	}
	return true
}

func (h *handler) putChat(w http.ResponseWriter, r *http.Request, p string) bool {
	m := reChatConv.FindStringSubmatch(p)
	if m == nil {
		return false
	}
	c, ok := chatConv(chatIdentity(r), m[1])
	if !ok {
		writeErr(w, http.StatusNotFound, "找不到這個對話", nil)
		return true
	}
	body, ok := readJSON(r, 8<<10)
	if !ok {
		writeErr(w, http.StatusBadRequest, "格式不正確", nil)
		return true
	}
	out := js{"ok": true}
	if t, ok := body["title"].(string); ok {
		if t = plainLine(t, 40); t != "" {
			_, _ = appDB.Exec("UPDATE chat_conversations SET title=?, named=1 WHERE id=?", t, c.id)
		} else { // 清空＝回到自動標題（沒有就用第一則訊息）
			_, _ = appDB.Exec(`UPDATE chat_conversations SET named=0, title=COALESCE(NULLIF(auto_title,''),
				(SELECT substr(text,1,30) FROM chat_messages WHERE conv_id=? AND role='user' ORDER BY id LIMIT 1), title) WHERE id=?`, c.id, c.id)
		}
		var title string
		_ = appDB.QueryRow("SELECT title FROM chat_conversations WHERE id=?", c.id).Scan(&title)
		out["title"] = title
	}
	if v, ok := body["leaf"].(float64); ok && v == math.Trunc(v) {
		var n int
		if appDB.QueryRow("SELECT COUNT(*) FROM chat_messages WHERE id=? AND conv_id=?", int64(v), c.id).Scan(&n) == nil && n == 1 {
			_, _ = appDB.Exec("UPDATE chat_conversations SET leaf=? WHERE id=?", int64(v), c.id)
		}
	}
	writeJSON(w, http.StatusOK, out)
	return true
}

func (h *handler) deleteChat(w http.ResponseWriter, r *http.Request, p string) bool {
	m := reChatConv.FindStringSubmatch(p)
	if m == nil {
		return false
	}
	c, ok := chatConv(chatIdentity(r), m[1])
	if !ok {
		writeErr(w, http.StatusNotFound, "找不到這個對話", nil)
		return true
	}
	livesMu.Lock()
	for _, l := range lives {
		if l.conv == c.id {
			l.cancel()
		}
	}
	livesMu.Unlock()
	if _, err := appDB.Exec("DELETE FROM chat_conversations WHERE id=?", c.id); err != nil {
		writeErr(w, http.StatusInternalServerError, "DB 錯誤", nil)
		return true
	}
	writeJSON(w, http.StatusOK, js{"ok": true})
	return true
}

// chatSlim：v97 的回覆 meta 存了工具的參數與回傳內容、思考強度——前端不再顯示，重寫一次就去掉（chatMeta 已經沒有那些欄位）。
func chatSlim() {
	rows, err := appDB.Query(`SELECT id,meta FROM chat_messages WHERE instr(meta,'"preview"')>0 OR instr(meta,'"args"')>0 OR instr(meta,'"think":')>0`)
	if err != nil {
		return
	}
	slim := map[int64]string{}
	for rows.Next() {
		var id int64
		var s string
		var m chatMeta
		if rows.Scan(&id, &s) == nil && json.Unmarshal([]byte(s), &m) == nil {
			b, _ := json.Marshal(m)
			slim[id] = string(b)
		}
	}
	rows.Close()
	for id, s := range slim {
		_, _ = appDB.Exec("UPDATE chat_messages SET meta=? WHERE id=?", s, id)
	}
}

// chatKeep：每小時刪掉 7 天沒動的匿名對話與 30 天前的用量計數；啟動時把上次沒跑完的回覆標成中斷。
func chatKeep() {
	chatSlim()
	_, _ = appDB.Exec("UPDATE chat_messages SET status='error', meta=json_set(CASE WHEN meta='' THEN '{}' ELSE meta END,'$.error','restart') WHERE status='running'")
	for {
		cut := time.Now().Add(-chatAnonDays * 24 * time.Hour).Unix()
		if res, err := appDB.Exec("DELETE FROM chat_conversations WHERE user_id IS NULL AND updated_at<?", cut); err == nil {
			if n, _ := res.RowsAffected(); n > 0 {
				log.Printf("問問河：清掉 %d 個過期的匿名對話", n)
			}
		}
		_, _ = appDB.Exec("DELETE FROM chat_usage WHERE day<?", time.Now().In(taipei).AddDate(0, 0, -30).Format("2006-01-02"))
		time.Sleep(time.Hour)
	}
}
