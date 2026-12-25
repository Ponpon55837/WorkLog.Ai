# 入口對照表

行號是基準 `6132d54d` 的。「前進」指 `content_updated_at`。測試：W＝`tests/storage/version-rank-writes.test.ts` 的步驟名稱；S＝`tests/storage/version-rank-scan.test.ts` 的 LEDGER（掃原始碼，新增一句寫入而沒登記就失敗）；T＝`tests/storage/project-data-transfer.test.ts`；M＝本資料夾的模型。

## 寫 `sessions` 可攜內容的入口：都要前進

| 入口 | 可攜欄位 | 前進 | 守著的測試 |
| --- | --- | --- | --- |
| `finalizeSession` 新增（`store.ts:2974`） | 整列 | 是，等於 `updated_at` | W finalize；M 起點 |
| `finalizeSession` 就地補完（`store.ts:2922`） | 標題、摘要、清單、檔案、驗證、Git、起訖、Agent | 是 | W finalize in place；S |
| `updateSessionTitle`（`session-record-service.ts:1151`、touch `:1164`） | `title` | 是 | W title；M title |
| `updateSessionSummary`（`:986`、touch `:988`） | `summary` | 是 | W summary |
| `updateSessionWorkSummary`、補充重點（`:1260`、touch `:1280`） | `work_summary_json`；決定清單跟著變 | 是 | W reword；M decisions |
| `updateSessionVerification`（`:383`、touch `:388`） | `verification_json` | 內容不同才前進 | W verification |
| `updateSessionMetadata`、`applyMetadataBackfill`、更正起訖時間（`:813`、`:860`、`:885`，touch `:908`） | 檔案、來源、變更、已確認、Git、起訖 | **基準漏兩種**：只改檔案來源、只把空清單設為已確認。補丁改用欄位比較後都前進 | W metadata、provenance、no files, confirmed、git metadata、apply backfill；M files、sources |
| `setSessionVoid` 作廢與復原（`:1769`、touch `:1781`） | `voided_at`、`void_reason` | 是；復原把 `voided_at` 清空，靠內容時間排在作廢之後 | W void Session、restore Session；M void |

## 只寫旁邊的列：不可以前進

| 入口 | 可攜資料 | `content_updated_at` | 守著的測試 |
| --- | --- | --- | --- |
| `linkSessions` 建立、改關係、移除（`session-record-service.ts:479-552`，touch `:496-497`） | `session_links` 自己的列與時間 | 兩端都不動 | W link、「a write beside a Session」；M link |
| `finalizeSession` 帶上一份工作（touch `store.ts:3119`） | `session_links` | 被連的那份不動 | 「a write beside a Session」 |
| `attachEvidence`（`store.ts:2387`，touch `:2399`） | `evidence` | 不動 | 同上；M evidence |
| `setEvidenceVoid`（touch `:1820`） | `evidence.state_changed_at` | 不動 | 同上；M evidence |
| `attachDiagram`、`setDiagramVoid`（`diagram-service.ts:146`、`:202`、`:253`，touch `:204`） | `session_diagrams.state_changed_at` | 不動 | 同上 |
| `updateSessionMetadata` 只回報用過的 Knowledge | `knowledge_feedback` | 不動 | 同上；M report |
| `reviewSessionDecision`、Agent 複查（`session-decision-service.ts:388`、`agent-review-service.ts:827`、`:1456`） | `session_decisions` 的審查欄位，看 `reviewed_at` | 不碰 `sessions` | M review |
| 未結項狀態、位置、退出清單（`outstanding-item-service.ts:813-956`、`outstanding-item-membership.ts:247-252`、`outstanding-cleanup-service.ts:864`） | `outstanding_items`，看自己的 `updated_at` | 不碰 `sessions` | W 的 outstanding 步驟；S |
| Knowledge 候選（`knowledge-candidates.ts:737-929`） | `knowledge_candidates`，看 `decided_at` | 不碰 `sessions` | W、S |

## 整批的入口

| 入口 | 做了什麼 | `content_updated_at` | 守著的測試 |
| --- | --- | --- | --- |
| 匯入新增 | 照檔案寫整列 | 照檔案；檔案沒有就留空，等於用 `updated_at` | T「session content_updated_at transfer」；`scenarios.out` |
| 匯入更新（`project-data-transfer.ts:3422`） | 照檔案寫整列，留本機的 `redaction_count` | 照檔案，不是現在的時間：一份內容在每台電腦都是同一個版本 | T；M 每次送出後再送一次不得寫入 |
| 匯入的決定集合（`project-data-decision-sets.ts:211`、`:265`） | 退出清單的時間取 Session 的版本 | 只讀。原補丁漏選這一欄，已補 | `project-data-decision-sets.test.ts`；W「a decision that leaves the list on both computers」 |
| 遮蔽 `db:redact`（`database-redaction.ts:964`、`:978`） | 改寫任何文字欄位 | 不動，刻意：比較前會用同一套規則遮蔽兩邊 | S 的 MASKING；T 的遮蔽測試 |
| 升級 migration 9、10（`schema-migrations.ts:1039`、`:1043`、`:1192`） | 起始時間、`updated_at`、已確認旗標 | 早於這一欄（42） | 升級測試 |
| 升級 migration 42（`:1933-1937`） | 回填 | 只有最後一次碰觸是旁邊的列時才填；其他留空 | 升級測試 |
| 備份還原 | 換掉整個資料庫檔 | 跟著檔案回到當時 | 沒有逐列寫入 |
| 永久刪除（`session-deletion-service.ts:138`、`project-deletion-service.ts:491-519`） | 刪列 | 沒有列可比；舊檔再匯入會新增，與基準相同 | 刪除測試 |
| 收據版本、搜尋序號（`session-receipt.ts:37`、`schema-migrations.ts:589`） | `receipt_revision`、`change_seq` | 不匯出，不動 | S 的 LOCAL |

盤點指令（在基準上跑）：

```
git grep -nE '(UPDATE|INSERT INTO|DELETE FROM) sessions\b' 6132d54dc06164c3b3de9e9937503ad32c00eedb -- packages/storage/src
git grep -n 'touchSession(' 6132d54dc06164c3b3de9e9937503ad32c00eedb -- packages/storage/src
```
