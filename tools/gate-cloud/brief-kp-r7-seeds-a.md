# 雲端複跑（kp-r7-seeds-a）：知識頁進度的隨機序列，種子 1201–4000

輪次：雲端驗收與複跑 第 1 輪｜產品改動：無

目的：知識頁審閱進度剛修過（種子 1733 是上一版的漏報，這版應該全綠），重跑同一段種子。只跑、只回報，不修。

## 原則與證據
- 依據 S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是：從根因出發、不疊床架屋、不為過關而動測試、結果如實）。
- 不做前例研究：只跑既有腳本，沒有設計決定。

## 起點
- 儲存庫 Ponpon55837/WorkLog.Ai。`git fetch origin claude/exit-kp-r7`，新 worktree（detached）checkout 052ccd82e3621fcdd898d775a475026973fad327，必須是完整歷史。
- 從 nodejs.org 下載 Node 26.15.1 linux-x64，用官方 SHASUMS256.txt 核對。`pnpm install --frozen-lockfile` 後 `pnpm build`，worktree 必須乾淨。

## 要跑的
1. 種子 1201–4000，每批 25 個、同時 3 批（4 核機器；每支腳本 55 秒就會自停）。輸出寫到儲存庫外的資料夾 `$HOME/seeds/`：
```
seq 1201 25 3976 | xargs -P3 -I{} sh -c 'node --no-warnings docs/experiments/exit-page-review/run-product-sequences.mjs --seed {} --count 25 > "$HOME/seeds/s-{}.txt" 2>&1; echo "{} $?" >> "$HOME/seeds/rc.txt"'
```
   放背景跑並等它結束。
2. 結束碼 2（逾時）的批次改成 `--count 10` 分段重跑。結束碼 1（有紅）的批次：把紅的種子各自用 `--count 1` 重跑一次，確認會重現。
3. 每個紅項讀 `docs/experiments/exit-page-review/README.md` 與 `truth.mjs`，判斷是產品漏報、真值太嚴，還是看不出來；寫出理由與最短序列。只寫判斷，不改檔案。

## 固定規則
- 不改任何程式、測試、基準、帳本；不推送、不開 PR、不留言、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。
- 如實回報，不重跑到綠。單次等待用背景加通知，不用長 sleep。只結束自己啟動的行程。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。用繁體中文回報，做完就結束。

## 完成條件
標題「# 雲端複跑結果 kp-r7-seeds-a」，內含：
1. `node --version`、`nproc`、HEAD 的完整 SHA。
2. 批次總數，結束碼 0／1／2 各幾批；實際跑完的種子範圍，沒跑到的要列出。
3. 每個紅種子：檢查名稱、最短序列原文、單獨重跑的結果、你的判斷與理由。沒有就寫「無」。
