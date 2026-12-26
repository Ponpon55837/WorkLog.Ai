# 任務：把回顧報告的原型與測試交出來（同一工作階段的第二份任務書）

這份任務書取代前一份「不推送」的限制，只放寬下面這一件事，其他規則不變。

1. 從你的檢出基準 991cf9776433b480926e1894fa55fd7e266974a1 開分支 `claude/report-reads-proto`。
2. 把 `proto/` 全部檔案放進 `docs/experiments/report-reads/`（含 F1–F21、隨機測試、舊報告測試、成本、一週資料、Markdown 產生器、新指南、四份樣張），加一份 README：怎麼跑、每支檔案做什麼、結果。測試檔的相對路徑改到能跑。
3. 只有合成資料；提交前自己看過一遍，沒有本機路徑、電子郵件或其他專案名稱。產品檔與既有測試不動。
4. 在新位置重跑一次 F1–F21、一批隨機測試與舊報告測試，通過才推。
5. 提交訊息英文、不寫模型名稱，結尾兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。只推 `claude/report-reads-proto`，不強制推送、不開 PR。

最後一則回覆，繁體中文，標題「# 回顧報告 原型交付」：完整 SHA、檔案清單、重跑結果。做完用 send_message 通知 @parent。
