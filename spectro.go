package main

// spectro.go：錄音的聲譜（純 Go 的短時傅立葉轉換，512 點、漢寧窗）。兩個用途：
//   specImage：沒有相片的紀錄的縮圖（thumb.go）——0–12 kHz 線性頻率、對數強度、深色底的色階，深淺色介面都看得清楚。
//   ndsiOf：NDSI（Normalized Difference Soundscape Index，Kasten et al. 2012）＝(生物聲 − 人為聲)／(生物聲 + 人為聲)，
//     人為聲取 1–2 kHz、生物聲取 2–8 kHz 的平均功率，−1（都是車聲、機械）到 1（都是鳥蟲蛙）。手機麥克風沒有校準，只比相對值、不給分貝。

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/jpeg"
	"math"
	"math/cmplx"
)

const specN = 512

// wavPCM：16 位元單聲道 PCM WAV 的樣本（-1–1）與取樣率；格式不對回 nil。
func wavPCM(b []byte) ([]float32, int) {
	rate, _, err := wavInfo(b)
	if err != nil {
		return nil, 0
	}
	for off := 12; off+8 <= len(b); {
		id, size := string(b[off:off+4]), int(binary.LittleEndian.Uint32(b[off+4:off+8]))
		body := off + 8
		if size < 0 || body+size > len(b) {
			size = len(b) - body
		}
		if id == "data" {
			n := size / 2
			out := make([]float32, n)
			for i := 0; i < n; i++ {
				out[i] = float32(int16(binary.LittleEndian.Uint16(b[body+2*i:]))) / 32768
			}
			return out, rate
		}
		off = body + size + size%2
	}
	return nil, 0
}

var specWin = func() []float64 {
	w := make([]float64, specN)
	for i := range w {
		w[i] = 0.5 - 0.5*math.Cos(2*math.Pi*float64(i)/float64(specN-1))
	}
	return w
}()

// fft：就地的基 2 快速傅立葉轉換（長度是 2 的次方）。
func fft(a []complex128) {
	n := len(a)
	for i, j := 1, 0; i < n; i++ {
		bit := n >> 1
		for ; j&bit != 0; bit >>= 1 {
			j ^= bit
		}
		j ^= bit
		if i < j {
			a[i], a[j] = a[j], a[i]
		}
	}
	for size := 2; size <= n; size <<= 1 {
		w := cmplx.Exp(complex(0, -2*math.Pi/float64(size)))
		for start := 0; start < n; start += size {
			wk := complex(1, 0)
			for k := 0; k < size/2; k++ {
				u, v := a[start+k], a[start+k+size/2]*wk
				a[start+k], a[start+k+size/2] = u+v, u-v
				wk *= w
			}
		}
	}
}

// power：從 at 開始一個窗的功率譜（前半，specN/2 個頻帶）。
func power(x []float32, at int, buf []complex128, out []float64) {
	for i := 0; i < specN; i++ {
		v := 0.0
		if at+i < len(x) {
			v = float64(x[at+i]) * specWin[i]
		}
		buf[i] = complex(v, 0)
	}
	fft(buf)
	for k := range out {
		re, im := real(buf[k]), imag(buf[k])
		out[k] = re*re + im*im
	}
}

// ndsiOf：整段錄音的 NDSI；太短或沒有聲音回 false。
func ndsiOf(wav []byte) (float64, bool) {
	x, rate := wavPCM(wav)
	if len(x) < specN*4 || rate < 16000 {
		return 0, false
	}
	buf := make([]complex128, specN)
	p := make([]float64, specN/2)
	hz := float64(rate) / specN
	var anthro, bio float64
	hop := max(specN, len(x)/2000) // 最多看兩千個窗（60 秒的錄音夠密）
	for at := 0; at+specN <= len(x); at += hop {
		power(x, at, buf, p)
		for k, v := range p {
			f := float64(k) * hz
			switch {
			case f >= 1000 && f < 2000:
				anthro += v
			case f >= 2000 && f < 8000:
				bio += v / 6 // 生物聲的頻帶寬六倍：比的是每 kHz 的平均功率
			}
		}
	}
	if anthro+bio <= 1e-12 {
		return 0, false
	}
	return math.Round((bio-anthro)/(bio+anthro)*1000) / 1000, true
}

// specImage：錄音的聲譜圖（w×h 的 JPEG）。
func specImage(wav []byte, w, h int) ([]byte, error) {
	x, rate := wavPCM(wav)
	if len(x) < specN || rate < 8000 {
		return nil, errThumb
	}
	top := min(specN/2, int(12000*specN/rate)) // 只畫到 12 kHz：鳥、蛙、蟲多半在這裡面
	buf := make([]complex128, specN)
	p := make([]float64, specN/2)
	cols := make([][]float64, w)
	hi := -1e9
	for c := 0; c < w; c++ {
		at := int(int64(c) * int64(max(0, len(x)-specN)) / int64(max(1, w-1)))
		power(x, at, buf, p)
		col := make([]float64, top)
		for k := 0; k < top; k++ {
			col[k] = 10 * math.Log10(p[k]+1e-12)
			hi = max(hi, col[k])
		}
		cols[c] = col
	}
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for c := 0; c < w; c++ {
		for y := 0; y < h; y++ {
			k := (h - 1 - y) * top / h
			v := (cols[c][k] - (hi - 70)) / 70 // 最強的往下 70 dB
			img.Set(c, y, specColor(v))
		}
	}
	var out bytes.Buffer
	if err := jpeg.Encode(&out, img, &jpeg.Options{Quality: 78}); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// specColor：0–1 → 深藍黑、靛、青綠、黃（像 viridis，深色底上亮的是聲音）。
func specColor(v float64) color.RGBA {
	stops := [][3]float64{{10, 14, 26}, {44, 36, 92}, {30, 120, 140}, {80, 190, 110}, {250, 230, 90}}
	v = max(0, min(1, v))
	f := v * float64(len(stops)-1)
	i := min(len(stops)-2, int(f))
	t := f - float64(i)
	a, b := stops[i], stops[i+1]
	return color.RGBA{uint8(a[0] + (b[0]-a[0])*t), uint8(a[1] + (b[1]-a[1])*t), uint8(a[2] + (b[2]-a[2])*t), 255}
}
