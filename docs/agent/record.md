# 記錄：送件、相片、標籤、AI 整理

後端 `reports.go`、`tags.go`、`blocks.go`、`reportai.go`＋`report-ai.md`、`aitext.go`、`assist.go`、`catevo.go`、`context.go`、`thumb.go`、`demo.go`。前端 `report.js`、`photo.js`、`exif.js`、`river-suggest.js`、`align.js`、`outbox.js`。聲音的部分見 `listen.md`。

## 欄位

- 座標是真相來源，能推導的不讓人填。必填只有相片或錄音（至少一樣）與座標。
- 河川空白時 `postReports` 以 `gis.go:riverAt` 推導，名稱唯一才綁代碼，與 `river-suggest.js` 同規則；冪等指紋在推導前計算。
- `river-suggest.js`：同名多碼須明確選取，不綁第一筆。
- 照片格式由內容標頭判斷（`photo.js` 與 `util.go:ftypKind` 同規則）。任何照片讀取失敗整批拒。HEIC 由前端轉檔，瀏覽器不能解時才懶載入 libheif。
- 上傳上限用 MaxBytesReader 限整體；`ParseMultipartForm` 的 memory 參數不是 body 上限。
- 聯絡方式已不收集：欄位與 API 留著，`report.js` 把舊版待傳回報的值原樣帶著送，送件編號才能沿用。

## 冪等與重複

- 同 `request_id`＋指紋＋owner 重試回原編號；不同內容或 owner 回 409。識別碼查詢先於全庫照片去重，全部在單一寫入交易內。
- 照片 hash 索引不是 unique：保存歷史重複資料，新件由交易決策拒重複。
- 重複的訊息分對象：管理員看到在第幾則（誰的、什麼狀態），那則的主人看到「你的第 N 則」，其他人只說上傳過。示範帳號的紀錄直接通過、不在待審查，用錯帳號送出時要靠這句找到該刪的那一則（2026-10-18 就刪錯成別人待審的那則）。

## 公開與撤銷

- 公開列表只有通過的；未公開的單筆與照片限本人或管理員。`contact`／`user_id` 僅本人或管理員可見。公開 GPS 是觀察資料。
- 管理員送的紀錄直接通過（演示與現場記錄），記審查者並寫操作紀錄。
- 撤銷：登入的本人，或帶送出時的送件編號 `X-Report-Key`（匿名的只有送出那台裝置記得）；沒有權限一律 404。撤銷後同一張相片可以重送。

## 示範帳號

`users.demo` 給團隊看上線後的樣子，不參賽，它的回報只有它自己看得到。

- 讀公開回報一律 `pubWhere(前綴, demoOf(r))`。例外：共用的搜尋索引只收真的公開回報；相片與縮圖以編號直取不擋（`<img>` 帶不了身分）。
- 新回報直接通過，建立時間取拍攝時間。
- 不能是管理員、不能合併；還有回報時不能取消示範（取消＝假回報變公開）。
- 動態對示範帳號回 `no-store`，各讀取端點 `Vary: Authorization`，前端不快取。河川名片的快取鍵含 demo；問問河看 `agentRun.demo`。
- 匯入：`DATA_DIR/demo-seed/seed.json`（來源在 repo 外的桌面 `rivereye-demo/`）存在時，啟動後以指名的既有帳號走 `postReports`，做完資料夾改名 `.done`。帳號不存在只記 log，不替人開帳號。每則的 `photos` 在 `photos/`、`audio` 在 `audio/`（16 位元單聲道 WAV，同 `wavInfo` 的限制），只有錄音的可以沒有相片；伺服器的 bio 照常辨識。
- 示範錄音是 xeno-canto 有開放授權（不含 ND）的臺灣錄音，保留原錄音地點與時間，說明寫地點、錄音者、授權與 XC 編號、不寫物種名（揭曉才誠實），出處列在 `CREDITS.md`。

## 標籤

