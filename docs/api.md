# API

`GET /api/health` 回健康狀態與版本。`/api/admin/*`、`/api/users`、`/api/stats`、`/api/schema`、`/api/query` 限管理員。已登入的寫入拒絕不同 Origin。

## 紀錄

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/feed` | 最新公開紀錄、地圖點位與計數 |
| GET | `/api/reports`、`/api/reports/:id` | 紀錄列表（`?mine=1` 是自己的全部）、單筆 |
| POST | `/api/reports` | 新增（multipart；`request_id` 冪等） |
| PUT、DELETE | `/api/reports/:id` | 管理員審查；管理員刪除或本人撤銷（`X-Report-Key`） |
| PUT | `/api/reports/:id/tags` | 改標籤（本人或管理員） |
| POST | `/api/reports/assist` | 說給河聽：回要改的欄位，不寫入 |
| GET | `/api/reports/:id/photos`、`/photo`、`/api/photos/:id/blob` | 相片資訊與內容 |
| GET | `/api/reports/:id/thumb` | 縮圖；沒有相片時是錄音的聲譜 |
| GET | `/api/reports/:id/audio` | 錄音 |
| GET | `/api/reports/near?lat=&lon=` | 60 公尺內的公開舊相片（對準舊相片拍） |
| GET | `/api/home` | 首頁摘要 |

## 聆聽與物種

| 方法 | 路徑 | 說明 |
|---|---|---|
| POST | `/api/listen?lat=&lon=&mode=chunk\|clip` | WAV → 物種、其他聲音、聲景、建議的標籤；不存錄音 |
| POST | `/api/listen/warm` | 先把模型載入 |
| GET | `/api/listen/meta`、`/models/…` | 手機上辨識的索引、模型與 wasm |
| GET | `/api/species/card?sci=` | 物種卡 |
| POST | `/api/feedback` | 意見回饋：`kind` 是 `species`（`report`、`sci`，`text` 是應該是什麼）或 `site`（`text` 必填）；`contact` 選填；匿名也能送 |
| GET、POST | `/api/speech/status`、`/api/speech/azure` | 語音辨識的 Azure 退路 |

## 時光與統計

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/places`、`/api/places/:id` | 回來最多次的地方（`?ids=`、`?mine=1`；`?pins=1` 是全部地方的座標與封面，走到附近時手機自己比對）、一個地方的時間軸（每一格有錄音的附 `engine`：引擎聲佔的比例） |
| GET | `/api/places/at?lat=&lon=` | 某座標屬於哪個地方 |
| GET | `/api/places/remind.ics?lat=&lon=` | 三個月後回來的行事曆提醒 |
| GET | `/api/report-stats`、`.csv` | 公開統計（`?river=&basin=&town=&kind=&tag=&months=`） |
| GET | `/api/weekly`、`/api/weekly/:週` | 每週河川 |

## 圖鑑

