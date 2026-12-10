# 內嵌故事種子目錄（seed/stories）

本開源架構預設不包含特定河川專訪或人物故事內容。

若希望新資料庫首次啟動時自動匯入預設故事，將 ProseMirror 故事 JSON 與對應圖片放進本目錄再重新編譯（`go build`）即可。匯入規則見 `stories.go:seedStories`；若只放非 `.json` 檔案則不匯入任何預設故事。

另支援於執行期將種子檔案放進 `DATA_DIR/seed-stories/`，啟動時同樣會檢查並匯入，無須重新編譯。
