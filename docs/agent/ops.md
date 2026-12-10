# 驗證環境、部署與備份

## 回歸檢查

三支檢查腳本（`check-auth-profile.mjs`、`check-admin.mjs`、`check-report.mjs`）皆自建暫存二進位與獨立 SQLite、跑真實 HTTP，結束後自動清理。`check-report.mjs` 以 Node 模擬閘道、生物辨識與外部 API，並用 Go `-overlay` 覆寫 `knobs.go`；`check-admin.mjs` 涵蓋舊憑證遷移、舊故事格式遷移、外掛故事種子與動態 OG 預覽圖驗證。

## 瀏覽器驗證注意事項

- 內建預覽窗格在 `localhost` 無法註冊 Service Worker，且分頁隱藏時會暫停 `requestAnimationFrame` 與定位。離線與快取測試請改用無頭 Chromium／Edge 搭配 CDP，並對頁面與 Worker target 同時套用網路模擬。
- 無頭瀏覽器啟動建議加上 `--disable-extensions --disable-sync` 與獨立 `--user-data-dir`，用完即刪除。
- 離開具 `beforeunload` 保護的頁面須處理 `Page.javascriptDialogOpening`。
- 對地圖元素避免呼叫 `scrollIntoView`，以免捲動 `overflow:hidden` 的 Leaflet 容器。
- 帶版號的 JS／CSS 採 `immutable` 快取，同版號修改後須以 `{cache: 'reload'}` 重新驗證。
- Chromium 的 `<dialog>` close 事件排於下一個動畫影格，背景分頁不會派發；長時間互動或動畫測試建議加上 `--disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-features=CalculateNativeWinOcclusion`。
- Google 功能可在無金鑰下透過 Go `-overlay` 替換端點加上 CDP 攔截完成測試。
- `check-report.mjs` 若在極短時間撞上背景排程寫入而出現 `database is locked`，重跑即可。

## 儲存與備份

- 業務圖片與頭像皆存於 SQLite BLOB，沒有獨立 uploads 目錄；搬遷服務時連同 `DATA_DIR` 一起搬移。
- 建議停止服務後複製整個 `DATA_DIR`（含 `-wal` 與 `-shm`），或透過 `deploy.sh` 在停機時匯出資料卷。
- Schema 遷移為單向，升級前務必保留舊版資料備份。

## 部署拓撲建議

- 建議以反向代理（如 Nginx、Caddy 或 Tunnel）將 HTTPS 流量轉發至本機 `127.0.0.1:8472`，並保留原始 `Host` 標頭以利動態 OG 預覽圖與 Origin 驗證運作。
- 主程式容器建議啟用唯讀根目錄（`--read-only`）、移除所有 Linux capabilities（`--cap-drop=ALL`）與 `no-new-privileges`。
- 選用的 `bio/` 與 `gateway/` 容器應僅掛載於內部容器網路，不開對外埠，並透過獨立權杖（`BIO_TOKEN`、`AGENT_TOKEN`）與主程式通訊。
- 若使用 SELinux 主機並讓主程式與 `bio/` 共用模型資料夾，掛載標籤須使用共享的 `:ro,z`。
- 若啟用 `RC_HOST` 做多版本前端預覽，`static.go:shellOf` 會讀取 `rc/public` 與 `rc/shell`，API 與資料庫仍由同一個行程服務。
