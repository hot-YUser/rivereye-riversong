# 聽見河唱（RiverSong / RiverEye）

開源的河川聲音與相片公民科學平台框架。走到河邊按下「聽」，手機與伺服器端模型即時辨識鳥類、蛙類與昆蟲叫聲；拍下岸邊景象，經人工審查後匯成全臺河川聲景地圖，並將同一地點的長期紀錄串成百年歷史圖與實拍時間軸。

- **線上展示站**：https://river.hlp.qzz.io（免註冊、手機與電腦皆可直接使用）
- **架構特性**：單檔 Pure-Go 後端（僅一個第三方相依 `modernc.org/sqlite`，零 CGO）＋零框架原生前端 PWA＋選用端雲雙生物辨識、AI 助理閘道與零 Gradle Android 外殼。

![聽見河唱預覽](public/og-home.jpg)

---

## 核心功能

| 模組 | 說明 |
|---|---|
| **記錄與聲景辨識** | 支援純錄音、拍照或從相簿／錄音 App 分享送件；無網路時暫存於 IndexedDB 並在連線恢復後自動補送。瀏覽器端載入 BirdNET WASM 即時顯示聽見的生物，後端以 BirdNET v2.4＋Perch v2（聲音）與 BioCLIP 2（相片）交叉比對，所有辨識皆僅作建議、交由使用者與管理員確認。 |
| **河川聲音集章圖鑑** | 依個人與公開紀錄即時推導物種實章、鉛筆章（社群複核）、稀有度分級、六組物種小套、十二枚紀念章、本月剪影謎題、合作板與隊伍接力卡；提供「集章冊／卡牌／紙本」三種外觀切換與內建免登入沙盒教學演示。 |
| **時光回放** | 自動將 40 公尺內的公開紀錄聚合成同一地點的時間軸，從 1904 年臺灣堡圖一路串接至民眾實拍相片與環境錄音；支援半透明疊圖「對準舊相片拍」、寫給未來的時光膠囊、靠近時光點主動提醒與匯出短影片。 |
| **地圖敘事故事** | 內建 ProseMirror 富文本編輯器、草稿／發布雙軌與版本差異比對；閱讀故事時隨捲動自動切換地圖位置、年份歷史圖磚、即時水情與現場錄音。本開源倉庫僅含完整架構，預設不附專屬專訪內容。 |
| **問問河（AI 助理）** | 串接選用的 `gateway/` 代理閘道，查詢本站公開紀錄、水利署即時水位雨量、環境部水質、氣象預報與 eBird／iNaturalist 生態資料，逐筆附帶來源與時間戳，支援語音提問與紀錄草稿預填。 |
| **白腹秧雞嚮導「秧仔」** | 以純 WebGL2 片段著色器即時生成的 3D 卡通模型（零貼圖、零外部 3D 套件）與對應 2D 介面角色，內建物理互動、WebAudio 現場叫聲合成與全站引導退路機制。 |

此外內建公開地圖（整合國土測繪中心底圖、百年歷史地圖、即時水位／雨量／水質／淹水感測與公民觀察圖層）、紀錄統計與 CSV 匯出、每週河川自動週報與後台審查工具（含 `EXPLAIN` 層級唯讀 SQL 白名單查詢）。

---

## 系統架構

```mermaid
flowchart LR
  Client["瀏覽器 PWA / Android WebView 外殼<br/>原生 HTML/CSS/JS + BirdNET WASM + WebGL2"]
  Core["rivereye（Go 單體伺服器）<br/>HTTP API / SSR Meta / 動態 OG 圖 / SQLite WAL"]
  Bio["bio/（選用 Python 容器）<br/>BirdNET v2.4 + Perch v2 + BioCLIP 2"]
  GW["gateway/（選用 Node 容器）<br/>多供應商 LLM 代理迴圈 + 預算帳本"]
  OpenData["外部開放資料與圖磚<br/>水利署 / 環境部 / 氣象署 / 國土測繪 / eBird / iNaturalist"]

  Client -->|HTTPS / SSE / 離線補送| Core
  Core -->|內網 BIO_TOKEN| Bio
  Core -->|內網 AGENT_TOKEN| GW
  GW -->|工具回呼 /api/agent/*| Core
  Core --> OpenData
```

### 目錄結構

```text
.
├── *.go                  # Go 同包單體後端（依帳號、回報、圖鑑、時光、故事、統計、開放資料分檔）
├── og.go                 # 動態社群預覽圖合成引擎（純標準庫抗鋸齒字形壓印當前網域）
├── public/               # 零框架原生前端、PWA Service Worker、3D 秧仔與後台單頁應用
├── gis/ & seed/          # 編譯期內嵌之臺灣河川 GIS 與水利測站參照底資（seed/stories 預設留空）
├── bio/                  # 選用物種聲音與相片辨識微服務（Python + ONNX Runtime）
├── gateway/              # 選用 AI 代理迴圈閘道（Node.js + @earendil-works/pi-*）
├── android/              # 選用零 Gradle Android WebView 外殼（保留相簿原檔 EXIF GPS）
├── docs/                 # 完整功能說明、API 文件、自架部署指南與模組架構筆記
├── compose.yaml          # Docker / Podman Compose 一鍵自架組態（支援 bio／ai profile）
└── check-*.mjs           # 真 HTTP 與獨立 SQLite 回歸驗證腳本
```

