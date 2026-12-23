# 批次 D 設計顧問：主會話處置（12-23 10:14，優先於 advice-receipt-design.md）

1. **c0 採納**（巢狀保存點、記住交易消失的第一個原因、提交後動作從 mark 截斷）。原型 S/rt-sp/proto.py 已跑過 S/rt-sp/p.mjs：一般錯誤時失敗的那筆 0 列、重試補上；交易被引擎退回時整次報真正原因、零寫入。
   帳本影響（M-1）正在實測：S/proto-m1.log。帳本變了就停下，不改數字。
2. **M-2 採納**：讀回移進交易，A5 之後。
3. **M-3 定案**：候選 context 加每段總項數與有無 handoff，`顯示項數 < 總項數 ∨ 有項目被切 ⟺ truncated`；報告 context 從 MCP schema 刪掉 `view`、`maxHandoffCharacters`，指引寫在 invalidMessage。
4. **duplicate_session 維持逐筆代碼，不改成整批拒絕**：一筆重複就拒絕其餘 99 筆，Agent 要整批重送，成本高於少一個代碼。
5. 其餘（KNOWN_EXCEEDS 換型別要求、回條用固定 SERVER 形狀、配額用實際值、commit 切分表）採納。
6. 顧問報告沒有「## 與前例的差異」節，check-review 不過。補在此：SQLite 官方對保存點的規定直接適用；差異在本專案把交易狀態放在連線層的 WeakMap，外層一定是 BEGIN IMMEDIATE，所以不採「交易外的 SAVEPOINT 開新交易」，一律先看 isTransaction。Elastic bulk 的逐筆重送只借「只重送失敗的」，不借「資源不足也記成逐筆」。
7. 下一步：M-1 結果出來後做設計紅隊（review56，唯讀），再寫 D 的任務書。c0 不插進 A5，A5 交件後最先做。

## 設計紅隊後的處置（12-23 10:25，優先於上面各點）

紅隊 rt-receipt-design.md：H 0 M 5。M1、M3、M4 主會話已用原腳本重現；M2、M5 對照原始碼與 A5 任務書核對成立。都是設計的洞，修法明確，不再加一輪設計審查；由實作後的紅隊核對。

1. **M1 採納**：失去交易時立刻開一個只能退回的 BEGIN；入口、RELEASE 前、COMMIT 前用同一個檢查 `assertTransactionKept`。最終寫法是 S/rt-sp/proto2.py（取代 proto.py），tx.mjs 全部列與 p.mjs outer ABORT／ROLLBACK 已過。不變式：`lost ≠ ∅ ⟹ 之後所有寫入都在注定退回的交易內`。界線：錯誤若在外層回呼裡直接被接住、沒穿過巢狀邊界，仍整批失敗但說不出原因（寫進註解）；接住後又直接寫入的情形函式看不到，實作時加一條來源檢查或列為限制，實作紅隊必看。
2. **M2 採納**：定義型別 `receipt | paged`（二選一）。8 個寫入操作沿用既有形狀（title 併 A；evidence、mark_checked 併 B；5 個請求類併 D）。KNOWN_EXCEEDS 在 D1–D6 都完成後的最後一個 commit 才刪。
3. **M3 採納**：候選 context 的 request 只給來源數量（countedSources）；id 的 JSON 寬度 > 66 的 Session 只計數不列出。靜態式：`固定部分(id ≤ 66) ≤ s`。
4. **M4 採納**：三段總項數 = 0 就給摘要預覽；`truncated ⟺ 任何顯示的文字被切 ∨ 顯示項數 < 總項數`。
5. **M5 採納**：只有 c0 可排在 A5 前；c1、D0–D6 全在 A5 之後。D4 動工前依 A5 後的程式重列匯入略過原因。
6. L1 的第二半（stored-time-hashes.ts:224 的 finally 蓋掉真正原因）併 c0 評估：只在 isTransaction 時退回保存點。L2 併 c1。L3–L7 併各自 commit。逐筆 catch 的「交易已不在」判斷不加（M1 修好後不需要）。
7. 帳本 M-1 用 proto2 重量（S/proto-m1.log，只跑 work 與 cold）。數字有變就停，不改帳本。
| M-1 結果（12-23 10:32）：work、cold rc 0，帳本不變，不需使用者批准 |

