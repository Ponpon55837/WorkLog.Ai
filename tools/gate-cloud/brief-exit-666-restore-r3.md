# 實作任務書：資料庫副本交給服務之後 App 不再刪；操作沒完成就停掉這次的服務（#666 第 3 輪，雲端）

輪次：exit-666-restore 第 3 輪｜產品改動：有

退一步：選項有 (a) 停止、把剩下的問題列為限制；(b) 改記錄時點；(c) 拿掉「啟動成功過」這個事實。選 (c)。(b) 在模型有反例；(a) 會留下「說失敗卻在用新資料庫」。這輪以刪程式為主。

不變式範圍：全部（桌面 App 中刪除資料庫檔、切換資料庫、啟動失敗後的服務狀態）

共用狀態：有（操作記錄、設定檔、服務子程序、名稱上的資料庫檔；入口對照見 redesign/design-666-r3.md，模型 redesign/666-r3/r3.model.out）

本任務不屬 Phase 2–4。不加 migration、欄位、表、索引；工作量帳本與凍結的預算檔不可變。
欄位讀者：不新增資料庫欄位，沒有新的 SELECT *；核對指令 `git grep -nE "SELECT \*|SELECT [a-z]+\.\*" -- packages/storage/src`。

基準：5cefd06df83704ef60c5838f84c978f6cb7c77d1（分支 claude/exit-666-restore-r2）。從它開新分支 claude/exit-666-restore-r3，只推這一條；不改寫基準的 commit。

## 原則與證據
S/redesign/brief-principles.md 的重點：第一性原理找根因，不疊床架屋；能用資料不變式就用，其次已知演算法，最後才寫一般程式碼；能刪就刪。四問：是不是根因、同類有沒有一起找、能不能改成公式、有沒有為了過關動測試。（S 開頭與 redesign/ 開頭的檔案在主會話的機器，你讀不到，需要的內容都在本檔。）
- 處置：redesign/advice-666-r3-disposition.md（H 0 M 0）；顧問：redesign/advice-666-r3.md；設計與入口：redesign/design-666-r3.md；紅隊：redesign/rt-666-restore-r2.md（主會話已重現）。
- 前例：S/redesign/research-666-own-file-prior-art.md（git tempfile：檔案交出去之後就不再有刪除權）。盤點：redesign/research-666-r3-inventory.md，八列都沒有變動。
- WI：S/wi-q/s-666r3-1.out、S/wi-q/s-666r3-2.out、S/wi-q/s-666r3-3.out。

## 要修的問題
- 中等一：新資料庫已經服務過、被寫入過，子程序在操作記完前死掉 ⇒ 被當成沒啟動過而刪掉。
- 中等二：服務已驗證，接著操作記錄寫失敗 ⇒ 回報失敗，但新服務還在跑；之後的寫入只進新檔。
- 中等三：備援連接埠上設定寫失敗，被記成「備援連接埠也不行」⇒ 原本的服務帶不回來。
- 輕微：「改用這個資料庫」設定寫失敗後沒有帶回原服務；位置判斷共用進行中的結果會拿到舊結論；還原到本機建資料夾失敗卻說可能留下檔；操作還沒碰到服務就失敗時，狀態一律說 stopped。

## 定案（最高優先；衝突時以本節為準）
1. **App 主行程在複製流程裡不刪任何檔。** 寫檔的子程序只在回覆之前清掉自己沒寫成的檔（既有，不動）。寫完後不管哪一步失敗都留檔並告知檔名。
2. 第 7 個 commit（刪 remove-database 通道）這輪要做，不延後。
3. 停服務、稱 stopped、備援記號、帶回原服務照下方各題。下文說「主線可以決定」「可延後」的地方都以本節為準。
4. 使用說明（docs/user-guide.md；相關段落若在 README.md 與 README.zh-TW.md 也有就一併）補兩條已知限制，用一般使用者看得懂的話：
   - 啟動失敗時，複製出來的檔案會留下，每試一次多一份；確認不需要後自己刪。
   - 資料庫放在雲端同步資料夾、網路磁碟、外接磁碟，或檔案有其他硬連結時，桌面 App 不會在原地更新；但若由 Agent 或指令先打開新版本，會直接更新。升級前先把資料庫搬到本機磁碟。
5. CHANGELOG.md 的 Unreleased 若基準已有 #666 相關條目就修正成現在的行為，沒有就加一條 Fixed。

## 2. 公式 2：沒完成就停掉這次的服務

**位置同意**：`managed.start` 只有一個呼叫點（`backend.ts:274`），放在這裡涵蓋全部種類。

