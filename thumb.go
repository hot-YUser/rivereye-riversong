package main

// thumb.go：紀錄的縮圖（動態、地圖卡片、審查；?w=720 是首頁的輪播）：首張相片，沒有相片就是錄音的聲譜圖。由原檔推導、只放記憶體，重啟即重建，不入庫。
// 標準庫只解 JPEG／PNG／GIF；其他格式（WebP、AVIF）與解不開的相片回 404，前端改顯示類別圖示。
// JPEG 依 EXIF Orientation 轉正：瀏覽器顯示原圖時會轉，縮圖必須一致。

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"net/http"
	"strconv"
	"sync"
)

const (
	thumbEdge     = 360        // 縮圖短邊像素（列表 112 CSS px × 3 倍密度）
	thumbBig      = 720        // ?w=720：首頁大標背後的輪播（約 360 CSS px 見方，兩倍密度）
	thumbMaxPix   = 50_000_000 // 超過就不解碼，保護記憶體
	thumbCacheMax = 256
)

// 相片 id 不重用（AUTOINCREMENT），再加大小防萬一；解不開的結果（nil）也快取，不重試。
type thumbKey struct{ id, size, edge int }

var (
	thumbMu    sync.Mutex
	thumbCache = map[thumbKey][]byte{}
	thumbSlots = make(chan struct{}, 2) // 同時最多兩張在解碼
)

// serveThumb：呼叫方已判 reportVisible。沒有相片的紀錄由錄音推導聲譜圖（spectro.go），錄音聽得到的人才看得到。
func serveThumb(w http.ResponseWriter, r *http.Request, reportID int) {
	key := thumbKey{edge: thumbEdge}
	if r.URL.Query().Get("w") == "720" {
		key.edge = thumbBig
	}
	audio := false
	if err := appDB.QueryRow("SELECT id,length(photo_blob) FROM report_photos WHERE report_id=? ORDER BY id LIMIT 1", reportID).Scan(&key.id, &key.size); err != nil {
		if ok, _ := audioOpen(r, reportID); !ok || appDB.QueryRow("SELECT length(wav) FROM report_audio WHERE report_id=?", reportID).Scan(&key.size) != nil {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		key.id, key.edge, audio = -reportID, 0, true // 負號：錄音的鍵（相片 id 都是正的）；聲譜圖只有一種大小
	}
	thumbMu.Lock()
	out, ok := thumbCache[key]
	thumbMu.Unlock()
	if !ok {
		var blob []byte
		q, arg := "SELECT photo_blob FROM report_photos WHERE id=?", key.id
		if audio {
			q, arg = "SELECT wav FROM report_audio WHERE report_id=?", reportID
		}
		if err := appDB.QueryRow(q, arg).Scan(&blob); err != nil {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		thumbSlots <- struct{}{}
		if audio {
			out, _ = specImage(blob, 480, 360)
		} else {
			out, _ = makeThumbEdge(blob, key.edge)
		}
		<-thumbSlots
		thumbMu.Lock()
		if len(thumbCache) >= thumbCacheMax {
			for k := range thumbCache {
				delete(thumbCache, k)
				break
			}
		}
		thumbCache[key] = out
		thumbMu.Unlock()
	}
	if out == nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Content-Length", strconv.Itoa(len(out)))
	w.Header().Set("Cache-Control", "private, max-age=86400")
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(out)
	}
}

var errThumb = errors.New("無法產生縮圖")

// makeThumbEdge：縮到短邊 edge 的 JPEG（問問河看回報相片用較大的 768）。
func makeThumbEdge(blob []byte, edge int) ([]byte, error) {
	cfg, _, err := image.DecodeConfig(bytes.NewReader(blob))
	if err != nil {
		return nil, err
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width*cfg.Height > thumbMaxPix {
		return nil, errThumb
	}
	img, _, err := image.Decode(bytes.NewReader(blob))
	if err != nil {
		return nil, err
	}
	small := orient(shrink(img, edge), jpegOrientation(blob))
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, small, &jpeg.Options{Quality: 76}); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// shrink：區塊平均縮小到短邊 edge（原本就小則不放大）。每個輸出像素最多取 4×4 個樣本，大圖也快。
func shrink(src image.Image, edge int) *image.RGBA {
	b := src.Bounds()
	sw, sh := b.Dx(), b.Dy()
	scale := 1.0
	if short := min(sw, sh); short > edge {
		scale = float64(edge) / float64(short)
	}
	dw, dh := max(1, int(float64(sw)*scale+.5)), max(1, int(float64(sh)*scale+.5))
	dst := image.NewRGBA(image.Rect(0, 0, dw, dh))
	ycc, _ := src.(*image.YCbCr) // JPEG 走快路徑，免逐點經介面轉色
	for dy := 0; dy < dh; dy++ {
		y0 := b.Min.Y + dy*sh/dh
		y1 := max(y0+1, b.Min.Y+(dy+1)*sh/dh)
		stepY := max(1, (y1-y0)/4)
		for dx := 0; dx < dw; dx++ {
			x0 := b.Min.X + dx*sw/dw
			x1 := max(x0+1, b.Min.X+(dx+1)*sw/dw)
			stepX := max(1, (x1-x0)/4)
			var r, g, bl, n uint32
			for y := y0; y < y1; y += stepY {
				for x := x0; x < x1; x += stepX {
					if ycc != nil {
						c := ycc.YCbCrAt(x, y)
						r8, g8, b8 := color.YCbCrToRGB(c.Y, c.Cb, c.Cr)
						r, g, bl = r+uint32(r8), g+uint32(g8), bl+uint32(b8)
					} else {
						rr, gg, bb, _ := src.At(x, y).RGBA()
						r, g, bl = r+rr>>8, g+gg>>8, bl+bb>>8
					}
					n++
				}
			}
			i := dst.PixOffset(dx, dy)
			dst.Pix[i], dst.Pix[i+1], dst.Pix[i+2], dst.Pix[i+3] = uint8(r/n), uint8(g/n), uint8(bl/n), 255
		}
	}
	return dst
}

// orient 依 EXIF Orientation 轉正：2 左右鏡像、3 轉 180°、4 上下鏡像、5 轉置、6 順轉 90°、7 反轉置、8 逆轉 90°。
func orient(src *image.RGBA, o int) *image.RGBA {
	if o < 2 || o > 8 {
		return src
	}
	w, h := src.Bounds().Dx(), src.Bounds().Dy()
	dw, dh := w, h
	if o >= 5 {
		dw, dh = h, w
	}
	dst := image.NewRGBA(image.Rect(0, 0, dw, dh))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			nx, ny := x, y
			switch o {
			case 2:
				nx = w - 1 - x
			case 3:
				nx, ny = w-1-x, h-1-y
			case 4:
				ny = h - 1 - y
			case 5:
				nx, ny = y, x
			case 6:
				nx, ny = h-1-y, x
			case 7:
				nx, ny = h-1-y, w-1-x
			case 8:
				nx, ny = y, w-1-x
			}
			copy(dst.Pix[dst.PixOffset(nx, ny):][:4], src.Pix[src.PixOffset(x, y):][:4])
		}
	}
	return dst
}

