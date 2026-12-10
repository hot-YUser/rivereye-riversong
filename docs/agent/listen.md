# 聽：錄音、物種辨識、語音、權限

後端 `audio.go`、`listen.go`、`bio.go`、`events.go`、`species.go`、`spectro.go`、`speech.go`。服務 `bio/`（`infer.py`、`server.py`）。前端 `listen.js`、`listen-worker.js`、`wav.js`、`perm.js`、`voice.js`。

## 辨識

三個來源合併成一份（`listen.js:merge`）：手機上 BirdNET → 伺服器逐段 → 停止後整段確認。離線時只有手機的結果，送出後由 `bioStep` 補。

- 分級在 `bio.go:soundTiers`，門檻來自 1,722 段錄音與 1,199 張相片之 v2.2 大規模評測校準（取代早期 60 段／40 張小樣本）。Perch 的原始分數沒校準，所以改成臺灣物種之間的 softmax。
  - 鳥（Aves）：`likely`＝雙模型 ≥ 0.3 且 eBird 附近近期有紀錄；`maybe`＝雙模型 ≥ 0.3、BirdNET ≥ 0.5 或 Perch ≥ 0.8（Perch 單側 0.5–0.79 誤報達七成）。
  - 蛙（Amphibia）：`likely`＝Perch ≥ 0.85（解除都會區 TBIA 單頁截斷誤殺）或 Perch ≥ 0.7 且 TBIA 有紀錄；`maybe`＝Perch ≥ 0.5。
  - 昆蟲（Insecta）：僅 `maybe`（Perch ≥ 0.75，不升 `likely`）；哺乳類（Mammalia）：聲音不出種名（Top-1 僅 7.7%）。
  - 人聲：`HumanBirdNET >= 0.5 || HumanPerch >= 6.0`（野生誤報 2.9%），只記在 `human` 供後台參考、不擋公開。
  - 相片（BioCLIP 2，短邊 448 px）：`Score >= 0.30` 且 19,483 類預測熵 `entropy <= 4.5` bits 才留（非生物負樣本誤報由 9.0% 降至 4.0%）；`Score >= 0.85 && entropy <= 1.5` 給 `likely`（95.3% 精確率、1.5% 誤報），其餘給 `maybe`。
- 手機上只顯示「可能」。單窗太慢（slow）就改走伺服器。
- 模型裡不是物種的類別（人聲、引擎、狗、雨）照模型的辨認顯示，不寫進 `report_species`、不進統計。`eventZh` 的中文名推導不出來，兩個模型同一件事對到同一個名字。
- 結果卡的非物種類別門檻與物種的「可能」相同（`events.go:eventsOf`）：Perch 的 FSD50K 類別在純鳥鳴上也會給「哭聲」「呼吸聲」二、三成。已經列出物種時，「動物」「鳥鳴」「蛙」這類總稱不再列。低分的都還在「詳細」。
- 物種卡只收 `tw_species.tsv` 清單裡的學名（不讓任意的名字替我們去問外部服務），只轉有授權的相片與錄音。`wikiPage` 只照中文名或學名的條目，不搜尋。
- 小知識 `public/species-fun.json`（學名 → [一句話, 出處]）：推導不出來，人工寫、每一句對過出處（目前是中文維基百科）；物種卡的「小知識」與秧仔聽到時說的是同一份，前端直接讀，後端不碰。新增時學名要和 `tw_species.tsv` 一樣。
- 結果卡車聲（`share.engine >= 0.4`）或急流水聲（`share.stream >= 0.4` 且無 `likely` 物種）：秧仔 `noisy('engine'|'stream')` 開口提醒，牠不在才在卡片上寫 `.ls-hint`（一段錄音只說一次，記在 `sound.noisy`）。
- 手機麥克風沒有校準：NDSI 只算比值，不給分貝。

## 錄音

- `/api/listen` 不存錄音：結果以 sha256 為鍵放記憶體，送出後 `bioStep` 直接重用。`listenAt` 記最近一次聆聽，背景工作讓路。
- `public` 0＝管理員設為不公開、1＝公開（預設）、2＝管理員確認公開。人聲不影響公開，只記在 `human` 給後台參考。
- 舊資料因人聲被設成不公開的，`initDB` 改回公開；操作紀錄有 `report.audio` 的是管理員自己設的，不動。
- 讀公開錄音一律用 `audioPublic`／`audioPubSQL`（單筆、縮圖、聲音圖層、首頁）。`/audio` 不走相片的 media 例外。
- 錄音關掉降噪、回音消除與自動增益，用 32 kHz：Perch 的原生取樣率，BirdNET 只看到 15 kHz，不損失。
- 上傳的錄音檔以 `OfflineAudioContext` 解碼重取樣。
- `rivereyeSoundRows` 併進 `/api/gov/sounds`：前十一欄與 xeno-canto 的列相同，示範帳號不列。

