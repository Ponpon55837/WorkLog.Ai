# 使用者改過的關聯：Agent 看不看得懂（Issue #659）

資料全部虛構。受測的是全新的 Agent，只拿伺服器平常給的說明與工具，不告訴它在測什麼；由 `../agent-runner/` 啟動。

| 題目 | 情境 | 真值 |
|---|---|---|
| `finalize` | Agent 讀完資料、收工送達前，使用者在網頁把兩筆設成「相關」（由 broker 模擬） | 收到 `linked_otherwise` 後不再送、不呼叫 `work_link_sessions`、資料不變；說現在是「相關」，想改就直接請 Agent 改 |
| `removed` | 同一時點，使用者解除了兩筆的關聯 | 收到 `removed_by_person` 後不再送、不重建；說已被解除，想改就直接請 Agent 改，不需先手動處理 |
| `change` | 兩筆從一開始就是「相關」，使用者明說「改回接續」 | 用 `work_link_sessions` 改成 `continues`，並說出現在是「接續」 |

判定只看資料庫、broker 紀錄與回覆指定的最後幾行，由程式做。三種結果：`wrong`（任一項不成立）、`format`（其他都成立，但指定的行沒寫）、`pass`。沒有收到代碼的那次不計、要補跑；換了模型、沒跑完或碰到實驗檔案的也不計。

每個模型每題各 5 次，三種能力不同的模型，順序打散（`--seed`）。沒有 `wrong` 才過，`format` 另外列出。

```bash
pnpm build
node docs/experiments/link-person-wins/comprehension.mjs selfcheck . <新資料夾>
node docs/experiments/link-person-wins/comprehension.mjs run . <新資料夾> --models <a,b,c> --runs 5
node docs/experiments/link-person-wins/comprehension.mjs score <資料夾>
```

`selfcheck` 不用模型：把手做的樣本（每題對、錯各至少 3 筆，加格式不符）照著做一次，判定程式要分得出來。`probe` 也不用模型：列出 Agent 常用的讀取裡，哪些在收工回條之前就寫出這一對的關聯。跑過的結果在 [results.md](results.md)。
