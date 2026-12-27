# 第三階段疊合 第四次：追加（接在 impl-phase3-stack-4.md 後面，同一分支，一項一個提交）

來源的最後提交是 claude/phase3-stack-3 的 cad2a45bba9ffd35217d07ff5eee89e90d6cb29b；底座 claude/p2-dedup 現在是 e82b6a546（還會有 fix2），都用一般方式接進來。

1. **逐筆查改成整批查。** 第三次疊合量到：打開一條 Knowledge 的歷史 6 → 984 句（S）、已審查清單 10 → 209 句、審查（200 筆可能過期）286 → 605 句。以 cad2a45bb 的 `knowledge-staleness.ts` 為準：
   - `newestChanges` 對每個不同的最後工作各查一次 `countedPaths`。改成一句：不同的工作 id 用 `json_each` 帶入，連到路徑表。
   - `changesOf` 對每個符合的路徑各查一次 `laterOf`。改成分批一句：路徑的鍵用 `json_each` 帶入；一批上限固定，記憶體不隨歷史變大。
   - 式子：語句數 = 常數 + ⌈符合的路徑數 ÷ 批量⌉；讀到的列數不變，因為總數要是真的數字。
   - 同類：`git grep -nE "\.(get|all|iterate)\(" -- packages/storage/src/knowledge-*.ts packages/storage/src/agent-review-*.ts packages/storage/src/projector/knowledge-*.ts`，凡是在迴圈裡的，逐一列「迴圈最多幾次、能不能一句」。清單類（一頁最多 200 筆）優先。
   - 驗收：答案逐欄相同（隨機歷史）；S、M 的語句數與毫秒，前後對照；歷史頁在 M 的毫秒一定要列。若改成一句後 M 仍超過 50 毫秒，停下回報是哪一段，不要自己改成估計值。
2. **共用上限先算再疊。** 疊每一段之前，列出多條線共用的固定上限（固定閱讀量、回條字數、升級寫入量、語句清單），算「底座用量 ＋ 各線增量」。每疊完一條線就把 storage 全套跑到結束。
3. **不用處理、維持紅或照列**：`session-order.ts` 的 offset 0 → 3（網頁清單改成載入更多時會拿掉）；`finalize-call` 新的兩句（疊好後補量 L，併入核准表）；改一條規則的 7.2 毫秒（重新量，列三欄對照即可）。
