# 背景喚醒與崩潰恢復的可重播驗證素材（#659）

一組情境，用真實的 SQLite 雙連線與真實子行程中斷，檢查背景投影在任何喚醒順序與任何具名中斷點之後，
`P_incremental(F) = P_rebuild(F)`，而且檢查點不越過未完成的群組。情境只透過 `contract.mjs` 的 driver 介面操作；
`reference-driver.mjs` 是證明「情境會過、也會紅」的最小模型，不是框架。

## 執行

```
node docs/experiments/p20-wake-crash/verify.mjs            # 全部情境；--only=wake 或 --only=crash 只跑一半
node docs/experiments/p20-wake-crash/mutants.mjs           # 每個錯版必須因為它破壞的那條性質而變紅
node docs/experiments/p20-wake-crash/mixed-versions.mjs    # 設計觀察，見下
```

`verify.mjs` 的結束碼：0 全過、1 有失敗、2 沒有失敗但有情境未涵蓋。`--without=slice:row` 可以看到未涵蓋的樣子。

## 設計觀察：兩個不同程式版本同時活著時不會停

重建的觸發條件是 `stored_version ≠ code_version`。版本 1 與版本 2 的行程同時活著時，這個條件對其中一方永遠成立：
每一方都把 `stored_version` 改成自己的、把 `build_cursor` 設回 NULL，而它的提交又改變對方的 `data_version`。

- `U = |owners(F) ∪ owners(P)| ≤ B`：每片都蓋掉對方的結果，沒有任何事實寫入也一直提交。
- `U > B`：兩邊輪流時，雙方都到不了 `ready`。最小反例是 `U = B + 1`。

`mixed-versions.mjs` 重現這兩種情形。這裡只記錄，沒有改設計。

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
- 只在 Linux 實跑過。macOS 與 Windows 未驗證；`kill("SIGKILL")` 在 Windows 由 Node 轉成 TerminateProcess。
