package main

// alerts.go：災害示警。來源是國家災害防救科技中心的示警平台（CAP，彙整氣象署、水利署、農村發展及水土保持署等機關的
// 示警：水庫放流、降雨、淹水、河川高水位、土石流…），免金鑰、不開放跨來源，由伺服器代抓。
// ATOM 清單兩次讀取至少要間隔 3 秒（TTL 兩分鐘，遠大於此）；每則 CAP 內文（影響鄉鎮代碼、說明、指示）是靜態檔，
// 第一次在清單看到時才抓，依網址快取，清單不再列出就丟掉。只回尚未過期的。

import (
	"encoding/xml"
	"errors"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	ncdrBase = "https://alerts.ncdr.nat.gov.tw/"
	ncdrAtom = ncdrBase + "RssAtomFeed.ashx"
)

type alert struct {
	ID     string   `json:"id"`
	Event  string   `json:"event"`  // 水庫放流、降雨、強風…
	Sender string   `json:"sender"` // 發布機關
	Title  string   `json:"title"`
	Desc   string   `json:"desc"`
	Instr  string   `json:"instr,omitempty"`
	Level  string   `json:"level"`          // severe／moderate／minor（CAP severity 收斂成三級，給顏色用）
	Note   string   `json:"note,omitempty"` // 機關自己的分級，如「一級警戒」
	From   string   `json:"from"`           // 生效
	To     string   `json:"to"`             // 到期
	Codes  []string `json:"codes"`          // 影響區域的行政區代碼（縣市 5 碼、鄉鎮 7 碼，Taiwan_Geocode_103）
	Areas  []string `json:"areas"`          // 影響區域名稱
	Web    string   `json:"web,omitempty"`
	expire time.Time
}

type capDoc struct {
	MsgType string `xml:"msgType"`
	Info    []struct {
		Language    string `xml:"language"`
		Event       string `xml:"event"`
		Severity    string `xml:"severity"`
		Effective   string `xml:"effective"`
		Expires     string `xml:"expires"`
		SenderName  string `xml:"senderName"`
		Headline    string `xml:"headline"`
		Description string `xml:"description"`
		Instruction string `xml:"instruction"`
		Web         string `xml:"web"`
		Params      []struct {
			Name  string `xml:"valueName"`
			Value string `xml:"value"`
		} `xml:"parameter"`
		Areas []struct {
			Desc     string `xml:"areaDesc"`
			Geocodes []struct {
				Value string `xml:"value"`
			} `xml:"geocode"`
		} `xml:"area"`
	} `xml:"info"`
}

var capMu sync.Mutex
var capCache = map[string]*alert{} // CAP 網址 → 解析後的示警（nil＝取消或無法解析，不再重抓）

func capAlert(u, id string) *alert {
	capMu.Lock()
	a, seen := capCache[u]
	capMu.Unlock()
	if seen {
		return a
	}
	b, err := govGet(u, 1<<20)
	if err != nil {
		return nil // 下次清單更新時再試
	}
	var d capDoc
	if xml.Unmarshal(b, &d) == nil && d.MsgType != "Cancel" && len(d.Info) > 0 {
		info := d.Info[0]
		for _, in := range d.Info {
			if strings.HasPrefix(strings.ToLower(in.Language), "zh") {
				info = in
				break
			}
		}
		a = &alert{ID: id, Event: strings.TrimSpace(info.Event), Sender: strings.TrimSpace(info.SenderName),
			Title: strings.TrimSpace(info.Headline), Desc: strings.TrimSpace(info.Description), Instr: strings.TrimSpace(info.Instruction),
			Level: capLevel(info.Severity), From: info.Effective, To: info.Expires, Web: strings.TrimSpace(info.Web), Codes: []string{}, Areas: []string{}}
		for _, p := range info.Params {
			if p.Name == "severity_level" && p.Value != "" {
				a.Note = p.Value
			}
		}
		for _, ar := range info.Areas {
			if ar.Desc != "" {
				a.Areas = append(a.Areas, ar.Desc)
			}
			for _, g := range ar.Geocodes {
				if g.Value != "" {
					a.Codes = append(a.Codes, g.Value)
				}
			}
		}
		if a.Title == "" {
			a.Title = a.Event
		}
		if t, err := time.Parse(time.RFC3339, info.Expires); err == nil {
			a.expire = t
		}
	}
	capMu.Lock()
	capCache[u] = a
	capMu.Unlock()
	return a
}

func capLevel(s string) string {
	switch s {
	case "Extreme", "Severe":
		return "severe"
	case "Moderate":
		return "moderate"
	}
	return "minor"
}

var levelRank = map[string]int{"severe": 0, "moderate": 1, "minor": 2}

var feedAlerts = &feed{name: "Alerts", ttl: 2 * time.Minute, load: func() (any, error) {
	b, err := govGet(ncdrAtom, 8<<20)
	if err != nil {
		return nil, err
	}
	var d struct {
		Entries []struct {
			ID   string `xml:"id"`
			Link struct {
				Href string `xml:"href,attr"`
			} `xml:"link"`
		} `xml:"entry"`
	}
	if err := xml.Unmarshal(b, &d); err != nil {
		return nil, err
	}
	if len(d.Entries) == 0 && !strings.Contains(string(b), "<feed") {
		return nil, errors.New("示警清單格式不符") // 例如被限流時回的 <WarningMessage>
	}
	live := map[string]bool{}
	var urls, ids []string
	for _, e := range d.Entries {
		u := strings.TrimSpace(e.Link.Href)
		if !strings.HasPrefix(u, ncdrBase) || !strings.HasSuffix(strings.ToLower(u), ".cap") || live[u] {
			continue
		}
		live[u] = true
		urls, ids = append(urls, u), append(ids, e.ID)
	}
	// 新的內文同時最多抓 8 份（第一次載入有幾十則）
	got := make([]*alert, len(urls))
	sem := make(chan struct{}, 8)
	var wg sync.WaitGroup
	for i := range urls {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			sem <- struct{}{}
			got[i] = capAlert(urls[i], ids[i])
			<-sem
		}(i)
	}
	wg.Wait()
	list := []*alert{}
	for _, a := range got {
		if a != nil {
			list = append(list, a)
		}
	}
	capMu.Lock()
	for u := range capCache {
		if !live[u] {
			delete(capCache, u)
		}
	}
	capMu.Unlock()
	return list, nil
}}

// activeAlerts：尚未過期的示警，嚴重的在前、同級新的在前。
func activeAlerts() ([]*alert, time.Time, bool) {
	v, at := feedAlerts.peek()
	all, _ := v.([]*alert)
	now := time.Now()
	out := []*alert{}
	for _, a := range all {
		if a.expire.IsZero() || a.expire.After(now) {
			out = append(out, a)
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if levelRank[out[i].Level] != levelRank[out[j].Level] {
			return levelRank[out[i].Level] < levelRank[out[j].Level]
		}
		return out[i].From > out[j].From
	})
	return out, at, v != nil
}

// getAlerts：GET /api/alerts 生效中的示警。地區比對在前端（「這裡是哪裡」以國土測繪中心的鄉鎮代碼前 7 碼對 codes）。
func (h *handler) getAlerts(w http.ResponseWriter, r *http.Request, p string) bool {
	if p != "/api/alerts" {
		return false
	}
	list, at, ok := activeAlerts()
	w.Header().Set("Cache-Control", "no-cache")
	writeJSON(w, http.StatusOK, map[string]any{"at": stampOf(at), "items": list, "loading": !ok})
	return true
}
