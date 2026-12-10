package main

// sources.go：資料來源目錄——本站用到的每一份外部資料：在本站裡是什麼、誰提供、data.gov.tw 資料集編號、本站多久更新一次。
//   GET /api/sources  目錄＋每項的狀態：本站最近一次成功取得（fetched）、資料本身的時間（observed）、ok／late／fail／wait／off
// govKeep（gov.go）依這份目錄讓每個來源在 TTL 到期時自動重抓；新增來源一定要登記在這裡，否則不會自己更新、也不會列在資料來源頁。
// 上游的錯誤原文（網址可能帶金鑰）只寫 log，不外送。

import (
	"net/http"
	"strings"
	"time"
)

type source struct {
	ID       string
	Group    string
	Name     string
	Means    string // 在本站裡看到的是什麼
	By       string // 提供機關
	URL      string // 機關或資料頁
	DGT      []int  // data.gov.tw 資料集編號
	License  string // 空＝政府資料開放授權條款第 1 版
	Need     string // 要金鑰：cwa／moenv／tdx
	Mode     string // ""＝伺服器定時抓（Feeds）；demand＝查詢時才抓；direct＝瀏覽器直接載入；embed＝內嵌在程式裡
	Feeds    []*feed
	Obs      func() time.Time // 資料內最新的觀測時間
	MaxAge   time.Duration    // 觀測時間超過這麼久算延遲（0＝不檢查）
	Every    time.Duration    // demand 的快取時間
	Snapshot string           // embed 的資料版本日期
	Pace     string           // 上游資料本身多久更新一次（p*；不是本站的抓取週期）：資料集的性質，抓一次推導不出來。embed 一律 fixed
	MapOnly  bool             // 只畫在地圖上（圖磚、影像），問問河的工具查不到
}

const (
	pLive  = "live"     // 分鐘級（觀測、示警、即時影像）
	pHour  = "hour"     // 每小時
	pDay   = "day"      // 每天都有新的
	pSlow  = "slow"     // 每週到每月，或不定期
	pCast  = "forecast" // 預報
	pFixed = "fixed"    // 固定的參照資料與圖資
)

func keyOn(need string) bool {
	switch need {
	case "cwa":
		return cwaKey() != ""
	case "moenv":
		return moenvKey() != ""
	case "tdx":
		id, secret := tdxKeys()
		return id != "" && secret != ""
	case "ebird":
		return ebirdKey() != ""
	case "xc":
		return xcKey() != ""
	case "bio":
		return bioOn()
	}
	return true
}

// whenOf：上游的各種時間寫法（沒有時區的當臺灣時間）；看不懂回零值。
func whenOf(s string) time.Time {
	s = strings.TrimSpace(s)
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t
	}
	for _, layout := range []string{"2006-01-02T15:04:05", "2006-01-02 15:04:05", "2006-01-02T15:04", "2006-01-02 15:04",
		"2006/01/02 15:04:05", "2006/01/02 15:04", "2006-01-02", "2006/01/02", "20060102T1504"} {
		if t, err := time.ParseInLocation(layout, s, taipei); err == nil {
			return t
		}
	}
	return time.Time{}
}

// later：兩個時間取晚的；比現在晚一小時以上的（預報、錯誤資料）不算。
func later(t time.Time, s string) time.Time {
	u := whenOf(s)
	if u.After(t) && u.Before(time.Now().Add(time.Hour)) {
		return u
	}
	return t
}

// obsCol：精簡陣列第 col 欄（時間字串）的最新值。
func obsCol(f *feed, col int) func() time.Time {
	return func() (t time.Time) {
		rows, _ := f.value().([][]any)
		for _, r := range rows {
			if col < len(r) {
				s, _ := r[col].(string)
				t = later(t, s)
			}
		}
		return
	}
}

// obsField：原始清單（[]map）某欄的最新值。
func obsField(f *feed, key string) func() time.Time {
	return func() (t time.Time) {
		rows, _ := f.value().([]map[string]any)
		for _, r := range rows {
			t = later(t, str(r[key]))
		}
		return
	}
}

const (
	gWater = "即時水情"
	gWarn  = "示警與氣象"
	gEnv   = "水質與污染"
	gLife  = "生態與人文"
	gCivic = "民間與公民科學"
	gRoad  = "交通"
	gMap   = "地圖與圖資"
	gBase  = "內嵌的參照資料"
	gMore  = "其他服務"
)

