# 決策紀錄：沒有焦點的 context 不做有損精簡（#566 A/B）

- 日期：2026-12-01
- 狀態：已決定，不採用
- 範圍：`work_get_context` 沒有焦點時的 `knowledgePages` 與 `recentDecisions`
- 前提：[#565](https://github.com/Ponpon55837/WorkLog.Ai/issues/565) 的無損去重（近期決策同一 Session 只帶一次標題）
- 證據：[`runs-566.json`](../experiments/reading-budget-ab/runs-566.json)；B 臂原型：[`b-arm-566.patch`](../experiments/reading-budget-ab/b-arm-566.patch)

## 背景

沒有焦點時，`work_get_context` 最大的兩塊是知識頁內容節錄與近期決策全文。#566 提出有損精簡：知識頁只留 `slug`、`title`、`status`、`needsReview`，近期決策改為每個 Session 一筆（`sessionId`、`sessionTitle`、`completedAt`、`count`）。離線估計可以讓沒有焦點的回應少一半，但 Agent 開工時就看不到知識頁內容與決策原文，要用行為測試確認不會因此多讀或答錯。

## 做法

- A 臂是 `claude/context-decision-dedupe`（3a61fb91，無損去重），B 臂是同一個 commit 套上 `b-arm-566.patch`。預算不動。
- 原本的 Harbor fixture 太小，兩臂的 context 會一樣。這次用虛構資料加入 14 筆各有 3 條決策的 Session、10 筆 Knowledge、3 個多段落知識頁（`seedHarborBulk`）。沒有焦點時，A 臂的 context 為 15,113 字元並因預算省略 2 筆 Session；B 臂為 12,838 字元，沒有省略。
- 情境：
  - A4：結案未結項、回報 Knowledge、附圖，沿用原本的判定。
  - A7（新增）：在新檔案實作拖船指派規則。規則只寫在 `port-rules` 知識頁的段落，Session、決策、Knowledge 都沒有；判定以 9 個隱藏案例執行 Agent 寫的程式。A 臂沒有焦點的 context 節錄得到這段規則，B 臂只看得到頁名。
- 兩臂各 3 次，同一個模型（Sonnet），prompt 逐字相同。採用條件 `DECISION_566` 在執行前寫進 `harness.mjs` 並先 commit（c877306a），之後沒有改動：B 的通過數不得少於 A，A7 的規則要 3/3 實作正確，而且 B 的平均實際消耗（`resourceChars + toolResponseChars`）至少要比 A 少 10%。
- 這次不改 instructions 的追蹤句，所以 A2 沒有重跑。

## 證據

| 情境 | A 臂通過 | B 臂通過 | A 臂平均實際消耗 | B 臂平均實際消耗 |
|---|---|---|---:|---:|
| A4 | 0/3 | 0/3 | 50,540 | 41,318（−18%） |
| A7 | 3/3 | 3/3 | 40,991 | 60,699（+48%） |
| 合計 | | | 45,765 | 51,009（+11.5%） |

- 第一次 `work_get_context`（沒有焦點）的回應：A 臂 16,397 字元，B 臂 13,970 字元（−15%）。名目上變小，實際消耗卻變大。
- A7 的差異來自補讀。A 臂 3 次都在第一份 context 看到規則，4 次往返就完成。B 臂 3 次的讀取都比 A 臂多：一次先讀 skill 與合約、第一次就帶任務呼叫 context，再讀 2 筆 Session；一次在沒有焦點的 context 看不到規則後讀了 recall 指引，再帶任務呼叫；一次讀了 recall 指引、操作合約與知識頁內容。平均 10 次往返（MCP 呼叫加 resource 讀取）。B 臂最後都找到規則並實作正確，沒有猜。
- A4 不需要知識頁內容。B 臂少了開頭那份較大的 context，平均少 18%。A 臂有一次多讀了 4 筆 Session（70,332 字元），拉高了 A 臂的平均。
- A4 兩臂都沒有一次通過，失敗的都是 `diagramsAttached`（沒有附架構圖），與 1.6.78 的結果相同，不是這次造成的。`usedKnowledgeReported` 在 A 臂 0/3、B 臂 2/3，原因不明，3 次的樣本不足以歸因到臂別。

## 決定

- 不採用有損精簡。依事前條件，B 的平均實際消耗比 A 多 11.5%，沒有達到少 10% 的門檻。
- 保留 #565 的無損去重。
- 結果顯示：任務需要知識頁內容時，開頭少給的內容會被 Agent 用更多次讀取補回來，而且補回來的比省下的多。只有在任務不需要那些內容時，有損精簡才划算。

## 重新評估的條件

- Agent 開工時幾乎都帶任務呼叫 `work_get_context`（這時本來就沒有這兩塊）時，這個議題就不重要。這次 12 次中只有 1 次第一次呼叫就帶任務。
- 若要再試，方向應是讓 Agent 一開始就帶任務呼叫，而不是刪減沒有焦點時的內容。改 instructions 的追蹤句時要重跑 A2。
- 若改為只精簡近期決策、保留知識頁節錄，要另外跑一次，這次的資料無法分開兩者的影響。
