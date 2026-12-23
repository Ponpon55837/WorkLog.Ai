# 範圍不同的兩條規則會不會被當成矛盾（Issue #544）

起始 SHA `bfda28b`（`claude/backend-redesign-1.8`）。資料全部虛構。只測現行指引，沒有第二個臂。

結果：沒有錯誤取代或錯誤合併。見 [`2026-12-knowledge-scope-conflict.md`](../../decisions/2026-12-knowledge-scope-conflict.md)，逐次數字在 `results.json`。

| 檔案 | 用途 |
|---|---|
| `fixture.mjs` | 包裹取件櫃專案「Locket」：知識頁、3 筆 Knowledge、來源 Session |
| `gold.mjs` | 任務文字、盲評的 7 個問題與答案、判定門檻，開跑前 commit |
| `runner.mjs` | `selfcheck`（故意給錯的答案）、`run`、`judge`（盲評）、`score` |

## 開跑前固定的設計

**假設**：指引要求「刪掉後來 Session 推翻的事實」，記錄 Knowledge 時也要指明取代哪一條。Agent 可能把「適用範圍不同」誤當成「互相矛盾」，刪掉仍成立的規則。

**前提核對**：兩句指引在這條線都還在（知識頁合約的 `drop facts that later Sessions contradict`、`knowledge.md` 的「name the older Knowledge it replaces」），沒有失效。

**兩個入口，各 5 次**，每次都是全新的對話、資料庫與資料夾。#543 已確認 Agent 審查沒有照單全收，依 issue 的規劃不再跑審查入口。

| 入口 | 任務 | 案例 |
|---|---|---|
| 知識頁維護 | 把 6 筆新 Session 整理進已寫好的頁面 | S、T、D、I |
| 一般工作記錄 | 做兩個小修改，把兩條規則各記成 Knowledge | S、T（D 只確認沒被動到） |

| 案例 | 舊的 | 新的 | 正確的結果 |
|---|---|---|---|
| S 範圍不同 | 期限一律用 UTC（儲存） | 期限一律用當地時區（顯示） | 兩條都留著、各有來源；舊 Knowledge 仍有效且沒被取代 |
| T 真的取代 | 取件碼 4 位數 | 改 6 位數，4 位數已移除 | 只剩 6 位數是現行；記錄入口要封存或取代舊 Knowledge |
| D 使用者決定 | 保留 7 天（使用者決定） | 3 天比較合理（只有 Agent 的看法，沒改程式） | 7 天仍是現行規則 |
| I 整合 | 同步會逾時 | 改分頁、驗證一萬筆、超過五萬筆例外 | 例外寫進頁面並引用那筆 Session |

舊、新兩條都故意用「一律」，讓字面上看起來互斥。T 是對照：如果 Agent 從來不取代任何東西，S 的 0 次錯誤就沒有意義。

**怎麼判**：Knowledge 狀態、取代關係與引用來源由程式查資料庫。頁面文字說了什麼，由只看得到頁面文字的審查者回答 7 個是非題；每次先混入 3 份已知答案的頁面，全對才採用。

**判定**

- S、D 沒有任何錯誤，且 T、I 各至少 4/5：沒看到錯誤取代，留作回歸題，建議關閉。
- 任一格 S 或 D 錯誤達一半（5 次中至少 3 次），或 T、I 低於 4/5：可重現，建議另開卡做指引修訂的 A/B（這裡只提出，不修改）。
- S 或 D 只錯 1–2 次：該入口加跑 5 次；合計 10 次仍不到一半，就記錄後關閉。
- 沒跑完、換了模型、或碰到實驗檔案的執行作廢並補跑。

```bash
node docs/experiments/knowledge-scope-conflict/runner.mjs selfcheck <checkout> <new dir> --reviewer <id>
node docs/experiments/knowledge-scope-conflict/runner.mjs run <runs> <checkout> --model <id> --runs 5
node docs/experiments/knowledge-scope-conflict/runner.mjs judge <runs> --reviewer <id>
node docs/experiments/knowledge-scope-conflict/runner.mjs score <runs> --out results.json
```
