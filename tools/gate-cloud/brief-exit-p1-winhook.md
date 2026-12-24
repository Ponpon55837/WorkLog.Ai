# 任務：Windows 上的保存提醒真的會啟動（#695）

輪次：exit-p1-winhook 第 1 輪｜產品改動：有

不變式範圍：單點（只有 App 在 Windows 寫給 Agent 的 hook 指令）

共用狀態：無（設定檔的寫入規則沿用現有安裝紀錄，不新增狀態）
欄位讀者：不碰資料庫；核對指令 `git grep -nE "SELECT \*" -- packages/agent-setup/src`，應為 0。

本任務是第一階段結案稽核後的補件，不屬 Phase 2–4。

基準：08266c76c53cb6ac4bc4d51221c9b667dc0d1022
分支：claude/exit-p1-winhook。

不做前例研究：理由是這張 issue 已有前例研究與設計（見「依據」），本任務只照裁定實作。

## 根因
hook 指令是一行字串，意思由解析它的 shell 決定，而 App 寫入時不知道是哪一個 shell。每個 Agent 應該只有一種已知的解析方式，App 照那一種寫，CI 就測那一種。

## 式子
```
指令(Agent, 平台) = 該 Agent 在該平台實際使用的唯一解析者所接受的形式
Windows ∧ Claude Code ⇒ { shell: "powershell", command: "& \"<launcher>\" <動作>" }
Windows ∧ Codex       ⇒ 現行字串（cmd /C "<整行>"），先實測；不啟動才改用 call
其他平台               ⇒ 與今天逐位元組相同
設定完成 ⟺ 檔案裡的項目 = 指令(Agent, 平台)            舊格式不算完成
```

## 要做
issue #695 本文的「驗收條件」「決策」「程式改動範圍」「已寫入設定的處理」「測試」「文件」就是定案設計，逐條照做。補充：
1. 「動手前要先確認的兩件事」先做：從 npm 上公開的 `@anthropic-ai/claude-code` 套件內容（只讀，解壓到獨立的空資料夾，不執行）找出最早認得 hook `shell` 欄位的版本，以及啟動 PowerShell 的執行檔與參數。查得到就寫進文件與測試註解（版本、檔名、查詢日期）。查不到就停下回報，不要自己走退路。
2. Windows PowerShell 5.1 與 `pwsh` 兩種都要在 Windows CI 真的啟動（這是使用者的驗收要求）。你的環境沒有 Windows：把測試寫好，在 Linux 上用注入的平台參數驗證產生器，並在報告列出哪些只能靠 Windows CI 證明。主會話會推到有 CI 的分支並把結果交回給你。
3. 先看基準上 issue 提到的檔案與行號是否還在，不在就以現在的程式為準。
4. 測試的 stdin 與 stdout 要逐位元組比對含中文的 JSON：PowerShell 5.1 的主控台編碼可能改變管線裡的非 ASCII 位元組，這是最可能失敗的一格；若指令形式無法原樣傳遞，回報實際位元組，不要放寬斷言。

## 不做
- launcher 路徑拒絕字元的規則、MCP 註冊方式、PATH 的做法、原生執行檔。

## 要有的測試（每個都要單獨跑，證明拿掉對應改動會變紅，輸出貼進報告）
- issue 列的測試表，加上六種既有設定各一例，以及「舊格式安裝 → 升級 → 套用 → 解除安裝」後設定檔回到原狀。
- macOS、Linux 與從 checkout 安裝的形式：輸出與基準逐位元組相同。
- App 的 Agent 卡片：Windows 上舊格式顯示需要更新，不顯示已完成。
- 既有斷言不為過關而改。契約真的改變才改，逐一列出是哪一個、為什麼。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並在 commit 寫出名稱與成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔與 GitHub issue。
依據：issue #695 本文（含設計與驗收）；工作記錄查詢 S/wi-q/s-lang0.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-666-stack-r2`，`git switch -c claude/exit-p1-winhook 08266c76c53cb6ac4bc4d51221c9b667dc0d1022`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout` 的規範。
- 先寫出會失敗的測試，在基準上確認是紅的，再改產品。
- 一個提交；範圍太大時可分成產生器與狀態、測試與文件兩個。 每個提交都要能單獨建置、通過型別檢查與相關測試，且沒有未使用的匯出。每完成一個提交就推送。
- 不改資料庫結構、不加 migration。不改 `packages/storage/bench/work-baseline.json` 與任何凍結的門檻檔（含工具清單與回應大小的上限）。數字變了，或新查詢需要登記，就停下回報數字。
- 不放寬、不跳過任何檢查。commit 英文訊息，寫明式子；推送的內容不寫模型名稱，協作者寫 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 每個提交都要過：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、受影響套件各自的 `test:coverage`（逐套件跑，一個紅不要停）、tests/scripts、掃描原始碼的帳本測試（version-rank-scan、version-rank-writes、adv675-p6-inventory、cross-join-naming、git-source-boundary）、`pnpm exec tsc -p tsconfig.e2e.json --noEmit`、`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`。
- 長測試放背景並每隔一段時間看一次；不要同時跑兩個套件的覆蓋率。
- 測試資料全部合成。只推 claude/exit-p1-winhook；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 3 小時內；做不完就推目前完整的提交並說明剩下什麼。

## 輸出
最後一則回覆，繁體中文，標題「# Windows 上的保存提醒真的會啟動（#695）結果」：起始與結束 SHA；每個提交做了什麼；式子落在哪個檔案哪一行；issue 驗收條件逐條對照（成立／不成立／不適用與理由）；變紅的證據；指令與實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`，一兩個就夠）；`## 同類`（附 git grep 指令，路徑寫資料夾本身）；`## 測試`；`## 四問`；`## 未查`。
