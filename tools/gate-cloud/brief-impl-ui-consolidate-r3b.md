# 補充：介面收尾第三輪加一條（指名的紀錄打不開時，不可改開別的，#630）

這是第三輪任務書的補充，其餘限制不變。單獨一個提交，放在你目前的提交後面。

## 現況（主會話已讀碼確認）
新介面帶進的退步：`KnowledgeEntries.vue` 的 `rejectChosen` 把 `chosenId` 清成空字串，`useSelectedRecord` 接著退回清單第一筆。網址指名的 Knowledge 不存在、或所屬專案已停止追蹤時，畫面先提示打不開，然後顯示另一筆；同名時看起來就像打開了對的那一筆。

重現測試：`git fetch origin claude/issue-census-ui` 後 `git show 533d6381:tests/issue-census-ui/issues.spec.ts`，找「#630 a Knowledge result of the command palette」的兩條 `a link opens no other record of the same title when …`。

## 式子
```
指名(id) = 網址或連結帶來的 id
顯示 = 指名存在 ∧ 可開啟        → 那一筆
       指名存在 ∧ 確定打不開      → 沒有（閱讀區寫明原因），直到使用者自己選一筆，或換篩選、換頁
       沒有指名 ∧ 寬畫面          → 清單第一筆（照舊）
       暫時無法確認（讀取失敗）    → 保留指名，不換別筆
```

## 要做的
1. 在共用的 `useSelectedRecord` 處理，不在單一頁面補特例。用既有的狀態推導，不加計時器。
2. 同類：每一個用 `useSelectedRecord` 的清單（工作記錄、Knowledge、知識頁、待確認、決策等）都要對「不存在、專案停止追蹤、已永久刪除、讀取失敗」四種各給結果，列成一張表。
3. 閱讀區的說明用既有的空狀態元件與既有文字，版面不變；窄畫面回到清單。
4. 把那兩條重現測試移進正式的 e2e（不要留在 tests/issue-census-ui），先看到紅再看到綠；元件測試補其他清單。
5. 中英文、`pnpm lint`、`pnpm format:check`、`vue-tsc`、web 的 `test:coverage`、`tests/mcp/mcp-language.test.ts` 都要過。

報告多一節「指名打不開」，含同類表與修前紅的輸出。
