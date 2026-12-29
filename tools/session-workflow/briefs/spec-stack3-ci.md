# 第三次疊合 0c74a8296 的 GitHub 檢查：紅的項目與做法（12-29 22:4x）
run：CI 52540737730、Scale 52540741261、Scale L 52540745067、Equivalence 52540748526。還在跑的（Windows、macOS、storage、chromium、firefox）有紅再轉。

## 要修（真的錯）
1. 升級（L 級 T、W）與 Equivalence 都停在 `no such table: knowledge_page_update_requests`：`packages/storage/bench/lib/synthetic-scale.mjs:114` 的 pageReadAtSave 直接查新表，而舊版基準沒有這張表。造資料的程式要能在舊版上跑：由資料庫有沒有這張表決定，不看版本號。修好後兩項都要真的跑完，這兩項現在等於沒有驗。
2. core 的覆蓋率門檻 100 % 沒過：`report-works-reading.ts`、`report-works-text.ts`、`request-statuses.ts` 與其他列出的檔。搬到 core 的程式要有 core 自己的測試；先把原本在 web 或 storage 的測試移過去，不降門檻、不加排除。有些檔 0 % 可能是只從別處被引用，逐一說明。
3. `tests/mcp/evidence-correction-entry.test.ts`：你已修。

## 要判斷再處理
4. `report (year)` 在 L 級：讀出的列 5,152 → 82,752，步數 12.88 倍。報告改成涵蓋整期，步數跟著期間內的工作數長是答案需要的；但「每筆工作搬一列到程式裡」不一定需要。
   - 先寫：哪幾個查詢回那麼多列、各要用來算什麼、能不能在 SQL 裡聚合完只回總數。
   - 能省就省；省不掉的寫理由，附 L 級一年報告的實際毫秒（改前改後）。
5. `report (year)`、`timeline (year)` 的「答案成本」式子和實測差一截：式子要跟著新查詢改，並證明多掃一次的錯版仍會紅。不要放寬 50 的容許差。

## 登記值（列表交回，不寫）
6. `Read work cold and stable` 與 `Scale M` 其餘的差異：每一列寫是哪一組造成、必要或可避免。明顯變多的先查：`daily: projects and Sessions around a Session`（列 689 → 1,078、執行 549 → 787）、`daily: metadata backfill`（位元組 58,467 → 103,743）、`daily: report written`。

## 不用管
7. 效能檢查的 `exportProjectData` 512 毫秒 > 360：claude/gates-cost 正在處理（#703），我會處理交會。
