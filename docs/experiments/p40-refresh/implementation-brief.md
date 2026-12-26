# 實作任務書草稿：第四階段前三個提交

一個實作者依序做三個提交。每個提交單獨可建置、可型別檢查，照 `patches/` 的補丁開工。不變式範圍：匯入、永久刪除、匯出；其他寫入路徑不改。

遷移編號：第三階段先用 78。補丁用 79（刪除紀錄）與 80（知識頁更新請求），都是佔位。編號可以跳號，單獨或疊加都不必改。

## 規則（已裁定）

```
擋(x)    ⟺ (表, id) ∈ 刪除紀錄 ∨ 擋(檔案裡的上層)
取回專案  = 刪掉 (projects, 該專案) 與 with_project = 該專案 的紀錄
邏輯值    = 欄位 ?? 紀錄；人改了複查欄位而欄位為空 ⟹ 刪紀錄
同內容    = 每格相同，或建立時就定的引用有一邊是空的（並補上有值的那個）
```

複查欄位：決策 `review_status`、`reviewed_by`、`reviewed_at`；候選 `status`、`reviewed_by`、`decided_at`。遮蔽只改文字，不算。

## 提交 1：欄位表（`1-fields.patch`）

- 新檔 `project-data-fields.ts`：每張表每一欄屬於哪一類（id、專案、上層、引用、內容、狀態……）；`PARENT_REFERENCES` 由它產生。
- 行為不變。新測試核對欄位表、匯出欄位、外鍵三者一致。
- 登記：`query-contract-inventory`。

## 提交 2：刪除紀錄、清空的引用、取回（`3-after-1.patch`）

三件事同一個提交，不能拆：先有刪除紀錄而沒有取回，刪掉的專案就再也放不回來。

- 遷移：`deletion_record`、`cleared_refs`、`deletion_scope` 與它們的 trigger；從既有的刪除稽核補 Session 與知識頁的紀錄。
- 匯入：`takeBlockedRows` 在專案對應之前，把被擋的列移出檔案；`storableRows` 每張表讀一次對象；`returnReferences` 在尾端放回引用。
- `clearFileForeignSessionCitations` 只對 `schemaVersion < 刪除紀錄的版本` 的檔案執行。
- 取回入口：匯入選項 `takeBack: 專案 ID[]`。預覽當作紀錄已不在，不寫入；套用時才刪紀錄。它進計劃摘要，所以預覽和套用選得不一樣會被 `import_plan_changed` 擋下。命令列是 `--take-back <名稱或 id>`。
- **補丁還沒有的**：匯入預覽的畫面（`BackupSection.vue`、`stores/project-data-transfer.ts` 的 `currentOptions`）。因刪除而被擋的專案，每一列放一個「放回這個專案」的勾選，勾了就重算預覽。文案要說清楚：單獨刪除的紀錄不會跟著回來。畫面和這個提交一起出。
- 立即清除沿用基準的 `rewriteFile`，補丁沒有自己的清除步驟。
- 不做：`keepLocalVerdict`、`overruled` 留到提交 5。

## 提交 3：知識頁更新請求改成列（`2-after-3.patch`）

- 新表 `knowledge_page_update_requests`；舊的兩個時間欄位轉成列後移除。
- 回答請求的路由 `POST /api/knowledge-pages/:pageId/request-answers`。
- MCP 工具的註記從可重複改成「新增」類。
- 欄位表多一張表；`project-data-coverage` 的 `NO_FREE_TEXT` 加一行（只有 id 與時間）。
- 沒帶讀取憑證的存檔不會結掉請求。先改會假設它會結掉的測試與量測夾具，見 `README.md`。
- `finalize-call.mjs` 的 `CALL_STATEMENTS["project pages"]` 換成新句子，再重建 `work-baseline.json` 並寫原因。

## 另外要說明的行為：還原留下的舊主檔

還原會把原本的主檔改名留下，裡面仍有立即清除想清掉的內容。執行立即清除時，結果要說「還原前的主檔還在（路徑），要一併清掉就刪除它」，並提供刪除。這件事不在三份補丁裡，屬於立即清除的畫面。

## 驗收

- 三個提交各自 `pnpm build`、`pnpm typecheck`、`pnpm lint`。
- 紅燈清單見 `README.md`：規則改變的測試照裁定改期望值，登記的重新產生，夾具補新遷移。
- 新規則各有一個改壞就會紅的測試；種子 1029 的情境在 `tests/storage/deletion-record.test.ts`。
- 匯入 M 級（1,024 MB 堆）時間多不超過 15%、記憶體高點多不超過 10%。
