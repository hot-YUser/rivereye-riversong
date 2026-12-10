package main

// events.go：聲音辨識模型裡「不是物種」的類別（人聲、引擎、狗、雨……）。v121 起照模型的辨認顯示，不再只拿來算聲景與人聲：
//   BirdNET 的 11 個（Human vocal、Dog、Engine、Siren……）與 Perch 的 198 個 FSD50K 類別（bio/infer.py 的 *_events）。
// 中文名推導不出來，只能翻一次（eventZh）；兩個模型同一件事對到同一個中文名，合併時以中文名為準。
// 不寫進 report_species：不算物種、不進統計。

import (
	"sort"
	"strings"
)

type bioEvent struct {
	Label string    `json:"label"`
	Score float64   `json:"score"`
	T0    float64   `json:"t0"`
	Times []float64 `json:"times"`
}

var eventZh = map[string]string{
	// BirdNET
	"Human vocal": "人聲", "Human non-vocal": "人的動作聲", "Human whistle": "口哨", "Dog": "狗", "Engine": "引擎",
	"Environmental": "環境聲", "Fireworks": "煙火", "Gun": "槍聲", "Noise": "雜訊", "Power tools": "電動工具", "Siren": "警笛",
	// Perch（FSD50K）
	"Accelerating_and_revving_and_vroom": "加速轟鳴", "Accordion": "手風琴", "Acoustic_guitar": "木吉他", "Aircraft": "飛行器",
	"Alarm": "警報", "Animal": "動物", "Applause": "鼓掌", "Bark": "狗吠", "Bass_drum": "大鼓", "Bass_guitar": "貝斯",
	"Bathtub_(filling_or_washing)": "浴缸放水", "Bell": "鈴聲", "Bicycle": "腳踏車", "Bicycle_bell": "腳踏車鈴",
	"Boat_and_Water_vehicle": "船", "Boiling": "沸騰", "Boom": "轟隆聲", "Bowed_string_instrument": "弓弦樂器",
	"Brass_instrument": "銅管樂器", "Breathing": "呼吸聲", "Burping_and_eructation": "打嗝", "Bus": "公車", "Buzz": "嗡嗡聲",
	"Camera": "相機快門", "Car": "汽車", "Car_passing_by": "車輛經過", "Cat": "貓", "Chatter": "交談聲", "Cheering": "歡呼",
	"Chewing_and_mastication": "咀嚼", "Chicken_and_rooster": "雞", "Child_speech_and_kid_speaking": "小孩說話",
	"Chime": "鈴鐺聲", "Chink_and_clink": "叮噹聲", "Chirp_and_tweet": "鳥鳴", "Chuckle_and_chortle": "輕笑",
	"Church_bell": "教堂鐘聲", "Clapping": "拍手", "Clock": "時鐘", "Coin_(dropping)": "硬幣掉落", "Computer_keyboard": "電腦鍵盤",
	"Conversation": "對話", "Cough": "咳嗽", "Cowbell": "牛鈴", "Crack": "碎裂聲", "Crackle": "劈啪聲", "Crash_cymbal": "碎音鈸",
	"Cricket": "蟋蟀", "Crow": "烏鴉", "Crowd": "人群", "Crumpling_and_crinkling": "揉紙聲", "Crushing": "壓碎聲",
	"Crying_and_sobbing": "哭聲", "Cupboard_open_or_close": "櫥櫃開關", "Cutlery_and_silverware": "餐具", "Cymbal": "鈸",
	"Dishes_and_pots_and_pans": "鍋碗瓢盆", "Domestic_animals_and_pets": "寵物", "Domestic_sounds_and_home_sounds": "居家聲音",
	"Door": "門", "Doorbell": "門鈴", "Drawer_open_or_close": "抽屜開關", "Drill": "電鑽", "Drip": "滴水聲", "Drum": "鼓",
	"Drum_kit": "爵士鼓", "Electric_guitar": "電吉他", "Engine_starting": "引擎發動", "Explosion": "爆炸", "Fart": "放屁",
	"Female_singing": "女聲歌唱", "Female_speech_and_woman_speaking": "女性說話", "Fill_(with_liquid)": "注水聲",
	"Finger_snapping": "彈指", "Fire": "火", "Fixed-wing_aircraft_and_airplane": "飛機", "Fowl": "家禽", "Frog": "蛙",
	"Frying_(food)": "油炸聲", "Gasp": "喘氣", "Giggle": "咯咯笑", "Glass": "玻璃", "Glockenspiel": "鐵琴", "Gong": "鑼",
	"Growling": "低吼", "Guitar": "吉他", "Gull_and_seagull": "海鷗", "Gunshot_and_gunfire": "槍聲", "Gurgling": "汩汩水聲",
	"Hammer": "鎚子", "Hands": "手部聲音", "Harmonica": "口琴", "Harp": "豎琴", "Hi-hat": "腳踏鈸", "Hiss": "嘶嘶聲",
	"Human_group_actions": "人群活動", "Human_voice": "人聲", "Idling": "引擎怠速", "Insect": "昆蟲",
	"Keyboard_(musical)": "電子琴", "Keys_jangling": "鑰匙聲", "Knock": "敲擊", "Laughter": "笑聲", "Liquid": "液體",
	"Livestock_and_farm_animals_and_working_animals": "家畜", "Male_singing": "男聲歌唱", "Male_speech_and_man_speaking": "男性說話",
	"Mallet_percussion": "槌擊樂器", "Marimba_and_xylophone": "木琴", "Mechanical_fan": "電扇", "Mechanisms": "機械聲",
	"Meow": "貓叫", "Microwave_oven": "微波爐", "Motor_vehicle_(road)": "機動車輛", "Motorcycle": "機車", "Music": "音樂",
	"Musical_instrument": "樂器", "Ocean": "海浪", "Organ": "風琴", "Packing_tape_and_duct_tape": "膠帶聲", "Percussion": "打擊樂",
	"Piano": "鋼琴", "Plucked_string_instrument": "撥弦樂器", "Pour": "倒水聲", "Power_tool": "電動工具", "Printer": "印表機",
	"Purr": "貓呼嚕", "Race_car_and_auto_racing": "賽車", "Rail_transport": "鐵路", "Rain": "雨", "Raindrop": "雨滴",
	"Ratchet_and_pawl": "棘輪聲", "Rattle": "嘎嘎聲", "Rattle_(instrument)": "搖鈴", "Respiratory_sounds": "呼吸道聲音",
	"Ringtone": "手機鈴聲", "Run": "跑步聲", "Sawing": "鋸東西", "Scissors": "剪刀", "Scratching_(performance_technique)": "刷碟",
	"Screaming": "尖叫", "Screech": "尖銳聲", "Shatter": "碎裂", "Shout": "喊叫", "Sigh": "嘆氣", "Singing": "歌唱",
	"Sink_(filling_or_washing)": "水槽放水", "Skateboard": "滑板", "Slam": "砰然關上", "Sliding_door": "拉門",
	"Snare_drum": "小鼓", "Sneeze": "打噴嚏", "Speech": "說話聲", "Speech_synthesizer": "合成語音", "Splash_and_splatter": "潑水聲",
	"Squeak": "吱吱聲", "Stream": "溪流", "Strum": "刷弦", "Subway_and_metro_and_underground": "捷運", "Tabla": "塔布拉鼓",
	"Tambourine": "鈴鼓", "Tap": "輕敲", "Tearing": "撕裂聲", "Telephone": "電話", "Thump_and_thud": "重擊聲", "Thunder": "雷聲",
	"Thunderstorm": "雷雨", "Tick": "滴答", "Tick-tock": "時鐘滴答", "Toilet_flush": "沖馬桶", "Tools": "工具",
	"Traffic_noise_and_roadway_noise": "車流噪音", "Train": "火車", "Trickle_and_dribble": "細流", "Truck": "卡車",
	"Trumpet": "小號", "Typewriter": "打字機", "Typing": "打字", "Vehicle": "車輛", "Vehicle_horn_and_car_horn_and_honking": "喇叭聲",
	"Walk_and_footsteps": "腳步聲", "Water": "水聲", "Water_tap_and_faucet": "水龍頭", "Waves_and_surf": "浪花",
	"Whispering": "耳語", "Whoosh_and_swoosh_and_swish": "咻咻聲", "Wild_animals": "野生動物", "Wind": "風聲", "Wind_chime": "風鈴",
	"Wind_instrument_and_woodwind_instrument": "管樂器", "Wood": "木頭聲", "Writing": "書寫聲", "Yell": "吼叫", "Zipper_(clothing)": "拉鍊",
}

