# AI 代理閘道（gateway）

「問問河」與背景 AI（紀錄整理、每週河川）使用的獨立 HTTP 代理迴圈服務。支援所有內建於 `@earendil-works/pi-ai` 的模型供應商（Google、OpenAI、Anthropic、OpenRouter、DeepSeek 等）。

## 設定方式

1. 複製設定範本並調整供應商與模型：

```bash
cp projects.example.json projects.json
```

2. 準備環境變數（例如透過 `compose.yaml` 或 `.env`）：
   - `RIVEREYE_AGENT_TOKEN`：與主程式 `AGENT_TOKEN` 相同的隨機權杖。
   - 對應供應商的 API 金鑰（依 `provider` 設定，如 `GEMINI_API_KEY`、`OPENAI_API_KEY`、`ANTHROPIC_API_KEY` 等）。

3. 本機啟動：

```bash
npm install --omit=dev --ignore-scripts
PIGW_CONFIG=./projects.json npm start
```

## 更新上游套件

上游套件更新頻率較高，有需要時可手動執行：

```bash
npm run upgrade-pi
```

該指令會以精準版本鎖定最新版 `@earendil-works/pi-agent-core` 與 `@earendil-works/pi-ai`，並驗證 npm registry 簽章。
