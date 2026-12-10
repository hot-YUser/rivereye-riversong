# PWA 版本與快取、Android 外殼

## 版本

- `static.go` 送出 HTML 時替換 `__SHELL_VERSION__`，並為同源 JS、CSS 補 `?v=版本`。
- 帶本版號的資源 immutable；其他版號與無版號 no-store：避免 CDN 邊緣把 no-cache 的 JS、CSS 快取過久造成新舊混搭。
- `pwa.js` 以 `/api/health` 比對版本，頂列出現「更新」鈕，點擊先等新 worker 裝好再重新載入。不自動重新載入，填寫中的內容由 beforeunload 與草稿保護。

## Service worker（`sw.js`）

- 頁面快取優先（速度第一）：有本版快取就立刻交出，同時在背景取網路的這一頁，只把同版號且路徑與快取鍵一致的回應存回本版快取（頁面裡的標籤快照下次打開就跟上，且子路徑的動態預覽標籤不會覆寫首頁殼層）。發布後第一次打開先交出舊版、同時裝新 worker：開場結束前裝好就由開場換上（frontend.md「開場動畫」），否則下一次就是新版；使用者重新整理或按「更新」時改走網路優先。
- 社群分享專用的靜態預覽圖（`public/og-*.jpg`）僅供外部爬蟲讀取，不放進 `sw.js` 的 `FILES`，不佔 PWA 安裝流量。
- 安裝時內容沒變的檔從舊版快取複製：`static.go` 依 sw.js 以單引號列出的檔（ASSETS、FILES）算雜湊、注入 `HASH`，各版快取存一份 `/__shell-hash` 給下一版比對；沒有雜湊表的舊版整包重抓，頁面每版都不同、一律重抓。整包約 435 KB（gzip），Slow 4G 要 3.5 秒，來不及開場。
- 要下載的逐項以帶本版號的網址下載（避開 CDN 邊緣的舊副本）、存回原路徑並核對 `X-RiverEye-Shell`。
- libheif、Leaflet、`vendor/ort/` 放 vendor cache：換這些檔案內容時要改 `VENDOR` 名稱。
- 模型放 `rivereye-models`，啟用時不刪（約 50 MB），舊版由 `listen-worker.js` 刪。
- 只有國土測繪中心底圖進 `rivereye-tiles`；疊加層與歷年影像不存。
- Google 圖磚與街景不經 worker：條款禁止自行快取與離線。API 一律直連網路。
- 故事與公告走 API，相片不預存。
- 分享進來的 `POST /share` 由 SW 暫存到 `rivereye-share` 再 303 到 `/report?shared=1`；SW 未接手時伺服器 303 到 `/report?shared=0`。

## 相容層

讓還開著的舊分頁與舊裝置平順遷移，看起來多餘但要留著：

- `sw.js` 回應 `get-version`、`prepare-reload`。
- `static.go` 以同一份 worker 回應舊的 `/sw.vNN.js` 註冊。
- `outbox.js` 把舊 IDB 逐筆搬入新庫後刪除。

## Android 外殼

存在的理由：讓 App 自己讀相簿原檔，Android 才交出 GPS；另外接收錄音 App 分享的錄音。WebAPK 的 manifest 由 Google 伺服器依固定範本產生、讀檔的仍是 Chrome，加不了權限。

`MainActivity` 用 WebView 載入正式站，只接手選相片、拍照、權限、語音與分享。UA 附 `RiverEyeApp/版本`，網頁據此判斷能力；新版外殼要使用者重裝 APK 才有，網頁對舊版要照舊能用。網頁經 WebMessage 通道問 App 的事（`voice.js:ask`）：`geo-state`（6 版起，定位給了沒）。

主題 `River`（`res/values` 淺色、`values-night` 深色）：系統啟動畫面只有網頁的底色、不放圖示，`MainActivity` 的根與 WebView 也是這個顏色，點開 App 到網頁的開場是同一片顏色。WebView 依主題的深淺回報 `prefers-color-scheme`，所以 App 跟著手機的深色模式；網頁的外觀選單若設成與手機相反，開頭仍會換一次顏色。

WebAPK 的啟動畫面由 Android 依 manifest 產生（`background_color`＋圖示，只有一種顏色），開場動畫從它接手，見 frontend.md「開場動畫」。

### 權限

- 系統權限一律經 `ask()` 排隊，一組一組問：Android 一次只能顯示一組，前一組還沒回答就要第二組，系統直接回拒絕（按「聽」同時要定位與麥克風，麥克風立刻被拒）。
- 被「不再詢問」擋住的記在 `blocked`、之後直接回拒絕：否則詢問畫面一閃、頁面隱藏又顯示，WebView 的定位在回到前景時又來要，停不下來。`onRestart` 清掉。
- 回答等 App 回到前景才交給 WebView。
- Manifest 要有 `MODIFY_AUDIO_SETTINGS`：少了它 WebView 的 getUserMedia 一律 Could not start audio source。
- 宣告 CAMERA 後 `ACTION_IMAGE_CAPTURE` 也要它，所以拍照前一起要；不給就改從相簿選。
- Google 相機只在呼叫端有定位權限時寫入 GPS，所以拍照前先申請定位。

### 相片與檔案

- 選相片用 `ACTION_OPEN_DOCUMENT`，不用系統相片挑選器：它的網址永遠清除位置，`setRequireOriginal` 會丟例外。
- 只申請 `ACCESS_MEDIA_LOCATION`（Android 10–12 另需 `READ_EXTERNAL_STORAGE`）；選檔授權由檔案挑選器給，不需要 `READ_MEDIA_IMAGES`，也就避開 Play 的相片權限政策。
- 接收分享的錄音：複製到快取，開 `/report?shared=app&k=隨機鑰匙`，`shouldInterceptRequest` 把 `/__app/shared?k=` 交給那個檔、取一次就作廢。WebViewClient 與 ServiceWorkerClient 都要攔：頁面被 SW 控制時，放行的請求只經過後者。

### WebView 的坑

- `onDestroy` 銷毀 WebView：按返回離開時程序還活著，舊頁面在背景握著草稿的 Web Lock，再打開時新頁面會說「另一個分頁正在填寫紀錄」。
- 返回鍵＝`web.goBack()`：WebView 不會用返回鍵關 modal `<dialog>`（那是 Chrome 的 CloseWatcher），所以每個全螢幕或 modal 畫面都要佔瀏覽紀錄。
- WebView 沒有 speechSynthesis：朗讀走系統 TextToSpeech，引擎還沒好時先排著。語音辨識用 SpeechRecognizer，以 `createWebMessageChannel` 只送給本站主框架。
- Manifest 要有 RecognitionService 與 TTS_SERVICE 的 `<queries>`；`asset_statements` 聲明屬於本站。

### 建置

`pwsh android/build.ps1 -SiteHost your-domain.example -AppId com.example.rivereye [-Release]`，只用 SDK build-tools、platform 與 JDK，不用 Gradle 或 AndroidX。正式金鑰 `%USERPROFILE%\.android\rivereye-release.keystore`＋`.pass` 不進 repo，必須備份：換金鑰後已安裝者無法直接更新。
