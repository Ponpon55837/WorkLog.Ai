# 任務：檔案歷史說出其他拼法、匯入不套用過期的延後（#592，雲端）

輪次：w2-small 第 1 輪｜產品改動：有

不變式範圍：單點（兩個互相獨立的小修；其他讀取與匯入規則不變）

共用狀態：無（檔案歷史是純讀取；偏好列原本由使用者操作與匯入兩處寫，修完後本機已有的列匯入不再寫，只剩使用者操作一個寫入者；設計已用 19,200 步隨機歷史驗過）

基準：6132d54dc06164c3b3de9e9937503ad32c00eedb
分支：claude/w2-small（從 origin/claude/exit-p2-b4-r1 的上述提交開）。
欄位讀者：不改資料表欄位；用 `git grep -nE "spellingsOf|LOCAL_DERIVED_FIELDS|attention_preferences|SELECT \*" -- packages apps tests` 核對讀者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改這些寫入點，都不影響。

## 開工第一步
先在基準上重現現象；重現不了就停下回報。設計寫的行號與現況不合時，以現在的程式為準並列出。

### #592 驗收清單
- [ ] 保留現行忽略大小寫的相容查詢。在所查路徑有多種已記錄拼法時，讓回應可辨認其範圍，並提供依原始大小寫精確查證的方式。精確查證以可核對的紀錄為依據，例如從已索引的候選驗證已存路徑，或使用保留大小寫的索引鍵。證據不足時只描述已保存的拼法。兩種拼法可能來自兩個檔案、大小寫改名或記錄差異。
- [ ] 以合成案例驗證精確查各拼法時，各只回該拼法的 Session。總數、驗證摘要、未結項與需留意項目遵循同一範圍。一次查兩種精確拼法要取得兩個結果。分頁游標只能沿用於同一匹配選擇和路徑。控制組仍能用不同大小寫查到單一已記錄拼法。
- [ ] 保留斜線與 `./` 的正規化、專案隔離、作廢排除與回應預算。覆蓋舊匯入資料及大小寫改名，查證只依資料庫內的原始拼法和已存在的證據。#572 的改名線索按其既有議題驗收。
- [ ] 用有大量歷史、但只有一種拼法的合成資料比較延遲與回應大小。若預設查詢無法在現有預算內可靠檢出所有拼法，先讓明確選用的精確查詢可用，並標明回傳範圍。

## 設計（照做，兩件各一個提交）
**A. #592。** 規格：`git fetch origin claude/w2-path-case && git ls-tree -r --name-only 112d172f docs/experiments/w2-path-case`，README 全部照做，採用「exact 也列出其他已記錄的拼法」：
```
spellings = |S(k) ∪ A| > 1 ∧ S(k) ≠ ∅ 時給 S(k)；A = {x}（exact）或 ∅（key）
```
行為與文字一個提交。既有斷言 `exact` 不給 `spellings` 是契約改變，訊息寫理由。

**B. 匯入不套用過期的延後。** 現象與重現：`git fetch origin claude/w2-item-revisit && git show a1c30ddf:docs/experiments/w2-item-revisit/README.md` 第 5 節與 `run-product.mjs`。
根因：`packages/storage/src/project-data-transfer.ts` 的 LOCAL_DERIVED_FIELDS 對 attention_preferences 只留 state、snoozed_until，卻換成檔案的 source_revision，等於把本機舊的延後套到使用者沒看過的內容。
```
merge(本機, 檔案) = 本機有這一列就整列取本機；沒有就是可見
```
修成整列留本機。順便核對：預覽的計數與實際一致、重複匯入第二次沒有變更、兩台電腦互相匯入後各自保留自己的選擇。同類欄位（knowledge 的慣例、請求的衍生欄位）有沒有同樣「只留一半」的情形要查，有就列出來，不在這次修。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；檔案歷史、project-data、attention 相關 storage 測試與 apps/mcp 全套（工具說明總長有上限，不改數字）通過；
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 與基準比，有差異就逐項列出原因，不登記。
- 每個錯版實際改壞一次（不提交），`timeout 120` 包起來單獨跑，附變紅的斷言。新測試要能在 Node 24 與 Windows 跑。
- 使用者文件、`docs/releases/1.8.0-notes.md`（中英）與 `CHANGELOG.md` 更新；文字不用敬語。
- 每個提交都能單獨建置與過型別；訊息用英文，寫根因、式子與成本，寫「Not to be released on its own.」，不寫模型名稱；結尾兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。
- 不做前例研究：理由：設計已對照過前例，這輪只實作。

## 四個自查問題（逐題回答，附證據：檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、罕見又複雜的列為限制、結果如實）。
依據：設計報告（在分支上，見上）；不屬 Phase 2–4。
工作記錄查詢 S/wi-q/s-p210.out；盤點 S/redesign/research-p2-prestart-inventory.md；前例 S/redesign/research-prior-art-gaps.md。

## 資源與固定規則
- 資源：可跑測試：要實跑才能下結論。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景並分段；用 `timeout` 包起來，結束後確認沒有留下行程。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 不改任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/w2-small`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 小修 實作回報」：一句結論；「基準：6132d54dc06164c3b3de9e9937503ad32c00eedb」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；每個錯版的變紅證據；介面文字全文；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
