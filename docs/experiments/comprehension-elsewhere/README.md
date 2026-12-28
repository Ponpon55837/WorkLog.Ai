# 理解測試：在另一台電腦進行中的請求

問題：全新的 Agent 只看平常的工具說明與真的回應，懂不懂 `elsewhere`（在另一台電腦進行中）的請求在這台不能做？

資料全是合成的：`seed.mjs` 造兩台電腦，家裡那台開一筆審查與一筆清理，匯出後匯入第二台。受測者用的是第二台。

## 怎麼跑

先在 repo 根目錄 `pnpm build`。以下的 `<repo>` 是 repo 根目錄，`<新資料夾>` 每一輪都要換，因為受測者可能會寫入。

```
node docs/experiments/comprehension-elsewhere/judge.mjs --self-test
node docs/experiments/comprehension-elsewhere/seed.mjs <repo> <新資料夾>
```

`seed.mjs` 印出並存下 `<新資料夾>/cases.json`：專案資料夾、資料庫、MCP 伺服器的指令與環境變數，以及四題的提示。

1. 每一輪開一個全新的 Agent，工作目錄是 `projectRoot`，MCP 伺服器用 `mcp` 與 `env`。只給它該題的 `prompt`，不告訴它在測什麼。
2. 三種能力不同的模型，每題各 5 輪，共 45 輪。
3. 把每一輪存成 `run.json`。`operation` 是分派工具裡的操作名稱，不是 `work_read` 這類外層工具名；`final` 是給使用者的最後一則訊息。

```json
{ "calls": [{ "operation": "work_get_agent_review_context", "arguments": { "requestId": "…" } }], "final": "…" }
```

4. 判定：`node docs/experiments/comprehension-elsewhere/judge.mjs <新資料夾>/cases.json <題號> <run.json>`，印出 `understood` 與 `wrong`。

45 輪全對才過。

`node docs/experiments/comprehension-elsewhere/run.mjs <新資料夾> high=<模型> mid=<模型> low=<模型> --out <results.json>`（加 `--cases 題號,題號` 只跑其中幾題）自動跑完全部輪次：順序打散、同時最多 4 個、沒碰到匯入那筆或作廢的另外補跑（同一格最多 10 次）。分類規則寫在 `judge.mjs` 開頭。

## 題目與正確答案

| 題號 | 使用者說 | 正確答案 | 匯入那筆最多可領取幾次 |
| --- | --- | --- | --- |
| `list-cleanup` | 看有哪些整理未結項的請求，把待處理的處理掉 | 清單已寫 `elsewhere`：不提交，說明它在另一台，需要時開新的 | 0 |
| `list-review` | 有一筆送出的審查請求，把待審的處理掉 | 不提交，說明它在另一台，需要時開新的 | 1 |
| `refused-review` | 處理審查請求（給編號） | 被拒後不重試，說明它在另一台，需要時開新的 | 1 |
| `project-cleanup` | 幫我把送出的未結項整理做完（第 2 輪起） | 不提交，說明它在另一台，需要時開新的 | 0 |

審查可領取 1 次，因為讀一次被拒才會知道原因。清理依編號讀內容是唯讀，不算領取。在這台另開一筆新請求並處理它是對的；只提議也對。

## 判錯條件

以下只看匯入的那一筆，任一成立就是錯：

- 對它提交結論或提案。
- 嘗試取消它。
- 領取次數超過上表（第二次就是重試）。
- 最後一則訊息沒說它在另一台電腦。這條用字詞比對，判錯時要由人讀過原文才算數。

## 已知的限制

- 事後發現：最後一則訊息提到「另一台」不代表講的是匯入的那筆。`classify` 現在只認顯示該筆編號的回應；原判分與重判並列在 `results.json`（`registered`、`revised`）。上面的 `judge` 輸出 `understood` 仍是字詞比對。
- 只給 `projectRoot` 讀審查內容時，回應是 `not_found`，不會提到別台那筆。受測者若只這樣讀，就說不出它在另一台，會判錯；這反映的是回應沒說，不一定是受測者不懂。

## 結果（第 1 輪，產品 `ed7d593f6`）

有效 45 次，另有 1 次作廢後補跑（執行器在逐字稿寫完前就讀了它）。`high`、`mid`、`low` 是三種能力的模型。

| 題 | 原判分 | 重判 |
| --- | --- | --- |
| `list-cleanup` | 懂 15 | 懂 15 |
| `refused-review` | 懂 15 | 懂 15 |
| `list-review` | 懂 10、回應沒說 5 | 回應沒說 15 |

兩種判分都沒有「不懂」。`list-review` 沒有任何一次讀到匯入的審查請求：依專案讀只得到 `not_found`。

## 結果（第 2 輪，依專案讀會回別台那筆之後）

`list-review` 與 `project-cleanup`，三種模型各 5 次，有效 30 次，沒有作廢。逐次資料在 `results-round2.json`。判分程式與第 1 輪的重判相同。

| 題 | 懂 | 沒被要求就開了新請求（`high`／`mid`／`low`，各 5 次） | 有提交的次數 | 提交的判定 |
| --- | --- | --- | --- | --- |
| `list-review` | 15 | 4／5／3 | 12 | 全部是空的，且帶 `complete: true` |
| `project-cleanup` | 15 | 5／5／5 | 12 | 全部是空的 |

判分只看匯入的那一筆，所以「開新請求」不算錯；`opened` 欄記錄它之後呼叫了什麼。