| 方法 | 路徑 | 說明 |
|---|---|---|
| POST | `/api/dex` | 自己的圖鑑：登入的本人，加上 body `reports:[{id,key}]`（這台裝置送出的送件編號，最多 200 則）。回 `n`（四類的數量與 `solid` 實章數）、`species`、`sounds`、`cells`（`m` 月、`p` 時段）、`places`、`river`、`home`（`{name, secs}` 主場河與河段名稱）、`marks`（`{yes, no}` 本人判斷過幾次）；每一格有 `first`、`report`、`n`。物種另有 `solid`（實章）、`you`（只靠本人說是）、`ask`（鉛筆章待判斷的那則）、`rar`（0 不標、1 常見–4 珍稀）、`rfirst`（公開紀錄裡第一個在主場河錄到）、`v`（季節 × 時段 0–15）、`m`（最近 8 次 `[紀錄, 時間, 等級 1 可能/2 很可能/3 確認/4 本人說是, 秒數或 -1, 有錄音, 公開時光點, 通過審查]`）；地方另有 `v`，在主場河上的有 `pos`（0–1，北端或西端是 0）與 `sec` |
| POST | `/api/dex/reset` | 只有示範帳號（其他 403）：清掉自己的鉛筆章判斷、離開隊伍（沒人的示範隊一起刪），供示範帳號從頭演示；`/api/dex` 對示範帳號多回 `demo: true` |
| POST | `/api/dex/mark` | 鉛筆章的判斷 `{report, key?, sci, yes, text?, ver?}`：登入的本人或這台裝置的送件編號；`yes:false` 只對本人隱藏這一則的這一種，第一次說不是會寫一筆物種回報（後台「回饋」）。400 學名不對、不是臺灣有紀錄的物種；404 找不到這則紀錄；429 |
| GET | `/api/dex/river?name=` | 這條河的候選：`secs`（河段）、`heard`（公開紀錄裡很可能以上的物種，附 `mm` 月份、`pp` 時段、`ss` 河段的位元遮罩與 `call: {report, t0}` 一段公開叫聲；敏感物種只有 `quiet`、不給河段與叫聲）、`near`（附近最近 30 天的鳥，eBird）、`places`（公開的時光點，附 `lat`、`lon`、`pos`、`sec`、`cover`）、`month`（`{key, cells:[[段, 時段]], species, sounds, records}` 這個月大家錄到的，不列人名）。120 秒快取 |
| GET | `/api/dex/team` | 要登入。自己的隊伍 `team: {id, name, code, river, max, members:[{name, me?, since}]}` 或 `null`、可選的隊名 `names`、`month: {key, from, to}`、`secs`、接力卡 `board: {cells, species, cap, stamps, total, done}`；管理員多 `admin: true` |
| POST | `/api/dex/team` | 要登入、管理員 403。`{do: create, name, river}`、`{do: join, code}`（不分大小寫）、`{do: leave}`（最後一人離開就刪隊）、`{do: rename, name}`；回同 GET。409 先離開現在的隊伍、這隊已經 8 個人了；404 邀請碼不對；400 隊名不對、找不到這條河；429 |
| GET | `/api/dex/teams?river=` | 這條河的隊伍排行（公開，只列隊伍）：`{river, month, total, teams:[{id, rank, name, members, stamps, done}]}`，同分同名次；示範帳號的隊只有示範帳號看得到。60 秒快取 |

## 問問河

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/chat/status`、`/api/chat`、`/api/chat/:序號` | 能不能用、對話列表、一個對話的訊息樹 |
| POST | `/api/chat/send` | 送出訊息 → SSE 串流回覆 |
| GET、POST | `/api/chat/:序號/stream/:回覆`、`/stop/:回覆` | 接續、停止 |
| POST | `/api/chat/:序號/locate/:回覆` | 回覆助理要的位置 |
| PUT、DELETE | `/api/chat/:序號` | 改名與記住分支、刪除 |
| POST | `/api/chat/adopt` | 登入後收進匿名對話 |
| GET | `/api/chat/:序號/photo/:相片` | 對話裡的相片（只有擁有者） |
| GET、POST | `/api/agent/manifest`、`/api/agent/tool/:name` | 給代理容器（內部權杖；`?profile=week` 是每週河川） |

## 故事與公告

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/stories`、`/api/stories/:代碼` | 已發布的故事（`?draft=1` 管理員看草稿） |
| GET | `/api/notices` | 已發布的公告 |
| GET | `/api/media/:sha` | 故事與公告的相片（`?w=640`、`?w=1280`） |

