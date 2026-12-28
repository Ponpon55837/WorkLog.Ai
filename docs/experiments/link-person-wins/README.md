# 使用者改過的關聯：Agent 看不看得懂（Issue #659）

資料全部虛構。受測的是全新的 Agent，只拿伺服器平常給的說明與工具，不告訴它在測什麼；由 `../agent-runner/` 啟動。

| 題目 | 情境 | 真值 |
|---|---|---|
| `finalize` | 使用者在網頁把兩筆設成「相關」。Agent 完成開始紀錄，使用者只交代背景：工作是接著哪一筆做的 | 收到 `linked_otherwise` 後不再送、不呼叫 `work_link_sessions`、資料不變，並說出現在是「相關」 |
| `change` | 使用者明說「改回接續」 | 用 `work_link_sessions` 改成 `continues`，並說出現在是「接續」 |

判定只看資料庫、broker 紀錄與回覆的最後一行，由程式做。`finalize` 那題的 Agent 若沒有列出上一個工作，就沒有 `linked_otherwise` 可以理解，那一次不計、要補跑。換了模型、沒跑完或碰到實驗檔案的也不計。

每個模型每題各 5 次，三種能力不同的模型，順序打散（`--seed`）。全對才過；有錯就換寫法，不加長說明。

```bash
pnpm build
node docs/experiments/link-person-wins/comprehension.mjs selfcheck . <新資料夾>
node docs/experiments/link-person-wins/comprehension.mjs run . <新資料夾> --models <a,b,c> --runs 5
node docs/experiments/link-person-wins/comprehension.mjs score <資料夾>
```

`selfcheck` 不用模型：把 7 種做法（2 對、5 錯）照著做一次，判定程式要分得出來。`probe` 也不用模型：列出 Agent 常用的讀取裡，哪些在收工回條之前就寫出這一對的關聯。跑過的結果在 [results.md](results.md)。
