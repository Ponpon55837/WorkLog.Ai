# 衍生資料不重複存：紅隊後的修正（接在 claude/p2-dedup 後面，一項一個提交，不改寫已推的提交）

1. **關聯路徑兩端都很大時漏找。** `graph-path-search.ts` 的 `readSize` 與 `weight()` 把重量封頂在預算加 1，兩端都超過就平手，固定從起點展開。重現：A 單獨 1,100 筆、AB 共同 300 筆、B 單獨 1,050 筆，`includeDerived: true`，a → b 找不到，b → a 找得到；基準兩個方向都找得到。
   - 不要改成整個數完。用加倍上限比較：兩端都數到 cap，若沒有一端低於 cap 就把 cap 乘 4 再數，直到分得出大小或兩端都數完。成本是較小那一端的常數倍，結果等於精確比較；平手時的選擇和基準相同。式子寫在註解。
   - 測試：上面的例子兩個方向；隨機 200 組檔案和基準逐欄比（含 searchedNodes）。10 萬筆量新舊毫秒。
2. **檔名只改大小寫後，每次存檔都走過所有舊拼法。** `graph-file-counts.ts` 的 `entriesOf`，走 key 索引那一支加 `ORDER BY sp.counted DESC, sp.completed_at DESC`；不要加在拼法索引那一支（會變成每次排序）。2 萬筆、20 個檔名，連存 3 筆，第二筆起回到 5 毫秒以內。
3. **以週分組維持。** 把成本式子寫在 `session-text.ts`：一頁 = 頁大小 + 最後一週內符合的筆數；固定步數登記的 r 也要含這一項。規模案例加「一週 2 萬筆」。
4. **工具**：`histories.mjs` 比對時多去掉鎖住期間的 `truncated`；`questions.mjs` 的 `walk()` 改讀 `files[0].recent.completeness.nextCursor`，檔案歷史第二頁之後才真的有比到，修好後重跑 1 萬次；`size.mjs` 的 `readdirSync` 包進 try。
5. **補三個測試**：第 1 項；拿掉 `search.ts` 的 walk_seq 檢查要變紅（同一 id 刪除又插回）；摘錄位置算錯（第 90 節）要變紅。
6. **註解**：`search_paths.n` 取決於操作順序，「增量 = 重建」不計 n 的編號；`session_paths` 編號上限的行為。
7. 做完再跑最後的全套與登記檔表。完成後照原任務書交回，另附本檔逐項結果。