- 詞彙在 `tags`（只隱藏，不改名不刪；隱藏的照收，排隊中的舊紀錄才送得進來）。每則在 `report_tags`：`src` 最先提出的來源，`state` 是 on、suggest（不公開）、no（被拒絕，不再建議）。
- 使用者的意志為準：模型只能 `tagSuggest`，蓋不過 on 與 no。
- `reports.category` 是 `tagSync` 推導的主要標籤，只給地圖圖示與舊介面，真相在 `report_tags`。舊版送的 `category` 照收、換成同名標籤。
- 「噪音」是使用者的判斷，不自動建議。
- 標籤是類別：名稱不能是物種名（`isSpeciesName`），圖示只能從 `tagIcons` 挑。
- 詞彙是 atomic 快照 `tagSnap`：驗證、問問河（`agent.md` 的 `{{TAGS}}`）、頁面注入（`static.go` 的 `<!--TAGS-->`）都讀它。
- 類別演化（`catevo.go`）：AI 只提名稱，後台核准才寫進 tags 並改標那一群。

## 黑名單

`blocks.go` 只比內容 sha256：重新編碼過的同一張擋不住。拉黑預設不刪（刪掉的找不回來，拉黑可以取消）。一般人只看到「不能用來記錄」。

## AI 整理與環境快照

- 背景 `reportKeep` 一次一則：`reportStep` AI 整理 → `bioStep` 聲音 → `bioPhotoStep` 相片。
- 送給模型的只有重新編碼的縮圖、類別與說明；座標與帳號不送。輸出由 `aiClean` 白名單重建。
- `ai_ok`＝確認過才進公開統計：審查通過時一起確認，晚到的在後台確認。只有聲音、沒有說明的紀錄不呼叫 AI。
- 事件在送件交易內決定（`eventAssign`）：示範與真的不混。
- 物種是提示裡的軟性規範（使用者的要求）：模型沒有物種辨識的專門訓練，請它只說大類；使用者說的、專門模型辨識的照寫。程式不替換模型的文字。
- `seed/species_zh.txt` 只有兩個用途：標籤名稱不能是物種名、每週河川核對物種名出現在工具輸出裡。
- `context.go`：放流口的事業名稱不進快照，後台「環境」鈕另外查。
- `thumb.go`：只放記憶體；標準庫解不開的 WebP、AVIF 回 404，前端留標籤圖示；聲譜縮圖要聽得到那段錄音才看得到。

## 說給河聽

語音帶整個記錄頁：`assist.go` 回要改的欄位，`report.js:talkApply` 寫進表單。

- 多輪修正不在伺服器記狀態：每一輪送整份表單狀態與上一句。不留紀錄。舊版頁面的請求（逗號相連的 tags、沒有 state）照收。
- 模型輸出逐欄白名單重建；沒說話時生命與聲音的標籤不收。
- 地點用 `searchIndex` 找點位；河川與鄉鎮中心太粗不收；不用 Google（條款不准長期存它的座標）。
- 覆寫規則：空的或這次對話裡 AI 填的直接寫；相片、錄音帶入或使用者填的，相符就沿用（`taken_range`、距離、文字互相包含），不同才列成待確認；使用者自己改了那一欄，提議就作廢。
- 送出一定由使用者確認：按鈕，或面板有結果時說「送出」，由程式比對（`YES`），不交給 AI。有待確認或缺東西時不送。
- 面板 `<dialog>` 用 `show()`：按住時 `showModal` 的 inert 會吃掉放開事件。
- 面板開頁時移到 `body` 底下（`main` 的進場動畫是堆疊層，會被頂列、分頁列壓住），所以換畫面時要由 `app.js:show` 呼叫 `RiverEyeReport.hide`。
- 按下也在遮罩上才算點到外面：按麥克風打開面板後，放開的 click 會落在遮罩上。
- 右下角的麥克風在安裝提示出現時要浮到它上面，否則按到後面的相片牆。

