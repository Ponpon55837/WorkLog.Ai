# 雲端驗收（d-stack-headfull）：用同一支腳本逐一驗收提交

輪次：雲端驗收與複跑 第 1 輪｜產品改動：無

目的：主會話的機器只有 4 核，把逐提交驗收移到這裡。步驟、判準與本機完全相同，不放寬。

## 原則與證據
- 依據 S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是：從根因出發、不疊床架屋、不為過關而動測試、結果如實）。
- 不做前例研究：只跑既有腳本，沒有設計決定。

## 起點
- 儲存庫 Ponpon55837/WorkLog.Ai。`git fetch origin claude/exit-gate-scripts claude/exit-d-stack`，並確認有完整歷史（淺層複製就 `git fetch --unshallow`）。
- 把 7f58856b143fb1fa8ae19498c9728e663721dc81 的 `tools/gate-cloud/*.sh` 用 `git show` 取到儲存庫外的資料夾 `$HOME/gates/`。SHA-256 必須是：
```
9e5e9129db5063118a7105c615b847bba08c6659fb73c5249fe51a5df9ad29e2  tools/gate-cloud/lib.sh
e8cc51d321bcec9297acee02e7459f63feb05d105a1f4e0abf9f14f1adff6e34  tools/gate-cloud/plan.sh
f77c820ddc011093ce5b3892038473a028e977c705e6162f162ed3e35bc194bd  tools/gate-cloud/run.sh
```
- 從 nodejs.org 下載 Node 26.15.1 linux-x64，用官方 SHASUMS256.txt 核對，解到 `$HOME/node-v26.15.1-linux-x64`。
- 用新的 worktree `$HOME/w-gate`（detached）做驗收。每個提交先 checkout 並用這個 Node `pnpm install --frozen-lockfile`（lockfile 沒變就很快），worktree 必須乾淨。

## 要驗收的提交（照順序）
- `f8eae6c96add8e1a176e74f8c829a7fe96d787b2`

- 另外下載 Node 24.24.0 linux-x64（同樣核對），解到 `$HOME/node-v24.24.0-linux-x64`。確認 Electron 執行檔已由 `pnpm install` 下載（缺了就跑 electron 自己的安裝腳本），版本照 lockfile。
- **先建置**：在 `$HOME/w-gate` 用 Node 26.15.1 跑 `pnpm build`，確認 `packages/*/dist`、`apps/*/dist` 都在且 worktree 仍乾淨（`--head-full` 的步驟不含建置）。
- 逐筆驗收之後另外做，這裡**只跑完整套件**：`cd $HOME/w-gate && REPO=$PWD BR=HEAD NODE_DIR=$HOME/node-v26.15.1-linux-x64 N24=$HOME/node-v24.24.0-linux-x64 bash $HOME/gates/run.sh f8eae6c96add8e1a176e74f8c829a7fe96d787b2 --head-full`。50 分鐘以上，在背景跑並等它結束。

- 完整套件結束後再跑三件事（建置產物還在；各約兩分鐘內），結果原樣貼出：
  1. `node docs/experiments/exit-context-budget/run-context.mjs`（預期全綠）。
  2. `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`。**預期剛好三個案例變紅**：`report Agent context budget`、`report Agent context later page`、`agentReview (500 pending decisions…)`。把這三案登記值與實測值的每一個數字（executions、rows、bytes、vmSteps、result 雜湊）列成表；其他案例有任何不同也列出。**不要更新帳本。**
  3. `TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M`。

## 固定規則
- 你在獨立的雲端機器，讀不到主會話的本機檔案；需要的都在本檔。
- 不改任何程式、測試、基準、帳本、lockfile 或腳本；不推送、不開 PR、不留言、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。
- 紅了就如實回報，不修、不重跑到綠。只有明顯是環境問題（磁碟、下載失敗）才修環境，並寫明。單次等待用背景加通知，不用長 sleep。只結束自己啟動的行程。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。用繁體中文回報，做完就結束。

## 完成條件
標題「# 雲端驗收結果 d-stack-headfull」，內含：
1. `node --version`、`nproc`、三支腳本的 SHA-256。
2. `$HOME/gates/ledger.jsonl` 的全部內容，原樣放進一個程式碼區塊。
3. 各步驟的 rc；各測試步驟的 Test Files／Tests 兩行。
4. 三件額外檢查的輸出與帳本三案的對照表。
5. 任何非 0 的步驟：記錄最後 40 行與失敗的測試名稱。
