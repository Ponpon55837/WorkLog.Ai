# ③ 的 migration：SQL 與位置

`session-time.patch` 裡的 78 只是讓測試能跑的暫時號碼，正式編號由主會話分配。

- 位置：`packages/storage/src/schema-migrations.ts` 的 `MIGRATIONS` 最後一項之後。
- 不加欄位，不動資料列，不動觸發器；只換兩個索引。
- 同一份文字也在 `database-schema.ts` 的 `NAMED_READ_INDEXES`（開啟資料庫時照它補回索引）。

```sql
DROP INDEX idx_sessions_project_voided_completed;
CREATE INDEX idx_sessions_project_voided_completed ON sessions(project_id, voided_at, completed_at DESC, walk_seq DESC,
  started_at, COALESCE(CASE WHEN json_valid(verification_json) THEN json_extract(verification_json, '$.status') END, 'not_supplied'));
CREATE INDEX idx_sessions_project_voided_length ON sessions(project_id, voided_at, CASE WHEN started_at IS NULL OR started_at >= completed_at THEN 0
    ELSE CAST(ROUND((julianday(completed_at) - julianday(started_at)) * 86400000) AS INTEGER) END DESC);
```

換號碼時要一起改的測試（兩份都把「後面的 migration」逐一登記成已套用）：
`tests/storage/schema-migrations.test.ts`、`tests/storage/schema-migration-67.test.ts`。
