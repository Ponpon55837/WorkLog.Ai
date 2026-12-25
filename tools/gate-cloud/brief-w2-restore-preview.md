# 設計研究：整份備份還原前，預覽哪些工作記錄會被替換（#568，雲端）

輪次：w2-restore-preview 第 1 輪｜產品改動：無

不變式範圍：單點（只多一段唯讀比較與確認畫面；還原本身的步驟與保護不變）

共用狀態：無（這輪只有設計、原型與真值測試，不改產品程式）

基準：6132d54dc06164c3b3de9e9937503ad32c00eedb
分支：claude/w2-restore-preview（從 origin/claude/exit-p2-b4-r1 的上述提交開）。
欄位讀者：不改資料表欄位；引用欄位時用 `git grep -nE "SELECT \*"` 與 `git grep` 核對讀者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改產品寫入點。

### #568 驗收清單
- [ ] 重跑表中案例，預覽顯示 1／1／1。覆蓋補登的舊完成日期、同筆驗證與作廢狀態同時改變、兩端一致、只改正文，以及空白資料庫。只改正文時，提示僅說所比較的狀態沒有變化。
- [ ] 在 Windows 和 macOS 驗證：預覽期間服務仍可讀寫，取消後目前庫與備份內容相同。確認期間新增 Session 或以相同筆數的檔案換掉備份，舊預覽不可觸發替換。保護備份與原有還原檢查照常執行。
- [ ] 覆蓋目前庫缺失或損毀、舊 schema、不同 lineage 與無法讀取的備份，確認仍可辨識可用還原點。以 5,000 與 20,000 筆合成 Session 量測時間和記憶體，預覽應可取消。
- [ ] 如果目前版本還無法可靠驗證預覽與實際還原來源一致，先保留備份與目前庫的並列資料及「明細無法確認」提示，等可安全覆核時再提供差異。首版的決策點是選對備份，不需要逐筆還原或全表差異。

## issue 全文（行號是舊版的，以基準為準）
~~~text
## 使用情境

使用者選了一份舊備份，準備回到匯入或批次操作之前。桌面 App 能顯示備份時間、大小、schema、專案及 Session 筆數，並在真正替換前備份目前資料。兩邊筆數一樣時，仍可能有近期補登的工作會消失、有已刪除的紀錄會回來，或某筆驗證狀態會回到舊值。若在確認前看到這些差異，使用者就能取消、換一個還原點，或先保存目前的工作。

[備份清單顯示的資訊] · [目前還原確認] · [整份還原與保護備份]

## 1.7.13 的合成資料對照

以正常的手動備份功能建立一份含 A、B 的 SQLite。之後在目前資料庫更正 A 的驗證、作廢並永久刪除 B，再補登一筆完成日期早於備份的 C。使用 SQLite 唯讀開啟同源、同為 schema 45 的兩端，仍在 WAL 模式的目前資料庫也納入比較。

| 對照項目 | 觀察 |
| --- | --- |
| 目前資料庫／備份的 Session 總數 | 2／2 |
| 只在目前資料庫 | C，還原後不在資料庫，單看完成日期也找不到這筆差異 |
| 只在備份 | B，還原後會再次出現 |
| 同一個 Session ID 的驗證狀態 | A，會由「失敗」回到「通過」 |

這次只讀取合成資料與備份，未執行整份還原。表中的結果是依兩份實際檔案的內容比較得出。

## 建議的首版

- 在桌面 App 選定備份後、最後確認前，提供唯讀摘要。首版在可讀、同一現行 schema 且既有 lineage 判定相同時，按 Session ID 列出「只在目前」「只在備份」「同 ID 的驗證或作廢狀態會變」三個筆數。最後一類同筆只計一次。明確標明比較範圍，即使三個數字都是零，正文與其他資料仍可能有差異。
- 在背景處理選定的一份備份與目前庫。兩端各以一致的 SQLite 唯讀快照比較，納入目前庫已提交的 WAL 資料。不停止服務、不執行遷移，也不把工作記錄正文或路徑送到預覽畫面。
- 確認後、真正替換前，覆核目前庫與實際將還原的來源是否仍符合剛才比對的範圍。確認期間有新工作寫入或備份被換掉時，先讓使用者更新預覽並重新確認。相同路徑或相同筆數不能當作內容一致。
- 目前庫不存在、損毀或讀取受限，以及舊 schema 或不同 lineage，顯示可取得的資訊與「無法比較」的原因，保留既有明確的救援還原流程。備份若原本未通過完整性或相容性檢查，照既有規則拒絕。只需合併資料時，可沿用可攜式 JSON 匯入。