---

## 快速開始

### 方式一：本機直接執行（僅需 Go 1.27+）

```bash
go build -o rivereye .
./rivereye
```

打開 `http://127.0.0.1:8472`，後台位於 `/admin`。

- **初始管理員帳密**：空資料庫首次啟動時，可透過環境變數 `ADMIN_USER` 與 `ADMIN_PASS` 指定；若未設定 `ADMIN_PASS`，程式會自動產生一組 16 碼隨機密碼並印在啟動日誌中（既有資料庫重啟不會重建或覆蓋管理員密碼）。
- **選用金鑰全免設定即可跑**：所有開放資料、Google 地圖、物種辨識與 AI 閘道金鑰皆為選用；未設定時相依功能會自動隱藏，核心記錄、地圖、時光、故事與圖鑑皆正常運作。

### 方式二：容器化一鍵部署（Docker / Podman Compose）

```bash
cp .env.example .env
# 依需求填寫 .env（可保持預設直接啟動核心網站）
docker compose up -d --build
```

需要啟用選用模組時：

```bash
# 啟用物種辨識前先下載模型並核對 SHA-256
python3 bio/download-models.py

# 啟用 AI 問問河前先複製閘道設定並填妥對應供應商金鑰
cp gateway/projects.example.json gateway/projects.json

# 同時啟動核心網站＋生物辨識＋AI 閘道
docker compose --profile bio --profile ai up -d --build
```

---

## 自訂網域、動態預覽圖與外掛內容

本框架已將所有站台相依項目抽離為環境變數或執行期目錄，Fork 後無須改動程式碼即可部署至任意網域：

- **動態社群分享預覽圖（`og.go`）**：`public/og-*.jpg` 為不含網域水印的乾淨底圖。伺服器回應 `/og-home.jpg`、`/og-collect.jpg`、`/og-map.jpg`、`/og-chat.jpg`、`/og-mascot.jpg` 時，會依請求的 `Host`（或 `PUBLIC_URL`）即時在左下角合成該站網址並快取（附 `Vary: Host`）。
- **外掛故事種子（`DATA_DIR/seed-stories/`）**：將自訂故事的 ProseMirror JSON 與圖片放進 `DATA_DIR/seed-stories/`（或編譯前放進 `seed/stories/`），伺服器啟動時會自動匯入且不覆蓋管理員已編修的內容。
- **Android 外殼參數化建置**：不需 Gradle，僅需 Android SDK build-tools、platform 與 JDK，建置時直接傳入自有網域與套件識別碼：
  ```powershell
  pwsh android/build.ps1 -SiteHost your-domain.example -AppId com.example.rivereye [-Release]
  ```
  並於伺服器 `.env` 設定相同的 `ANDROID_APP_ID` 即可啟用瀏覽器與 App 連動。

---

## 測試與驗證

本專案自帶零外部測試框架的端對端回歸腳本（需要 Node.js 22+ 與 Go），每支腳本都會自行編譯暫存二進位並建立獨立暫存 SQLite，執行完自動清理：

```bash
go vet ./...
for f in public/*.js; do node --check "$f" || exit 1; done
node check-auth-profile.mjs   # 帳號、登入節流、郵箱合併與頭像
node check-admin.mjs          # 憑證遷移、SQL 白名單、故事、相片、動態 OG、後台審查與重設
node check-report.mjs         # 記錄送件、聆聽、AI 整理、統計、時光、每週河川與圖鑑
```

---

## 進階文件

| 主題 | 文件 |
|---|---|
| 完整功能介紹 | [docs/features.md](docs/features.md) |
| 環境變數、金鑰、容器與遠端部署 | [docs/setup.md](docs/setup.md) |
| HTTP API 規格總覽 | [docs/api.md](docs/api.md) |
| 吉祥物「秧仔」互動指南 | [docs/mascot.md](docs/mascot.md) |
| AI 代理閘道設定與升級 | [gateway/README.md](gateway/README.md) |
| 模組設計筆記與不變條件 | [docs/agent/](docs/agent/) |

---

## 授權與開放資料聲明

- 本倉庫原創程式碼採 **[MIT License](LICENSE)** 釋出。
- 內嵌元件（含 LGPL-3.0 的 `libheif.wasm`）、字型、臺灣政府開放資料與外部下載模型（其中 BirdNET v2.4、中研院百年歷史地圖與台灣河溪守護網為**非商業授權**）之詳細授權條款與出處，請見 **[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)**。