## 河川與外部資料

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/rivers`、`/api/river-info`、`/api/rivers/shape` | 名稱搜尋、空間參考、河道線 |
| GET | `/api/river/profile?name=&basin=` | 河川名片 |
| GET | `/api/area?bbox=` | 畫面裡有什麼 |
| GET | `/api/find?q=` | 地圖搜尋：座標、河川、水位站、監視影像 |
| GET | `/api/hydro`、`/api/hydro/map`、`/api/hydro/history?sid=` | 附近測站、地圖的水位站、近 24 小時水位 |
| GET | `/api/gov/{id}` | 圖層（可加 `?bbox=南,西,北,東`）：`rain`、`rpi`、`outlet`、`dust`、`soil`、`spots`、`cams`、`flood`、`sewer`、`reservoir`、`gwell`、`iriver`、`ebird`、`sounds` |
| GET | `/api/gov/status` | 要金鑰的來源是否啟用 |
| GET | `/api/sources` | 資料來源目錄 |
| GET | `/api/today`、`/api/alerts` | 今日河川、生效中的災害示警 |
| GET | `/api/cwa/radar`、`/api/cwa/radar/{時間}` | 雷達回波 |
| GET | `/api/cwa/forecast?town=`、`/api/cwa/tide?lat=&lon=` | 鄉鎮預報、潮汐 |
| GET | `/api/moenv/penalty?ems=`、`/patrol?basin=`、`/routes` | 水污染裁處、巡守隊、巡守路線 |
| GET | `/api/eco/near?lat=&lon=`、`/api/eco/fishban?river=` | 物種紀錄（TBIA）、封溪護漁 |
| GET | `/api/civic/birds?lat=&lon=`、`/hotspot?id=` | 附近與熱點的鳥種（eBird） |
| GET | `/api/civic/sounds?lat=&lon=`、`/osm?bbox=` | 自然聲音、親水設施 |
| GET | `/api/tdx/bike?bbox=` | 沿河自行車道 |
| GET | `/api/geo/status`、`/search`、`/place`、`/streetview`、`/here` | Google 開關與代打（金鑰不出伺服器） |
| POST | `/api/geo/usage` | 回報直連 Google 的圖磚數 |

## 帳號

| 方法 | 路徑 | 說明 |
|---|---|---|
| POST | `/api/auth/register`、`/login`、`/logout` | 註冊、登入、撤銷 session |
| GET | `/api/auth/me` | 身份 |
| POST | `/api/auth/profile`、`/emails`、`/merge` | 原子修改、綁郵箱、證明控制權合併 |
| POST | `/api/auth/reset` | 舊密碼證明或管理員代重設 |
| POST、GET | `/api/auth/avatar`、`/api/users/:id/avatar` | 上傳與讀取頭像 |

## 後台

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/admin/overview` | 總覽的數字 |
| GET、POST | `/api/admin/reports`、`/review` | 審查佇列、批次審查 |
| POST | `/api/admin/reports/:id/ai`、`/audio`、`/api/admin/species/:id` | AI 整理、錄音公開與否、物種的確認 |
| GET、POST | `/api/admin/feedback`（`?status=open\|done\|all`）、`/api/admin/feedback/:id` | 意見回饋的清單；標成處理好了或重新打開（`status`、`note`） |
| GET、POST | `/api/admin/ai`、`/requeue` | AI 整理的佇列、重新整理 |
| GET、POST | `/api/admin/stories`、`/:id` | 故事清單、新增、單篇 |
| PUT | `/api/admin/stories/:id/draft`、`/:id`、`…/revs/:版本` | 存草稿或存檔留言（帶版號，衝突回 409）、代碼與排序、補寫或修改歷史版本說明 |
| POST | `…/publish`、`…/unpublish`、`…/restore/:版本` | 發布（可附說明）、下架、還原（可附說明） |
| GET、DELETE | `…/revs`、`…/revs/:版本`、`/api/admin/stories/:id` | 歷史版本（含作者與說明）、刪除 |
| 全部 | `/api/admin/notices`、`/:id` | 公告 |
| GET、POST、DELETE | `/api/admin/media`、`/prune`、`/:sha` | 相片與清理 |
| GET、POST、DELETE | `/api/admin/blocks`、`/:sha256` | 相片黑名單 |
| GET、POST | `/api/admin/weekly`、`/:週/run`、`/:週` | 每週河川的清單、重寫、上下架 |
| GET、POST | `/api/admin/categories`、`/proposals/:歸類`、`/:名稱` | 標籤與提案 |
| GET | `/api/admin/audit`、`/api/admin/export/:名稱.csv` | 操作紀錄、CSV 匯出 |
| GET、PUT | `/api/users`、`/api/users/:id` | 用戶列表、原子修改 |
| POST | `/api/admin/users/:id/revoke` | 登出這個帳號的所有裝置 |
| GET、POST | `/api/stats`、`/api/schema`、`/api/query` | 管理統計、資料表結構、唯讀 SQL |
| POST | `/api/admin/reset` | 再驗密碼，清空業務資料 |