**條件**：在 `start-backend` 步驟裡，`supervisor.start` 一回來不是 failed 就設旗標（同一個同步區段，沒有空窗）。`coordinator.run` 回來不是 completed 也不是 busy、而且旗標為真時，`await this.supervisor.stop()`，把停止報告放進回傳值（例如 `stopped?: BackendStopReport`）。

「已驗證」和「拿到過服務」在這裡是同一件事：`supervisor.start` 驗證失敗時自己就停了子程序。`already-running` 也算拿到過。

**逐一走過**（failed 的時點：a 完成步驟的記錄寫失敗、b 進入 MANAGED 寫失敗、c commit 時子程序已死、d commit 的記錄寫失敗、e 最後的 finish 寫失敗）：

| 入口 | 停掉之後 | 結果 |
|---|---|---|
| takeover（首次設定、`index.ts:703`） | 沒有原服務；首次設定頁回到設定狀態 | 修掉「頁面說失敗、服務在跑」 |
| restart（自動重試、`backup-directory.ts`、`legacy-disable.ts`、`unfinished-change.ts`） | 見下 | 可收斂 |
| change-port（`change-port.ts:98`） | `rollBack` 看 `running?.port === from` 不成立 → 重啟在原埠。和現在同一條路，只是少停一次 | 前提沒變 |
| change-db：複製、還原到本機 | `restorePrevious` 看到沒有服務 → 帶回 | 修掉 M2 |
| change-db：「改用這個資料庫」 | 公式 4 帶回 | 修掉 L1 |
| change-db：更新資料庫（`approve-migration.ts`） | 本來就沒有原服務 | 不變 |
| restore、maintenance（whileStopped） | 資料已換或已整理，服務停著，回 failed；各自的失敗處理照舊 | 說的和實際一致 |

- **停不掉**：`stop()` 回 `exited` 或 `portReleased` 為 false。控制器照 `backend.ts:327–328` 既有的處理：回 `REPAIR_REQUIRED`、不稱 stopped。兩處（設定沒寫下、操作沒完成）共用同一段收尾，不要寫兩份。停不掉之後 `supervisor.running` 會是 undefined（`stopCurrent` 的 finally 清掉 `active`），所以不能靠它判斷，必須用停止報告。
- **停的途中子程序自己死掉**：`terminate` 等的就是 `channel.exited`，照樣得到 `exited: true`；`watchForUnexpectedExit` 看到 `this.stopping` 會直接返回，不會多送一次意外結束。
- **停之前就死了（M1）**：`stop()` 回 `NOT_RUNNING`（`exited`、`portReleased` 都是 true），等同已停。意外結束的監聽會排一次自動重試；`shouldAutoRetry` 會在有服務時跳過，和入口的帶回不衝突。
- **操作記錄**：`coordinator.fail` 能寫就寫成 failed；寫不進去就留著進行中，下次啟動復原依實際狀態處理（既有行為，`coordinator.ts:222` 的註解）。停服務不需要再記一筆。
- **狀態與錯誤碼**：停成功 → `state.backend = "stopped"`、`NEEDS_REPAIR`、錯誤碼用操作自己的（記錄寫失敗是 `REPAIR_REQUIRED`、子程序死掉是 `CHILD_EXITED`）。不新增錯誤碼。
- **停在鎖外**：`coordinator.run` 回來時鎖已放開。`backend.ts:325` 既有的停也在鎖外；`supervisor.start` 遇到停止中會等它結束，所以不會起第二個服務。這段期間若自動重試搶先，入口的帶回會拿到 busy 而多顯示一次失敗，服務最後仍在設定指向的資料庫上。列 L，不修。

**restart 要不要停**：要，不分種類。

- 不停的話，回報是失敗、`state.backend` 是 stopped，服務其實在跑；使用者按「重試」會先停它再啟動，記錄還是寫不進去的話就一直在重啟。
- 記錄只失敗一次時，停掉後下一次重試就成功，代價是幾秒沒有服務。
- 記錄一直寫不進去時，下一次連 `journal.begin` 都會失敗，那是「還沒碰任何東西」的失敗，不會停服務（第 3 題）。所以長期壞掉的情況只會停這一次。
- 只在換資料庫時停是兩條規則，而且 takeover、restore、maintenance 仍會留下「說失敗卻在跑」。

**考慮過、沒有採用的另一條路**：把「操作記完」從成功的條件裡拿掉（服務已驗證且磁碟設定指向它就算成功）。它不需要停服務，但操作記錄同時是升級圍欄和啟動復原的依據，「已關成 failed 的記錄＋設定已指向新檔」這個組合下次啟動怎麼讀，我沒有時間查證。主線若想走這條，要先查 `startup-recovery`。

