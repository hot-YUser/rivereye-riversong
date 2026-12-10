# 第三方元件、字型、模型與資料來源授權聲明

本專案原始碼以 [MIT License](LICENSE) 釋出。下列內嵌套件、字型、參照資料，以及執行期另行下載之模型與開放資料，皆各自受其原始授權條款規範。

---

## 一、隨原始碼附帶之第三方程式與字型

| 元件 | 位置 | 授權條款 | 來源與備註 |
|---|---|---|---|
| `modernc.org/sqlite` | `go.mod` | BSD-3-Clause | Pure-Go SQLite 驅動，https://gitlab.com/cznic/sqlite |
| Leaflet 1.9.4 | `public/leaflet/` | BSD-2-Clause | 授權全文見 [public/leaflet.LICENSE](public/leaflet.LICENSE) |
| ProseMirror（14 個核心模組打包） | `public/vendor/prosemirror.*` | MIT | 授權全文見 [public/vendor/prosemirror.LICENSE](public/vendor/prosemirror.LICENSE) |
| ONNX Runtime Web 1.22.0 | `public/vendor/ort/` | MIT | 授權全文見 [public/vendor/ort/LICENSE](public/vendor/ort/LICENSE) |
| libheif（WASM 解碼器） | `public/libheif/` | **LGPL-3.0** | 未修改之獨立動態載入 WASM 模組；授權全文見 [public/libheif.COPYING](public/libheif.COPYING)。使用者可自行替換該模組；原始碼取自 https://github.com/strukturag/libheif 與 https://github.com/catdad-experiments/libheif-js |
| Carlito 字形圖集（ASCII 32–126） | `seed/ogfont.png` | SIL OFL 1.1 | 用於動態社群分享預覽圖頁尾網址渲染；字型來源為 Google Crosextra Carlito |
| `@earendil-works/pi-agent-core`、`@earendil-works/pi-ai` | `gateway/package.json` | MIT | AI 代理閘道選用依賴（執行 `npm install` 時安裝） |

---

## 二、內嵌之公開參照底資

下列資料於編譯時以 `go:embed` 內嵌於執行檔，僅作河川幾何匹配、測站對應與臺灣物種中名對照使用：

| 資料 | 位置 | 來源 | 授權條款 |
|---|---|---|---|
| 河川與區域排水幾何圖資 | `gis/river.gis`、`gis/riverx.gis` | 經濟部水利署 | 政府資料開放授權條款第 1 版（OGDL-Taiwan-1.0） |
| 河川代碼、流域、水庫與水情測站參照表 | `seed/*.json` | 經濟部水利署 | 政府資料開放授權條款第 1 版（OGDL-Taiwan-1.0） |
| 臺灣常見物種中名對照表 | `seed/species_zh.txt` | 公開物種名錄彙整（iNaturalist／TaiCOL 公開學名對照） | 依各來源公開名錄規範 |

---

## 三、執行期另行下載之物種辨識模型（未納入本倉庫）

啟用 `bio/` 服務並執行 `python3 bio/download-models.py` 時，會依 `bio/models.json` 下載外部模型並核對 SHA-256：

| 模型 | 來源 | 授權條款 | 商業使用限制 |
|---|---|---|---|
| BirdNET v2.4（INT8 ONNX） | Cornell Lab of Ornithology / Chemnitz University of Technology（轉換自 `tphakala/BirdNET-v2.4`） | **CC BY-NC-SA 4.0** | **限非商業使用**，須標示出處並以相同方式分享 |
| Perch v2（INT8 ONNX） | Google Research（轉換自 `tphakala/Perch-v2-Models`） | Apache-2.0 | 依 Apache-2.0 條款 |
| BioCLIP 2（選用，須自行匯出至 `bio/models/`） | Imageomics / OSU | MIT | 依模型卡與上游條款 |
| `tw_species.tsv`（執行期建置） | iNaturalist 臺灣研究級物種名錄（`bio/twlist.py`） | 依 iNaturalist 條款 | 僅含分類階層與公開物種名稱 |

---

## 四、執行期串接之外部開放資料與圖磚服務

| 服務 | 來源 | 授權與使用條件 |
|---|---|---|
| 水利署、環境部、氣象署、國土測繪中心、交通部 TDX | 中華民國各主管機關開放資料平臺 | 政府資料開放授權條款第 1 版（OGDL-Taiwan-1.0） |
| 臺灣百年歷史地圖圖磚 | 中央研究院人文社會科學研究中心 | **CC BY-NC**（限非商業使用並標示出處） |
| 台灣河溪守護網 | 台灣河溪網協會（iriver.tw） | **CC BY-NC 4.0**（限非商業使用並標示作者與來源） |
| 臺灣生物多樣性資訊聯盟（TBIA）、iNaturalist、維基百科 | 各社群與開放知識平臺 | 依各筆紀錄之 CC 授權標示 |
| OpenStreetMap（Overpass） | OpenStreetMap 貢獻者 | ODbL 1.0 |
| eBird、xeno-canto | Cornell Lab / xeno-canto Foundation | 依各平台 API 使用條款與錄音個別 CC 授權 |
| Google Maps Platform（選用） | Google | Google Maps Platform 服務條款；未設金鑰時不載入，且不經 Service Worker 快取 |

> **商業部署提醒**：本專案程式碼採用 MIT 授權，但若要用於商業用途，請自行替換或停用具非商業限制的外部模型與圖資（BirdNET、中研院百年歷史地圖、台灣河溪守護網）。