## 配額素材後的處置（12-23 10:56，優先於上面各點；材料 redesign/cloud/review-exit-context-budget.md、docs/experiments/exit-context-budget/）

根因同一個：寬度規則只在自己的寫入路徑，匯入只要求非空字串，所以固定部分沒有靜態上界。修在讀取端的共用函式，不改匯入的接受範圍（不拒收既有資料）。

1. 固定部分的每個欄位都要有界：顯示文字（專案名稱、標題）一律用同一個 JSON 寬度裁切函式，上限 200 字元、計入 truncated；id（projectId、request.id）寬度 > 66 就不輸出並計入既有的「未列出」標記，不無聲消失（含 finalize-receipt.ts 的 PROJECT_ID）。
2. 逗號計入：`s = ⌊(B − F − |server| − |K|) / max(n, 1)⌋`，條件是 `f + 1 ≤ s`。K 維持 12,000。
3. 最多列 10 個 Session；第 11 個以後（匯入造成）與太寬的 id 都計入未列出數。
4. 未註冊資料夾的拒絕回覆（withMatchingProjects，上界 40,379）併入 D0：明細每項同樣裁切，總長守 B。
5. 報告 context 的 projection.readWith 去掉 view=full，server.ts 的工具說明同一個 commit 改（D6）。
6. 來源數量只算仍有效的來源；作廢的不算。n = 0 由 max(n, 1) 處理。
7. 分配採 max-min（小需求先滿足、剩下平分；排序 O(n log n)，n ≤ 10），取代平均分配：上界相同，短紀錄用不完的額度會給長紀錄。
8. 三段皆空給摘要（既有 M4）；agent review 今天的無標記空白同類，D6 一併用同一個判斷。
9. reviewToken：契約 `發出的 token 長度 ≤ 輸入上限`，交給知識頁（kpr3 token）任務書；不在 D 做。
10. 8 個寫入操作的無界欄位（舊標題、evidence.summary、failure_reason、來源 id 清單）走同一個裁切與計數。
11. 不在 D 的範圍、列卡：其他純讀取遇到極寬 id 的行為（work_get_context 略過清單、report-agent-view.ts:192 拋錯），只有手工改過的匯入檔會造成。

## c0 素材後的處置（12-23 11:03，優先於「設計紅隊後的處置」第 1 點；材料 docs/experiments/exit-nested-write/）

1. 最終寫法改為 S/rt-sp/proto3.py。漏洞：第二次失去交易時不會重開注定退回的交易，因為同一個條件同時決定「記原因」和「重開」。分開成兩個事實：`記原因 ⟺ 還沒有原因`；`重開 ⟺ ¬isTransaction`。主會話重現並驗證：20,000 棵樹，P1、P2、P2 (lost again)、P3 全綠，只剩已知界線 boundary writes／error 兩項紅。
2. 上面的測試清單再加這個最小反例（巢狀 A 接住〔巢狀 B 接住 RAISE(ROLLBACK)〕後再 RAISE(ROLLBACK)，外層寫 x）。
3. carry_time_hashes（stored-time-hashes.ts）確認會蓋掉「磁碟滿」：同一個 commit 修，只在 isTransaction 時退回保存點；run-savepoints.mjs 要全綠。
4. 已知界線維持：留下寫入 0 處、遺失原因 2 處（importHandoffs、applyMetadataBackfill 迴圈內的讀取），寫進註解。
5. 驗收：run-trees、run-flows、run-savepoints 對產品跑；既有測試套上 proto2 時 0 個變紅（雲端 Node 24 逐條比對），proto3 由 c0 的閘門重驗。work 帳本本機 proto2 已 rc 0；proto3 只改失敗路徑，由閘門量。

## c0 紅隊後的處置（12-23）
H0 M0 L1，可合併（redesign/rt-d-c0.md）。L-1 只有文字，放進 **c1** 一起改，不動已驗收的 c0：
- sqlite-transaction.ts 的 AfterCommit 與 runAfterImmediateTransaction 註解：abandoned 在登記它的那一層失敗時執行，外層之後仍可能提交。
- docs/experiments/exit-nested-write/README.md 內文「這一輪沒有改產品」與改前的「今天的結果」改成現況。
