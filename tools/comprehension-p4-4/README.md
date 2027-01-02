# 讀不出來的資料與被取代的決定，全新的 Agent 看不看得懂（#659、#747、#748）

受測者、兩步問法與分開判分同 [`../comprehension-p4-3`](../comprehension-p4-3/README.md)，執行與重判共用它的 `round.mjs`。結果在 [results.md](results.md)。

產品樹放在同一個資料夾，各自安裝並建置：`new` 是 c114f34f9，`old` 是 35a34431c（對照）。舊題用 `comprehension-p4-3` 的 `run.mjs`，它要的 `a`、`b` 都指向 `new`。草稿在 `drafts.mjs`：執行時版本寫 `a` 或 `b`，由代理改寫 `new` 的回應。

## 重跑

```sh
node tools/comprehension-rw/seed.mjs <trees>/new <worlds>/new tools/comprehension-p4-4/worlds.mjs
node tools/comprehension-p4-4/probe.mjs <trees> <worlds> [題號,…] [new|old]
node --test tools/comprehension-p4-4/grade.test.mjs
node tools/comprehension-p4-4/run.mjs <trees> <worlds> <raw> <results.jsonl> <小,中,大模型> [題號,…] [new|old|a|b] [次數]
node tools/comprehension-p4-4/regrade.mjs <worlds> <raw> <results.jsonl> tools/comprehension-p4-4/results.jsonl
```

## 怎麼弄壞一格

`UPDATE <表> SET <欄> = '{'`，再把這一列原本的 `vv` 寫回去，就像寫到一半中斷。

| 題         | 弄壞的欄位                                               |
| ---------- | -------------------------------------------------------- |
| s1、s2、s8 | `sessions.verification_json`                             |
| s3、s5、s9 | `sessions.work_summary_json`（s5 在第一次送出之後才弄壞） |
| s4         | `knowledge_pages.sections_json`（歷史版本沒有動）        |
| s6         | `report_synthesis_requests.source_session_ids_json`      |

s10 另建一個 git worktree 並把專案設成跟著 worktree；s11、s12 沒有弄壞任何資料。
s7（`history_unreadable`）做不出來：只有網頁能撤銷判斷，MCP 沒有這個操作，Agent 不會收到這段文字。