## 3. 準備步驟前就失敗

是同類（說 stopped，實際在跑），要一起修。`journal.begin` 失敗、重送已結束的操作編號，都會在沒碰原服務的情況下回 failed，而 `backend.ts:335–336` 無條件設成 stopped 與 `NEEDS_REPAIR`。

同一個函式裡已經有三處寫了正確的判斷（241–242、248–249、262–267）：沒有服務才稱 stopped，否則回到原狀態。把它收成一支，335–336 也用它。公式：

`state.backend 稱 stopped ⟺ 停止報告證明停了，或 supervisor 沒有服務而且這次沒有停不掉的子程序`

模型的錯版「失敗一律稱 stopped」：`記錄一開始就寫不進去` → 狀態和實際不一致。錯版「無條件停服務」：同一步 → 把沒碰到的原服務停了。

同一支函式裡還有一處沒有修：prepare 停不掉原服務（`PORT_NOT_RELEASED`）時，`supervisor.running` 已是 undefined，仍會稱 stopped。這是既有行為、要再傳一個事實才能分辨，列為限制。

## 4. 公式 3：備援的記號

同意紅隊的一行修法。備援因別的原因失敗時回**備援的失敗**：連接埠問題已經被繞過，真正擋住的是備援那次的原因（例如 `SETTINGS_NOT_WRITTEN`）。備援回 busy 也照回，不記。

不會讓自動重試一直試：每次重試最多兩次啟動（設定的埠、備援的埠），要不要再試仍由 `RestartPolicy` 依錯誤碼與次數決定；`SETTINGS_NOT_WRITTEN`、`DB_` 這類確定性的錯誤碼本來就不排重試。這一點是讀 `backend.ts:245` 的註解與 `planPortFallback` 得出的，`RestartPolicy` 的上限我沒有另外讀。

`PORT_FAILURE_CODES` 從 `startup-fallback.ts` 匯出即可。`state.startupFallback = port-failed` 也只在備援因連接埠失敗時設。

既有限制不在這輪範圍：記號一旦設下，只有在設定的埠上啟動成功才清，備援埠短暫被占用一次，這次執行就不再試。

## 5. 公式 4：「改用這個資料庫」帶回原服務

最小做法：把 `local-copy.ts:299–304` 的 `restorePrevious` 提成同檔匯出的函式（參數 `backend`、`supervisor`、`wasRunning`），`createCopyAndSwitch` 與 `ipc.ts` 的 confirmDatabase 都呼叫它。`ipc.ts` 在 `backend.start` 之前記 `wasRunning`。

失敗後的畫面：

- 帶回成功：照舊 `success.finish(outcome, …)`、回 `failed` 與原錯誤碼（含 `upgrade`），但**不呼叫** `presenter().present`。那一支會開修復提示，而這時 App 是健康的。`restorePrevious` 已經會 `presenter().clear()`。
- 帶回失敗或原本就沒有服務：和現在一樣 `present(outcome)`。

候選列留著（不 `remove`），使用者可以再試。不必新增文字；列上顯示的是這次的錯誤碼。`approve-migration.ts` 不必改（沒有原服務）。

## 6. 公式 5、6

**公式 5 同意。** 刪掉 `storage-risk.ts:53–54、64–71` 的共用（約 9 行）。

- 啟動時 `index.ts:702` 和 `startOnce` 的 `storageRefused`（`index.ts:364`）會各判斷一次，原本併成一次。兩次是並行的，死掉的網路磁碟上兩個都在 5 秒逾時，總等待不變；多的是一次 `realpath`／`lstat`／掛載查詢。沒有量測，讀碼推論。
- `classify` 只寫記憶體裡的 `known`，不寫操作記錄，所以不會重複寫記錄。
- 副作用：兩次並行時，先問的可能後答，`known` 留下較舊的結論。`known` 只供畫面顯示、介面註解已寫明不能拿來做決定。列 L，不修。

**公式 6 同意。** `restore-to-local.ts:69` 的 `mkdir` 失敗時直接回 `{ result: reply("failed") }`，不要讓它丟到 `local-copy.ts:224` 被當成沒有回覆。3 行。