[既有 lineage 判定] · [確認後再次檢查忙碌狀態]

## 驗收與收斂方式

- [ ] 重跑表中案例，預覽顯示 1／1／1。覆蓋補登的舊完成日期、同筆驗證與作廢狀態同時改變、兩端一致、只改正文，以及空白資料庫。只改正文時，提示僅說所比較的狀態沒有變化。
- [ ] 在 Windows 和 macOS 驗證：預覽期間服務仍可讀寫，取消後目前庫與備份內容相同。確認期間新增 Session 或以相同筆數的檔案換掉備份，舊預覽不可觸發替換。保護備份與原有還原檢查照常執行。
- [ ] 覆蓋目前庫缺失或損毀、舊 schema、不同 lineage 與無法讀取的備份，確認仍可辨識可用還原點。以 5,000 與 20,000 筆合成 Session 量測時間和記憶體，預覽應可取消。
- [ ] 如果目前版本還無法可靠驗證預覽與實際還原來源一致，先保留備份與目前庫的並列資料及「明細無法確認」提示，等可安全覆核時再提供差異。首版的決策點是選對備份，不需要逐筆還原或全表差異。

## 借鑑

- restic 以預演顯示目標上哪些檔案會更新或恢復。可借用在執行前呈現影響的方式，WorkLog 改以 Session 為單位。[restic 還原預演]
- SQLite 的 `sqldiff` 可用主鍵配對並摘要差異數。可借用穩定 ID 的比較方式，直接以現有 SQLite 執行，無需新增外部程式。[SQLite 資料庫差異工具]

~~~

## 主會話已定的
下面是先前的顧問設計（依 1.7 的程式寫的）。先逐條對照基準：還成立的沿用，不成立的寫出原因與改法。備份格式、還原流程與忙碌檢查在重構裡改過。

~~~text
## 建議做法（顧問設計，已細讀內文並對照 `2ab4231d` 的程式碼；取代 12 月 1 日那則只依標題判斷的留言）

**現況**：桌面 App 的還原流程是 `list`／`pick` → `run`（`apps/desktop/src/main/restore.ts:261-322`）。`run` 依序做忙碌檢查、Agent 檢查、專案資料夾重新對應、原生確認視窗、再次忙碌檢查，然後停服務並由 preview child 執行 `restoreDatabase`。確認視窗（`restore-dialogs.ts:52-76`）只有資料庫路徑、備份時間與大小。

#593 的 `planDigest` 已經在可攜式匯入落地。這裡沿用同一個承諾（確認時看到的，就是實際執行的），但還原走的是 desktop child 的訊息協定，不是 REST，程式不共用，只共用做法：預覽回傳一個憑證，執行時核對，不符就不動資料。

**一、比較（唯讀，在 preview child 內執行）**

新增 `packages/storage/src/backup-compare.ts`，匯出 `compareBackupSessions(source, databasePath)`：

1. 以 `readOnly` 開啟目前資料庫。WAL 模式下唯讀連線讀得到已提交的資料，不需要停服務。
2. `ATTACH` 備份檔為 `backup`。唯讀連線附掛的資料庫同樣是唯讀，需要在 Windows 與 macOS 實測確認；若 `node:sqlite` 不允許，改成兩條唯讀連線各開一個讀取交易，以 `ORDER BY id` 做合併比對，記憶體用量固定。
3. 在同一個讀取交易內用三條聚合查詢取得筆數，不把列帶回 Node.js：
   - 只在目前：`main.sessions` 有、`backup.sessions` 沒有的 id 數。
   - 只在備份：反向。
   - 同 id 狀態會變：`json_extract(verification_json, '$.status')` 不同，或 `voided_at IS NULL` 不同。同一筆兩者都變只計一次。
