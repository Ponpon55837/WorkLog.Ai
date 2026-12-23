# 背景喚醒與崩潰恢復的可重播驗證素材（#659）

一組情境，用真實的 SQLite 雙連線與真實子行程中斷，檢查背景投影在任何喚醒順序與任何具名中斷點之後，
`P_incremental(F) = P_rebuild(F)`，而且檢查點不越過未完成的群組。情境只透過 `contract.mjs` 的 driver 介面操作；
`reference-driver.mjs` 是證明「情境會過、也會紅」的最小模型，不是框架。

## 執行

```
node docs/experiments/p20-wake-crash/verify.mjs            # 全部情境；--only=wake 或 --only=crash 只跑一半
node docs/experiments/p20-wake-crash/mutants.mjs           # 每個錯版必須因為它破壞的那條性質而變紅
pnpm build && node docs/experiments/p20-wake-crash/mixed-versions.mjs   # 新舊版本同時跑，見下
```

`verify.mjs` 的結束碼：0 全過、1 有失敗、2 沒有失敗但有情境未涵蓋。`--without=slice:row` 可以看到未涵蓋的樣子。

## 兩個程式版本同時活著：靠 schema 版本擋下舊版

重建的觸發條件是 `stored_version ≠ code_version`。版本 1 與版本 2 的行程同時活著時，這個條件對其中一方永遠成立。
投影本身不加新規則，條件是：**投影升版一定同時升 schema 版本**。新版開啟時的遷移寫入版本號之後，舊版的每個寫入交易
都被產品的 `SchemaWriteGate.assertCompatible`（`packages/storage/src/schema-write-gate.ts`）擋下。
`mixed-versions.mjs` 直接載入建置出來的這個類別，接法和 `sqlite-transaction.ts` 相同：`BEGIN IMMEDIATE` 之後核對，
不符就 rollback。所以要先 `pnpm build`。

- 不變式：新版的遷移 commit 之後，舊版不再 commit 任何東西；新版在片數上界內閒置，而且 `P = rebuild(F)`。
- 理由：SQLite 把寫入交易排成一個全序；版本 v 的交易只有在自己裡面讀到 `MAX(version) = v` 才 commit，而這個最大值
  只增不減。所以已 commit 的片依序版本不減，k 個版本最多讓重建重來 k − 1 次。
- 涵蓋：`U = B` 與 `U = B + 1`；遷移落在兩個 tick 之間（舊版已做 0、1、2 片），或落在舊版一個 tick 裡的四個點
  （核對前、取鎖前、取鎖後、核對後）。取鎖之後遷移拿到 BUSY，只能排在該片之後。

| `--check=` | 做法 | 結果 |
|---|---|---|
| `inside` | 鎖內核對（產品的順序） | 14 種情況都守住 |
| `outside` | 核對完才取鎖（錯版） | 2 種變紅：遷移落在核對與取鎖之間，舊版漏過 1 片；下一次核對就擋下，新版重做後停下 |
| `none` | 不核對（錯版） | 14 種都變紅：兩邊互搶，200 輪後新版仍在提交 |

不帶參數時三種都跑，`inside` 守住且兩個錯版都紅才回傳 0；帶 `--check=` 時只要有違反就回傳 1。

限制：

- 這個保證完全依賴上面的條件。投影版本升了而 schema 版本沒升，就是 `none` 那一列。目前沒有程式強制這個條件。
- 只擋得住走 `runImmediateTransaction` 的寫入；背景投影的每一片都要走它。
- 被擋下的舊版不會自己閒置：它的排程每次 tick 都取一次寫鎖再被拒（實測 200 次 tick、200 次拒絕）。正式框架要把
  `DatabaseSchemaChangedError` 當成這個行程的終止狀態。

## 判定用的式子

- 片數上界：`S = R · (max(1, ⌈U / B⌉) + h) + Σ_g ⌈W_g / B⌉`。`R` 是要不要重建，`W_g` 是第 g 個 revision 群組的擁有者數，
  `h` 是 driver 申報的額外片數。停止寫入後，最多 `S` 個有提交的片加一次「看了沒有工作」，接著必須閒置。
  中斷前已提交的片也算在內，所以重做已提交的工作會超出上界。
- 檢查點（每個 tick 之後都檢查，不看佇列，只看 F 與 P）：版本相符且 `state = ready` 時，
  `lastRevision(o) ≤ C ⟹ P(o) = rebuild(o)`；`current` 時對所有 o 成立。
- 重建答案由 driver 模組的 `rebuild(facts, version)` 直接從原始事實計算，不得呼叫被測推導。

## 接上正式框架

1. 新增一個 driver 模組，匯出 `createDriver()`，實作 `contract.mjs` 開頭列的方法，然後執行 `verify.mjs --driver=<路徑>`。
2. 框架要在具名步驟同步呼叫 `onStep(name)`。做不到的步驟不要放進 `steps`，對應情境會列為 UNCOVERED。
3. `tick()` 要回報 `idle`、`empty`、`busy`、`failed`、`committed` 其中之一，一次最多提交一片。
4. `writeFacts` 與 `tick` 共用同一條連線；若框架的前景寫入走別條連線，情境 3b 仍要能過。

## 範圍

- 中斷是強制結束行程，不是斷電：作業系統的頁面快取還在，所以沒有驗證 fsync。
- `mixed-versions.mjs` 是同一個行程裡的多條連線，用固定的注入點排出交錯，沒有用子行程。
- 只在 Linux 實跑過。macOS 與 Windows 未驗證；`kill("SIGKILL")` 在 Windows 由 Node 轉成 TerminateProcess。