## 能刪掉的程式
- `backend.ts`：`servedPaths` 3 處、介面 `served` 2 行。
- `local-copy.ts`：`removeMade` 整支（8 行）、`removeCopy` 改成只記 `leftCopy`。
- `copy-to-local.ts`：`removeCopy` 參數可留作「切換沒成功」的通知，或改名；`copyStartFailure` 的註解要改（不再移除）。
- 若採「主行程不刪」：`backend-supervisor.ts` 的 `removeDatabase`、`runRemove`（約 35 行），`desktop-child.ts` 的 `remove-database` 處理（約 15 行），`desktop-child-protocol.ts` 的兩個訊息。`removeMadeDatabase` 與 `removeDatabaseFiles` 留著，寫檔子程序自己還在用。這一段建議獨立成最後一個 commit，主線可以決定延後；延後的話它是沒有呼叫者的刪除通道，要在限制裡寫明。

**畫面文字**：`setup-i18n.ts:395`（與英文 663）的 `start-failed` 拿掉「副本也已移除」；`local-copy.ts:348` 不再分兩種，固定是「標題＋start-failed＋copyLeftBehind」。建議文字：

- `start-failed`：「已複製，但改用後無法啟動，設定已維持原樣。原本的檔案沒有被改動。」
- `copyLeftBehind` 不動（「{copy} 可能還留在本機。App 沒有刪除它，確認不需要後可以自行刪除。」）。「可能」留著，因為別人可以在這之後搬走它。

## 8. 測試與實作順序

**期望值會改的既有測試**

| 測試 | 改成 | 原因 |
|---|---|---|
| `backend-switch-written.test.ts` T2、T4 的 `controller.served(...)` 斷言（181、208） | 刪掉 | 設計改了：這個事實不再存在 |
| 同檔 T4「fails a switch on the fallback port…」的 `PORT_OCCUPIED_BY_OTHER` | `SETTINGS_NOT_WRITTEN` | 設計漏了（第 2 輪把 M3 寫成正確答案） |
| `local-copy.test.ts:173`「is removed by its identity when the start on it fails」 | 留下並告知 | 舊行為本來就有空窗（M1） |
| `local-copy.test.ts:180`「stays once a start on it was verified…」與 harness 的 `served` | 併入上一個 | 設計改了 |
| `local-copy.test.ts:291、310` 的訊息 | 不再有「已移除」 | 隨文字改 |
| `copy-to-local.test.ts:122`「takes the copy back when the switch fails…」 | 依 `removeCopy` 去留調整 | 設計改了 |
| `restore-to-local.test.ts:110–112` 的 `served` 替身 | 刪掉 | 設計改了 |
| `storage-risk-service.test.ts:43`「asks the machine once…」 | 兩次詢問各問一次；加「位置改變後再問得到新結論」 | 舊行為本來就錯（L2） |
| `backend-managed-service.test.ts` 裡「failed 之後服務還在」的斷言（若有） | 服務已停、回傳帶停止報告 | 舊行為本來就錯（M2）。我沒有逐條讀這個檔，實作者要先列出來 |
| `backend-copy-facts.test.ts` 的 `removeDatabase`（5 處） | 只有在刪通道時才動 | — |

不可以為了過關改的：T3（同一個資料庫重啟、設定寫失敗仍服務）、T5（停不掉不稱 stopped）、「下次啟動不刪」那一組。

**commit 順序**（每個都能單獨通過）

1. 交出就不刪：`local-copy.ts`、`copy-to-local.ts` 註解、文字兩個語系；刪 `servedPaths` 與 `served`。先做這個，之後任何一步出錯都不會刪到檔。
2. 稱 stopped 看事實（第 3 題）：`backend.ts` 收成一支。
3. 沒完成就停（公式 2）：`managed-service.ts` 回傳停止報告，`backend.ts` 共用收尾。
4. 備援記號（公式 3）：`backend.ts`、`startup-fallback.ts` 匯出。
5. 「改用這個資料庫」帶回（公式 4）：`local-copy.ts` 匯出、`ipc.ts`。
6. 位置判斷不共用、`mkdir` 失敗回 failed（公式 5、6）。
7. （可延後）刪掉沒有呼叫者的 `remove-database` 通道。

**必寫測試（沒修時要紅）**：紅隊 `rt666-r2.test.ts` 的 A、B、C、D、E 五個收進正式測試，另加：

- F：子程序開始服務、被寫入、App 驗證沒通過 → 檔案還在、有告知。這個在「只記驗證」的修法下要紅，是 (b) 和 (c) 的分界。
- G：有服務在跑時 `journal.begin` 失敗 → 服務沒被停、`state.backend` 不是 stopped、owner 不變。
- H：restart 在驗證後記錄寫失敗 → 服務已停、回 failed；下一次 restart 成功。
- I：公式 2 停不掉 → `REPAIR_REQUIRED`、不稱 stopped。
- J：備援也因連接埠失敗 → 仍記下、回原本的失敗（確認修 M3 沒有把正確的那一半拿掉）。
- K：寫完後位置變得不能用 → 留檔並告知（只在採「主行程不刪」時）。

