# 任務：命令列、診斷、安裝與桌面 runtime 的文字改成依語言輸出（#724 第 C 批，雲端）

輪次：英文化第 C 批 第 1 輪｜產品改動：有

不變式範圍：單點（本批只有命令列、診斷、Agent 設定、桌面 runtime 與安裝腳本產生的文字）

共用狀態：無（只讀第 0 批已有的證據檔，不新增會變動的狀態）
欄位讀者：不碰資料庫欄位，不新增 SELECT *；核對指令 `git grep -nE "SELECT \*" -- apps/mcp/src apps/server/src`。

本任務是 1.8.0 發布前的英文化，不屬 Phase 2–4。

基準：bd5847fb0124281d4ece0bc18fad5de697bd871f
分支：claude/exit-english-c。

不做前例研究：理由是設計階段已做完前例、兩輪紅隊與兩次顧問複核，本批只照定案實作。

## 根因
文字在產生的地方就定了語言。第 0 批已經有共用的語言判斷；本批把剩下的固定中文改成依語言取，不再各自決定。

## 式子
```
text(code, params, L) = catalog[code][L](params)      L 必填，沒有預設；L ∈ {zh-TW, en-US}
L(行程) = processLanguage()                            plugins/work-intelligence/scripts/display-language.mjs，已存在，不另寫一份
```
驗收式：
- `L = zh-TW ⇒ 輸出與基準逐位元組相同`。
- `沒有證據 且 系統不是中文 ⇒ 本批出口的固定文字不含 \p{Script=Han}`。
- 例外只有這些：inputSchema 欄位說明、「資料不足」標記、英文說明裡的中文觸發語、MCP 送出的文件、語言自己的名字、使用者與 Agent 寫的內容、辨認使用者輸入用的樣式、只有開發者會跑的腳本。發現表外的，停下回報，不要自己加例外。

## 要做
1. **先列入口對照**：每個會輸出文字的入口（命令列各子命令、doctor、agent-setup 套用與預覽、使用者服務安裝、start、bootstrap、獨立套件、App 顯示 agent-setup 與 runtime 結果的地方）各自從哪裡取得 L。命令列行程用 `processLanguage()`；App 內用 App 已決定的語言；REST 回應用第 0 批的 L(REST)（`requestLanguage`）。L 在入口取一次，往下用必填參數傳，深層模組不自己讀。
2. `packages/agent-setup/src/`、`apps/server/src/agent-setup.ts`。
3. `apps/server/src/` 的命令列與診斷：`doctor-core.ts`、`cli-core.ts`、`user-service.ts`、`track-cli.ts`、`service-cli-core.ts`、`standalone-cli.ts`、`start-api.ts`、`listen-error.ts`、`cli-args.ts`、`startup-check.ts`、`database-busy-diagnosis.ts` 等；用 `git grep` 找齊，不要只照這份清單。
   `usage-cli.ts` 現在只看 `LANG` 自己判斷語言，改用同一個 L(行程)；輸出 JSON 的語言值仍是 `en`，在邊界對映。
4. `packages/desktop-core/src/runtime/`、`agents/status.ts`、`settings/schema.ts`，以及 `apps/desktop/src` 裡把這些文字拿來顯示的地方。`shell/*-i18n.ts` 已經有兩種語言，不動。
   錯誤物件已經有代碼的，優先「代碼加參數，在顯示的地方取文字」；沒有代碼又只在一處顯示的，傳 L 進去。不要為每個錯誤新增一套機制。
5. `scripts/bootstrap-core.mjs` 與 `scripts/build-standalone.mjs` 產生的使用者說明（獨立套件的說明檔中英兩段都放，不依語言）。只有開發者會跑的腳本不動。

