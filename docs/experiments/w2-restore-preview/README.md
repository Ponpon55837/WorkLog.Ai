# 整份備份還原前的預覽（#568）：重現、規格與驗收設計

第 1 輪設計研究，沒有改產品。基準是 `6132d54dc06164c3b3de9e9937503ad32c00eedb`（schema 77）。

結論：

- 問題仍在。確認視窗只能說資料庫路徑、備份時間與大小；確認期間新增的 Session 或被換掉的備份檔，現在都照樣還原。
- 最小的做法是一次唯讀比較得出三個數字，加上兩把鑰匙。還原在換檔前核對鑰匙，不符就停，什麼都不動。
- 不加欄位、資料表、索引、設定；REST、MCP、Dashboard 與 CLI 都不改。

## 怎麼跑

先 `pnpm build`，用 Node 26.15.1 在 repo 根目錄執行。資料全部是合成的，放系統暫存區，結束時刪除。

| 指令 | 證明什麼 |
| --- | --- |
| `node reproduce.mjs` | 基準的真控制器、真 supervisor、真子程序在三種情況下的行為 |
| `node run-scenarios.mjs` | 29 個固定案例，全綠才 exit 0 |
| `node run-random.mjs --from=1 --count=70` | 隨機歷史，三條性質零不符才 exit 0；可分段同時跑 |
| `node run-mutants.mjs --shard=1/4 --seeds=3` | 24 個錯版，每個至少讓一個固定案例變紅才 exit 0；`--only=文字` 只跑名稱含這段文字的 |
| `node service.mjs` | 真的 API 程序在預覽開著時可讀寫，停服務不改鑰匙 |
| `node --expose-gc cost.mjs [--database=檔案]` | 計數的工作量；給大檔時量時間與記憶體 |

（都在 `docs/experiments/w2-restore-preview/` 底下，實際執行時補上路徑。）

- `truth.mjs`：真值。整張表讀出來用 JavaScript 算，不用產品或原型的程式。
- `model.mjs`：原型，每個決定各是 `RULES` 的一欄；`mutants.mjs` 每次換掉一欄。
- `product.mjs`：載入建置好的產品，並在**記憶體裡**替 `restoreDatabase` 加四個具名的點，讓核對和別人的寫入可以放在那裡。產品檔沒有被改；產品的那兩行變了就會直接報錯。

## 式子

```
σ(s)        = (驗證狀態，沒有或讀不懂時為 not_supplied；voided_at 是否有值)
C, B        = 目前庫、備份的 Session ID 集合（所有專案）
onlyCurrent = |C \ B|      onlyBackup = |B \ C|
stateChanged = |{ id ∈ C ∩ B : σ_C(id) ≠ σ_B(id) }|          同一筆兩者都變只計一次

可比較 ⟺ 兩邊都讀得到 ∧ 兩邊 schema = LATEST ∧ lineage 相同且不是 null

鑰匙(備份) = SHA-256(檔案位元組 ‖ 不是空的 -wal)
鑰匙(目前) = absent | unreadable | database_id:data_revision       全函式：缺檔與損毀也有鑰匙

換檔 ⟹ 鑰匙(備份, 複製之後) = 鑰匙(備份, 比較之前)
      ∧ 鑰匙(目前, 持有 X 時) = 鑰匙(目前, 比較的快照)
拒絕 ⟹ 目前庫、旁邊的檔名與保護備份都和拒絕前相同，沒有留下暫存
```

順序為什麼是這樣：預覽先算雜湊再比較，還原先複製再算雜湊。兩次雜湊相同時，比較與複製都落在兩次雜湊之間，中間的內容就是同一份。唯一的例外是有人換成別份又換回來（見〈限制〉）。

幾個不能換的選擇：

- **目前庫不能用檔案雜湊。** 停服務會把 WAL 併回主檔，位元組會變、資料沒變（`service.mjs`：WAL 181,312 → 0 位元組，鑰匙相同）。
- **不能把 `audit_revision` 算進去。** Agent 只是讀取也會讓它遞增，會誤拒。
- **`-wal` 是空的就當作沒有。** 唯讀開啟 WAL 模式的檔案會留下空的 `-wal`，預覽自己就會造成。
- **核對目前庫的位置只有一個。** 要在 X 之內、`heldOutsideTheLock` 之後、`takeAside` 之前。早於 X，複製期間的寫入會漏掉；晚於 `takeAside`，已經沒有「什麼都沒動」的結果。
- **兩把鑰匙分開送，不合成一個憑證。** 兩邊核對的時間不同，合成一個就只能在同一處核對。