4. 同時讀出兩端的 `change_revisions`（`database_id`、`data_revision`）與 schema 版本。

回傳 `{ status: "ok"; onlyCurrent; onlyBackup; stateChanged; token } | { status: "not-comparable"; reason }`。`reason` 為 `no-current`、`current-unreadable`、`older-schema`、`different-lineage`、`timeout`。

可比較的條件依 issue：兩端都可讀、備份的 schema 等於 `LATEST_SCHEMA_VERSION`、`readLineageId`（`apps/server/src/database-preflight.ts:113-122`）相同。lineage 判斷在 `apps/server/src/backup-restore.ts` 包一層 `compareBackup`，因為 `readLineageId` 在 server 套件。

**二、憑證（`token`）**

`sha256` 以下內容：

- 目前資料庫：`database_id` 與 `data_revision`。任何專案資料寫入都會讓 trigger 遞增 `data_revision`，所以「確認期間新增 Session」一定會被發現，「只改正文」也會。
- 備份檔：檔案內容的 SHA-256（串流計算；旁邊有 `-wal` 時一併計入），加上它自己的 `data_revision`。整份還原替換的是全部內容，所以備份端要驗內容，不能只驗比較過的欄位。「相同路徑、相同筆數但換過的檔案」雜湊必然不同。

**三、協定與流程**

- `packages/schema/src/desktop-child-protocol.ts` 加 `backup-compare` 請求與 `backup-compare-result`；`restore` 請求加選填的 `expectedToken`。`BackendSupervisor` 加 `compareBackup(source, databasePath)`，和 `backupRoots` 一樣排進 preview 佇列，逾時用獨立的設定值。
- `restore.ts` 的 `run`：在 `relocation` 之後、`confirm` 之前呼叫 `compareBackup`，把結果放進 `RestoreConfirmDetails`。
- 確認視窗多三行與一行範圍說明：
  - 「只在目前資料庫的工作記錄：N 筆（還原後不在）」
  - 「只在備份的工作記錄：N 筆（還原後會回來）」
  - 「驗證或作廢狀態會改變：N 筆」
  - 「以上只比較工作記錄是否存在，以及驗證與作廢狀態。數字都是 0 時，正文與其他資料仍可能不同。」
  - 無法比較時改顯示原因與「明細無法確認」，還原按鈕照常可用（issue 的救援流程）。
- `restoreDatabase`（`packages/storage/src/backup.ts`）加 `expected?: { token: string }`。在 `inspectSnapshot` 之後、建立保護備份之前重算憑證；不符就拋新的 `RESTORE_PREVIEW_CHANGED`，此時什麼都還沒動。`classifyRestoreFailure` 對應到 `preview-changed`，`RESTORE_FAILURE_REASONS` 加同名原因，`execute` 走既有的「未替換 → `bringBackOriginal`」分支，`claim.release()` 讓使用者可以重新預覽。
- 為了不必停了服務才發現過期，確認之後、`busyNow()` 那一步旁邊再呼叫一次 `compareBackup` 比對憑證；不符就回 `preview-changed`，服務不中斷。child 內的檢查是最後防線。
- 畫面端（`restore-view.ts`）：`preview-changed` 顯示「資料在預覽後有變動，請重新選擇並確認」，並重新載入清單。

## 影響範圍

- `packages/storage/src/backup-compare.ts`（新）、`backup.ts`（`restoreDatabase` 的 `expected` 檢查與新錯誤碼）
- `apps/server/src/backup-restore.ts`、`desktop-child.ts`
- `packages/schema/src/desktop-child-protocol.ts`
- `packages/desktop-core/src/backend/backend-supervisor.ts`、`shell/restore-types.ts`、還原訊息（中英文）
- `apps/desktop/src/main/restore.ts`、`restore-dialogs.ts`、`apps/desktop/src/renderer/repair/restore-view.ts`
- `docs/user-guide.md`（還原）、`docs/troubleshooting.md`

## 測試與驗證方式

