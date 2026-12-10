# 外部資料：政府、民間、河川與 GIS、Google

`river.go`、`gis.go`、`hydro.go`、`explore.go`、`gov.go`、`sources.go`、`today.go`、`alerts.go`、`cwa.go`、`moenv.go`、`eco.go`、`tdx.go`、`civic.go`、`google.go`。各圖層與端點看程式。

## 河川與空間

- 判斷「最近的河」用 `nearestRiver`：河川線層只有支流與部分河段的中心線，淡水河（河口以外）、高屏溪這類主流多半只有河道面。`nearestLine` 只看線。
- 同名河依「名稱＋中點所在流域」分組。警戒表以站名為鍵、各地有同名橋：測站的河川要對上警戒表的河川或流域（`alertLevels`）。
- `gis/*.gis` 是自訂二進位（TWD97），由 gitignored 的 `gis_raw/` 離線產生；產生器不在 repo，所以檔案不能手改。
- 測站、警戒值、監視影像清單先用內嵌快照，`feedHydroRef` 每天重抓、交易內整批替換；任一份抓不到或筆數掉太多就不動。河川代碼表只有快照。
- 水利署的 GIS 主機（`maps.wra.gov.tw`、`gic.wra.gov.tw`）擋境外連線、正式站在國外：伺服器連不到，瀏覽器在臺灣，前端的 ArcGIS 疊加層照常。水庫位置因此是快照。
- `explore.go` 的「這一帶」與河川名片全由記憶體 feed 與本站資料推導。外部的 iNaturalist 只等一下，沒等到這份名片不快取。展示區筏子溪的名片由 `profileWarm` 預熱。

## feed 與來源目錄

- `feed` 是記憶體快取，可重建，不進資料庫：過期時舊值先頂著、背景更新；失敗沿用舊值並記 log。
- `get` 完全沒有值時同步抓；`peek`／`rows` 從不等上游，回 `loading: true`，前端不留這份、過幾秒再要。
- `govKeep` 依 `sources.go` 目錄在背景重抓：雷達影格與水位紀錄靠它連續累積，所以新 feed 一定要登記。
- `/api/gov/{id}` 的列 [2]、[3] 是緯度、經度。
- `Pace` 是上游資料本身多久更新（資料集的性質，抓一次推導不出來），不是本站的抓取週期。
- `MapOnly`＝問問河查不到：核對 `agent.go` 的 `srcs(...)` 與 `index.go` 的 `Src`。
- 上游錯誤原文（網址可能帶金鑰）只寫 log。data.gov.tw 編號由匯出的目錄比對上游網址推導。
- `today.go`：今日河川給問問河的 `today` 工具與資料規模。全取記憶體裡的值。
- `alerts.go`：CAP 內文是靜態檔，新出現的才抓、依網址快取。地區比對在前端：地區代碼是縣市 5 碼或鄉鎮 7 碼＝`townCode` 的前 7 碼。

## 各來源的坑

- **民生公共物聯網**：SensorThings 在 `sta.colife.org.tw`。影像九成以上是同一張預設圖：定期抓標頭，最常見的大小就是預設圖，只留有真影像的站。
- **雨水下水道**：水位高程扣掉資料流的 `Base_Elev` 才是管內水深。
- **氣象署**：雨量負值＝儀器異常，給 null。雷達只放最新一張，本站累積最近一小時，以等距經緯度圖對齊。鄉鎮預報的 `cwaTownSets` 是資料集清單的對照表。
- **環境部**：filters 是 `欄位,運算,值` 以 `|` 連成「而且」，LIKE 已不支援。放流口量大，前端以 bbox 要。巡守路線平台只給 KML 網址，伺服器取 `<coordinates>` 轉成線。
- **TBIA**：不開放跨來源、座標模糊化，伺服器以格子中心查、快取。
- **國家文化記憶庫**：開放 API 不支援關鍵字搜尋，所以沒有做「老照片」。
- **交通部 TDX**：點數用完當月停用、不收費。全部排隊送，先記帳再送（`tdx_usage`，token 也算），接近上限就停。回應存 `tdx_cache`：重啟、部署或調整篩選都不重抓。只取省道監視器與沿河自行車道；不接路況新聞（九成五是施工）、縣市監視器（沒有快照）、國道監視器（MJPEG）。
- **台灣河溪守護網**：CC BY-NC 4.0，卡片標示作者並連回原頁。它的 API 也公開上傳者的電話與 email，用 `fields[...]` 只要需要的欄位，那些欄位根本不抓。
- **eBird**：金鑰放標頭；`sppLocale=zh` 是臺灣慣用名。
- **xeno-canto**：定期抓全臺一次、就地篩距離。保留所有權利的錄音與相片不給音檔、只給連結。
- **Overpass**：格子快取、一次只送一個請求。

## Google（`google.go`）

- 絕不付費：Cloud Console 每日配額是唯一硬保證。本站 `google_usage` 另外記帳，先記帳再代打，達上限停用相依功能；UTC-8 換日，比 Google 晚，偏保守。
- Google 回 429、403 或街景 OVER_QUERY_LIMIT、REQUEST_DENIED 時該功能暫停。
- 地點只要 location、viewport（Essentials 級）。Elevation 是 Pro 級，免費額度少。
- 伺服器金鑰不出伺服器。
- 條款不准長期存 Google 的座標，所以說給河聽不用它。其他條款見 `map.md`。
