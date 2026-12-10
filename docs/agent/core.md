# 骨架、路由、帳號

`main.go` 啟動與 dispatcher；`db.go` 的 `initDB`；`auth.go` 登入；`users.go` 用戶與頭像；`admin.go` 統計與重設；`sql-query.go` 唯讀 SQL；`static.go` 靜態與別名；`meta.go` 與 `og.go` 全站動態社群分享預覽（Open Graph／Twitter Card／canonical／動態網域預覽圖）；`util.go` 共用驗證、JSON、分頁。

## 請求與資料庫

- 每個請求 `authenticate` 一次再分派；`currentUser` 讀 request context，不重新查庫。匿名不查 DB。
- 領域路由回 bool：`true`＝已處理（含已寫出的 400/401/404），dispatcher 立即停止；未命中才 `false`。
- `requireAdmin` 通過回 `true`；失敗自己寫 401 JSON（不送 WWW-Authenticate，免得瀏覽器跳原生帳密框）並回 `false`，呼叫端寫 `if !requireAdmin(...) { return true }`。
- handlers 用 `appDB`，不自行 Close；`openRO` 只供管理查詢。
- `initDB` 只在啟動呼叫：建表、補欄、遷移、回填、參照表匯入在同一交易，SQL 錯誤停止初始化。`wr_*` 參照表每次啟動清空重灌，不放會想留的資料。
- API 路徑避開追蹤阻擋清單的字（EasyPrivacy 擋 `/api/collect`、`/collect?`、`/analytics` 這類）：被擋的 fetch 只會丟「Failed to fetch」，伺服器看不到請求。圖鑑因此叫 `/api/dex`；新的路徑先拿 EasyPrivacy 比對一次。
- 新增畫面的網址要改兩邊：`static.go` 的別名與前綴、`sw.js` 的 `PAGES` 與前綴對應。

## 帳號不變條件

- 初始管理員帳號只在空 `users` 表建立（由 `ADMIN_USER`／`ADMIN_PASS` 指定，未設密碼時自動產生隨機密碼並印於啟動日誌）；已有庫不會因改名或重啟重新出現。
- Bearer 與管理員 Basic 都查現密碼與角色。`sessions` 只存 token 的 sha256（token 夠長，不需加鹽）：資料庫外流也冒用不了。
- 帶錯、空或過期 Authorization 的新件回 401，保持不降級匿名。
- 所有密碼驗證走 `checkPassword`：鎖定期間正確密碼也擋。
- 登入識別順序：手機格式先比手機、含 `@` 先比郵箱，最後才比用戶名；所以新用戶名不可像手機或郵箱（`usernameProblem`）。郵箱一律小寫保存與比對。
- hash 失敗傳錯誤，不降為 SHA-256；舊 SHA 格式只驗證，供登入時透明升級。
- 管理員代重設不發對方 token。
- `/emails` 撞他人回 409 merge_required；`/merge` 需對方密碼，交易搬回報、郵箱、互補資料與對話，並清 session。caller 被合併刪除只回 self_closed，不發冒用 token。
- 修改聯絡資料、角色、密碼時，交易內重核有效值、最後聯絡方式與最後管理員；失敗不留局部更新。
- `/api/admin/reset` 再驗現密碼（使用者要這個操作的彈性，不另設開關）。清業務資料；故事、公告、相片、黑名單、操作紀錄與 `google_usage` 留著；保留執行者帳號，撤銷 sessions，不恢復預設帳號。
- 已登入的寫入拒絕不同 Origin.host；反向代理要保留 Host。沒有 SMTP 或 OTP，登錄郵箱不等於已驗證的身分。

## SQL 白名單

驅動沒有開放 authorizer，所以先 `EXPLAIN`：`OpenRead` 的 p2（root page）對回 `sqlite_schema` 知道讀哪張表或索引，`Column` 的 p2 對回第幾欄。`/api/schema` 照同一份白名單。

- 整張不收：`chat_*`（別人的對話）、`sessions`、虛擬表（`sqlite_dbpage` 能讀出整個資料庫的原始頁面）。
- 只能 `length()`／`typeof()`：`users.pass_hash`、頭像與相片 BLOB、給未來的話。
- 鍵含這些欄的索引也不收：比大小就能逐字猜。

## 前端帳號

- `auth.js`：401 才清 token；網路或 5xx 是未驗證（保留 token、不授權限）。
- `account.js` 的「忘記密碼？」只提示找管理員；`/api/auth/reset` 只有後台代重設在用。
