# 任務：寫入上限第二輪——照訊息做就要過、舊資料不能被擋死（雲端，#735）

輪次：write-bounds-impl 第 2 輪｜產品改動：有

不變式範圍：全部（每一個能讓存下的值變大的寫入、兩條匯入路徑、每個匯出入口）

共用狀態：無（不加欄位、表或進度）；不屬 Phase 2–4

基準：7501bfbd8（claude/write-bounds 的末端；用 `git rev-parse origin/claude/write-bounds` 核對完整 SHA）
分支：claude/write-bounds-2（從基準開，只推這個分支）。S/ 開頭的檔案你讀不到，需要的都在本檔；紅隊報告全文（含重現程式與錯版）在 `git show origin/claude/exit-gate-scripts:tools/gate-cloud/write-bounds-rt.md`，**先整份讀完**。
欄位讀者：不增減資料表欄位；`git grep -nE "runSessionWrite|refuseGrownSession|refuseOversizedRow|projectDataRowExcess|hideSessionCopies|SELECT \*" -- packages apps` 核對每個呼叫端。
盤點處置：S/redesign/research-write-bounds-inventory.md 與現況相同；W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動都已在基準裡，不影響。
設計與紅隊：S/redesign/rt-write-bounds-design-disposition.md、S/redesign/rt-write-bounds-disposition.md（H 0、M 3、L 4；M1–M3 與 L1 主會話都已重現）；前例 S/redesign/research-write-bounds.md；這輪的盤點 S/redesign/research-write-bounds-r2-inventory.md（結論在下面的分類表）；先前 WI：S/wi-q/export-row-limit-1226.out。

### #735 驗收清單
- [ ] 每一個會讓已存內容變大或變深的寫入入口都有結論（含隱藏副本改寫的其他表）
- [ ] 三種過大內容都在寫入時被拒，什麼都不寫；**照訊息做一次就要過**
- [ ] 修正前存下的過大內容仍可讀、可編輯、可縮短、可改名、可作廢、可刪除；匯出時一次列全
- [ ] 沒超過時，匯出的內容與之前逐位元組相同
- [ ] 隨機資料：寫得進去就匯得出、匯得回，內容相同；兩條匯入路徑結果與訊息一致

## 根因
量的範圍寫成「sessions 這一列」，不是「這次寫入改到的每一列」（M3）；保護加在不會變大的寫入上（M2）；訊息沒有真的照著走一遍（M1、L1、L2）。

## 式子（不變，只是套用到每一列）
```
拒絕 ⟺ ∃ 這次寫入改到的列 row，∃ x ∈ over(row′) : size(x, row′) > size(x, row)
作廢不量：理由最長 1,000 字，不會讓單一欄位超限；已超限的列必須能作廢，才能永久刪除
```

## 盤點結論（主會話逐一看過約 120 處寫入）
| 類 | 結論 |
|---|---|
| 改寫 sessions 文字 | 已量，不變 |
| 改寫其他表既有文字 | 只有 `hide()`，補在那一處 |
| 把已存的舊內容抄進新列 | 改名備註（L1）；**知識異動紀錄 `knowledge-service.ts` insertKnowledgeAuditRow 的 before_json／after_json：先重現**（匯入一筆約 190 萬字元、含大量引號的知識內容，再改標題，看匯出會不會被擋）。會的話，抄本截短，原本的編輯不可被擋死；不會就寫明原因 |
| 只寫這次輸入（上限遠小於 200 萬）、只寫狀態 | 不加保護；作廢那層是多的 |

## 要做的事（各自獨立提交，先有會紅的測試；刪多於加）
1. M1：訊息改成「檔案清單連同 changedFiles 一起送，changedFilesMode replace」，中英文、三處（REST、MCP、文件）一致。`replace` 沒帶 `changedFiles` 等於 `merge` 是原本的語意，這輪不改；`work_finalize_session` 的提示若教人只送 `changedFileChanges`，核對它在超限時會不會把人帶到死路。
2. M2：`setSessionVoid` 的保護刪掉，改回 `runImmediateSqlTransaction`；加「超過 32 MiB 的舊列可以帶理由作廢再永久刪除」。
3. M3：在 `hide()` 寫回每一列的地方用既有的 `projectDataRowExcess`，變大且超限就拒絕整次寫入；四個呼叫端與 `db:redact` 的私密整理都要有測試。`db:redact` 遇到這種列要怎麼收尾（跳過並列出，或停下），選不會留下未遮蔽內容的那個並說明理由。
4. L1：改名備註裡的舊標題用既有的 `boundedText` 截短。
5. L2、L4：沒有編輯入口的表，匯出訊息只寫「刪除該筆記錄，或改用整份備份」；報告摘要的訊息用請求欄名。L3 只在文件註明。
6. 測試缺口：紅隊錯版 2、4、5、9、10、11、12 各一條，紅過再綠；3 若等價寫明理由。

## 測試與驗收
- 紅隊的 `rt-m`（要加 `--config apps/server/vitest.config.ts`）改前改後各跑一次貼結果；每一種拒絕訊息都有一條「照做一次就過」的測試。
- 紅隊的隨機測試（rt-c）四片全跑；自己的隨機歷史 500 段以上，**把隱藏副本、作廢、改名加進動作裡**。
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node_modules/.bin/tsc -p tsconfig.e2e.json --noEmit`、`node scripts/verify-issue-repros.mjs` 都 0；storage、core、schema、server、mcp 的 `test:coverage` 逐一跑（不要平行）；閱讀預算 36,900 不可超；Node 24.24.0 跑新測試。
- 官方量測：`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`、`TMPDIR=/tmp node packages/storage/bench/scale.bench.mjs --tier=S,M --check --report=<檔>`；登記值一格都不能變，變了就停下回報。
- 只允許改直接說出舊文案的既有測試，逐條列理由。

## 四問（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則 S/redesign/brief-principles.md（重點：根因、公式優先、不疊床架屋、能刪就刪、不為過關動測試、結果如實）。工作記錄 S/wi-q/export-row-limit-1226.out。先讀 `.claude/skills/worklog-backend`。

## 資源與固定規則
- 資源：可跑測試：整台機器都是你的；單一前景指令十分鐘內，長的放背景。Node 從 nodejs.org 下載並核對 SHA256。
- 只推 claude/write-bounds-2 與 claude/write-bounds-2-report。不開 PR、不留言、不派子代理、不建立工作階段或排程、不寫 Work Intelligence、不改記憶筆記。只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。
- 提交訊息英文，寫原因與影響，寫「Not to be released on its own.」；結尾兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。不寫模型名稱。

## 輸出
寫進報告檔，繁體中文，標題「# 寫入上限 第二輪回報」：結論與要裁定的事；提交與完整 SHA；每個入口的結論表；錯版表；「照訊息做一次」的對照表；登記值有沒有變；改過的既有測試與理由；中英文訊息全文；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
## 交回方式（五行）
- 完整報告寫成 `report-write-bounds-2.md`，只推到分支 `claude/write-bounds-2-report`（從產品分支另開，不可混進產品分支），標題與段落照「## 輸出」。推之前自己檢查：不寫模型名稱、其他專案名稱、個人資料或真實資料。
- 最後一則回覆只寫五行：結論；完整 SHA（產品、報告）；紅燈與沒驗的；需要裁定的事（每件說清楚影響與你的建議）；報告檔名。會改變「收不收」的事都要在這五行裡。
