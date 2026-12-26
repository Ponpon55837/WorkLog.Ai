# 雲端驗收（b9b-2）：用同一支腳本逐一驗收提交

輪次：雲端驗收與複跑 第 1 輪｜產品改動：無

目的：主會話的機器只有 4 核，把逐提交驗收移到這裡。步驟、判準與本機完全相同，不放寬。

## 原則與證據
- 依據 S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是：從根因出發、不疊床架屋、不為過關而動測試、結果如實）。
- 不做前例研究：只跑既有腳本，沒有設計決定。

## 起點
- 儲存庫 Ponpon55837/WorkLog.Ai。`git fetch origin claude/exit-gate-scripts claude/backend-redesign-1.8-a claude/backend-redesign-1.8-b9b`，並確認有完整歷史（淺層複製就 `git fetch --unshallow`）。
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
- `c09e642e8c68becb002efa9937251e30fad133e8`
- `ddde9a05df3d089b8f8fa27c4c139e860769988d`
- `0c51903f787e7b83a5ce0f29a981be45121f81eb`
- `0a713a167feade2c3ea2180cc2122b60397458bd`
- `76fdfb052278a031ebfe6a262f20f816207d4796`

**先跑開跑前檢查**（約 8 分鐘）：`cd $HOME/w-gate && REPO=$PWD BR=76fdfb052278a031ebfe6a262f20f816207d4796 NODE_DIR=$HOME/node-v26.15.1-linux-x64 N24=$HOME/node-v24.24.0-linux-x64 bash $HOME/gates/run.sh 76fdfb052278a031ebfe6a262f20f816207d4796 --preflight`。紅了就停，不跑下面的驗收，直接回報；沒有通過紀錄，腳本也會拒絕開始。

每個提交：同一行指令，把最後的 `76fdfb052278a031ebfe6a262f20f816207d4796 --preflight` 換成 `<完整 SHA>`，一次一個，在背景跑並等它結束。一個紅了也繼續下一個。

## 固定規則
- 你在獨立的雲端機器，讀不到主會話的本機檔案；需要的都在本檔。
- 不改任何程式、測試、基準、帳本、lockfile 或腳本；不推送、不開 PR、不留言、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。
- 紅了就如實回報，不修、不重跑到綠。只有明顯是環境問題（磁碟、下載失敗）才修環境，並寫明。單次等待用背景加通知，不用長 sleep。只結束自己啟動的行程。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。用繁體中文回報，做完就結束。

## 完成條件
標題「# 雲端驗收結果 b9b-2」，內含：
1. `node --version`、`nproc`、`cd $HOME/gates && sha256sum lib.sh plan.sh run.sh` 的原始輸出（放程式碼區塊，不改寫）。
2. `$HOME/gates/ledger.jsonl` 的全部內容，原樣放進一個程式碼區塊。
3. 每個提交的 `work`、`cold` 記錄的最後一行；各測試步驟的 Test Files／Tests 兩行。
4. 任何非 0 的步驟：記錄最後 40 行與失敗的測試名稱。

## 共同原則（全文，必守）
以第一性原理出發思考：先找根因，不要一個反例一個反例地補，不要疊床架屋（別的機制已經在做的事不要再做一次），程式碼要乾淨。

規則或界線的優先順序：能用數學式就用數學式；其次用已知演算法（例如 heap、雙指標、keyset 分頁、單調佇列），提交說明寫出演算法名稱和成本；最後才寫一般程式碼。報告的「## 規則層級」要逐條標是哪一層，不是數學式的要說明為什麼不能往上一層。

審查四問，逐題回答並附證據：
1. 是不是從根因處理？
2. 同類的地方有沒有一起找過？（附搜尋指令、命中，以及每個命中怎麼處理）
3. 能不能改成用資料不變式算出來的公式？（附邊界：空、單一、全部、極大）
4. 有沒有為了過關而去動測試？（改了哪些期望值、為什麼）

同一處連續兩次修不好就停下，回報「方向可能錯了」和被否決的替代做法。
