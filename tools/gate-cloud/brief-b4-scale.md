# 量測：第三批與路徑索引的規模上限（S、M、L，雲端）

輪次：b4-scale 第 1 輪｜產品改動：無

不變式範圍：單點（只量測，不改產品）

共用狀態：無（不改產品程式）

基準：6132d54dc06164c3b3de9e9937503ad32c00eedb
分支：claude/b4-scale（從 origin/claude/exit-p2-b4-r1 的上述提交開）。
欄位讀者：不改資料表欄位；引用欄位時用 `git grep -nE "SELECT \*"` 與 `git grep` 核對讀者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改產品寫入點。

## 目的
第二階段下一次登記帳本前，要有同一個提交上三個規模的完整數字，並知道每個差異是哪個提交造成的。

## 要做的
1. 在基準上依序跑（每個都放背景、寫記錄檔；L 約 20–35 分鐘）：
   - `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`
   - `TMPDIR=/tmp node packages/storage/bench/scale.bench.mjs --tier=S,M,L --check --report=<檔>`（三個規模要在同一次跑）
   - `TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M`
   - `pnpm run bench:wal-limit -- --part=routine --check`
2. 每一個 FAIL 或與帳本不同的項目列成表：項目、登記值、實測值、差多少、變好或變差、五個量（executions、rows、bytes、vmSteps、changes）各自。
3. 用起點 07870040afdb43d8df7a5fcbd0045061fe38a1ac 同樣跑一次 S、M 與 read-paths；有差異的項目再往中間的提交找，指出是哪個提交、哪句 SQL 造成的。
4. 變差的項目各找出根因：多做了什麼、給誰用、能不能不做。L 有超過登記上限的，看成長是跟著總量還是跟著答案。
5. 重跑一次 read-paths，確認數字穩定。

已知會紅：wal-limit 的「200 finalizes…」因為永久刪除現在會清空 WAL（另一題處理），記下數字即可。

## 四個自查問題（逐題回答，附證據：檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、罕見又複雜的列為限制、結果如實）。
依據：第二階段對照（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md，你讀不到，結論在此）：
- 投影 = 從事實重建、讀取時回報完整度：已覆蓋（search-projection、session-paths、projector-read-gate 測試）
- 本任務的主題：缺（本題）
工作記錄查詢 S/wi-q/s-p210.out；盤點 S/redesign/research-p2-prestart-inventory.md；前例 S/redesign/research-prior-art-gaps.md。

## 資源與固定規則
- 資源：可跑測試：要實跑才能下結論。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景並分段；用 `timeout` 包起來，結束後確認沒有留下行程。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 不改產品檔與任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。不登記、不推送。不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 第三批規模量測 回報」：一句結論；「基準：6132d54dc06164c3b3de9e9937503ad32c00eedb」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