## 讀取路徑

`packages/storage/src/backup-compare.ts` 的 `compareBackup(source, databasePath)`，在 preview child 內執行：

1. 分塊讀備份檔算雜湊；`-wal` 有內容時接著算。
2. 用連線工廠各開一條唯讀連線。目前庫 `BEGIN`，在同一個快照讀出 `change_revisions`、schema 版本、lineage 與 Session 狀態。
3. 不可比較就回原因，兩把鑰匙仍然要給。
4. 可比較時，目前庫的 `id → σ` 放進一個 `Map`，再走一遍備份。各掃一次 `sessions`，不排序。

```sql
SELECT id,
  COALESCE(CASE WHEN json_valid(verification_json) THEN json_extract(verification_json, '$.status') END, 'not_supplied') AS verification,
  voided_at IS NOT NULL AS voided
FROM sessions
```

- **索引**：不需要。這是兩邊都要看完的全表比較，沒有可以略過的列。
- **預算**：時限沿用同樣讀整個檔案的 `quickCheckMs`（300 秒），加上取消按鈕；不新增時限或設定。
- **沒查完**：沒有部分答案。超過時限、子程序中斷或取消都不給數字；三個數字要嘛都對，要嘛不顯示。
- **不讀投影**：備份檔裡的投影不保證是最新的，只讀 `sessions`。

## 協定、錯誤與空結果

| 位置 | 改動 |
| --- | --- |
| 子程序協定 | 新請求 `backup-compare {source, databasePath}`，回覆 `backup-compare-result` |
| 回覆 | `{status:"compared", onlyCurrent, onlyBackup, stateChanged, expected}`、`{status:"not-comparable", reason, expected}`、`{status:"failed"}` |
| `restore-database` | 加選填 `expected: {source, current}`；沒有時與現在完全相同（CLI、還原到本機、逾時後的還原） |
| `restoreDatabase` | 加選填 `expected`；不符丟 `RESTORE_PREVIEW_CHANGED` |
| 子程序結果、`RESTORE_FAILURE_REASONS` | `preview-changed`；`FAILURE_OF_STATUS`、`COPY_STATUS_OF_RESTORE` 各加一列（少了建置會失敗） |
| 桌面主程序 | `run` 在 `relocation` 之後、`confirm` 之前比較；鑰匙只留在主程序，不進畫面、不進記錄檔 |
| 修復視窗 | 比較中顯示文字與「取消」；新 IPC `restore:cancel-compare`，結果是既有的 `cancelled` |
| REST、MCP、Dashboard、CLI | 不改 |

`reason`：`no-current`、`current-unreadable`、`older-schema`、`different-lineage`。`timeout` 由主程序在 `failed` 或時限到時填上。備份本身讀不出來時，走既有的拒絕（清單顯示原因、`pick` 拒絕、還原前的完整性檢查），不新增原因。

空結果有兩種，不可混用：三個數字都是 0 是「比過、這三項沒有差別」；`not-comparable` 是「沒有比」，不顯示 0。

## 文字