var sources = []*source{
	{ID: "level", Group: gWater, Pace: pLive, Name: "即時水位", By: "經濟部水利署", URL: "https://opendata.wra.gov.tw/", DGT: []int{25768},
		Means: "河川水位站每 10 分鐘的水位（原始值，未經品管），地圖上水位站的顏色、24 小時曲線與首頁「警戒水位」都由它和警戒水位推導。",
		Feeds: []*feed{liveFeed}, MaxAge: time.Hour, Obs: func() (t time.Time) {
			m, _ := liveFeed.value().(map[string]liveLevel)
			for _, lv := range m {
				t = later(t, lv.At)
			}
			return
		}},
	{ID: "stations", Group: gWater, Pace: pDay, Name: "測站與警戒水位", By: "經濟部水利署", URL: "https://opendata.wra.gov.tw/", DGT: []int{22227, 32729, 22223, 36692},
		Means: "水位、雨量、流量測站的位置，以及各水位站的一、二、三級警戒水位（一級最嚴重）。",
		Feeds: []*feed{feedHydroRef}},
	{ID: "wracam", Group: gWater, Pace: pLive, Name: "河川監視影像", By: "經濟部水利署", URL: "https://opendata.wra.gov.tw/", DGT: []int{36687},
		Means: "水利署架在河邊的監視器；清單隨測站一起每天更新，畫面在打開時直接向水利署載入。",
		Feeds: []*feed{feedHydroRef}},
	{ID: "iotcam", Group: gWater, Pace: pLive, Name: "水資源物聯網影像", By: "經濟部水利署（民生公共物聯網）", URL: "https://ci.taiwan.gov.tw/",
		Means: "水利署物聯網的監視影格。九成以上的鏡頭只回「沒有影像」的預設圖，本站定期檢查、只列出有真畫面的。",
		Feeds: []*feed{feedIoTCams}},
	{ID: "swccam", Group: gWater, Pace: pLive, Name: "土石流觀測站影像", By: "農業部農村發展及水土保持署", URL: "https://data.moa.gov.tw/", DGT: []int{9327},
		Means: "山區溪流旁土石流觀測站的即時影像。",
		Feeds: []*feed{feedSwcCams}},
	{ID: "flood", Group: gWater, Pace: pLive, Name: "淹水感測", By: "經濟部水利署與地方政府（民生公共物聯網）", URL: "https://ci.taiwan.gov.tw/",
		Means: "路面淹水感測器量到的積水深度（公分），有積水的感測器在任何縮放都顯示。",
		Feeds: []*feed{feedFlood}, Obs: obsCol(feedFlood, 5), MaxAge: 3 * time.Hour},
	{ID: "sewer", Group: gWater, Pace: pLive, Name: "雨水下水道水位", By: "內政部國土管理署（民生公共物聯網）", URL: "https://www.nlma.gov.tw/",
		Means: "雨水下水道裡的水深與滿管比例，接近滿管表示排水快到極限。",
		Feeds: []*feed{feedSewer}, Obs: obsCol(feedSewer, 6), MaxAge: 3 * time.Hour},
	{ID: "reservoir", Group: gWater, Pace: pHour, Name: "水庫水情", By: "經濟部水利署", URL: "https://opendata.wra.gov.tw/", DGT: []int{45501, 41568},
		Means: "水庫的蓄水率、水位與進出流量（每小時），以及每日營運的有效容量。",
		Feeds: []*feed{feedResLive, feedResDaily}, Obs: obsField(feedResLive, "observationtime"), MaxAge: 6 * time.Hour},
	{ID: "gwell", Group: gWater, Pace: pHour, Name: "地下水位", By: "經濟部水利署", URL: "https://opendata.wra.gov.tw/", DGT: []int{161082, 32718},
		Means: "地下水觀測井每小時的水位；井的位置取自觀測井井況。",
		Feeds: []*feed{feedWellLive, feedWellPoints}, Obs: obsField(feedWellLive, "recordtime"), MaxAge: 6 * time.Hour},

	{ID: "alerts", Group: gWarn, Pace: pLive, Name: "災害示警", By: "國家災害防救科技中心（彙整各機關）", URL: "https://alerts.ncdr.nat.gov.tw/",
		Means: "生效中的水庫放流、降雨、淹水、河川高水位、土石流、強風等示警，與影響的鄉鎮。",
		Feeds: []*feed{feedAlerts}},
	{ID: "rain", Group: gWarn, Pace: pLive, Name: "雨量站", By: "交通部中央氣象署", URL: "https://opendata.cwa.gov.tw/", DGT: []int{9177}, Need: "cwa",
		Means: "全臺雨量站的 10 分鐘、1 小時、3 小時、24 小時與本日累積雨量（含水利署與水保署的站）。",
		Feeds: []*feed{feedRain}, Obs: obsCol(feedRain, 9), MaxAge: time.Hour},
	{ID: "radar", Group: gWarn, Pace: pLive, MapOnly: true, Name: "雷達回波", By: "交通部中央氣象署", URL: "https://opendata.cwa.gov.tw/dataset/observation/O-A0058-006", Need: "cwa",
		Means: "雷達整合回波（透明底圖），本站保留最近一小時、每 10 分鐘一張，可以播放看雨帶移動。",
		Feeds: []*feed{feedRadar}, MaxAge: time.Hour, Obs: func() time.Time {
			key, _ := feedRadar.value().(string)
			return whenOf(key)
		}},
	{ID: "forecast", Group: gWarn, Pace: pCast, Name: "鄉鎮天氣預報", By: "交通部中央氣象署", URL: "https://opendata.cwa.gov.tw/dataset/forecast/F-D0047-093", DGT: []int{9309}, Need: "cwa",
		Means: "「這裡是哪裡」所在鄉鎮未來幾個時段的天氣與降雨機率。",
		Mode:  "demand", Every: time.Hour},
	{ID: "tide", Group: gWarn, Pace: pCast, Name: "潮汐預報", By: "交通部中央氣象署", URL: "https://opendata.cwa.gov.tw/", DGT: []int{7038}, Need: "cwa",
		Means: "河口與沿海 15 公里內最近地點今天、明天的滿潮與乾潮時間。",
		Feeds: []*feed{feedTide}},

	{ID: "rpi", Group: gEnv, Pace: pSlow, Name: "河川水質", By: "環境部", URL: "https://data.moenv.gov.tw/", DGT: []int{6078}, Need: "moenv",
		Means: "河川水質測站每月採樣的河川污染分類指標（RPI：2 以下未受污染、超過 6 嚴重污染）與溶氧、生化需氧量、懸浮固體、氨氮。",
		Feeds: []*feed{feedRPI}, Obs: obsCol(feedRPI, 5), MaxAge: 75 * 24 * time.Hour},
	{ID: "outlet", Group: gEnv, Pace: pSlow, Name: "放流口", By: "環境部", URL: "https://data.moenv.gov.tw/", DGT: []int{106598}, Need: "moenv",
		Means: "事業的廢水放流口位置、承受水體與申報的懸浮固體濃度（近一年有申報的）。",
		Feeds: []*feed{feedOutlets}, Obs: obsCol(feedOutlets, 10)},
	{ID: "penalty", Group: gEnv, Pace: pSlow, Name: "水污染裁處", By: "環境部", URL: "https://data.moenv.gov.tw/", DGT: []int{34101}, Need: "moenv",
		Means: "列管事業近三年因水污染被裁處的紀錄（日期、金額、違反法條），附在放流口卡片上。",
		Feeds: []*feed{feedPenalty}, Obs: func() (t time.Time) {
			m, _ := feedPenalty.value().(map[string][]penalty)
			for _, list := range m {
				if len(list) > 0 {
					t = later(t, list[0].Date)
				}
			}
			return
		}},
	{ID: "dust", Group: gEnv, Pace: pHour, Name: "河川揚塵", By: "環境部", URL: "https://data.moenv.gov.tw/", DGT: []int{28203, 34734}, Need: "moenv",
		Means: "河川揚塵監測站每小時的懸浮微粒（PM10）與風速，枯水期河床裸露時特別重要。",
		Feeds: []*feed{feedDust, feedDustSites}, Obs: obsField(feedDust, "datacreationdate"), MaxAge: 6 * time.Hour},
	{ID: "soil", Group: gEnv, Pace: pSlow, Name: "土壤及地下水污染場址", By: "環境部", URL: "https://data.moenv.gov.tw/", DGT: []int{6351}, Need: "moenv",
		Means: "列管中的土壤或地下水污染場址（類型、污染物、管制類別）。",
		Feeds: []*feed{feedSoil}, Obs: obsCol(feedSoil, 7)},
	{ID: "patrol", Group: gEnv, Pace: pSlow, Name: "水環境巡守隊", By: "環境部", URL: "https://data.moenv.gov.tw/", DGT: []int{47261}, Need: "moenv",
		Means: "各流域由民間志工組成的水環境巡守隊與人數，列在河川卡片上。",
		Feeds: []*feed{feedPatrol}},
	{ID: "routes", Group: gEnv, Pace: pSlow, MapOnly: true, Name: "巡守路線", By: "環境部", URL: "https://data.moenv.gov.tw/", DGT: []int{8821}, Need: "moenv",
		Means: "水環境巡守隊的巡檢路線。",
		Feeds: []*feed{feedRoutes}},

	{ID: "species", Group: gLife, Pace: pSlow, Name: "附近物種", By: "臺灣生物多樣性資訊聯盟（TBIA）", URL: "https://tbiadata.tw/", License: "依每筆紀錄的授權",
		Means: "「這裡是哪裡」一公里內的物種紀錄：最常記錄的、保育類與魚類。公開資料的座標經過模糊化，只做範圍統計。",
		Mode:  "demand", Every: 24 * time.Hour},
	{ID: "fishban", Group: gLife, Pace: pSlow, Name: "封溪護漁", By: "農業部", URL: "https://data.moa.gov.tw/", DGT: []int{142755},
		Means: "各縣市公告的封溪護漁河段，依溪名對到河川卡片與「這裡是哪裡」。",
		Feeds: []*feed{feedFishBan}},
	{ID: "spots", Group: gLife, Pace: pSlow, Name: "河岸景點", By: "交通部觀光署", URL: "https://media.taiwan.net.tw/", DGT: []int{7777},
		Means: "觀光資訊資料庫的景點，只留離河道 300 公尺內的。",
		Feeds: []*feed{feedSpots}},

	{ID: "iriver", Group: gCivic, Pace: pDay, Name: "台灣河溪守護網", By: "台灣河溪網協會", URL: "https://iriver.tw/", License: "CC BY-NC 4.0（標示作者與台灣河溪守護網）",
		Means: "民眾與河溪團體上傳的河川現況（河溪樣貌、河川構造物、水質污染、工程擾動），以及護岸、底質、植被與水質的進階調查；地圖的「民間紀錄」圖層。",
		Feeds: []*feed{feedIRiver}, Obs: obsCol(feedIRiver, 5)},
	{ID: "inat", Group: gCivic, Pace: pDay, Name: "iNaturalist 公民觀察", By: "iNaturalist（臺灣社群：愛自然）", URL: "https://www.inaturalist.org/", License: "依每筆觀察的授權",
		Means: "民眾拍下、經社群鑑定的動植物觀察：地圖的「公民觀察」圖層、「這裡是哪裡」一公里內的物種，以及附錄音的觀察（只播放 CC 授權的）。",
		Mode:  "direct"},
	{ID: "ebird", Group: gCivic, Pace: pDay, Name: "eBird 鳥況", By: "康乃爾大學鳥類學研究室", URL: "https://ebird.org/", Need: "ebird", License: "eBird 使用條款",
		Means: "賞鳥者上傳的鳥類紀錄：離河川 500 公尺內的賞鳥熱點，以及「這裡是哪裡」三公里內近 30 天出現的鳥種。",
		Feeds: []*feed{feedEbirdSpots, feedEbirdTaxa}},
	{ID: "xc", Group: gCivic, Pace: pSlow, Name: "xeno-canto 自然聲音", By: "xeno-canto 基金會", URL: "https://xeno-canto.org/", Need: "xc", License: "依每筆錄音的 CC 授權",
		Means: "在臺灣錄下的鳥類、蛙類與昆蟲聲音，附聲譜圖；「這裡是哪裡」列出十公里內的錄音。",
		Feeds: []*feed{feedXC}},
	{ID: "birdnet", Group: gCivic, Pace: pFixed, Name: "BirdNET 鳥類聲音辨識", By: "康乃爾大學鳥類學研究室、開姆尼茨工業大學", URL: "https://birdnet.cornell.edu/", Need: "bio", License: "CC BY-NC-SA 4.0",
		Means: "Powered by BirdNET：聽紀錄附的環境錄音，辨識鳥類，只保留臺灣有紀錄的物種；與 Perch 一致、附近又有 eBird 紀錄才標「很可能」。",
		Mode:  "embed", Snapshot: "2026-10-17"},
	{ID: "perch", Group: gCivic, Pace: pFixed, Name: "Perch 動物聲音辨識", By: "Google Research", URL: "https://www.kaggle.com/models/google/bird-vocalization-classifier", Need: "bio", License: "Apache-2.0",
		Means: "聽紀錄附的環境錄音，辨識鳥類、蛙類與昆蟲，也聽得出流水、雨、風與人聲。",
		Mode:  "embed", Snapshot: "2026-10-17"},
	{ID: "wiki", Group: gCivic, Pace: pSlow, Name: "維基百科與維基共享資源", By: "維基媒體基金會與志工", URL: "https://zh.wikipedia.org/", License: "文字 CC BY-SA 4.0；相片依各檔授權",
		Means: "河川卡片上的維基百科介紹，以及「這裡是哪裡」附近的開放授權相片。",
		Mode:  "direct"},
	{ID: "osm", Group: gCivic, Pace: pSlow, Name: "開放街圖", By: "OpenStreetMap 貢獻者", URL: "https://www.openstreetmap.org/", License: "ODbL",
		Means: "離河川 300 公尺內的親水設施：廁所、飲水、休憩亭、自行車租借、觀景點、野餐區、下水坡道；地圖的「親水設施」圖層。",
		Mode:  "demand", Every: 7 * 24 * time.Hour},

	{ID: "roadcam", Group: gRoad, Pace: pLive, Name: "省道監視器", By: "交通部公路局（TDX 運輸資料流通服務）", URL: "https://tdx.transportdata.tw/", Need: "tdx",
		Means: "公路局監視器中離河川 50 公尺內的（多半在橋上），併入監視影像；畫面直接向公路局載入。",
		Feeds: []*feed{feedRoadCams}, Obs: func() time.Time { return cacheSaved("cams/") }},
	{ID: "bike", Group: gRoad, Pace: pSlow, Name: "河濱自行車道", By: "各縣市政府（TDX 運輸資料流通服務）", URL: "https://tdx.transportdata.tw/", Need: "tdx",
		Means: "各縣市的自行車道中沿著河川的路線（大半段離河川 200 公尺內）。",
		Feeds: []*feed{feedBike}, Obs: func() time.Time { return cacheSaved("bike/") }},

	{ID: "nlsc", Group: gMap, Pace: pFixed, MapOnly: true, Name: "國土測繪圖資", By: "內政部國土測繪中心", URL: "https://maps.nlsc.gov.tw/", DGT: []int{17219, 17220},
		Means: "底圖（臺灣通用電子地圖、正射影像、地形、灰階）、行政界與段籍、土壤液化、地質敏感區、使用分區、避難收容所、歷年正射影像與像片基本圖，以及「這裡是哪裡」的村里與地段。",
		Mode:  "direct"},
	{ID: "wramap", Group: gMap, Pace: pFixed, MapOnly: true, Name: "水利圖資", By: "經濟部水利署", URL: "https://gic.wra.gov.tw/",
		Means: "淹水潛勢（各種雨量情境）、河川區域、堤防、水門與抽水站、河川斷面、水源保護區、河川裸露地。",
		Mode:  "direct"},
	{ID: "geomap", Group: gMap, Pace: pFixed, MapOnly: true, Name: "地質圖資", By: "經濟部地質調查及礦業管理中心", URL: "https://www.gsmma.gov.tw/",
		Means: "活動斷層、地質圖與溫泉分布。",
		Mode:  "direct"},
	{ID: "history", Group: gMap, Pace: pFixed, MapOnly: true, Name: "臺灣百年歷史地圖", By: "中央研究院人文社會科學研究中心", URL: "https://gis.sinica.edu.tw/tileserver/", License: "CC BY-NC",
		Means: "時光機裡的日治堡圖與地形圖、1944 美軍航照、1966 Corona 衛星影像、經建版地形圖等。",
		Mode:  "direct"},

	{ID: "rivergis", Group: gBase, Name: "河川圖資", By: "經濟部水利署", URL: "https://gic.wra.gov.tw/", DGT: []int{25780, 25781, 9823, 16931, 173820},
		Means: "河川線、河道面、流域範圍、斷面與堤防：判斷相片在哪條河、整條河高亮與首頁小地圖。",
		Mode:  "embed", Snapshot: gisSourceDate},
	{ID: "rivercode", Group: gBase, Name: "河川代碼與基本資料", By: "經濟部水利署", URL: "https://opendata.wra.gov.tw/",
		Means: "河川名稱、代碼、主支流關係、管轄機關與治理區間。",
		Mode:  "embed", Snapshot: wrSourceDate},
	{ID: "respoints", Group: gBase, Name: "水庫位置", By: "經濟部水利署", URL: "https://gic.wra.gov.tw/",
		Means: "水庫的點位（水利署圖資主機不對國外主機開放，所以內嵌）。",
		Mode:  "embed", Snapshot: resPointsDate},

	{ID: "google", Group: gMore, MapOnly: true, Name: "Google 地圖平台", By: "Google", URL: "https://cloud.google.com/maps-platform/", License: "Google 地圖服務條款",
		Means: "選用時才載入的 Google 地圖、衛星、地形、即時路況、街景、地點搜尋、門牌地址與海拔；免費額度用完當天就暫停。",
		Mode:  "direct"},
}