// eventIcons：類別 → 圖示（styles.css 的 .i-名稱）；沒列的用 sound。
var eventIcons = func() map[string]string {
	m := map[string]string{}
	for icon, labels := range map[string][]string{
		"user": {"Human vocal", "Human non-vocal", "Human whistle", "Human_voice", "Speech", "Conversation", "Chatter", "Crowd", "Male_speech_and_man_speaking",
			"Female_speech_and_woman_speaking", "Child_speech_and_kid_speaking", "Laughter", "Shout", "Yell", "Screaming", "Whispering", "Singing",
			"Male_singing", "Female_singing", "Cheering", "Applause", "Clapping", "Cough", "Sneeze", "Breathing", "Walk_and_footsteps", "Run", "Human_group_actions"},
		"engine": {"Engine", "Engine_starting", "Idling", "Vehicle", "Car", "Car_passing_by", "Motorcycle", "Bus", "Truck", "Motor_vehicle_(road)",
			"Accelerating_and_revving_and_vroom", "Race_car_and_auto_racing", "Traffic_noise_and_roadway_noise", "Vehicle_horn_and_car_horn_and_honking",
			"Train", "Rail_transport", "Subway_and_metro_and_underground", "Aircraft", "Fixed-wing_aircraft_and_airplane", "Boat_and_Water_vehicle",
			"Power tools", "Power_tool", "Drill", "Sawing", "Mechanisms", "Siren", "Alarm"},
		"dog":     {"Dog", "Bark", "Growling"},
		"rain":    {"Rain", "Raindrop", "Thunderstorm"},
		"thunder": {"Thunder", "Boom", "Explosion", "Fireworks", "Gun", "Gunshot_and_gunfire"},
		"wind":    {"Wind", "Whoosh_and_swoosh_and_swish"},
		"wave": {"Stream", "Water", "Gurgling", "Trickle_and_dribble", "Splash_and_splatter", "Drip", "Pour", "Liquid", "Ocean", "Waves_and_surf",
			"Water_tap_and_faucet", "Fill_(with_liquid)"},
		"bird":   {"Chirp_and_tweet", "Crow", "Fowl", "Gull_and_seagull", "Chicken_and_rooster"},
		"frog":   {"Frog"},
		"bug":    {"Insect", "Cricket", "Buzz"},
		"mammal": {"Animal", "Wild_animals", "Cat", "Meow", "Purr", "Domestic_animals_and_pets", "Livestock_and_farm_animals_and_working_animals"},
		"noise":  {"Noise", "Environmental"},
	} {
		for _, l := range labels {
			m[l] = icon
		}
	}
	return m
}()

