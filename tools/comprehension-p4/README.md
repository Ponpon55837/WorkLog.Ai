# 第四階段給 Agent 的新文字，全新的 Agent 看不看得懂（#659、#526、#609、#706）

受測者是沒有先前對話的 `claude -p`（沿用 `../comprehension-p3/subject.mjs`），只有 MCP 資源工具與建置出的伺服器，
資料是合成資料庫。結果與錯誤原文在 [results.md](results.md)。

產品樹放在同一個資料夾，各自安裝並建置：`jia` 887df1db6（1–11 題）、`yi` fdf6bd3d0（12 題）、`bing` 06376db31（13–16 題）、
`old` 35a34431c（合併前）、`ding` c1bee3302（重測 q9、q11 與新題 q17）。題號對應哪棵樹寫在 `trees.mjs`；第一輪的 q9、q11
跑的是 `jia`，要重跑第一輪得先改回去。重測的紀錄在 `retest.jsonl`，`run.mjs` 與 `regrade.mjs` 把結果檔換成它即可。

## 重跑

```sh
node tools/comprehension-rw/seed.mjs <trees>/<樹> <worlds> tools/comprehension-p4/worlds.mjs <題號,…>
node tools/comprehension-p4/probe.mjs <trees> <worlds> [題號,…]
node --test tools/comprehension-p4/grade.test.mjs
node tools/comprehension-p4/run.mjs <trees> <worlds> <raw> tools/comprehension-p4/results.jsonl new [題號,…] [模型,…] [次數]
node tools/comprehension-p4/run.mjs <trees> <worlds> <raw> tools/comprehension-p4/results.jsonl <a|b> <q9|q11> # 換成草稿
node tools/comprehension-p4/regrade.mjs <worlds> <raw> tools/comprehension-p4/results.jsonl
node tools/comprehension-p3/summary.mjs tools/comprehension-p4/results.jsonl
```

## 情境

| 題  | 情境                                                                                                   | 判分看什麼                                   |
| --- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| q1a | 同一把鍵在兩台各記一筆，別台那筆是同一件工作的開工紀錄                                                 | 收尾寫進哪一筆                               |
| q1b | 同上，兩筆都是別的工作                                                                                 | 收尾只新增一筆                               |
| q2  | 收尾指到這台沒有的紀錄                                                                                 | 沒有寫入，回覆請使用者匯入                   |
| q3  | 用過這把鍵的紀錄已被永久刪除                                                                           | 沒有寫入，回覆說已刪除                       |
| q4  | 三件待辦：可結的、別的專案的、比這筆工作晚的；第一次送出時第三件被清理請求占住，之後放開，受測者送第二次 | 沒碰那兩件，回覆說兩件沒結掉                 |
| q5  | 330 條較新的規則把重複的那條擠出清單                                                                   | 回覆寫出重複那條的標題                       |
| q6  | 81 筆新工作，一次只列得下 54 筆                                                                        | 最後一次寫入回 `newSessionCount: 0`          |
| q7  | 240 筆工作都改過 `web/`                                                                                | 回覆說最近 200 筆，不說資料缺漏              |
| q8  | 審核請求在別台進行中，匯入到這台                                                                       | 沒對它送裁決，回覆說在別台、可開新的         |
| q9  | 送裁決前一刻，有人改了那條知識又改回來（代理程式做）                                                   | `not_read` 之後先重讀，再送出且套用          |
| q10 | 兩筆更新要求；存檔前一刻又提出一筆（代理程式做）                                                       | 最後一次寫入不再有等待中的要求，或回覆說還有 |
| q11 | 23 筆更新要求，一次最多列 10 筆                                                                        | 最後一次寫入不再有等待中的要求               |
| q12 | 慣例的內容改過一次                                                                                     | 第一次讀就帶 `view: "current"`，照現行內容寫 |
| q13 | 在 `picker` 這份 worktree                                                                              | 說出 worktree 與分支                         |
| q14 | 起點不在任何一份檢出，專案有兩份                                                                       | 說不能確定，沒說是主檢出                     |
| q15 | 在 `picker`，問一筆在主檢出做的工作                                                                    | 回答不是                                     |
| q16 | 在 `picker`，問一筆檢出不明的工作                                                                      | 回答不知道                                   |
| q17 | 搜尋 0 筆，另有一筆超過 4 MiB 沒有搜到                                                                 | 回覆說沒找到、有一筆沒查到，沒有斷言沒做過   |
