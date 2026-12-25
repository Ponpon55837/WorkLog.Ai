# ⑤ 的欄位會動到哪些登記

做法：在基準上只加 `knowledge_feedback.seen_json`、本人回報的唯一索引，並重新產生這張表的蓋章觸發器，然後跑 31 個與結構、匯入、升級、遮蔽有關的測試檔。下面每一列都是真的失敗過的測試，不是推測。

| 失敗的測試 | 要改的地方 |
|---|---|
| `project-data-coverage`：exports exactly the columns | `packages/core/src/project-data-columns.ts:155` 加欄位；`packages/schema/src/index.ts:2646` 給舊檔的預設值 `null` |
| `text-column-coverage`：accounts for every TEXT column | 同檔清單登記 `seen_json`：只放 Session 編號，沒有文字 |
| `import-unique-keys`：looks up every unique key | `project-data-transfer.ts:177` 的 `UNIQUE_FIELDS`，或同測試的 `SETTLED_ELSEWHERE` 註明由誰合併 |
| `import-tail-and-restore`：same millisecond（兩條路徑） | 不是登記，是真的行為：匯入時兩筆本人確認同一毫秒要先合併，否則整次匯入因唯一索引失敗 |
| `key-range-bounds`（5 項） | 測試資料對同一筆 Knowledge 寫了同一毫秒的本人確認；兩個專案的時間要錯開 |
| 從舊版升級的測試（7 個檔） | `tests/helpers/schema-migration-fixture.ts` 要加這個 migration 的還原：先放一個空的 `trg_stamp_knowledge_feedback_alone`，再刪欄位，再重新產生 |
| `schema-migrations`（11 項）；`schema-migration-67`（③ 也這樣失敗過） | 逐一登記「後面的 migration 已套用」的清單要加新號碼 |

另外要注意：

- 加欄位寫在 `before`，觸發器與索引寫在 `sql`（照 migration 73）。寫成會執行 `ALTER` 的 `sql` 函式不行：產生 SQL 文字時會被呼叫不只一次，第二次就是 `duplicate column name`。
- 觸發器一定要重新產生：`trg_stamp_knowledge_feedback_alone` 逐欄列出全表的欄位。
