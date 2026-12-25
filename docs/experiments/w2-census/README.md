# 議題重現普查

22 個未關閉議題的最小重現，全部經公開入口（store、MCP、Web 原始碼）在合成資料上跑。一題一檔；670 的畫面部分另放 `670-web.mjs`。

```bash
pnpm build
WI_MAIN_ROOT=<已建置的 main 檢出> docs/experiments/w2-census/run.sh          # 全部
WI_MAIN_ROOT=<已建置的 main 檢出> docs/experiments/w2-census/run.sh 603 623  # 指定題目
```

- `symptom`（輸出標 `[S]`）是議題回報的問題，通過表示看不到問題。
- `accept`（輸出標 `[n]`）是議題第 n 條驗收項目。
- 腳本遇到不符只記錄；結束碼非零才是腳本本身壞掉。
- `drafts/` 是測試草稿，不在測試設定的範圍內。採用時複製到 `tests/storage/`，匯入路徑已照那個位置寫好。
