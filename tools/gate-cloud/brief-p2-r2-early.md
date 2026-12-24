# 雲端驗收（p2-r2-early）：第二階段堆疊的整套測試預跑

輪次：雲端驗收與複跑 第 1 輪｜產品改動：無

目的：這疊提交的效能帳本還在等核准，正式驗收會停在帳本。先把帳本以外的全部測試跑完，提早抓錯。這不是正式驗收，不產生驗收紀錄。

## 原則與證據
- 依據 S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是：從根因出發、不疊床架屋、不為過關而動測試、結果如實）。
- 不做前例研究：只跑既有測試，沒有設計決定。

## 起點
- 儲存庫 Ponpon55837/WorkLog.Ai，提交 7b8e74f3c171245b0a2c2a31462de39332bf6d30（origin/claude/exit-p2-r2），用新的 worktree，乾淨。
- 從 nodejs.org 下載 Node 26.15.1 與 24.24.0（linux-x64，核對 SHASUMS256.txt）。`pnpm install --frozen-lockfile`、`pnpm build`。Electron 執行檔缺了就跑 `node apps/desktop/scripts/ensure-electron.mjs`。

## 要跑的（背景跑並等通知；同時最多兩組，避免互搶造成逾時）
1. Node 26.15.1：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`pnpm exec tsc -p tsconfig.e2e.json`。
2. Node 24.24.0：九個套件各自 `pnpm --filter @work-intelligence/<套件> test:coverage`（一個一個跑，紅了也繼續跑下一個；storage 約 20 分鐘）。
3. Node 26.15.1：apps/server、apps/mcp、packages/storage 的測試各一次；`pnpm run test:scripts`；`WI_SQLITE_STRESS_SECONDS=20 TMPDIR=/tmp pnpm test:sqlite-stress`。
4. Node 26.15.1：`TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M`、`TMPDIR=/tmp node packages/storage/bench/scale.bench.mjs --tier=S,M --check`、`pnpm run test:work`（全名以 package.json 為準）。這三項預期會紅：列出每一筆不符的「案例、欄位、登記值 → 實測值」。
5. `pnpm exec playwright test` 的 chromium 專案一次，加 `--trace off`（指令以 package.json 的 e2e 為準；用機器上已有的 Chromium）。

紅的測試：單獨再跑一次該檔，分辨是每次都紅還是並行負載造成；每次都紅的，在 be7a2eb8fd12c19698ba5883a018634ad297dfb0（起點）跑同一檔，分辨是不是這疊造成；再用 `git log --oneline be7a2eb8..7b8e74f3c171245b0a2c2a31462de39332bf6d30 -- <相關檔>` 或逐提交跑該檔，指出是哪一個提交。

## 固定規則
- 不改任何程式、測試、基準、帳本；不推送、不開 PR、不留言、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。
- 紅了如實回報，不修。只結束自己啟動的行程。只用合成資料；外部請求不含專案名稱或使用者資訊。

## 完成條件
最後一則回覆，繁體中文，標題「# 雲端驗收結果 p2-r2-early」：環境版本；每一項的結束碼與 Test Files／Tests；每個紅的測試（檔、名稱、斷言、單獨跑的結果、起點的結果、哪個提交造成）；第 4 項的差異全表。
