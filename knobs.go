package main

// knobs.go：外部服務的網址與背景工作的時間。回歸檢查（check-report.mjs）以 Go -overlay 換成本機的假服務與很短的時間。

import "time"

var (
	nlscBase        = "https://api.nlsc.gov.tw"                                                                  // 國土測繪中心（鄉鎮村里查詢）
	tbiaAPI         = "https://tbiadata.tw/api/v1/occurrence"                                                    // 臺灣生物多樣性資訊聯盟（物種出現紀錄）
	azureSTT        = "https://%s.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1" // Azure 語音（%s＝區域）
	inatAPI         = "https://api.inaturalist.org"                                                              // iNaturalist（物種卡的相片、保育等級與參考錄音）
	wikiAPI         = "https://zh.wikipedia.org/api/rest_v1"                                                     // 中文維基百科（條目摘要）
	reportKeepDelay = 15 * time.Second                                                                           // 啟動後多久開始整理回報
	reportGap       = 2 * time.Second                                                                            // 整理完一則後隔多久做下一則
	reportIdle      = time.Minute                                                                                // 沒有可整理的回報時多久再看一次（有新回報會立刻叫醒）
	weekKeepDelay   = 2 * time.Minute                                                                            // 啟動後多久開始看每週河川該不該寫
	bioRetryGap     = 5 * time.Minute                                                                            // 物種辨識失敗後隔多久再試（三次就略過）
	aiBackoff       = []int64{60, 300, 1800}                                                                     // AI 整理失敗後隔多久再試（秒）；次數用完就標 failed
)
