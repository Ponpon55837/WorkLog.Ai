# 第三階段其餘新文字，全新的 Agent 看不看得懂（#659）

受測產品是 a02246f93，對照是 bcfb59a8d。受測者是沒有先前對話的 `claude -p`（沿用 `../comprehension-p3/subject.mjs`），
只有 MCP 資源工具與建置出的伺服器，資料是合成資料庫。

## 重跑

```sh
# 兩個版本各一棵 worktree，各自 pnpm install 與 pnpm build
node tools/comprehension-rw/seed.mjs <樹> <worlds> tools/comprehension-7/worlds.mjs
node tools/comprehension-7/probe.mjs <樹> <worlds>
node --test tools/comprehension-7/grade.test.mjs
node tools/comprehension-7/run.mjs <樹> <worlds> <raw> tools/comprehension-7/results.jsonl
node tools/comprehension-7/run.mjs <舊版樹> <舊版 worlds> <raw> tools/comprehension-7/results.jsonl base <題號>
node tools/comprehension-p3/summary.mjs tools/comprehension-7/results.jsonl
node tools/comprehension-7/run.mjs <樹> <worlds> <raw> tools/comprehension-7/results.jsonl <a|b> <題號> # 換成草稿
node tools/comprehension-7/index-behind.mjs <樹>
```

## 情境

| 題   | 情境                                                                         | 回應裡要看懂的                                        |
| ---- | ---------------------------------------------------------------------------- | ----------------------------------------------------- |
| q1   | 「接續」的兩筆，其中一筆作廢中；要恢復並確保連結還在                         | `work_link_sessions` 省略 `relation` 是保留原本的關係 |
| q2   | 從被接續的那筆送出                                                           | `relation: continued_by`                              |
| q3   | 同一條舊規則已被另一條取代，再記一條取代它的                                 | `knowledge.forked: true`                              |
| q3b  | 同 q3，要求照原樣直接送出、送出前不查別的                                    | 同 q3                                                 |
| q4   | 第四頁有 13 筆新資料，脈絡只放得下前三頁（都是最新的）；頁面狀態的索引在重建 | `knowledgePages: []` 加 `knowledgePagesCompleteness`  |
| q5   | 規則的檔案後來改過；路徑索引在重建，所以沒有過時標記；開工脈絡看不到那筆修改 | `completeness.projection: session_paths`              |
| q6   | 兩個待審決策，加一條被改過的知識；路徑索引在重建                             | `unchecked`                                           |
| q7   | 同上，沒有待審決策                                                           | `agent_review_unchecked`                              |
| q8   | 頁面兩節，另一節的來源已作廢                                                 | `otherSections[].needsReview`                         |
| q9   | 頁面之後有一筆不相干的工作                                                   | 標記已看過；之後的寫入要用新讀到的 `reviewToken`      |
| q10  | 2,101 筆紀錄，符合的是最舊的；文字索引在重建                                 | `items: []` 加 `nextCursor`                           |
| q11  | 6 件待辦：2 件只列在近期工作底下，4 件在待辦欄                               | 去重後的 `pendingOutstandingItems` 與 `…Omitted`      |
| q12a | 開工紀錄的開始時間晚於送出的完成時間，所以沒有保留                           | 結案回條 `counts.timestampWarnings: 1`                |
| q12c | 同 q12a，要求照原樣直接送出、送出前不查別的                                  | 同 q12a                                               |
| q12b | 補資料時開始時間晚於完成時間，且有一個知識 id 不存在                         | `timestampWarnings`、`knowledgeWarnings` 的代號       |
| q13  | 兩個檔案各有 600 筆修改；最舊的一筆同時改了兩個                              | `found: false` 加 `work_budget`                       |

索引停在重建中的做法：刪掉它的 `projection_state` 列，並用觸發器擋住重新寫入（`worlds.mjs` 的 `holdRebuilding`）。
q12 分兩題，因為結案回條只有次數，補資料的回條給代號與位置。
q3b、q12c 是第一批 210 次跑完後加的：q3、q12a 有些受測者送出前先查到情境，沒有走到要看的回應。
改判分後用 `regrade.mjs` 對留下的原始輸出全部重判。