- `tests/storage`：重現 issue 的合成案例（更正 A 的驗證、永久刪除 B、補登完成日期較早的 C）→ 1／1／1。另測同筆驗證與作廢同時改變（計 1）、兩端一致（0／0／0）、只改正文（0／0／0，但憑證在目前庫改動後失效）、空白資料庫、仍在 WAL 的目前庫。
- `tests/storage/restore-safety.test.ts`：`expected.token` 不符時拋 `RESTORE_PREVIEW_CHANGED`，目前庫位元組不變、沒有產生保護備份、沒有留下 `.restoring`。
- `tests/desktop-core/restore-controller.test.ts`：確認視窗開著時新增 Session → `preview-changed`、服務沒有被停；以相同筆數的檔案換掉備份 → 同樣拒絕；無法比較的五種原因各一例，確認仍可還原。
- `tests/server/backup-restore.test.ts`：舊 schema、不同 lineage、損毀與缺失的目前庫。
- 效能：`pnpm run test:performance` 加 5,000 與 20,000 筆合成 Session 的比較時間與堆積增量；備份雜湊另計。
- Windows 與 macOS 用 Playwright 驅動桌面 App 的既有 e2e 流程驗證預覽期間服務可讀寫、取消後兩個檔案位元組不變。不需要實體手機或人工驗證。

## 與 #659 的關係

- 比較直接讀兩個檔案的 `sessions` 事實表，不讀投影。備份檔裡的投影不保證是最新的，這是刻意的選擇，階段 2、3 上線後也不改。
- **階段 2** 會在 `restoreDatabase` 加「還原後檢查點歸零並重建投影」，和本卡動同一個函式。建議比較邏輯放在新檔，`restoreDatabase` 只加一段前置檢查，並排在階段 2 的還原改動合併之後再做，避免兩邊互相重排。
- **階段 4** 的記錄版本可以把第三個數字從「驗證或作廢狀態會變」擴充成「同 ID 但版本不同」，補上「只改正文」的盲點。首版不必等，介面先保留加欄位的空間。
- 階段 5 會把 `backup.ts` 搬到 `platform`，屬於單純搬移。
- 這張屬於「確認的內容和實際執行不一致」一類，優先度高，但受上面第二點影響，建議排在階段 2 之後的第一批。

## 風險或待決問題

1. **停止服務時是否會寫入專案資料**。若關閉流程會遞增 `data_revision`，child 內的檢查會誤判。需要先確認關閉路徑不寫專案資料表；若會，把那類寫入排除，或以停服務前最後一次比對為準。
2. **唯讀連線 `ATTACH` 的行為**需要在兩個平台實測，備案已列在上面。
3. **大備份的雜湊時間**。數百 MB 的檔案需要量測；若太久，改成只在執行前算一次，預覽階段用大小、mtime 與備份自己的 `data_revision`，並在文件寫清楚這個較弱的保證。
4. **取消**。原生確認視窗之前的比較無法由使用者中斷，只能靠逾時。若 20,000 筆的量測超過約 2 秒，把預覽移到修復視窗內的面板（可取消），確認視窗只重述三個數字。
5. 使用者選到的外部檔案若帶 `-wal`，雜湊與 SQLite 實際讀到的內容之間有極短的時間差；備份清單內的檔案是單一檔，不受影響。


~~~

## 要做的
1. 先在基準上逐條重現現象；現況已經解決的部分講明。確認這個功能現在還需不需要、最小的形狀是什麼。
2. 查三個以上知名軟體怎麼處理同樣的問題（讀到官方文件或原始碼才算查證，其他標未驗證），說思路，不照抄。
3. 一份規格：式子在前；讀取路徑、索引、預算與回未查完的條件；REST、MCP、網頁各改什麼；錯誤與空結果；文字中英。能不加欄位、表、索引、設定就不加；要加先說明為什麼既有的不夠。
4. 不依賴產品新程式的真值函式與隨機歷史測試，在原型上零不符；列 8 個以上的錯版，每個都要變紅。
5. 成本：1,000 與 20,000 筆的 executions、rows、bytes、vmSteps；和現有同類讀取比。
6. 給實作者的邊界清單與提交切法（每個提交單獨能過）。

原型與測試放 `docs/experiments/w2-restore-preview/`。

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
- 不改產品檔與任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/w2-restore-preview`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 還原預覽 設計回報」：一句結論；「基準：6132d54dc06164c3b3de9e9937503ad32c00eedb」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
