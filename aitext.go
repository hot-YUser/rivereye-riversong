package main

// aitext.go：大型語言模型輸出的文字，進資料庫或頁面之前一律經過這裡（aiLine：去控制字元、截斷、全形括號換半形）。
// 物種：大型語言模型沒有物種辨識的專門訓練，各個系統提示以軟性規範說明（不自己從相片判斷是哪一種、只說大類；
// 使用者自己說的、專門模型辨識的照寫）——使用者的要求是用提示、不在程式裡替換或刪掉模型的文字。
// 這裡的物種名清單（iNaturalist 臺灣研究級觀察的中文俗名 seed/species_zh.txt，加上 eBird 的鳥種中文名）只剩兩個用途：
// 標籤名稱不能是物種名（isSpeciesName；標籤是類別，物種另由專門模型記錄），與每週河川核對物種名出現在工具輸出裡（weekly.go，防止編造事實）。

import (
	"bufio"
	_ "embed"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"
)

//go:embed seed/species_zh.txt
var speciesZhRaw string

var lifeClass = map[byte]string{'b': "鳥", 'f': "魚", 'a': "兩棲爬蟲", 'm': "哺乳動物", 'i': "昆蟲", 'p': "植物", 'o': "其他生物"}

var guard struct {
	sync.Mutex
	names map[string]string // 正規化後的名稱 → 大類
	max   int               // 最長的名稱（rune）
	birds int               // 已併入的 eBird 名稱數（0＝還沒併）
	sized int               // max 是在併入幾筆 eBird 名稱時算的
}

func normTW(s string) string { return strings.ReplaceAll(s, "台", "臺") }

func guardNames() (map[string]string, int) {
	guard.Lock()
	defer guard.Unlock()
	if guard.names == nil {
		guard.names = map[string]string{}
		sc := bufio.NewScanner(strings.NewReader(speciesZhRaw))
		for sc.Scan() {
			line := sc.Text()
			if line == "" || line[0] == '#' {
				continue
			}
			name, code, ok := strings.Cut(line, " ")
			if !ok || code == "" {
				continue
			}
			guard.names[normTW(name)] = lifeClass[code[0]]
		}
		for _, n := range lifeWords { // 大類本身不算物種名
			delete(guard.names, n)
		}
	}
	if guard.birds == 0 && keyOn("ebird") {
		v, _ := feedEbirdTaxa.peek()
		if taxa, _ := v.(map[string]string); len(taxa) > 0 {
			for _, zh := range taxa {
				zh = normTW(strings.TrimSpace(zh))
				if n := utf8.RuneCountInString(zh); n >= 2 && n <= 12 && guard.names[zh] == "" && allHan(zh) {
					guard.names[zh] = "鳥"
				}
			}
			guard.birds = len(taxa)
		}
	}
	if guard.max == 0 || guard.birds != guard.sized {
		guard.sized, guard.max = guard.birds, 0
		for k := range guard.names {
			guard.max = max(guard.max, utf8.RuneCountInString(k))
		}
	}
	return guard.names, guard.max
}

func allHan(s string) bool {
	for _, r := range s {
		if !unicode.Is(unicode.Han, r) {
			return false
		}
	}
	return s != ""
}

// isSpeciesName：整個字串就是一個物種名（AI 給的「其他是什麼」不能是物種名）。
func isSpeciesName(s string) bool {
	names, _ := guardNames()
	_, ok := names[normTW(s)]
	return ok
}

// aiLine：模型給的一行文字：去掉控制字元與換行、全形括號換半形（假冒不了系統標記）、截斷。
func aiLine(s string, n int) string {
	s = strings.Map(func(r rune) rune {
		if r == '\n' || r == '\r' || r == '\t' {
			return ' '
		}
		if unicode.IsControl(r) || r == 0x200b || r == 0x2028 || r == 0x2029 || r == 0xfeff {
			return -1
		}
		return r
	}, s)
	s = strings.Join(strings.Fields(s), " ")
	s = strings.NewReplacer("［", "[", "］", "]", "`", "", "<", "＜", ">", "＞").Replace(s)
	return truncRunes(s, n)
}

// aiJSON：從模型的輸出取出第一個 JSON 物件（模型偶爾會包程式碼區塊或前後多說一句）。
func aiJSON(text string, v any) error {
	i := strings.IndexByte(text, '{')
	j := strings.LastIndexByte(text, '}')
	if i < 0 || j <= i {
		return errors.New("沒有 JSON")
	}
	return json.Unmarshal([]byte(text[i:j+1]), v)
}