type sourceOut struct {
	ID       string `json:"id"`
	Group    string `json:"group"`
	Name     string `json:"name"`
	Means    string `json:"means"`
	By       string `json:"by"`
	URL      string `json:"url"`
	DGT      []int  `json:"dgt,omitempty"`
	License  string `json:"license,omitempty"`
	Mode     string `json:"mode,omitempty"`
	Every    int64  `json:"every,omitempty"` // 秒
	State    string `json:"state"`
	Fetched  string `json:"fetched,omitempty"`
	Observed string `json:"observed,omitempty"`
	Snapshot string `json:"snapshot,omitempty"`
	Pace     string `json:"pace,omitempty"`
	MapOnly  bool   `json:"map_only,omitempty"`
}

var stateRank = map[string]int{"ok": 0, "late": 1, "wait": 2, "fail": 3, "off": 4}

func (s *source) out() sourceOut {
	o := sourceOut{ID: s.ID, Group: s.Group, Name: s.Name, Means: s.Means, By: s.By, URL: s.URL, DGT: s.DGT, License: s.License,
		Mode: s.Mode, Snapshot: s.Snapshot, State: "ok", Pace: s.Pace, MapOnly: s.MapOnly}
	if s.Mode == "embed" {
		o.Pace = pFixed
	}
	worse := func(st string) {
		if stateRank[st] > stateRank[o.State] {
			o.State = st
		}
	}
	if s.Need != "" && !keyOn(s.Need) {
		o.State = "off"
		return o
	}
	if s.Mode == "demand" {
		o.Every = int64(s.Every / time.Second)
	}
	if len(s.Feeds) == 0 {
		return o
	}
	o.Every = int64(s.Feeds[0].ttl / time.Second)
	var oldest time.Time
	for _, f := range s.Feeds {
		st := f.state()
		switch {
		case !st.has && st.failed && !st.fetching:
			worse("fail")
		case !st.has:
			worse("wait")
		default:
			if oldest.IsZero() || st.stamp.Before(oldest) {
				oldest = st.stamp
			}
			if time.Since(st.stamp) > 2*f.ttl+5*time.Minute {
				worse("late")
			}
		}
	}
	o.Fetched = stampOf(oldest)
	if s.Obs != nil {
		if t := s.Obs(); !t.IsZero() {
			o.Observed = stampOf(t)
			if s.MaxAge > 0 && time.Since(t) > s.MaxAge {
				worse("late")
			}
		}
	}
	return o
}

// getSources：GET /api/sources。
func (h *handler) getSources(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/sources" {
		return false
	}
	items := make([]sourceOut, 0, len(sources))
	for _, s := range sources {
		items = append(items, s.out())
	}
	out := map[string]any{"at": stampOf(time.Now()), "items": items}
	if keyOn("tdx") {
		out["tdx"] = tdxStatus()
	}
	w.Header().Set("Cache-Control", "no-cache")
	writeJSON(w, http.StatusOK, out)
	return true
}