共同規則：
- 文字表照 `apps/mcp/src/reminder-text.ts` 的寫法：放在使用它的模組旁邊，少一種語言時型別檢查失敗。不做通用框架、不加後備語言、不加新套件。
- 英文要自然，意思與中文逐句相同，不加新資訊。日期、路徑、指令名、欄位名、錯誤代碼不翻譯。
- 程式會比對的字不能改（例如用開頭文字找回自己寫的那一行）。動每一段之前先查有沒有讀者會比對它；有的話把判斷改成比代碼，做不到就停下回報。
- 分類依據：分支 claude/exit-english-text 的 `docs/experiments/exit-english-text/exits.json` 與 README（`git fetch origin claude/exit-english-text` 後用 `git show FETCH_HEAD:…` 讀）。它的行號是舊提交的，以現在的程式為準。

## 不做
- `apps/server/src/routes/`、`http.ts`、`server.ts` 的 REST 錯誤與路由文字（B 批）；packages/storage、core、schema、shared（B 批）：它們回傳的中文照原樣輸出，並列出命令列因此仍會出現哪些中文，交給 B 批。
- `plugins/work-intelligence/scripts/node-range.mjs` 與它的呼叫點（A 批，另一個工作階段同時進行）。
- 診斷輸出的欄位名、結束碼、JSON 結構不變。

## 要有的測試（每個都要單獨跑，證明拿掉對應改動會變紅，輸出貼進報告）
- 中文證據：每個子命令、doctor（各種狀態）、agent-setup（預覽、套用、衝突）、服務安裝的輸出與基準逐位元組相同；期望值用基準輸出的固定字串。
- 沒有證據且 `LANG=en_US.UTF-8`：實跑每個入口，扣掉例外表後不含中文字。Windows 與 macOS 專屬的分支用注入的平台參數走到。
- App 設定成 English 時，agent-setup 與 runtime 的訊息是英文。
- 每個代碼兩種語言都實際產生過一次。
- 既有斷言的文字不改。只准在呼叫點補語言參數。真的需要改就停下回報是哪一個、為什麼。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/design-724-english-v4.md（含顧問增補）、S/redesign/advice-724-v4.md、S/redesign/rt-724-design-disposition.md；工作記錄查詢 S/wi-q/s-lang0.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-english-0-r2`，`git switch -c claude/exit-english-c bd5847fb0124281d4ece0bc18fad5de697bd871f`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout` 兩份規範。
- 分成三個提交：一、agent-setup；二、伺服器命令列、診斷與腳本；三、桌面 runtime 與 App。 每個提交都要能單獨建置、通過型別檢查與相關測試，且沒有未使用的匯出。
- 文字很多，先做第一個提交走完整套檢查，確認做法可行再做後兩個；每完成一個提交就推送。
- 不改 `packages/storage/bench/work-baseline.json` 與任何凍結的門檻檔。數字變了就停下回報。
- 不放寬、不跳過任何檢查。commit 英文訊息，寫明式子；推送的內容不寫模型名稱，協作者寫 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 每個提交都要過：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、受影響套件各自的 `test:coverage`（逐套件跑，一個紅不要停）、tests/scripts、掃描原始碼的帳本測試（version-rank-scan、adv675-p6-inventory、cross-join-naming、git-source-boundary）、`pnpm exec tsc -p tsconfig.e2e.json --noEmit`。最後一個提交再跑一次 `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`。
- 長測試放背景並每隔一段時間看一次；不要同時跑兩個套件的覆蓋率。
- 只推 claude/exit-english-c；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 4 小時內；做不完就推目前完整的提交並說明剩下什麼。

## 輸出
最後一則回覆，繁體中文，標題「# 英文化第 C 批結果」：起始與結束 SHA；每個提交做了什麼；語言從哪裡進來、傳到哪裡（入口對照）；新增英文句子的中英對照全文（太長就放進 docs 以外的附錄並寫明檔案與行號，不要另外提交）；變紅的證據；指令與實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`，一兩個就夠）；`## 同類`（附 git grep 指令，路徑寫資料夾本身；搜中文字先 `export LC_ALL=C.UTF-8`，得到 0 筆時用已知的字確認搜尋有效）；`## 測試`；`## 四問`；`## 未查`。
