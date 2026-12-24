# 紅隊：檔案歷史改讀路徑投影（#659，P2-6 a）

輪次：p26-file-history 實作紅隊 第 1 輪｜產品改動：無

不變式範圍：單點（只審下列三個提交；設計已由另一輪紅隊用原型打過，H0 M0）

共用狀態：無（讀者只讀；試追與狀態用已審過的共用件）

基準：0b69f7ba1a0f89fc8819f7efcbefe7a93c91388b
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-file-history。要審最後三個提交：cd996035（讀者）、79e032b4（改名提示與拼法）、0b69f7ba（完整度的寬度）。起點是 e6de05b2。
素材：claude/p26-readers 的 docs/experiments/p26-readers（原型與真值）、claude/p26-file-history 的 docs/experiments/p26-file-history（20 組手寫案例）。

## 要打破的主張
```
members(key)   = { key_hash = h48(P, k) ∧ key_head = 1 ∧ project = P ∧ path_key = k }
members(exact) = { exact_hash = h48(P, x) ∧ project = P ∧ path_exact = x }
一頁           = 游標之後的 members，(completed_at, session_walk_seq) 由新到舊，LIMIT n + 1
總數           = 對 members 的一句聚合，只有第一次讀取算；attention 只在總數說下面還有 failed／not_run 時才往下走
回報 complete ⟹ 答案 = 直接從 sessions 算，且本專案沒有被略過的 Session
不可讀（重建中、版本較新）⟹ 不執行任何讀投影的敘述，files 是空的；續頁回空頁加原游標
落後 ⟹ 每一筆列出的 Session 在同一快照的事實裡還在、沒作廢、同專案；回應標 pending
輸入候選（key）= 字面 → 去空白 → 去專案名前綴 → 去行號 → 兩者都去，取第一個有列的；exact 只查字面
續頁只認游標綁定的（專案、模式、路徑），不重選候選；先驗游標再看狀態
previousPaths = { from(r) : r 是改名 ∧ match(from) ≠ match(to) ∧ match(to) = 被問的 }；uncertain = |previousPaths| > 1 ∨ 與清單裡另一個改名共用檔案
步數：明細第一頁 105、續頁 146，與筆數無關；總數 ≤ 80·n + 3·未結項 + 500
```

## 必做
1. **獨立真值**：不用提交裡的真值程式。用自己的寫法直接從 `sessions` 算答案（成員、順序、總數、attention、拼法、提示），走產品的寫入入口跑隨機歷史至少三萬步，讀取時投影隨機停在五種狀態，逐頁讀到底再比；key 與 exact 都要。
2. **和起點比**：同一份資料，起點與終點對同一個路徑的答案，除了已定案的差異（下節）以外不應不同；每種差異列出一個例子並分類（修正／規則不同／錯誤）。
3. **成本**：磁碟上的檔，一個路徑 1,000 與 20,000 筆，每筆有 0、3、30 個未結項：第一頁、續頁、總數的步數與時間，和起點比；總數上限的 `3·未結項` 那項在提交時沒有驗到。整份資料庫 20,000 筆 Session 時，問一個冷門路徑、一個不存在的路徑各要多久。有與沒有 ANALYZE 都走該走的索引、沒有排序器（拼法那句除外）。
4. **輸入**：結尾 `:12` 或 `#L3` 的真檔名、專案名和資料夾同名、另一個工作樹的絕對路徑、反斜線、前後空白、大小寫不同的專案名、組合與分解的 Unicode、落單的代理字元、4,096 字元、`..`、只有 `/`；三個輸入落在同一路徑。
5. **預算**：回應的字元預算在最壞情況（長中文標題、長改名來源、5 種長拼法、每個路徑都 pending）守得住；掉東西時有沒有老實說（omitted、moreSpellings、budgetTrimmed）；游標跟到最後讀到的列，分頁不漏不重。
6. **並行**：另一個行程寫入時讀，交易外試追會不會讓讀者等鎖或丟錯；唯讀開啟的 store；行程剛升級、投影還沒建時 MCP 收到什麼、之後多久變正常。
7. **讀者**：MCP 說明文字、輸出說明、文件和實際行為一致；`widestCompleteness` 只有報告傳 pending 是否足夠：列出所有會帶 pending 的分頁清單並各量一次寬度。
8. **測試有沒有牙齒**：自選 6 種提交說明裡沒有的錯法實際改壞（用 `timeout 120` 包起來），看哪個測試變紅。

## 已定案，不當成發現
預設不分大小寫與 Unicode 組合；舊游標作廢；20 檔以上算廣泛變更；超過 2,000 個檔案的 Session 不列入並標不完整；改名清單超過 256 KiB 不讀、標 omitted；落後時總數與拼法可能含剛作廢的那筆（回應標 pending）；熱點、提示、報告仍讀舊的表（下一批）；工作量帳本在起點就是紅的（等核准），檔案歷史案例的敘述數 11 → 20 等核准；沒有掃動的測試 store 要先建投影；整套測試由主會話驗收。

## 必讀清單
packages/storage/src/file-history-service.ts、file-history-paths.ts、projector/read-gate.ts、projector/session-paths.ts、query/ 的游標；packages/core/src/file-history.ts、agent-answer.ts；apps/mcp/src/server.ts 的 work_get_file_history；tests/storage/file-history-*.test.ts、tests/helpers/file-history-*.ts。
不做前例研究：設計與前例已定案（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md），這輪只找反例。
已覆蓋（file-history 測試）：五種狀態、20 組手寫案例、雜湊碰撞、1,200 步隨機歷史；缺：本檔第 1（獨立真值）、2、3、5、6 項。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己；同時在起點跑一次，說明是這次造成的還是原本就有。沒有反例就說沒有，不要湊數。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 90 分鐘內。不跑完整套件，驗收由主會話另外做。
- 不改產品檔、不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。測試檔放未追蹤檔案，全文貼進回報。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊 p26 檔案歷史」：第一行「H <n> M <n> L <n>」與結論（可以合併／修後合併／停止並改設計）；每個發現的主張、位置、重現程式全文、最小修法（優先刪除或簡化）；逐項結果；## 四問（根因、同類、公式、有沒有動測試）；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（寫沿用）；## 未查。
