package main

// species.go：物種卡（聆聽結果、紀錄詳情點物種開的那一張）。物種本身來自專門的辨識模型，這裡只補上公開的介紹與參考錄音：
//   GET /api/species/card?sci=學名  {sci, zh, group, photo:{url, by, lic, page}, status:{code, name, by}, wiki:{extract, url}, refs:[錄音]}
//   相片與保育等級取 iNaturalist（臺灣 place 7887 的「臺灣紅皮書」等級）；只給有開放授權的相片（保留所有權利的不轉，只連到它的頁面）。
//   介紹取中文維基百科，只照中文名或學名的條目（不搜尋：搜尋的第一筆可能是別的物種）。
//   參考錄音先用記憶體裡 xeno-canto 在臺灣的錄音（civic.go:feedXC，品質好的在前），沒有就找 iNaturalist 在臺灣有授權的錄音；最多兩筆。
// 一個學名快取一天（xeno-canto 還沒載好時不存）；外部服務查不到就少那一塊，不算失敗。

import (
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
)

var speciesCardCache = &civicCache{ttl: 24 * time.Hour}

var reSci = regexp.MustCompile(`^[A-Z][a-z]+( [a-z][a-z-]+){1,2}$`)

// redList：臺灣紅皮書（與 IUCN 相同的等級代碼）。
var redList = map[string]string{"cr": "極危", "en": "瀕危", "vu": "易危", "nt": "接近受脅", "lc": "無危", "dd": "資料缺乏"}

func speciesCard(sci string) js {
	if v, ok := speciesCardCache.get(sci); ok {
		m, _ := v.(js)
		return m
	}
	out := js{"sci": sci, "refs": []natSound{}}
	var tx struct {
		Results []struct {
			ID      int    `json:"id"`
			Name    string `json:"name"`
			Common  string `json:"preferred_common_name"`
			Iconic  string `json:"iconic_taxon_name"`
			Default *struct {
				URL string `json:"medium_url"`
				By  string `json:"attribution"`
				Lic string `json:"license_code"`
			} `json:"default_photo"`
			Status *struct {
				Status    string `json:"status"`
				Authority string `json:"authority"`
				Place     *struct {
					ID int `json:"id"`
				} `json:"place"`
			} `json:"conservation_status"`
		} `json:"results"`
	}
	q := url.Values{"q": {sci}, "rank": {"species"}, "per_page": {"3"}, "locale": {"zh-TW"}, "preferred_place_id": {"7887"}}
	if govJSON(inatAPI+"/v1/taxa?"+q.Encode(), 2<<20, &tx) == nil {
		for _, t := range tx.Results {
			if t.Name != sci {
				continue
			}
			out["zh"], out["group"], out["page"] = t.Common, t.Iconic, fmt.Sprintf("https://www.inaturalist.org/taxa/%d", t.ID)
			if p := t.Default; p != nil && p.Lic != "" && strings.HasPrefix(p.URL, "https://") {
				out["photo"] = js{"url": p.URL, "by": p.By, "lic": ccName(p.Lic)}
			}
			if st := t.Status; st != nil && st.Place != nil && st.Place.ID == 7887 {
				if name := redList[strings.ToLower(st.Status)]; name != "" {
					out["status"] = js{"code": strings.ToUpper(st.Status), "name": name, "by": st.Authority}
				}
			}
			break
		}
	}
	zh, _ := out["zh"].(string)
	for _, t := range []string{zh, sci} {
		if t == "" {
			continue
		}
		if w, ok := wikiPage(t); ok {
			out["wiki"] = w
			break
		}
	}
	out["refs"] = speciesRefs(sci)
	if v, _ := feedXC.peek(); v != nil || xcKey() == "" { // xeno-canto 還在載入（剛啟動）時不存，載好後才有最好的參考錄音
		speciesCardCache.put(sci, out)
	}
	return out
}

// speciesRefs：同一種的參考錄音（臺灣的、有授權能放的）。
func speciesRefs(sci string) []natSound {
	v, _ := feedXC.peek()
	list, _ := v.([]natSound)
	var refs []natSound
	for _, s := range list {
		if s.Sci == sci && s.Audio != "" {
			refs = append(refs, s)
		}
	}
	sort.SliceStable(refs, func(i, j int) bool { return refs[i].q < refs[j].q }) // xeno-canto 的品質 A 最好
	if len(refs) == 0 {
		q := url.Values{"taxon_name": {sci}, "sounds": {"true"}, "place_id": {"7887"}, "quality_grade": {"research"}, "per_page": {"10"}, "locale": {"zh-TW"},
			"fields": {"(uri:!t,observed_on:!t,user:(login:!t,name:!t),taxon:(name:!t,preferred_common_name:!t),sounds:(file_url:!t,license_code:!t))"}}
		var d struct {
			Results []struct {
				URI      string `json:"uri"`
				Observed string `json:"observed_on"`
				User     struct{ Login, Name string }
				Taxon    struct {
					Name   string `json:"name"`
					Common string `json:"preferred_common_name"`
				} `json:"taxon"`
				Sounds []struct {
					File string `json:"file_url"`
					Lic  string `json:"license_code"`
				} `json:"sounds"`
			} `json:"results"`
		}
		if govJSON(inatAPI+"/v2/observations?"+q.Encode(), 2<<20, &d) == nil {
			for _, o := range d.Results {
				if len(o.Sounds) == 0 || o.Sounds[0].Lic == "" || o.Taxon.Name != sci { // 保留所有權利的不轉播
					continue
				}
				by := o.User.Name
				if by == "" {
					by = o.User.Login
				}
				refs = append(refs, natSound{Src: "inat", Name: o.Taxon.Common, Sci: o.Taxon.Name, By: by, Lic: ccName(o.Sounds[0].Lic), Page: o.URI, Audio: o.Sounds[0].File, Date: o.Observed})
			}
		}
	}
	if len(refs) > 2 {
		refs = refs[:2]
	}
	if refs == nil {
		refs = []natSound{}
	}
	return refs
}

func (h *handler) getSpecies(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/species/card" {
		return false
	}
	sci := strings.Join(strings.Fields(r.URL.Query().Get("sci")), " ")
	if len(sci) > 80 || !reSci.MatchString(sci) {
		writeErr(w, 400, "學名不對", nil)
		return true
	}
	if tw := twSpecies(); tw != nil { // 有臺灣物種清單時只收清單裡的（不讓任意的名字替我們去問外部服務）
		if _, ok := tw[sci]; !ok {
			writeErr(w, 404, "不是臺灣有紀錄的物種", nil)
			return true
		}
	}
	if _, ok := speciesCardCache.get(sci); !ok {
		if msg := usageAllow(chatIdentity(r), "sp:", 30, 2000, 500, 1000, "查物種"); msg != "" {
			writeErr(w, 429, msg, nil)
			return true
		}
	}
	w.Header().Set("Cache-Control", "public, max-age=3600")
	writeJSON(w, 200, speciesCard(sci))
	return true
}
