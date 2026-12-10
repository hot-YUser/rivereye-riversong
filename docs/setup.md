# 設定與部署

## 環境變數

完整可複製範本見專案根目錄 [.env.example](../.env.example)。除前三個基本設定外其餘皆為選用；未設定時相依功能不出現，其餘功能照常運作。

| 變數 | 用途 |
|---|---|
| `PORT` | 監聽埠，預設 `8472` |
| `BIND` | 綁定位址，預設 `127.0.0.1`，容器或對外服務需設為 `0.0.0.0` |
| `DATA_DIR` | 資料目錄，預設為執行檔所在目錄的 `data/` |
| `PUBLIC_URL` | 公開網址（如 `https://your-domain.example`），用於外部 API User-Agent 與無 `Host` 標頭時的預設來源 |
| `ADMIN_USER`、`ADMIN_PASS` | 首次建立空資料庫時的初始管理員帳密；未設 `ADMIN_PASS` 時自動產生 16 碼隨機密碼並印在啟動日誌 |
| `ANDROID_APP_ID` | Android App 套件識別碼；設定後動態注入 `manifest.webmanifest` 與頁面，供瀏覽器偵測已安裝 App |
| `RC_HOST` | 選用搶先版網域；若該網域請求抵達且存在 `rc/public` 與 `rc/shell`，改以該目錄前端回應 |
| `GOOGLE_MAPS_KEY`、`GOOGLE_SERVER_KEY`、`GOOGLE_OFF` | [Google 地圖](#google-地圖) |
| `CWA_KEY`、`MOENV_KEY`、`TDX_CLIENT_ID`、`TDX_CLIENT_SECRET`、`EBIRD_KEY`、`XC_KEY` | [開放資料](#開放資料) |
| `BIO_URL`、`BIO_TOKEN`、`MODELS_DIR` | [物種辨識](#物種辨識) |
| `AZURE_SPEECH_KEY`、`AZURE_SPEECH_REGION` | [語音](#語音) |
| `AGENT_URL`、`AGENT_TOKEN`、`AGENT_BG_PROJECT` | [問問河與背景 AI](#問問河與背景-ai) |

程式優先從執行檔所在目錄尋找 `public/`，找不到時改用目前工作目錄；GIS 與水利參照資料已透過 `go:embed` 內嵌於執行檔中。

## 動態社群預覽圖（Open Graph）

`public/og-*.jpg` 為不含網址水印的乾淨底圖。[og.go](../og.go) 會攔截 `/og-home.jpg`、`/og-collect.jpg`、`/og-map.jpg`、`/og-chat.jpg` 與 `/og-mascot.jpg`，依請求的 `Host`（若不合法則退回 `PUBLIC_URL`）即時在左下角合成當前站台網域並以記憶體快取回應，同時送出 `Vary: Host`。若前置 CDN 或反向代理快取圖片，請確認快取鍵包含 `Host` 或僅服務單一正式網域。

## Google 地圖

未設金鑰時預設使用內政部國土測繪中心與開放底圖。

- `GOOGLE_MAPS_KEY`：瀏覽器金鑰，建議限制來源網址並只開啟 Map Tiles API、Maps Embed API。
- `GOOGLE_SERVER_KEY`：伺服器金鑰，建議限制伺服器 IP 並只開啟 Places API (New)、Street View Static API、Geocoding API、Elevation API。
- `GOOGLE_OFF=1`：強制關閉所有 Google 整合。

程式內建每日與每月九成免費額度自動熔斷，搭配 Google Cloud Console 每日配額上限即可避免產生非預期費用。

## 開放資料

多數政府與公民科學資料免申請即可使用，下列五項需免費註冊會員金鑰：

- `CWA_KEY`：中央氣象署（雷達回波、雨量站、鄉鎮預報）。
- `MOENV_KEY`：環境部（河川水質、放流口與裁處、河川揚塵、污染場址、巡守隊）。
- `EBIRD_KEY`：eBird（賞鳥熱點、近 30 天鳥況）。
- `XC_KEY`：xeno-canto（自然聲音）。
- `TDX_CLIENT_ID`、`TDX_CLIENT_SECRET`：交通部 TDX（省道監視器、自行車道；程式達免費點數八成即自動暫停）。

## 物種辨識

- `BIO_URL`、`BIO_TOKEN`：獨立容器服務 `bio/`（不開對外埠）。未設時照常收存錄音，只略過辨識。
- 執行 `python3 bio/download-models.py` 下載並核對模型檔至 `bio/models/`，並可透過容器內執行 `python -I /app/twlist.py /models/tw_species.tsv` 建立臺灣物種名錄。
- BioCLIP 2 檔案為選用，自行匯出放進 `bio/models/` 後即自動啟用相片物種辨識。
- `MODELS_DIR`：掛載 `bio/models/` 供瀏覽器下載端側 BirdNET WASM 模型；未設時僅於伺服器端辨識。
- 授權提醒：BirdNET 為 CC BY-NC-SA 4.0（非商業、須標示出處）；onnxruntime-web 為 MIT。

## 語音

`AZURE_SPEECH_KEY`、`AZURE_SPEECH_REGION`：Azure 語音服務備援（免費層每月 5 小時），僅在瀏覽器與 App 皆無原生語音辨識時啟用；內建九成總量上限與單一身分每日 5 分鐘限流。

## 問問河與背景 AI

- `AGENT_URL`（例如 `http://gateway:8480`）與 `AGENT_TOKEN` 同時設定時啟用問問河。
- 代理閘道程式碼位於 [gateway/](../gateway/)，詳細設定見 [gateway/README.md](../gateway/README.md)。
- AI 紀錄整理與每週河川預設使用 `rivereyebg` 專案設定（可用 `AGENT_BG_PROJECT` 變更），與問問河預算分開計算。

## 外掛故事種子

預設建置不含任何專訪或特定河川故事。需要預載故事時有兩種方式：

1. **執行期載入（免重編譯）**：將故事 JSON 與對應圖片放入 `DATA_DIR/seed-stories/`，重啟後即自動匯入。
2. **編譯期內嵌**：放入 `seed/stories/` 後重新 `go build`。

已由管理員編修過或曾刪除（記於 `audit_log`）的故事不會被重複覆寫。

## Android App（選用 WebView 外殼）

Android 瀏覽器讀取相簿相片時，系統會移除 EXIF GPS。`android/` 提供零 Gradle 的薄型 WebView 外殼，自行讀取原檔以保留位置資訊，並支援從錄音 App 分享錄音進站。

需要 Android SDK build-tools 37.0.0、platform android-36 與 JDK：

```powershell
pwsh android/build.ps1 -SiteHost your-domain.example -AppId com.example.rivereye [-Release]
adb install -r android/build/rivereye.apk
```

正式簽章金鑰存放於使用者目錄 `.android/rivereye-release.keystore` 與 `.pass`（不進版控），請妥善備份。

## 容器化部署

### 本機或單機 Docker / Podman Compose

```bash
cp .env.example .env
docker compose up -d --build
# 視需求加入 --profile bio 與 --profile ai
```

### 遠端 SSH＋Podman 部署範本

專案根目錄的 [deploy.sh](../deploy.sh) 與 [bio/deploy.sh](../bio/deploy.sh) 為環境變數驅動的部署範本（不含任何主機位址或金鑰資訊）：

```bash
DEPLOY_HOST=your.server.example DEPLOY_USER=deploy SSH_KEY=~/.ssh/id_ed25519 bash deploy.sh
```

## 資料與備份

業務資料、相片與錄音全部儲存於 `DATA_DIR/rivereye.db`（WAL 模式）。

- 容器部署可直接備份資料卷（停止服務後執行 `podman volume export` 或複製整個 `data/` 目錄含 `-wal` 與 `-shm` 檔）。
- 資料庫遷移為單向升級；重大版本更新前請先停止服務並完整備份資料目錄。
