## 原則與證據（使用者的原則，主會話精簡；原文在 S/redesign/brief-evidence-rules.v1.md 與使用者訊息）

目標是把根基打對，避免後面花更高成本重修。

- 從第一性原理想：先找根因，不要一個反例一個反例地補，也不要疊床架屋（別的閘門已經在做的事不要再做一次）。
- 規則或界線的優先順序：能用數學式就用數學式（例如回收界線＝各投影存下的進度取最小值，一個查詢算完）；其次用已知演算法（heap、雙指標、keyset 分頁、單調佇列），commit 寫出演算法名稱和成本；最後才寫一般程式碼。
- 交回前自問四件事，報告裡要談到：是不是從根因處理？同類的地方有沒有一起找過（附搜尋指令，並追呼叫者）？能不能改成用資料不變式算出來的公式？有沒有為了過關去動測試？
- 主張要附證據：成本、讀取次數、方向這類說法，附上實際跑的指令和輸出位置。新增的測試或量測，要證明量到的不是空的，而且植入錯版會變紅。
- 同一處連續兩次修不好，就停下來回報「方向可能錯了」，附上考慮過的替代方案。
- 驗收：每個 commit 都要在自己的 SHA 上單獨通過；份數與每份 worker 數用 `bash S/accept-slots.sh` 決定（輸出「n w」，每份 vitest 帶 `--maxWorkers=w`），有其他 agent 同時在跑才加 `nice -n 10`。Node 用 S/nodes 的 24.24.0 與 26.15.1；讀取量基準在升級卡合入前仍用 26.14.0。
- 界線：不碰 S/real；不在主 repo、S/rd 做改狀態的 git 操作，也不新增 worktree；不寫入 /home/user/WorkLog.Ai；不手改帳本；不建立 session、trigger、排程，不 add_repo；被拒的操作不繞過，回報即可。
- 遇到工作環境的問題（檔案不見、權限不足、工具壞掉）就寫進報告，不要自己想辦法繞過。
- 驗 lockfile 或安裝一律用 CI 的 pnpm 11.16.0 加全新 store（本機 pnpm 12 會快取供應鏈驗證，看不出 minimumReleaseAge 擋下）。

- 驗收腳本的並行度由主會話負責，不交給實作者判斷：每個 vitest 步驟執行前都用 `bash S/accept-slots.sh` 依當下負載算出 `--maxWorkers`（例如 `w() { bash S/accept-slots.sh | head -1 | cut -d" " -f2; }`，再寫 `--maxWorkers=$(w)`），不在排程時固定一個 w。主會話在負載下降時，要主動檢查正在跑的驗收並調整。（2026-12-18，U1 r9 在高負載時排程，固定 w=1 一路跑下去）

## 待查證：逐 commit 驗收分層（使用者已同意，查證通過才生效）

- 中間 commit：build、typecheck、lint、test:work 等工作量閘門、vitest --changed 受影響測試。
- head：兩 Node 全套。
- 生效條件：research-percommit.md 結論 + 重放第 6 輪 c2 失敗能被抓到。
- 2026-12-18 查證通過，自 mig67 起生效（research-percommit.md、replay-r6c2/result.md）：
  - 中間 commit：build、typecheck、lint/prettier/sfc/unused、work 閘門（test:work、cold、Scale S/M、read-budgets、check-work-baseline），`vitest run --changed <parent>`（storage 與 mcp，只用 Node 26.15.1），加固定 smoke 組 tests/storage/equivalence-endpoint.test.ts。
  - head commit：照舊全套，兩個 Node。
  - 固定 smoke 組只能加不能減；之後再遇到中間 commit 漏抓，把該斷言補進 smoke 組。
- 2026-12-18 使用者同意「甲」：驗收一次只跑一份、給滿核心。accept-slots.sh 第三版改用即時可執行數（/proc/loadavg R，9 次取樣中位數）取代落後的 1 分鐘平均；輸出固定 n=1。根因：本機 storage 全套 w=1 要 27 分鐘，CI 同一指令 4 核 3 分鐘。機器空下來後實測給滿核心的時間，再決定要不要「乙」（交給 CI）。
- 固定 smoke 組（中間 commit 必跑，只能加不能減）：tests/storage/equivalence-endpoint.test.ts、tests/server/plugin.test.ts、tests/server/plugin-bundle.test.ts（12-19 加：改 skill 不在 import 圖上，`vitest --changed` 選不到）。test:work 用 S/node26-14/node-v26.14.0-linux-x64（帳本基準），不是 S/nodes。
