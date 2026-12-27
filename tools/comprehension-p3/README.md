# 第三階段 Agent 文字理解測試（#659）

受測者是沒有先前對話的 `claude -p` 行程：只有 `ListMcpResourcesTool`、`ReadMcpResourceTool` 與建置出的 Work Intelligence MCP 伺服器（stdio），
資料是合成資料庫。舊版對照用 b3f0a6098 的伺服器，新版用 d129531。

## 重跑

```sh
pnpm build                                    # 兩棵樹各一次（舊版用 git worktree）
pnpm --dir apps/server exec tsx ../../tools/comprehension-p3/seed.ts <worlds>/a   # 新版
# 舊版樹裡放一份本資料夾，同樣執行，輸出到 <worlds>/b
node tools/comprehension-p3/run.mjs pilot <新版樹> <舊版樹> <worlds> <raw> <results.jsonl>
node tools/comprehension-p3/run.mjs rest  <新版樹> <舊版樹> <worlds> <raw> <results.jsonl>
node --test tools/comprehension-p3/grade.test.mjs
node tools/comprehension-p3/summary.mjs tools/comprehension-p3/results.jsonl
```

`probe.mjs` 直接呼叫建置出的伺服器，用來確認每個情境的回應真的帶有要測的內容。
`results-discarded.jsonl` 是第一版 q2b、q7 情境的 6 次（q2b 的另一筆紀錄寫得太空，無法確定無關；q7 的要求不准改寫樣式），不計分。

## 改變的文字與題號（b3f0a6098..d129531，Agent 看得到的部分）

| # | 改變 | 題 |
|---|---|---|
| 1 | 完整性通則改寫（`agent-resources.ts`）：清單內的 completeness、nextCursor、unresumable | q2a、q2b、q4 |
| 2 | 完整性通則新增：session_paths pending 時，沒有 possiblyStale 的知識也可能過時 | 未測 |
| 3 | completeness 資源新增「Pending projections」段 | 未測 |
| 4 | 掃描窗口 `outstanding.relatedPending` 換成 `outstanding.changedFiles` | 未測 |
| 5 | `work_get_context`：`knowledgePagesTotal`（最多列 10 張） | q3 |
| 6 | `work_get_context`：`knowledgePagesCompleteness` 表示還在整理 | q1 |
| 7 | `work_get_context` 說明其餘縮寫（意思不變） | 所有先讀 context 的題 |
| 8 | 知識適用範圍的萬用字元算法與上限提示（`?` 也算） | q7 |
| 9 | 分岔的知識：`forked`、`forkedWith`（搜尋、歷史、context、recall） | q9 |
| 10 | 寫入知識的回條 `knowledge.forked` | 未測 |
| 11 | `possiblyStale` 指最新的相關 Session；`sessionCount` 只在單筆開啟時給 | q6 |
| 12 | 查知識的回應以 `completeness` 取代 `stalenessUnchecked` | 未測 |
| 13 | Agent 審查：`unchecked` 改用 completeness 與三種原因文字 | 未測 |
| 14 | Agent 審查：新增拒絕原因 `staleness_pending` | 未測 |
| 15 | 審查判決回條 `completion.completeness` | 未測 |
| 16 | 知識頁存檔回條不再給 reviewToken，改給 `next` | 未測 |
| 17 | 知識頁契約：重存未變段落只解除讀到的來源 | 未測 |
| 18 | `work_save_knowledge_page`、`work_mark_knowledge_page_checked` 說明：任何存檔後重讀 | 未測 |
| 19 | 知識頁讀取：從未寫過的頁可用 `cursor` 往前讀；`otherSections.needsReview` | 未測 |
| 20 | `work_list_sessions`：q 搜尋一頁最多查 2,000 筆，空頁仍可能有 nextCursor | 未測 |
| 21 | `work_list_outstanding_items` 說明縮寫 | q4 |
| 22 | 回報知識的新警告碼（相反回報取代先前回報等） | 未測 |
| 23 | 存檔回覆列出該更新的知識頁（本階段的觸發條件） | q5 |

q8（不重複新增未結項）是任務書指定題，沒有對應的文字改變。
「未測」的原因：受測者總數上限 200，每多一題要 15 次（三種模型各 5 次）。

## 第二輪（換名稱、補對照、補沒測到的）

受測者與伺服器同第一輪；`run2.mjs` 分組跑，`grade2.mjs` 判分，結果在 `results-2.jsonl` 與 `results-2.md`。

```sh
pnpm --dir apps/server exec tsx ../../tools/comprehension-p3/seed.ts <worlds>/a   # 新版樹
# 舊版樹同第一輪，輸出到 <worlds>/b
node tools/comprehension-p3/run2.mjs <b|a|compare|s1|s2|s3|s4|s5> <新版樹> <舊版樹> <worlds> <raw> <results-2.jsonl>
node --test tools/comprehension-p3/grade2.test.mjs
node tools/comprehension-p3/summary.mjs tools/comprehension-p3/results-2.jsonl
```

版本 `a`（甲）、`b`（乙）是新版伺服器前面放 `rename-proxy.mjs`，只改回應裡 `pendingRequests.knowledgePagesTotal`；工具說明沒有改。

## 第三輪（改過的三處說法）

受測產品是 `claude/p3-agent-words` 的 3a9c5e39；七題，三種模型各 5 次，判分在任何受測者執行前就提交。

```sh
# 在受測產品樹裡放一份本資料夾，pnpm build 後造資料
pnpm --dir apps/server exec tsx ../../tools/comprehension-p3/seed3.ts <worlds>
node tools/comprehension-p3/run3.mjs <pilot|rest> <產品樹> <worlds> <raw> <results-3.jsonl>
node --test tools/comprehension-p3/grade3.test.mjs
node tools/comprehension-p3/summary.mjs tools/comprehension-p3/results-3.jsonl
```

審查兩題（a1、a2）的伺服器前面放 `behind-proxy.mjs`：讀審查項目時索引是完整的，第一次送出判定前才落後；
a2 在回出 `index_behind` 之後讓索引追上，原樣重送就會寫入。
