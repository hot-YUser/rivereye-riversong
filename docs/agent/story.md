# 故事、公告、後台

後端 `rich.go`、`stories.go`、`media.go`、`notices.go`、`review.go`、`audit.go`、`export.go`。讀者端 `story.js`、`rich.js`、`notices.js`。後台 `admin.js`、`admin-home.js`、`admin-review.js`、`admin-feedback.js`（意見回饋，見 `record.md`）、`admin-stories.js`、`admin-notices.js`、`admin-users.js`、`admin-tools.js`、`admin-editor.js`、`admin.css`。

## 文件格式

- 故事與公告都是 ProseMirror 的 JSON。三處一一對應（含預設值），改一處要改三處：`rich.go`（驗證）、`rich.js`（渲染）、`admin-editor.js`（schema）。
- `richClean` 白名單驗證後重建：未知節點與 mark 拒絕，未知屬性丟掉；連結只收 https 或站內，相片只收本站 media，顏色只收預設色票。
- `richPublic` 拿掉「先不公開」的區塊與因此空掉的容器。`richText` 抽純文字給搜尋。
- `rich.js` 的文字一律跳脫、連結再檢查一次。YouTube 用本站畫的封面，點了才載入，不點不連 Google。

## 故事

- 結構不綁，讓作者能像一般文件編輯器一樣自由編排。故事＝封面＋自由排列的區塊，章名與地圖敘事都是選用的；河川是選填的標籤（主河川 `river`／`basin` 控制地圖高亮、即時資料與錄音，可加多條河川標籤 `rivers` 顯示於封面、卡片與對應河川名片）。新故事的範本只有封面＋一段空白內文。
- 舊格式由 `migrateStories`／`storyFlatten` 在 `initDB` 轉過來；舊編輯器送舊格式回 400 請它重新整理。
- `draft`＋`draft_rev`（樂觀鎖，別處改過回 409）與 `published` 分開；每次存檔、手動留言（`mark`）、發布、還原都留在 `story_revs`（含作者與 `note` 說明；未寫說明的自動存檔保留最近 50 份並在後台預設摺疊，寫過說明或發布／還原版本永久保留；後台可隨時比對任意兩個版本的文字與區塊差異，也可事後補寫或修改版本說明）。
- 標題、河川、流域由文件推導成欄位，網址代碼預設由標題推導。
- 種子故事支援內嵌 `seed/stories/*.json` 與執行期 `DATA_DIR/seed-stories/*.json`：啟動時逐篇依頂層 `slug`（未寫沿用 `attrs.river`）檢查，無 `story.delete`（`target=slug`）紀錄且資料庫無該 `slug` 時匯入；若已存在但未曾由管理員修改（`draft_rev=1` 且 `updated_by IS NULL`）且種子內容變動則同步更新，一旦經管理員編輯即不再覆寫。預設開源倉庫不附內建故事。
- 內容規則：每個事實附出處（註腳），不寫查不到原文的數字；文末的出處清單由註腳推導。

## 讀者端（`story.js`）

- 頁面上只有一張純地圖，讀到哪一段就搬到那一段的固定區；連續的地圖敘事併成一段、地圖不中斷，文章或章節封面才打斷。
- 地圖狀態沒寫就沿用上一步（編輯器的 `mapFor` 同一套規則）。`year` 先查中研院圖磚在那裡不是 799 位元組的空白圖。
- `live` 區塊這條河沒有資料就整步不顯示。
- 沒有河川標籤時：沒有整條河高亮、即時資料、導覽與「問這條河」；也沒指定錄音時不顯示「聽著讀」。
- 最近讀過的一篇與清單存 localStorage，離線打得開，相片不預存。
- `mount(el, story, {preview})` 給後台預覽。

## 相片（`media.go`、`rich.js`）

- 以內容 sha256 為鍵，只收 JPEG、PNG，拿掉 EXIF、XMP、IPTC；帶轉向的 JPEG 轉正重編。縮小版只放記憶體。
- 沒被任何故事、歷史版本或公告用到的才能刪。
- 點相片放大佔一筆瀏覽紀錄，`app.js` 的 popstate 先問 `RiverEyeRich.back()`。

## 編輯器（`admin-editor.js`）

- ProseMirror 打包成 `public/vendor/prosemirror.js`（esbuild，版本寫在檔頭，打包工具不在 repo），只在後台載入。
- 存的就是 `doc.toJSON()`，只是打開不會產生新版本。章的代碼由 `chapterIds` 外掛自動補。
- 章名、地圖敘事、步、相片各有 node view，上面的按鈕是 `data-ed`，由編輯區統一處理。要設定的區塊先插入再開對話框，取消就拿掉。
- 預覽的 iframe 是 srcdoc：`location.origin` 是 "null"，訊息一律對 `parent.location.origin`。
- 手機工具列靠 `visualViewport` 算 `--kb`；`.adm-view` 的進場動畫不能留填充，否則固定定位會跟著畫面走。
- 存檔：409 時存檔結束後才問要重新載入或覆蓋；400 顯示原因不重試；網路錯誤過一下再試；離開前先存。
- 相片一律經 `PhotoKit.media` 轉成 JPEG 再上傳。設地圖的底圖清單含 `y:圖層` 的歷史圖。

## 後台

- `admin.js` 是單頁核心：守門、路由（分區模組第一次打開才載入，登記 `sections[分區]`）、`api()`、`dialog()`、`leave` 守住沒存的編輯。外觀沿用前台的代幣與元件；專屬版面在 `admin.css`。
- 未公開回報的相片要帶身分取：`blobURL()`。
- 審查通過時把 AI 整理一起確認（`ai_ok`）。駁回理由存在 note，回報者看得到。
- 操作紀錄與業務寫入同一交易；帳號刪了留快照名稱；自動儲存不記。
- 匯出 CSV：UTF-8 BOM、臺北時間、`= + - @` 開頭的文字加單引號防公式注入；不匯出密碼雜湊、相片本體、登入憑證與對話。
- 總覽的問問河只數筆數與預算，不讀對話。

## 公告

根節點 `note`，只有文字與相片。tag 只用 重要／更新／活動。上次的清單存 localStorage，離線照樣顯示。