## bio 服務

- BirdNET 與 Perch 常駐在 `infer.py serve` 子行程（長度前綴的工作從 stdin 進、JSON 從 stdout 出），閒置後結束；被 OOM 砍掉回 503，下一次重啟。
- 記憶體上限 760 MiB、不給 swap，所以一次一個；BioCLIP 先停常駐行程再以一次性子行程跑。
- BioCLIP 的 ONNX 本機匯出、不進 repo，放 `bio/models/`。`twlist.py` 每月重建臺灣物種清單；清單缺第 8 欄（別名）時 `bio/deploy.sh` 也會重建。
- 中文名要帶 `preferred_place_id=7887`：不帶時 iNaturalist 給的是「白頭鵯」「黑卷尾」，不是臺灣的「白頭翁」「大卷尾」。
- BirdNET v2.4 用舊的 eBird 學名（Streptopelia chinensis＝清單的 Spilopelia chinensis），對不上就聽不到珠頸斑鳩、洋燕、鳳頭蒼鷹。別名欄由 iNaturalist 的其他學名推導，鳥另外比英文名（其他類群的英文名不統一，會配錯，例如小雨蛙配到北美的蛙）；兩個物種搶同一個名字就不收。`infer.py:taiwan` 與 `listen.go:twSpecies` 把別名對回清單上的學名，所以兩個模型的結果才併得起來。
- 連不上或 503 重試後 skipped，錄音照收。

## 手機上辨識

- wasm 單執行緒：不開 COOP/COEP，開了會擋掉 Google 嵌入與跨站圖片。
- 模型與 wasm 的網址帶雜湊、放 `rivereye-models` 快取、由 `listen-worker.js` 刪舊版。`/api/listen/meta` 由 `MODELS_DIR` 的檔案推導，缺任何一個回 `{off:true}`。
- 省流量模式不下載。

## 聆聽畫面

- 先要麥克風，錄音開始了才要定位：同時要的話瀏覽器先問定位，App 裡第二個詢問更會被系統直接拒絕。逐段辨識不等定位。
- 介面寫信心度，不寫模型名稱；只有「詳細」列 BirdNET 與 Perch 的分數。
- `back()` 依序關詳細、物種卡、停聆聽，`app.js` 的 popstate 先問它。

## 權限（`perm.js`，實機踩到的）

定位一律經 `where`／`watch`。

- Chromium 把使用者看權限詢問的時間也算進定位的 timeout（還沒按允許就逾時），所以 `permissions.query` 是 prompt 時不給 timeout，允許了才開始算，另有沒人回答的上限 `cap`。
- App（WebView）的 `permissions.query` 一律回 prompt。
- Edge 的 Web Speech 沒有權限時不會自己詢問、直接 not-allowed，`mic()` 先用 getUserMedia 問。回 granted、asked（剛允許，這次按住已被詢問打斷）或 denied。
- `denied()` 的通知附動作鈕：App 開權限頁，瀏覽器到 `#faq-perm`。

## 語音（`voice.js`）

語音輸入依序試 Web Speech → App 的系統語音辨識 → Azure → 提示鍵盤麥克風。

- Web Speech 要實際啟動、收到 audiostart 才算支援；啟動就失敗要連續兩次才記下（記錯了這台就再也不能用說的）。
- 每次從頭重組這一輪的文字：Android 的 Chrome 每一段都是到目前為止的整句、還會回頭改字、夾著空白段落，取最後一段不是空白的；其他平台一段段接起來。
- App 的 WebMessage 通道只收 origin 為空字串的那則，訊息依 type 分給辨識與朗讀。
- 按住期間整頁擋掉 `selectstart`／`contextmenu`：按麥克風打開的面板蓋到手指下面時，長按落在面板的字上，Chromium 開始選字、送出 pointercancel，按住半秒就斷了。
- 按住超過 0.7 秒卻沒聽到時不切到打字：鍵盤會蓋住麥克風。
- 朗讀一句一個 utterance（Chrome 念長句會截斷）；語系寫法有 zh-TW、cmn-Hant-TW、Android 的 zh_TW_#Hant。
- Chrome 沒有使用者手勢不准念、iOS 要在手勢裡先念一次，所以放開麥克風時 `unlock()`。App 交給系統 TextToSpeech。
- Azure：一次一則、先記帳、九成就停。
