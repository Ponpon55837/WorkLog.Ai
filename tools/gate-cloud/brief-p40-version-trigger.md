# 素材：版本配發能不能由 trigger 做到，刪除專案後匯入會怎樣（雲端）

輪次：p40-version-trigger 第 1 輪｜產品改動：無

不變式範圍：單點（只做可重跑的實驗；第四階段開工前的證據，不改產品）

共用狀態：無（實驗自己的暫存資料庫）
欄位讀者：不改欄位；引用程式用 git grep 附位置，含 SELECT * 的查詢另外標出。

基準：30d3c955d59b61ec116296dbfa428c51a5af3133
分支：claude/p40-version-trigger。只新增 `docs/experiments/p40-version-trigger/`。

## 背景
兩台電腦以匯出檔互相匯入。現在用時間決定誰比較新，時鐘不準就會選錯。第四階段改成每列帶版本 `v = (n, a)`（n 是次數，a 是這台電腦的代號）與前一版 `prev`：
```
本機改內容：prev' = v，v' = (n + 1, 本機 a)
檔案列 F 對本機列 L：F.v = L.v ⟹ 相同；F.prev = L.v ⟹ F 接續 L，套用；L.prev = F.v ⟹ L 較新，保留；其餘 ⟹ 分歧，列出不覆蓋
```
「內容」= 該表欄位扣掉純本機欄位、版本欄與時間戳記欄。

## 要回答
**A. 配發（用基準真正的 schema，挑 `sessions`、`knowledge`、`session_decisions`、`outstanding_items`、`knowledge_pages`）**
用 trigger 能不能同時成立四件事：
1. 只有內容欄真的變了才配發（`IS NOT` 逐欄比），時間戳記或本機欄單獨變動不配發；
2. 匯入時照檔案的 `v`、`prev` 寫入，不再配發；
3. 永久刪除把別列的引用清成空值（含 `ON DELETE SET NULL`）時不配發；
4. 和基準現有的戳記 trigger（`stampedTableSql`）共存：每列事件計數器仍恰加 1，戳記不重複。
至少比三種做法：純 trigger、trigger 加交易內旗標列、寫入函式配發。各給 SQL、每次寫入多出的 VM 步數與頁寫入、批次語句與級聯下的行為、會漏的寫入路徑（用 git grep 列出基準上所有寫這五張表的語句數）。給一個建議與翻轉條件。
**B. 清空引用。** 規則候選：`比較時空值對任何值都算相同；套用時 new = 檔案值 ?? 本機值；清空不配發`，只用在 `knowledge.session_id`、`knowledge.(last_confirmed_session_id, last_confirmed_at)`、`knowledge_candidates.session_id`。窮舉兩台電腦、一筆 Session 加兩筆引用它的 Knowledge，動作含改內容、永久刪除、匯出匯入交錯、匯入自己的舊檔。查：有沒有蓋掉對方內容、有沒有每次匯入都報衝突、有沒有把空值傳到仍有該 Session 的那台、來回互匯會不會停。真值不得和規則同形，要由歷史推出。深度至少 5，狀態至少 1,000。
**C. 刪專案後匯入（跑基準產品）。** 四個情境：原匯出檔；另一台同路徑但專案 ID 不同；路徑沒有對應到本機；刪除後在同一資料夾重新登記再匯入。每個情境記錄現在會加回哪些資料，並用候選規則 `F.id = 紀錄.project_id ∨ rootKey(F 對應後的路徑) = 紀錄.root_key` 算出應該擋不擋。
**D. 大小。** 永久刪除一筆典型 Session 與一整個合成專案（M、L）時，「被刪的列 ∪ 被清空的 (表, 主鍵, 欄, 舊值)」存成一個檔的大小與記憶體尖峰。

每一項至少一個錯版會變紅。沒有做到的寫成限制，不要寫成通過。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/ruling-p4-inputs.md、S/redesign/advice-p4-inputs.md、S/redesign/ruling-p4-version-truth.md、S/redesign/ruling-external-prior-art-659.md；前例 S/redesign/research-p4-versions.md；工作記錄查詢 S/wi-q/s-p345-5.out、S/wi-q/s-p345-6.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-feedback`，`git switch -c claude/p40-version-trigger 30d3c955d59b61ec116296dbfa428c51a5af3133`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 腳本一條指令重跑，單支約一分鐘內；README 寫起始 SHA、問題、做法、最小反例、真值怎麼來、原始量測、理由、未證明範圍。只用合成資料。
- 要過：`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`。commit 英文訊息，寫 `#659`；推送的內容不寫模型名稱。
- 只推 claude/p40-version-trigger；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 2.5 小時內。

## 輸出
最後一則回覆，繁體中文，標題「# 版本配發素材結果」：起始與結束 SHA；A 到 D 各一句結論加數字；錯版變紅的證據；指令與實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`）；`## 同類`（附 git grep 指令；路徑寫資料夾本身）；`## 公式`；`## 測試`；`## 四問`（是不是根因、同類有沒有一起找、能不能改成公式、有沒有為過關動測試）；`## 未查`。
