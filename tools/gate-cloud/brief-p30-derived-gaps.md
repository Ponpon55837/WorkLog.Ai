# 素材：第三階段還缺的四項量測與清單（雲端）

輪次：p30-derived-gaps 第 1 輪｜產品改動：無

不變式範圍：單點（只做可重跑的實驗與清單；第三階段開工前的證據，不改產品）

共用狀態：無（實驗自己的暫存資料庫）
欄位讀者：不改欄位；引用程式用 git grep 附位置，含 SELECT * 的查詢另外標出。

基準：30d3c955d59b61ec116296dbfa428c51a5af3133
分支：claude/p30-derived-gaps。只新增 `docs/experiments/p30-derived-gaps/`。

## 要回答
**A. 三個欄位的所有寫入點。** `knowledge.last_confirmed_session_id`、`last_confirmed_at`、`review_json` 要改成由有效回報推導：
```
有效(f)   ⟺ f.reversed_at 是空值 ∧ (f.session_id 是空值 ∨ 該 Session 存在且未作廢)
需要複查  ⟺ 最後反駁 > 最後確認 ∨ 同一 Session 兩種回報並存
```
列出每一個寫入點（含匯入、遮罩、刪除級聯、migration），逐一說明改成推導後答案會不會變；用基準產品造出「只有欄位、沒有回報列」的每一種來源；說明 `knowledge_feedback` 在 Session 永久刪除時留下還是跟著刪。提出回填列的 ID 算法，兩台電腦各自回填要得到同一個 ID，用兩個資料庫互匯驗證不會變兩筆。
**B. 兩個還沒判定的視窗。** `REPORT_SESSION_LIMIT`（200）、`OVERLAP_SCAN_LIMIT`（1,000）：各在產品上重現「第 N＋1 筆」時使用者看到什麼、有沒有標不完整、答案錯在哪裡。各給一條公式與建議（刪除、改續讀、或保留並寫理由）。另外用 git grep 找出 `packages/storage/src` 裡沒有進 `WINDOW_REGISTRY` 的字面值 `LIMIT <數字>`，逐一分類：會截斷答案、只取一筆、或有續讀。
**C. 由檔案找相關的頁。** 一筆 Session 寫入時要找出「依據路徑與它的檔案有交集」的知識頁。比較兩種：兩段連接（路徑 → 引用過該路徑的 Session → 引用那些 Session 的頁）與另存「頁的依據路徑」反查表。資料量 S、M、L，熱檔至少 2,549 筆 Session；量步數、讀列數、每次寫入多出的列、頁更新時的成本。給建議與翻轉條件。
**D. 兩個新索引的寫入成本，在 L 量一次完整收尾（finalizeSession）前後差。** 一個是加寬的完成時間索引，含開始時間與有守衛的驗證狀態 `CASE WHEN json_valid(v) THEN json_extract(v,'$.status') ELSE 'not_supplied' END`；一個是 `(project_id, voided_at, 長度式 DESC)`，長度式 = 開始早於完成時的毫秒差，否則 0，時間不合法時取極大值。確認查詢計畫是涵蓋讀取、作廢最長那筆後最大值立刻變小、開始時間是空的／不早於完成／不合法三種列都不報錯。
**E. 前例（讀原文，附網址）。** 使用者把一則提醒隱藏之後，來了「無法判定是否與它有關」的新資料，成熟的告警或通知系統要不要讓提醒重新出現？至少讀兩個不同領域的官方文件或原始碼（例如告警去重與靜音、程式碼審查或議題追蹤的稍後提醒），寫出它們的規則。

A 到 D 每一項至少一個錯版會變紅。沒有做到的寫成限制。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/ruling-p3-inputs.md、S/redesign/advice-p3-inputs.md、S/redesign/ruling-external-prior-art-659.md；前例 S/redesign/research-prior-art-gaps.md；工作記錄查詢 S/wi-q/s-p345-1.out、S/wi-q/s-p345-2.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-feedback`，`git switch -c claude/p30-derived-gaps 30d3c955d59b61ec116296dbfa428c51a5af3133`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 腳本一條指令重跑，單支約一分鐘內（L 量測可較長，寫明時間）；README 寫起始 SHA、問題、做法、最小反例、真值怎麼來、原始量測、理由、未證明範圍。只用合成資料。外部查詢不含專案名稱或使用者資訊。
- 要過：`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`。commit 英文訊息，寫 `#659`；推送的內容不寫模型名稱。
- 只推 claude/p30-derived-gaps；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 3 小時內。

## 輸出
最後一則回覆，繁體中文，標題「# 第三階段補件素材結果」：起始與結束 SHA；A 到 E 各一句結論加數字；錯版變紅的證據；指令與實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／文獻／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`）；`## 同類`（附 git grep 指令；路徑寫資料夾本身）；`## 公式`；`## 測試`；`## 四問`（是不是根因、同類有沒有一起找、能不能改成公式、有沒有為過關動測試）；`## 未查`。