## 離線與草稿

`outbox.js` 由頁面與 `sw.js` 共用，不碰 DOM。

- 錄音也是 photos 表的一列（`kind: audio`），不升 IDB 版本；錄音不見了就只送相片。
- 相片每列只屬於草稿或一則待傳回報，搬移在單一交易內完成。
- 草稿只有一份，屬於建立它的分頁（sessionStorage tab id），其他分頁只提示接手。
- 送件以 Web Locks 互斥（鎖隨分頁消失釋放；不支援時看租約），伺服器 `request_id` 冪等兜底。
- 有效 ok＋id 才移除；400/401/409 標 blocked 保留原因；登入失效不降級匿名；不因期限或空間自動刪除。
- 舊 IDB（`rivereye-outbox`、`rivereye-report-pick`）逐筆搬入新庫後刪除，這段留著給舊裝置。
- worker 沒有 localStorage：背景補送成功的不會記進 `rivereye-sent`。

## 拍攝資訊與平台限制

- 手改欄位（`dataset.touched`）保留；刪掉最後含資訊的相片即清自動值。
- 剛拍的相片沒有時間或座標時以拍攝當下為準。「剛拍」＝來自相機鈕且檔案時間在 20 秒內；或「從相簿選」只選一張、完全沒有 EXIF 時間與 GPS 欄位：iOS 的相簿選單必有「拍照」（網頁移除不了也分辨不出），而 iOS 拍照不給 EXIF。
- Android 的 Chrome 沒有 `ACCESS_MEDIA_LOCATION`：經由它選取的相簿相片 GPS 被系統就地清零。實測所有挑選器皆然，只有拍照保留；清零看的是讀檔的 App，不是挑選器；Firefox、Edge、`showOpenFilePicker` 也一樣；網頁端改不了。
- 目前已知網頁保住位置的途徑：Files by Google 選相片 → 分享 → 已安裝成 WebAPK 的聽見河唱（Google 相簿的分享仍被清零）。Android App 自己讀原檔，一般流程即保留。
- 被清零的相片仍留 GPS 欄位（值全 0），`exif.js` 回 `gpsHidden`，Android 上據此提示：已安裝 App 給 `target=_blank` 的 intent「改用 App」（同視窗會觸發「要離開網站嗎？」）；未安裝給 `/rivereye.apk` 下載，App 只在這個時機引導。intent 的 browser_fallback_url 會關掉 WebAPK 視窗，不用。
- 已安裝 App 時 `app.js` 以 intent 網址改開 App。WebAPK 內 Chrome 擋下非點擊觸發的啟動，改由它自己的詢問。瀏覽器裡還有草稿或待傳回報時不跳：兩邊資料不互通。

## 意見回饋（`feedback.go`、`feedback.js`、`admin-feedback.js`）

物種「辨識不對？」與全站「意見回饋」共用 `feedback` 表（`kind` 分 species、site）。

- 匿名也能送：每個來源（`clientIP`）每小時 10 則，計數只在記憶體，重啟歸零。
- species 只收這則紀錄看得到（`reportVisible`）、而且還沒被否定的物種；回報者的話只是參考，後台在同一張卡片上否定或確認（沿用 `/api/admin/species/:id`），否定後自動標成處理好了。前台不讓一般人直接改物種：使用者少，湊不出 iNaturalist 那種多數意見。
- 「辨識不對？」在紀錄詳情的物種區展開表單，不另開對話框（紀錄詳情本身是 modal，疊兩層的返回鍵要多處理一筆）；全站的建議是對話框，佔一筆瀏覽紀錄，`app.js` 的 popstate 先問 `RiverEyeFeedback.back()`。
- 入口：首頁頁尾、常見問題「想給我們建議或回報問題？」、秧仔（`cheer(true)` 第二則送出之後問一次）。不加分頁或首頁入口（核心四個）。
- 清除資料庫一起清 `feedback`。
