# 地圖與河川名片

`map.js` 是引擎，只管地圖本身、不認識回報業務，容器無關。`map-info.js` 是本站資料的圖層與卡片，由 `app.js` 交給 `RiverEyeMap.create`。`river.js` 是河川名片與導覽。Leaflet 1.9.4 vendored 在 `public/leaflet/`，第一次開地圖才載入；`leaflet.css` 插在 `styles.css` 之前讓站內樣式勝出。

## 引擎

- 浮在地圖上的介面一律 `shield()`：Leaflet 1.9 的 disableClickPropagation 不擋 click，被點的節點在處理中被移除時，地圖會誤判為點到地圖。
- Leaflet 用 transform 定位圖示，圖釘的動畫只能放在偽元素。
- `opts.bare` 是純地圖（故事、時光用）：換底圖時舊圖留到新圖載好，`base`／`year` 載好才回。
- `pick(at)` 是回報選點：不改動地圖畫面記住的視野。
- 圖層 `off: true`：不列在面板與「全部開啟」，記住的狀態也不留，只留給站內連結打開。要收入口優先這樣做，程式留著。測量也是程式還在、沒有入口。
- 第一次開地圖（`api.freshLayers`）到 `SHOWCASE`（筏子溪），只開紀錄與聲音。
- 主題 `TOPICS` 一鍵開一組精選圖層、主題之間互斥；按下狀態由圖層推導，沒有自己的儲存。
- 定位跟隨到背景就停、回來再開。還沒拿到第一個位置時不停：App 的權限詢問會讓頁面暫時隱藏，停掉就收不到「不允許」，回來又重新要。
- 網址跟著視野：`/map#緯度,經度,層級`；`#緯度,經度` 對準某點；`#@緯度,經度` 放圖釘開「這裡是哪裡」。

## 圖磚來源

- **國土測繪中心 WMTS**：免申請、須標示來源、不得大量下載。`crossOrigin` 載入（對方給 CORS，worker 才能存一般回應）。最大原生層級是實測值。
- **水利署**用 ArcGIS REST 匯出：它的 WMS 樣式把分級文字印滿圖面，REST 用動態圖層關掉標籤。圖層代碼由服務目錄依名稱推導。
- **地質調查 WMS** 只給 EPSG:4326。WMS 與 ArcGIS 由伺服器即時繪製，高層級才載入。
- **時光機**：中研院 `HIST`（策展清單，CC BY-NC）＋由國土測繪中心 GetCapabilities 推導的歷年圖。各年只涵蓋部分地區，以 HEAD 探測畫面中心的圖磚，只列這裡有的年份。
- 國土測繪中心的空白圖磚是帶 Content-Length 的小檔，有內容的分塊傳送；中研院的空白圖是 799 位元組。
- 歷年正射影像在 z17 以上會混入別年影像，限到 16。事件航照同日多張併成一筆。

## Google 圖層（條款）

- 只在使用者選用時載入，不記成預設。session 存 localStorage，換金鑰作廢。
- 深色的一般地圖用另一個 session 帶地圖樣式，不對圖磚加濾鏡。
- 畫面上有任何 Google 圖層就顯示官方標誌（`gmaps-logo*.svg`，不可修改）與 viewport 版權字串。
- 每張開始載入的圖磚都算，攢著以 sendBeacon 回報；本頁超過上限或連續失敗就收掉所有 Google 圖層，回到國土測繪中心。
- 請求指定 `referrerPolicy: strict-origin-when-cross-origin`：全站是 same-origin，金鑰的網址限制要看到網域。
- 地點搜尋選了才切到 Google 底圖、結果只放在 Google 底圖上，離開就關掉那張卡。每次搜尋一個 session token；最近搜尋只存 place ID 與名稱。
- `app.js:embed()` 的街景、路線、地點詳細資訊是全螢幕畫面，不與國土測繪中心地圖同畫面。
- 開關取自 `RiverEyeApp.google()`。

## 本站圖層（`map-info.js`）

- 每層宣告 `group`＝面板的組；`ready` 看 `/api/gov/status`，來源沒啟用的圖層與主題晶片藏起來。
- 雷達是等距經緯度圖，切 12 條緯度帶各自定位，才貼合麥卡托地圖。
- 監視影像依來源實測的換圖頻率更新（`CAM_EVERY`），分頁在背景時暫停。
- `govLayer` 在低層級合成泡泡；`bubble: false` 的淹水感測、雨水下水道不聚合：沒積水的沒有資訊。
- 村里與地段由瀏覽器直連國土測繪中心。iNaturalist、維基百科與維基共享資源也是瀏覽器直連。

## 河川名片（`river.js`）

- 導覽由名片資料推導站點；第一站整條河不需要名片資料，所以按下就開始。
- 交給地圖一律 `RiverEyeApp.mapGo` 的 pending 物件（`at`、`layers`、`river`、`open`、`card(api)`）。
- `part`、`bind` 給河川故事重用名片的段落。