| 用途 | 繁體中文 | English |
| --- | --- | --- |
| 比較中 | 正在比較這份備份和目前的資料… | Comparing this backup with your current data… |
| 只在目前 | 只在目前資料庫的工作記錄：{n} 筆（還原後不會保留） | Work records only in the current database: {n} (not kept after restoring) |
| 只在備份 | 只在備份的工作記錄：{n} 筆（還原後會回來） | Work records only in the backup: {n} (they come back) |
| 狀態改變 | 驗證或作廢狀態會改變的工作記錄：{n} 筆 | Work records whose verification or void state changes: {n} |
| 範圍 | 以上包含所有專案，只比較工作記錄是否存在，以及驗證與作廢狀態。數字都是 0 時，正文與其他資料仍可能不同。 | This covers every project and compares only whether a record exists and its verification and void state. Even if all three are 0, texts and other data may differ. |
| 不能比較 | 明細無法確認：{reason}。仍可還原。 | Details could not be confirmed: {reason}. You can still restore. |
| `no-current` | 目前沒有資料庫 | there is no current database |
| `current-unreadable` | 目前的資料庫讀不出來 | the current database cannot be read |
| `older-schema` | 備份或目前的資料庫是較舊的格式 | the backup or the current database uses an older format |
| `different-lineage` | 這份備份來自另一個資料庫 | this backup comes from a different database |
| `timeout` | 比較沒有完成，確認後的變動也不會被檢查 | the comparison did not finish, and changes after you confirm will not be detected |
| `preview-changed` | 比較之後，目前的資料或備份檔有變動，所以沒有還原。請重新選擇備份並確認。 | Your data or the backup file changed after the comparison, so nothing was restored. Choose the backup again and confirm. |

`preview-changed` 沿用 `runFailureText` 既有的「原本的資料庫沒有任何變更。」

## 成本

Node 26.15.1、Linux 容器，用產品自己的 `read-probe` 計數（含開連線的固定 8 次）。

| 讀取 | 筆數 | executions | rows（另計 COUNT） | bytes | vmSteps |
| --- | --- | --- | --- | --- | --- |
| 預覽的比較 | 1,000 | 10 | 2,004 | 44,098 | 28,042 |
| | 20,000 | 10 | 40,004 | 880,288 | 559,662 |
| 同一答案用 `ATTACH` 加主鍵 JOIN | 1,000 | 11 | 6（10） | 56 | 57,081 |
| | 20,000 | 11 | 6（200） | 56 | 1,140,081 |
| 現有：清單的筆數（不檢查） | 1,000 | 8 | 65（1,001） | 1,194 | 1,626 |
| | 20,000 | 8 | 65（20,001） | 1,194 | 1,626 |
| 現有：`pick` 的 `quick_check` | 1,000 | 9 | 66（1,001） | 1,196 | 76,924 |
| | 20,000 | 9 | 66（20,001） | 1,196 | 1,406,924 |
| 現有：還原前的 `integrity_check` | 1,000 | 9 | 66（1,001） | 1,196 | 187,006 |
| | 20,000 | 9 | 66（20,001） | 1,196 | 3,607,006 |

大檔的時間與記憶體（檔案已在作業系統快取，各跑 3 次；記憶體是該程序峰值的增加）：

| 工作 | 5,000 筆，146 MB | 20,000 筆，584 MB |
| --- | --- | --- |
| 備份雜湊 | 119–123 ms，+4 MB | 460–483 ms，+3 MB |
| 比較 | 44–54 ms，+9 MB | 97–108 ms，+22 MB |
| 現有 `quick_check` | 163–171 ms，+5 MB | 519–627 ms，+5 MB |
| 現有 `integrity_check` | 882–1,032 ms，+6 MB | 3,837–4,661 ms，+6 MB |

預覽合計約 0.6 秒（20,000 筆），和 `pick` 已經做的 `quick_check` 同級，遠低於還原本來就要做的完整性檢查。還原多做的是一次雜湊與一列讀取。冷快取與慢碟沒有量。

## 顧問設計逐條對照

| 原設計 | 結論 |
| --- | --- |
| 三個筆數、範圍說明、不可比較的原因 | 沿用 |
| `ATTACH` 附掛備份 | 改成兩條連線。`ATTACH` 可行（Linux 實測附掛端也是唯讀），但它繞過連線工廠，附掛的檔案沒有持有名稱鎖的 S；步數也約是兩倍 |
| 備案的 `ORDER BY id` 合併 | 改成一個 `Map`。SQLite 依 UTF-8 排、JavaScript 依 UTF-16 比，合併會數錯（有錯版）；20,000 筆只多約 22 MB |
| 單一 `token` | 改成兩把鑰匙，核對時點不同 |
| 憑證加上備份的 `data_revision` | 刪掉，內容雜湊已經包含它 |
| `inspectSnapshot` 之後核對 | 不成立。基準的複製在鎖外、可能很久；核對移到複製後（備份）與 X 內（目前庫） |
| lineage 判斷包在 server | 不需要，`readDatabaseLineageId` 已經在 storage |
| 確認後、停服務前再比一次 | 首版不做。只省下少見情況的一次短暫停機，卻多一趟子程序；子程序內的核對不能少 |
| 雜湊太久時改用大小與 mtime | 不需要，584 MB 約 0.5 秒 |
| 超過 2 秒就移到視窗內的面板 | 不需要面板。修復視窗在比較時給「取消」，數字放在既有的確認視窗 |
| 風險 1：停服務會不會寫專案資料 | 實測不會（真的 API 程序） |
| 排在 #659 階段 2 之後 | 已滿足，階段 2 的還原改動都在基準裡 |

