# 舊版資料升級後的寫入

用來回答：1.7.36 以前的資料庫升級到這個版本後，每一種會碰到舊列的寫入是否正確（#659 Phase 1 最終驗收）。資料全是合成的，暫存資料庫放在系統暫存區，結束時刪除。腳本讀建置後的 `dist`，不改產品檔案；最新的 schema 編號在執行時讀出，不寫死。

## 先看這個：一條取代鏈可能留下兩筆有效的 Knowledge

`run-transfer.mjs` 有一項是紅的，記在 `baseline.json`。最小反例：

1. 在 1.7.36 記下 Knowledge A，再記 B 取代 A，再記 C 取代 B。A、B 封存，C 有效。
2. 在 1.7.36 送 `PATCH /api/knowledge/A`，內容 `{ "status": "active" }`。1.7.36 只看 A 的直接後繼 B，B 已封存，所以放行。A 與 C 都有效。
3. 用這個版本開啟同一個檔案。A 與 C 仍然都有效。

同一份資料改用匯出再匯入，A 會自動封存。所以「就地升級」與「匯出再匯入」對同一筆舊資料給出不同結果，也不符合 `docs/user-guide.md`「一條取代鏈上只會有一筆有效的 Knowledge」與 `CHANGELOG.md` "One chain of superseded Knowledge has at most one active item"。

原因：規則只在寫入（還原 Knowledge）與匯入時執行，沒有任何 migration 對既有的列執行一次。這裡只回報，沒有改設計。已決定由主線的 migration 對既有的列執行一次匯入用的同一條規則（`supersededKnowledge`）。在那之前這一項保持紅；之後它會轉綠，`--baseline` 會說 `no longer red`，那時用 `--record` 重寫基準。

更新：b3 的 migration 已對既有的列執行這條規則，這一項轉綠，已從 `baseline.json` 拿掉。同一支另有兩項紅（空資料庫匯入 1.7.36 檔案時 `knowledge_pages.covered_through_completed_at`、`outstanding_items.position` 各差一筆），在 b3 之前的基準上同樣出現，沒有記進基準。

這兩項紅的原因（2026-12-24 在 `30d3c955d59b61ec116296dbfa428c51a5af3133` 實跑，13 綠 2 紅；逐提交比對前後兩版）：兩項都是「空資料庫匯入 1.7.36 檔案後，列和檔案不同」。

- `knowledge_pages.covered_through_completed_at`：`0f56cd81` 起頁面的查看位置另外儲存，匯入時會補上，檔案裡沒有。
- `outstanding_items.position`：`c6ecf0da` 起不在清單裡的列移到清單之後，位置不重複，所以和檔案裡的位置不同。

兩者都是刻意的改動，`transfer.mjs` 的比對還沒把它們算作例外，所以保持紅。

`run-chains.mjs` 是那個 migration 的驗收案例，現在就是綠的，之後也必須是綠的：

- **分岔**：B1、B2 各自取代 A，兩筆都仍有效。A 也有效時，規則可以封存 A，不能動 B1、B2。
- **環**：A、B、C 互相取代，或一筆取代自己，一筆都不封存。
- **跨專案**：一筆取代另一個專案的一筆，兩筆都不封存。

環的案例只有環本身。環外有一筆有效的項目取代環裡的一筆時，`supersededKnowledge` 會封存整個環；這是現有規則的行為，不在這些案例裡。

## 執行

需要 Node 24.24.0。先建置這個版本，再建置 1.7.36：

```
pnpm install --frozen-lockfile && pnpm build
git worktree add <資料夾> v1.7.36
cd <資料夾> && pnpm install --frozen-lockfile && pnpm build
```

每支都在 60 秒內結束（四核心實測）。`--samples` 可以是一個版本或一段範圍；所有樣本要分兩半依序執行。

| 指令（都在 `docs/experiments/exit-upgrade-writes/`）                       | 證明什麼                                                                                                                        | 耗時     |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `node run-invariants.mjs --samples 31-38`、`--samples 39-46`               | 每份樣本升級後，每個操作經真正的 MCP 與 REST 行程，都只做它那一類可以做的事；任何一列失敗都不留下東西；失敗後重試與沒失敗過相同 | 各 29 秒 |
| `node run-mutants.mjs`                                                     | 錯版各自讓它破壞的不變式變紅，沒改過的對照組維持綠                                                                              | 16 秒    |
| `node run-compare.mjs --old <1.7.36>`                                      | 同一份 schema 46 檔案、同一串請求，兩版的每個差異都由 `differences.json` 的一列解釋，而且每一列都有用到                         | 4 秒     |
| `node run-roundtrip.mjs`                                                   | 每份樣本升級、寫入、匯出，匯入空資料庫後每一列都回來；再匯入一次不改任何紀錄                                                    | 28 秒    |
| `node run-transfer.mjs --old <1.7.36>`                                     | 1.7.36 的匯出檔與升級後的匯出檔，經三個入口（REST 內文、REST 上傳檔、CLI 串流）與兩種策略：筆數、取代鏈、預覽等於實際           | 26 秒    |
| `node run-interrupt.mjs --old <1.7.36> --samples 31-38`、`--samples 39-46` | 升級途中以 SIGKILL 結束，檔案不變，重新開啟的結果與沒中斷相同；升級前的備份能由 1.7.36 開啟並回答                               | 各 24 秒 |

