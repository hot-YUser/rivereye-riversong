# 問問河

本站提供工具與對話（`agent.go`、`index.go`、`chat.go`、`agent.md`、`chat.js`）；代理迴圈跑在 `gateway/`（獨立 Node 容器）。沒設 `AGENT_URL` 時 `/api/chat/status` 回 off。

## 信任邊界

- `/api/agent/*` 要 `AGENT_TOKEN`，帶 `CF-Connecting-IP`（外部反向代理進來的流量）一律 404。
- gateway 不知道使用者是誰：工具呼叫帶 `X-Agent-Run`，由 `chat.go` 每次回覆發的 run 權杖（記憶體）對到使用者、對話與這則的相片。
- 對話對外只用 128 位元隨機序號 `pub`；擁有者每次在伺服器比對，不是擁有者一律 404，管理員也一樣。訊息與相片再核對屬於這個對話。
- 使用者文字與情境標籤裡的全形括號換成半形：只有系統加的全形括號標記是真的。
- 模型名稱與思考強度不進 meta 與事件。模型、公司、框架的名稱不對使用者揭露。
- 工具的參數與回傳內容不存也不給前端；`chatSlim` 啟動時清掉舊版存的。

## 工具與索引

- 工具定義與系統提示看 `agent.go`、`agent.md`。結果一律 `fitJSON` 控制大小（砍最長的清單）並附 `src`（出處與資料時間）。
- 模型只能用工具給的連結（`linkOf`）。外部連結在 `chat.js` 只放行資料來源的網域。
- 圖層欄位在 `index.go:dataLayers` 宣告一次，`data` 與 `detail` 工具共用。
- `searchDocs` 把記憶體裡每一份有名字、有位置的資料攤成一張表，`storyChanged` 在發布或下架時清掉。`faq` 來自解析 `index.html` 的 `#faq`，改常見問題的結構要顧到它。
- 新增工具引用的來源要拿掉 `sources.go` 的 `MapOnly`。
- 位置（`locate`）：這則或分支上近期有就直接用；否則對連著的瀏覽器發事件、等回覆。gateway 的 `toolTimeoutMs` 因此要大於等待上限。
- 工具的參數有長度上限，eBird 熱點代碼要符合 `^L\d+$`。

## 對話（`chat.go`）

- 訊息以 `parent_id` 成樹，`leaf` 記目前的分支。編輯＝新分支。
- `POST /api/chat/send` 在一個交易內寫入使用者訊息、相片與「產生中」的回覆，在背景 goroutine 轉送 gateway 的 SSE；廣播器讓 `stream` 接續。使用者離開不中斷，只有 stop 會。
- gateway 的 `retract` 事件＝模型在查資料前說的過程話，從回答移到 notes。
- 送給 gateway 一律走 `agentDo`：還連不上就重試（gateway 換版的那幾秒，容器網路連名字都查不到）；已經連上之後的失敗不重送，模型可能已經在跑。`agentDown` 連續連不上時 status 回 `offline`。
- 只有最近兩則附相片的使用者訊息才附原圖。
- 啟動時 `chatKeep` 把上次中斷的回覆標成錯誤。帳號合併搬對話，後台重設清掉對話。
- 歷史沿分支往回取。限流走 `usageAllow`。

## 前端（`chat.js`）

- 對話樹在記憶體，換畫面不重新整理，產生中的回覆在背景繼續。
- `openConv` 的回應晚到時丟掉（`S.opening`），不蓋掉剛送出的那則。
- Markdown 是自寫的、一律先跳脫；圖片語法不顯示。
- 相片經 `PhotoKit.prepare` 再縮小（去 EXIF），位置與時間另外送。
- 用說的問，回答就邊產生邊念（`readLive`）：只念到最後一個完整的句子，`retract` 時往回調，連結只念文字，程式碼、表格與網址跳過。
- 背景分頁的定位會暫停到回前景。
- 第一次使用要同意資料使用的告知，文字不寫模型與供應商名稱。
- 匿名識別碼存 `rivereye-chat-anon`，登入後呼叫 adopt。
- 草稿卡「送出回報」走 `RiverEyeOutbox.send`（request_id 依回覆存著，冪等）；送不出去時以 `rivereye:report-fill` 把相片與欄位交給 `report.js`。
- 入口都經 `RiverEyeApp.ask({ctx, prompt, files, send, voice})`。
- 問問河由吉祥物秧仔回答（`agent.md` 的身分與口吻：口吻只在開頭結尾，資料與安全照常）。歡迎區是秧仔與牠的對話框，資料分類點了就送出 `GROUP_ASK` 的問題（附上河就問那條河、地點就問這附近，沒有就問筏子溪）；每則回答前有 2D 秧仔的頭像。秧仔跟著回答拿道具，見 `frontend.md`「吉祥物」。