## 邊界清單

實作時每條都要有測試；括號是這裡對應的案例。

1. 同一筆驗證與作廢都變，計 1；作廢後再作廢（時間不同）或驗證說明改字，計 0。
2. 沒有驗證 → 有驗證，要算改變；驗證不是合法 JSON 時不可失敗。
3. ID 可以是任何文字；不靠排序配對。
4. 還在 WAL 的已提交資料要算進來。
5. 預覽前後兩個檔案位元組相同；允許留下空的 `.name-lock`、`-wal`、`-shm`。
6. 服務停止、Agent 只讀取、別的程式打開備份檔：不可誤拒。
7. 確認中與複製中的寫入：都要拒絕，且沒有保護備份、沒有 `.replaced-`、沒有暫存。
8. 備份檔被換：雜湊與比較之間、確認中、複製前、複製中，四個時點都要拒絕；同筆數、同 `data_revision` 的分支也要。
9. 目前庫缺檔 → 後來出現：拒絕。缺檔或損毀且沒有變：照常還原，損毀檔仍以 `.replaced-` 保留。
10. 舊 schema、不同 lineage：說明原因、不給數字、可以還原，而且鑰匙照樣核對。
11. `expected` 沒給時，`restoreDatabase` 的行為不變。
12. 取消：畫面立刻回到清單。子程序由既有的 `terminate` 收尾（最多 10＋3＋3 秒），預覽佇列在它結束前不會開始下一件。
13. `preview-changed` 之後服務要回到原本的資料庫，清單重新載入，同一份備份可以再選。
14. 鑰匙、路徑與正文不進渲染程序，也不進記錄檔。

## 提交切法

每個提交單獨能過。

1. storage：`backup-compare.ts` 與測試（真值、固定案例）。還沒有人呼叫。
2. storage：`restoreDatabase` 的 `expected` 與 `RESTORE_PREVIEW_CHANGED`，加上 `apps/server/src/backup-restore.ts` 的錯誤對應、協定狀態與 `restore-classify` 的兩張表（表少一列建置就失敗，所以要在同一個提交）。
3. 協定與 supervisor：`backup-compare` 請求、子程序處理、`compareBackup`，`restore-database` 帶 `expected`。
4. 桌面：`restore.ts` 的比較與核對、確認視窗文字、取消、`preview-changed`；控制器測試與中英文字。
5. 文件：`docs/user-guide.md`、`docs/troubleshooting.md`、`docs/architecture.md`。

## 限制

- **換走又換回**：在比較或複製的那一刻換成別份、雜湊時又換回來，發現不了。需要刻意配合時機，列為限制。
- **不走名稱鎖的程式**：在 `heldOutsideTheLock` 與 `takeAside` 之間打開並寫入的外部程式（既有的 U1-A），這裡也擋不到。
- **同一份資料庫檔案的複本**各自寫到相同的 `data_revision`，再拿來換掉目前庫，鑰匙會相同。換掉的那份仍在保護備份裡。
- **`unreadable` 不分是哪一種壞法**。這種檔案本來就原樣改名保留，不會遺失。
- **比較逾時或失敗時沒有鑰匙**，還原等於現在的行為；文字要說清楚。
- **正文差異不計數**，只說明範圍。
- 只在 Linux 跑過。Windows 與 macOS 的檔案鎖、`-wal` 殘留要由實作輪的 CI 與 App 測試確認。