結束碼：0 全綠，1 有紅，2 腳本自己失敗或超過 58 秒（會印出卡在哪一步）。加 `--baseline` 時，紅的項目與 `baseline.json` 完全相同才是 0；最終驗收用這個。`--record` 重寫基準。

## 驗收補充要求的對照

| 要求                                                        | 由哪支腳本證明                                                                                       |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 停在 schema 70 的檔升到 71，再走真入口                      | `run-prints.mjs`（全部操作、兩個入口、逐列失敗與重試）                                               |
| 舊的已完成 Session（指紋 NULL）：原樣重送、同 key 不同內容  | `run-prints.mjs`、`run-invariants.mjs`                                                               |
| 舊的開工記錄首次完成、完成後原樣重送、同 key 不同內容再提交 | `run-prints.mjs`、`run-invariants.mjs`                                                               |
| 重播與衝突零寫入：整庫比對加 `data_revision`                | `run-prints.mjs` 逐行印出；`run-invariants.mjs` 對每份樣本再加 `PRAGMA data_version`（沒有任何提交） |
| 寫入進行中，另一條連線看不到半筆                            | `run-readers.mjs`（最舊、最新的樣本與 schema 70）                                                    |
| 舊的 Git 證據與匯入資料不變成已確認的事實                   | `run-origins.mjs`（全部樣本、schema 70、三個匯入入口）                                               |

schema 70 的檔是把 schema 46 樣本升到 70 就停下來做的，不是由 schema 70 的開發版寫出來的，所以沒有「開發版自己觀察到 `checkout`，但沒有指紋」的列（未查）。「已觀察」在資料庫裡是 `sessions.checkout` 有值，或 `work_events.origin` 為 `server`；舊列分別維持 NULL 與 `unverified`。

NULL 指紋的判定規則本身已有單元測試，這裡不重寫，只補「實際升級＋真入口」。`tests/storage/finalize-replay.test.ts`：

- `is compared by its summary when the completed record was written before prints`
- `rewrites a start record written before prints once, and replays from then on`
- `answers a completion sent again to a record set back to in progress, and leaves it there`

## 其他檔案

- `truth.mjs`：不變式，全是純判定式。
- `operations.mjs`：每個入口的寫入清單與每一步的類別。finalize 的類別由 `verdictOf` 算出，不手寫。
- `world.mjs`：樣本、補種的舊列、行程、快照、逐列失敗的 trigger。
- `judge.mjs`、`compare.mjs`、`transfer.mjs`、`report.mjs`：判定、比對、匯出匯入、輸出與逾時。
- `watch.mjs`：寫入途中的讀者。觸發器在每一列之後呼叫它，寫入會等它讀完，所以沒有計時，也沒有漏掉的時刻。
- `mutate.mjs`：錯版。載入時在記憶體裡換掉一段文字，那段文字必須剛好出現一次，否則停止。
- `differences.json`：與 1.7.36 的差異表（入口、舊結果、新結果、分類、依據）。

樣本本身沒有開工記錄、更新紀錄與匯入過的 handoff，所以 `world.mjs` 補種。`run-compare.mjs` 有一項證明補種的列與 1.7.36 自己寫出來的相同。

## 用到的公式

- **finalize 的判定**：指紋相等 → 重播；進行中 → 改寫；其他 → 不同（沒有指紋證明不了重播，`4e908562`）。
- **每一類的界限**，Δ 是整個檔案前後的差：拒絕與重播 Δ = ∅，而且其他連線的 `PRAGMA data_version` 不動；原值重送 Δ ⊆ {`updated_at`、計數器}；寫入 Δ ≠ ∅。
- **全有或全無**：寫入 n 列的操作，對每個 k = 1…n 讓第 k 列失敗，Δ 都是 ∅；k = n + 1 時成功，而且 Δ 等於從沒失敗過的對照組。
- **差異的分類**：兩版逐步的答案與 Δ 相減，每一處恰好由一列解釋，沒有多餘的列。
- **讀者**：對寫入的每一列 k，另一條連線的雜湊 h(k) = h(寫入前)；回答之後 h = h(寫入後)。
- **來源**：舊 Session 的 `checkout` 只有在開工記錄這次由 finalize 改寫或完成、而且 commit 等於這次讀到的 HEAD 時，才可以有值；舊事件的 `origin` 永遠不是 `server`。
- **預覽**：preview 的計數 = 匯入回報的計數 = 檔案實際增加的列數。