func eventName(label string) string {
	if zh := eventZh[label]; zh != "" {
		return zh
	}
	return strings.ReplaceAll(label, "_", " ")
}

func eventIcon(label string) string {
	if ic := eventIcons[label]; ic != "" {
		return ic
	}
	return "sound"
}

// eventUmbrella：只說「有動物、有鳥、有蛙」的總稱類別 → 它涵蓋的類群（"" 是任何物種）。已經列出那個類群的物種時不再重複。
var eventUmbrella = map[string]string{"Animal": "", "Wild_animals": "", "Chirp_and_tweet": "Aves", "Frog": "Amphibia", "Insect": "Insecta"}

// eventsOf：兩個模型的非物種類別合成一份（同一個中文名合併），門檻與物種的「可能」相同：任一個 ≥ 0.5，或兩個都 ≥ 0.3；
// rows 已經列出的類群不再列總稱；最多 n 個，分數高的在前。低分的照樣在「詳細」（modelRows）。
func eventsOf(res bioAudio, rows []speciesRow, n int) []js {
	heard := map[string]bool{}
	for _, x := range rows {
		heard[""], heard[x.group] = true, true
	}
	type row struct {
		zh, label, icon string
		bn, pe, t0      float64
		times           []float64
	}
	by := map[string]*row{}
	var order []string
	add := func(e bioEvent, perch bool) {
		zh := eventName(e.Label)
		x := by[zh]
		if x == nil {
			x = &row{zh: zh, label: e.Label, icon: eventIcon(e.Label), t0: e.T0}
			by[zh] = x
			order = append(order, zh)
		}
		if perch {
			x.pe = max(x.pe, e.Score)
		} else {
			x.bn = max(x.bn, e.Score)
		}
		for _, t := range e.Times {
			if !inFloats(t, x.times) {
				x.times = append(x.times, t)
			}
		}
		sort.Float64s(x.times)
	}
	for _, e := range res.BirdNETEvents {
		add(e, false)
	}
	for _, e := range res.PerchEvents {
		add(e, true)
	}
	out := []js{}
	sort.SliceStable(order, func(i, j int) bool {
		return max(by[order[i]].bn, by[order[i]].pe) > max(by[order[j]].bn, by[order[j]].pe)
	})
	for _, zh := range order {
		x := by[zh]
		if g, ok := eventUmbrella[x.label]; ok && heard[g] {
			continue
		}
		if !(max(x.bn, x.pe) >= 0.5 || (x.bn >= 0.3 && x.pe >= 0.3)) || len(out) == n {
			continue
		}
		if x.times == nil {
			x.times = []float64{x.t0}
		}
		out = append(out, js{"label": x.label, "zh": x.zh, "icon": x.icon, "bn": x.bn, "pe": x.pe, "t0": x.times[0], "times": x.times})
	}
	return out
}

func inFloats(v float64, list []float64) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

// modelRows：「詳細」裡一個模型的原始結果：[名稱, 學名或類別, 分數, sp|ev, 類群或圖示]，分數高的在前（含分級篩掉的低分）。
func modelRows(species []bioHit, events []bioEvent) [][]any {
	rows := [][]any{}
	for _, h := range species {
		rows = append(rows, []any{h.Zh, h.Sci, h.Score, "sp", h.Group})
	}
	for _, e := range events {
		rows = append(rows, []any{eventName(e.Label), e.Label, e.Score, "ev", eventIcon(e.Label)})
	}
	sort.SliceStable(rows, func(i, j int) bool { return rows[i][2].(float64) > rows[j][2].(float64) })
	return rows
}
