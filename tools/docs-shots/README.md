# 文件盤點與截圖工具

發版前更新使用者文件時用。兩支程式都只讀 repository，不改 `docs/images` 與產品。

## 介面名稱比對

```bash
node tools/docs-shots/audit-terms.mjs                 # 與 origin/main 的介面比對
node tools/docs-shots/audit-terms.mjs --old=<ref>     # 文件寫作時對應的版本
node tools/docs-shots/audit-terms.mjs --json
```

抽出文件裡「」、粗體與引號中的文字，和目前提交（`HEAD`）的 Web 語系檔、桌面 App 字串比對。同一個字串鍵在舊版是這段文字、現在換了文字，列為 `renamed`；舊版有、現在找不到是 `removed`；`unknown` 多半不是介面名稱，只需要看標為「next to a control word」的那一段。

## 操作動圖

```bash
pnpm build
node tools/docs-shots/shots.mjs --out=/tmp/shots            # 全部
node tools/docs-shots/shots.mjs --only=overview,history     # 只做幾段
```

需要 Python 3、Pillow 與 NumPy（組 GIF 與總覽圖）。Linux 需要 Noto Sans CJK（含 Bold；Debian／Ubuntu 是 `fonts-noto-cjk`）與 `fc-list`，缺粗體時腳本會停下。視窗固定 1360×860，主選單在左側。`DOCS_SHOTS_CHROMIUM` 可指定瀏覽器執行檔。

- 資料是 `content.mjs` 的虛構內容，經 REST API 與 MCP 工具呼叫的同一批儲存層方法寫入。系統狀態與 Agent 連線是假的「桌面 App 已連線」狀態。用量頁沒有寫入用的 API，沿用端到端測試的虛構回應。
- 虛構使用者的家目錄預設 `/home/demo`（畫面上看得到路徑），每次執行時建立、結束時刪除；已經存在而不是腳本建的就停止，可用 `--home=` 換位置。
- 時鐘固定在 `shots.mjs` 的 `NOW`，id 是流水號，時區 Asia/Taipei。
- 中英文各一份，檔名與 `docs/images/<語言>/walkthroughs` 相同；每段動圖的兩種語言共用一份調色盤。
- 另外產生 `overview-<語言>.png`，一次看完所有畫格。
- 同一台機器、同一個提交，兩次輸出應逐位元組相同。換作業系統或字型後像素會不同，正式圖請固定在同一台機器產生。
- 拍到的是瀏覽器裡的 Dashboard。桌面 App 視窗不在其中。
