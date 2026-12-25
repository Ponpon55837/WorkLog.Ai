# p3-reminder-upgrade：提醒改用「相關紀錄的集合」辨識

基準 `6132d54dc06164c3b3de9e9937503ad32c00eedb`。沒有改任何產品檔；產品改動只在 `prototype.patch`。

    隱藏中 ⟺ 選擇仍有效（延後未到期）∧ 自己的內容沒變 ∧ 現在的相關紀錄 ⊆ 當時看過的相關紀錄

雜湊只能比「相等」，比不出「包含」，所以存的是集合本身：`2:<自己內容的 sha256>:<每筆紀錄 16 個十六進位字，排序後相接>`。
存的是摘要、不是 ID，永久刪除後不會留下被刪紀錄的 ID。欄位不變，仍是 `attention_preferences.source_revision`。
對外的 `sourceRevision` 仍是 64 個十六進位字，只用來確認「按下去時畫面沒有過期」。

| 檔案                                  | 內容                                                                         |
| ------------------------------------- | ---------------------------------------------------------------------------- |
| `prototype.patch`                     | 產品原型：新辨識值、凍結的舊算法、migration 78（編號暫定）、匯入時一對一起留 |
| `tests-harness.patch`                 | 測試掛鉤的提案，**未裁定**：退版工具寫回舊值、改掛鉤位置；不改任何期望值     |
| `truth.mjs`                           | 手寫真值，只聽事件，不讀資料庫也不引用產品                                   |
| `kinds.mjs`、`run-model.mjs`          | 六種提醒的窮舉，用真的新舊兩版產品                                           |
| `mutants.mjs`、`run-mutants.mjs`      | 錯版，載入時改寫新版的編譯檔                                                 |
| `run-machines.mjs`                    | 兩台機器互相匯入                                                             |
| `run-released.mjs` | 1.7.36 寫的真檔：凍結公式逐位元一致，升級後仍隱藏 |
| `sizes.mjs`                           | 升級與讀取清單的成本                                                         |
| `model.out`、`sizes.out`、`tests.out` | 上面各項的實際輸出                                                           |

## 重跑

需要 Node 26.15.1 與兩份編好的產品：基準一份、套上 `prototype.patch` 的一份。

    export WI_BASE_ROOT=<基準> WI_PATCHED_ROOT=<套補丁的>
    sh run-all.sh 3 > model.out
    node sizes.mjs 1000; node sizes.mjs 20000