成本：每個操作是 O(n) 次執行，n 是它寫的列數；快照是 O(資料列數)。

## 錯版

| 錯版                                                         | 變紅的不變式                                   |
| ------------------------------------------------------------ | ---------------------------------------------- |
| `finished-without-print-replays`：沒有指紋的完成紀錄當重播 | 操作只做它那一類可以做的事（該拒絕的重送被收下） |
| `empty-print-replays`：沒有指紋一律當重播                    | 同上 |
| `upgrade-fills-print`：升級順手填入指紋                      | 升級不填指紋；同內容重送被拒絕                 |
| `failure-is-committed`：失敗時不退回                         | 任何一列失敗都不留下東西；重試                 |
| `nested-failure-is-kept`：只有巢狀寫入不退回                 | 同上（只有 handoff 匯入會碰到）                |
| `failure-is-remembered`：失敗過的內容被記在行程裡            | 失敗後重試與沒失敗過相同                       |
| `migrations-commit-alone`：每個 migration 各自提交           | 中斷的升級不改檔案（在 `run-interrupt.mjs`）   |
| `write-in-two-parts`：寫入途中先提交一次                     | 另一條連線看不到半筆（在 `run-readers.mjs`）   |
| `upgrade-trusts-old-events`：升級把舊事件當成伺服器寫的      | 舊證據維持未確認（在 `run-origins.mjs`）       |
| `upgrade-confirms-old-commits`：升級把舊 commit 當成觀察到的 | 同上                                           |
| `same-commit-confirms`：重送相同 commit 就當成觀察到的       | 同上                                           |
| `chain-keeps-one-branch`：分岔只留一筆                       | 分岔的案例（在 `run-chains.mjs`）              |
| `chain-ignores-cycles`：有有效的後繼就封存                   | 環的案例                                       |
| `chain-ignores-projects`：不看專案                           | 跨專案的案例                                   |

## 與 1.7.36 的差異

47 列：40 列預期、7 列未記載、0 列錯誤（2026-12-24，`30d3c955d59b61ec116296dbfa428c51a5af3133`）。預期列的 `basis.commit` 是造成差異的提交：同一支 `run-compare.mjs` 在該提交與它的父提交各跑一次，多出來的位置就是它的。未記載的是：

- `start-record-without-print`：舊的開工記錄原樣重送會改寫一次。已接受，但 `docs/mcp-tools.md` 說重送得到 `duplicate: true`，沒有寫這個例外。
- `update-log-holds-no-text`：更新紀錄不再保留改寫前後的文字。`docs/mcp-tools.md` 仍寫「舊版文字仍在更新紀錄中」與「超過 7 天會清空」，兩句都不再成立。
- `restore-moves-receipt`、`import-write-revision`、`title-note`、`rest-masked-request`、`old-key-wording`：欄位或文字的增加，結果相同。

## 沒有涵蓋

- 斷電造成的檔案損壞。中斷用的是 SIGKILL，作業系統的快取還在。
- schema 31–45 只驗證不變式，沒有和當時的發佈版比對。
- 中斷點：最舊與最新的樣本停在每一個 migration，其他樣本停在中間與最後一個。

## 前例

- **Django 的資料 migration 測試**（`MigrationExecutor`、django-test-migrations）：借用「在舊狀態植入列、升級、再從新狀態檢查」。沒有借用的是它停在升級後的列；這裡還要再寫一次，並與舊版比對。
- **Home Assistant recorder 的 `test_migration_from_schema_32.py`**：借用「以舊 schema 建庫、植入舊列、換成現在的程式重啟、檢查結果」與未完成的升級再啟動。沒有借用以旗標假裝未完成；這裡真的結束行程。
- **SQLite 的 anomaly testing**：借用「失敗點逐次加一，直到整個操作成功」與事後的 `integrity_check`，以及崩潰後「完全成功或完全退回」。沒有借用在 VFS 注入 I/O 錯誤；這裡在每張表的 trigger 失敗，因為要驗證的是產品的交易邊界，不是 SQLite。
