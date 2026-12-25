# 雲端驗收（b6-2）：用同一支腳本逐一驗收提交

輪次：雲端驗收與複跑 第 1 輪｜產品改動：無

目的：主會話的機器只有 4 核，把逐提交驗收移到這裡。步驟、判準與本機完全相同，不放寬。

## 原則與證據
- 依據 S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是：從根因出發、不疊床架屋、不為過關而動測試、結果如實）。
- 不做前例研究：只跑既有腳本，沒有設計決定。

## 起點
- 儲存庫 Ponpon55837/WorkLog.Ai。`git fetch origin claude/exit-gate-scripts claude/backend-redesign-1.8-a claude/batch6`，並確認有完整歷史（淺層複製就 `git fetch --unshallow`）。
- 把 f997cd81c0ca6988dc455e6939656664e43530f2 的 `tools/gate-cloud/*.sh` 用 `git show` 取到儲存庫外的資料夾 `$HOME/gates/`。SHA-256 必須是：
```
39624110545159e5f5fba2c25375cb03a77a1cb2e49e9966d30dfbf2787f61a4  tools/gate-cloud/lib.sh
b24705d7ef1701e39ececd4d09a9f6fbc3e0a42a25291f5f2b93b065338bfc38  tools/gate-cloud/plan.sh
efd3c34fe1c4c689b7ce1fdedd0398bf661aa02e8e25753e346147ec73868f6b  tools/gate-cloud/run.sh
```
- 從 nodejs.org 下載 Node 26.15.1 linux-x64，用官方 SHASUMS256.txt 核對，解到 `$HOME/node-v26.15.1-linux-x64`。
- 同樣下載並核對 Node 24.24.0 linux-x64，解到 `$HOME/node-v24.24.0-linux-x64`。確認 Electron 執行檔已由 `pnpm install` 下載（缺了就跑 electron 自己的安裝腳本）。
- 用新的 worktree `$HOME/w-gate`（detached）做驗收。每個提交先 checkout 並用這個 Node `pnpm install --frozen-lockfile`（lockfile 沒變就很快），worktree 必須乾淨。

## 要驗收的提交（照順序）
- `9f5830df325cd208985a409657f96e66e8b4dfe4`
- `49b49e33abd81ac44c0b57cfe22021c5a1ced0e1`
- `e77c2bcc2bc861839b4df338da46e242b9c60053`
- `dfc2c079f75f907da7eb8df1ca7438621b02d257`
- `82a14860f5ee662b17111867a1468e58e25003d6`
- `5ce6342c3b4719dcc44eff61cc7dad42840c8390`
- `8810c1cfd0f6af363fa2311647bcf04f0c9649fa`
- `3a98d7f88d27d25db6bf8d39fab41eb1a01a2d07`

**先跑開跑前檢查**（約 8 分鐘）：`cd $HOME/w-gate && REPO=$PWD BR=3a98d7f88d27d25db6bf8d39fab41eb1a01a2d07 NODE_DIR=$HOME/node-v26.15.1-linux-x64 N24=$HOME/node-v24.24.0-linux-x64 bash $HOME/gates/run.sh 3a98d7f88d27d25db6bf8d39fab41eb1a01a2d07 --preflight`。紅了就停，不跑下面的驗收，直接回報；沒有通過紀錄，腳本也會拒絕開始。

每個提交：同一行指令，把最後的 `3a98d7f88d27d25db6bf8d39fab41eb1a01a2d07 --preflight` 換成 `<完整 SHA>`，一次一個，在背景跑並等它結束。一個紅了也繼續下一個。

## 固定規則
- 你在獨立的雲端機器，讀不到主會話的本機檔案；需要的都在本檔。
- 不改任何程式、測試、基準、帳本、lockfile 或腳本；不推送、不開 PR、不留言、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。
- 紅了就如實回報，不修、不重跑到綠。只有明顯是環境問題（磁碟、下載失敗）才修環境，並寫明。單次等待用背景加通知，不用長 sleep。只結束自己啟動的行程。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。用繁體中文回報，做完就結束。

## 完成條件
標題「# 雲端驗收結果 b6-2」，內含：
1. `node --version`、`nproc`、`cd $HOME/gates && sha256sum lib.sh plan.sh run.sh` 的原始輸出（放程式碼區塊，不改寫）。
2. `$HOME/gates/ledger.jsonl` 的全部內容，原樣放進一個程式碼區塊。
3. 每個提交的 `work`、`cold` 記錄的最後一行；各測試步驟的 Test Files／Tests 兩行。
4. 任何非 0 的步驟：記錄最後 40 行與失敗的測試名稱。