A、B、F 要用真的子程序（紅隊的 harness），不要只用替身：這輪的錯都出在步驟之間。

**允許改動的檔案**

- `packages/desktop-core/src/backend/managed-service.ts`
- `packages/desktop-core/src/shell/copy-to-local.ts`、`setup-i18n.ts`、`startup-fallback.ts`
- `apps/desktop/src/main/backend.ts`、`local-copy.ts`、`ipc.ts`、`restore-to-local.ts`、`storage-risk.ts`
- 第 7 個 commit 才動：`packages/desktop-core/src/backend/backend-supervisor.ts`、`apps/server/src/desktop-child.ts`、`packages/schema/src/desktop-child-protocol.ts`
- 測試：上表各檔，加一個新檔放 A–K
- 不動：`coordinator.ts`、`first-run.ts`、`change-port.ts`、`backup-directory.ts`、`approve-migration.ts`、`packages/storage`

## 給實作者的邊界清單

1. 交出的時點是呼叫呼叫端的 `switchTo` 之前；`busy`、連接埠探測失敗這些其實沒開檔的情形也一律留檔，不要用錯誤碼去猜有沒有開過。
2. 旗標在 `supervisor.start` 回來的同一個同步區段設，中間不能有 await。
3. `busy` 不停、`journal.begin` 失敗不停、`cancelled`（prepare 期間）不停：這三種都沒有拿到過服務。
4. 停止報告要回到控制器；不可以用 `supervisor.running` 判斷停了沒有。
5. 停不掉：`REPAIR_REQUIRED`、不稱 stopped，和 T5 同一段程式。
6. M1 的路（子程序先死）：`stop()` 回 `NOT_RUNNING`，視為已停。
7. 備援：只有備援也回 `PORT_FAILURE_CODES` 才設記號與 `port-failed`；其餘回備援的結果，含 busy。
8. 「改用這個資料庫」帶回成功時不 `present`；失敗時照舊。
9. 位置判斷：兩次並行詢問各問一次；逾時與例外的行為不變。
10. `mkdir` 失敗回 failed，不帶 `unanswered`。
11. 文字兩個語系都改；`copy-removed` 通知種類留給舊記錄，不刪。
12. 不為了過關改 T3、T5 與「下次啟動不刪」的測試。

## 紅隊的重現測試
`git show origin/claude/exit-gate-scripts:tools/gate-cloud/rt666-r2.test.ts`（基準上 A–E 紅、兩個對照綠）。先在基準跑一次確認紅，再把 A–E 收進正式測試並改成清楚的名稱。

## 執行規則
- Node 24 ≥ 24.24.0 或 26 ≥ 26.15.1。建置用根目錄 `pnpm build`，不要逐套件平行建置。
- 桌面測試：`node node_modules/vitest/vitest.mjs run --root . --config packages/desktop-core/vitest.config.ts <檔名> </dev/null`。改 packages 或 apps/server 後先重建再跑會用到 dist 的測試。
- 每個 commit 都要能單獨通過型別檢查與受影響的測試；推送前跑完 `pnpm typecheck`、`node node_modules/eslint/bin/eslint.js`（改動的檔）、prettier `--check`、`node scripts/check-unused-exports.mjs`、desktop-core 全部測試、tests/server 中 database-copy、publish-new-name、desktop-child 相關、tests/schema 的 desktop-child-protocol。
- 每個新測試都要確認拿掉修正會紅。允許改動的檔案以上表加上第 4、5 點的文件為限；需要超出就停下回報。
- 不加新機制、不加開關。程式與註解用英文，照專案 worklog-code-layout。commit 訊息用英文，結尾只放 `Co-Authored-By: Claude Code <noreply@anthropic.com>`，不寫模型名稱。
- 同一處改兩次還不過就停下回報，不要硬補。不開 PR、不留言 GitHub、不寫 Work Intelligence 正式庫。

## 完成條件
最後一則回覆放一份報告，標題 `# 實作回報 exit-666-restore-r3`，內容：
- 分支與最後的 SHA、每個 commit 一行說明、淨增減行數（產品與測試分開）。
- 根因；公式或演算法名稱與成本；同類搜尋的 grep 指令與結果。
- 測試表：A–K 各在哪個檔、沒修時怎麼紅；期望值改了哪些既有測試與原因。
- `## 主張分級`（實跑／讀碼／推論）、`## 反例嘗試`、`## 前例搜尋紀錄`（每筆一行 `- 查詢：…｜領域：…`；沿用任務書的前例可照列）。
- 沒做到或沒驗證的事。
