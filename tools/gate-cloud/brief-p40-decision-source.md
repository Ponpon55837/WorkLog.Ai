# 修正：更正決策來源後的審查狀態、作廢來源的知識候選（#604、#605，雲端）

輪次：p40-decision-source 第 1 輪｜產品改動：有

不變式範圍：單點（兩個獨立修正：決策更正來源的那一條寫入路徑；知識候選提交與採納的那幾條路徑）

共用狀態：無（都在既有的單一寫入交易內判定，不新增跨行程的狀態）
欄位讀者：不新增欄位、不加 migration；`review_status` 與 `voided_at` 的讀者用 `git grep -nE "review_status|voided_at" -- packages/storage/src` 列出，含 SELECT * 的查詢另外標出。

本任務是第四階段的獨立修正（甲組），不碰投影與匯入版本；不屬 Phase 2–4 的共用資料結構。

基準：08266c76c53cb6ac4bc4d51221c9b667dc0d1022
分支：claude/p40-decision-source，兩個提交，一題一個。

不做前例研究：理由是語意、公式與反例在重現素材與顧問階段已定案，本批照定案實作。

## 根因
- #604：審查預設狀態只在新增決策時寫入；更正來源只改 `origin`，狀態留著舊來源的預設，所以改成 Agent 自主決策後不會進待審清單。
- #605：提交只核對來源在請求快照裡，採納只核對 Session 存在且同專案，兩處都沒看來源是否已作廢。

## 式子
```
#604  有裁決(d) ⟺ reviewed_at ≠ 空 ∨ knowledge_id ≠ 空 ∨ review_request_id ≠ 空
      更正來源後 review_status' = 有裁決(d) ? review_status : 預設(新來源)          預設和新增時用同一個函式
#605  有效(s) ⟺ s 存在 ∧ s 未作廢 ∧ 同專案                                       在寫入的同一個交易內判
      寫入候選(c) ⟺ 有效(來源(c))；|存下| + |略過| = |整批|，略過的逐筆回原因        不整批拒絕
      採納(c) 而來源已無效 ⟹ 不寫知識點，候選維持原狀，明確回報原因                 人工採納與 Agent 審查兩條路都要
```
- #604：`DECISION_VERDICT_SQL` 裡「自主決策且非 pending 就算裁決」那一句是給升級前的資料與匯入對齊用，更正來源時不用它，也不改它。決策正在開啟中的審查請求裡時不用特別處理：該項的指紋含來源與狀態，更正後會變成過期而略過；用測試證明。
- #605：來源之後恢復（取消作廢）就能再採納，不可以「作廢過就永遠擋」。採納之後來源才作廢：既有知識點不動，這一批不做。

## 要做
1. 先重現：`git fetch origin claude/p40-issue-repro`，`git show origin/claude/p40-issue-repro:docs/experiments/p40-issue-repro/README.md`，用其中 604、605 的案例當規格；修完後 `--expect-fixed` 要全綠，素材不要提交進這個分支。
2. 同類：同一個交易裡還有哪些寫入會引用來源 Session 而沒看作廢（知識回饋、待辦來源、報告彙整），用 git grep 列出，**只列不改**。更正來源的入口有幾個（store、REST、MCP、匯入）逐一核對。
3. 回應裡略過的候選要讓 MCP 與 REST 都看得到，沿用審查結果 `skipped_stale` 的形狀與命名習慣；型別、schema、`docs/mcp-tools.md`、介面文字（中英）一起更新。回應多了欄位時檢查 `body-differences.json` 與 MCP 回條清單的測試。
4. `CHANGELOG.md` 與 `docs/releases/1.8.0-notes.md`（路徑以現況為準）各補一句使用者看得懂的說明。

## 完成條件
- 每個新測試把對應修正拿掉後會紅，附輸出。錯版：只在改成自主決策時重設；連裁決一起重設；只在提交時查；只在人工採納查；作廢過就永遠擋。
- 不改既有測試的期望；真的需要改時停下，列出舊新期望與理由。
- 逐提交：`pnpm build`、typecheck、lint、format、未使用匯出、`pnpm exec tsc -p tsconfig.e2e.json --noEmit`；storage、mcp、server、web、schema 各自 `pnpm --filter @work-intelligence/<套件> test:coverage`（放背景、分開跑）；一定要含 version-rank-scan、version-rank-writes、adv675-p6-inventory、cross-join-naming、query-contract 相關測試；`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`。帳本變紅時不要更新帳本，回報數字與原因。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/ruling-p4-inputs.md、S/redesign/advice-p4-inputs.md 第 3 節、S/redesign/research-p40-issue-repro.md；工作記錄查詢 S/wi-q/s-p345-5.out、S/wi-q/s-p345-6.out。
## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-666-stack-r2`，`git switch -c claude/p40-decision-source 08266c76c53cb6ac4bc4d51221c9b667dc0d1022`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 單一指令兩分鐘內，更久的放背景。只用合成資料。
- 要過：`pnpm lint`、`pnpm format:check`、`pnpm typecheck`、`node scripts/check-unused-exports.mjs`。commit 英文訊息，寫 `#659`；推送的內容不寫模型名稱。
- 只推 claude/p40-decision-source；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 3 小時內。commit 訊息分別寫 `#604`、`#605`。

## 輸出
最後一則回覆，繁體中文，標題「# 來源修正結果」：起始與結束 SHA；每個提交做了什麼與位置；式子落點；變紅的證據；指令與實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`）；`## 同類`（附 git grep 指令；路徑寫資料夾本身）；`## 公式`；`## 測試`；`## 四問`（是不是根因、同類有沒有一起找、能不能改成公式、有沒有為過關動測試）；`## 未查`。