// jpegOrientation 讀 JPEG APP1 Exif 的 Orientation（1–8）；不是 JPEG、沒有或讀不懂都回 1。
func jpegOrientation(b []byte) int {
	if len(b) < 4 || b[0] != 0xFF || b[1] != 0xD8 {
		return 1
	}
	for i := 2; i+4 <= len(b); {
		if b[i] != 0xFF {
			return 1
		}
		marker := b[i+1]
		if marker == 0xDA || marker == 0xD9 { // 影像資料開始：表頭已讀完
			return 1
		}
		size := int(binary.BigEndian.Uint16(b[i+2:]))
		if size < 2 || i+2+size > len(b) {
			return 1
		}
		if seg := b[i+4 : i+2+size]; marker == 0xE1 && len(seg) > 6 && string(seg[:6]) == "Exif\x00\x00" {
			return tiffOrientation(seg[6:])
		}
		i += 2 + size
	}
	return 1
}

func tiffOrientation(t []byte) int {
	if len(t) < 8 {
		return 1
	}
	var bo binary.ByteOrder
	switch string(t[:2]) {
	case "II":
		bo = binary.LittleEndian
	case "MM":
		bo = binary.BigEndian
	default:
		return 1
	}
	off := int(bo.Uint32(t[4:]))
	if off < 8 || off+2 > len(t) {
		return 1
	}
	for k, n := 0, int(bo.Uint16(t[off:])); k < n; k++ {
		e := off + 2 + k*12
		if e+12 > len(t) {
			return 1
		}
		if bo.Uint16(t[e:]) == 0x0112 {
			if v := int(bo.Uint16(t[e+8:])); v >= 1 && v <= 8 {
				return v
			}
			return 1
		}
	}
	return 1
}
