# 任務：接手過的 Agent 設定，換位置後保留使用者自己的欄位（#726）

輪次：w2-setup-owner-impl 第 1 輪｜產品改動：有

不變式範圍：單點（只改 Agent 設定裡「接手過的項目怎麼比、怎麼寫」與「別處的提醒認不認得」；其他單元規則不變）

共用狀態：無（不碰資料庫；只有設定檔與安裝紀錄）

基準：8e07e2262032d116617217835c6dd45cc417e0c9
分支：claude/w2-setup-owner-impl（從 origin/claude/w1-setup-fix2 的上述提交開）。
欄位讀者：不增減資料表欄位；安裝紀錄的讀者用 `git grep -nE "adopted|expected|references|invokes|atTarget|runsReminder|SELECT \*" -- packages apps tests` 列出並逐一核對。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改這些寫入點，都不影響。

## 目的
App 換位置後，接手過的註冊與 hook 只更新指向 App 的欄位，使用者自己的 `env`、逾時、matcher 與其他欄位原樣保留；別處已有提醒時不會再加第二個；移除不會因為別處的提醒而卡住。

## 要讀的
- `git fetch origin claude/w2-setup-owner`，docs/experiments/w2-setup-owner/ 全部：README 是規格，`prototype.patch` 是原型，`oracle.ts`、`histories.test.ts`、`cases.test.ts`、`mutants.mjs` 是真值與測試。原型是照舊基準做的，且有下面六個已證實的錯，**不能直接套用**，只能參考。
- 起點已含 #682 兩輪修正（各單元各自衝突、失真檢查、資料夾、結束碼），規格寫「以 1 結束」的地方照起點現在的規則（有保留項是 2）。

## 式子（和規格不同時，以這裡為準）
```
P：指向 App 的欄位。MCP 是 command、args；hook 是 command、shell
O(E) = E.adopted ? P : 全部欄位

place(h) ∈ {這裡, 別處, 不是}
  這裡：指向這次的位置；別處：是本產品的提醒但指向別的位置；不是：與本產品無關
  包裝過（前後加指令、`|| true`、`2>/dev/null`）、換引號、`& "…"` 都要認得
  一個分類函式，取代 references／invokes／atTarget／runsReminder 各自的判斷

新增時的「相似」 ⟺ place(h) ≠ 不是
移除與復原只看 place(h) = 這裡
接手過：ours = {h : h|P = E|P}，there = {h : place(h) = 這裡}，away = ours − there
  ours 空 ∧ |there| = 1        ⟹ 檔案不動，E|P := 那一個的 P      （MCP 同一條）
  |away| = 1 ∧ there 空        ⟹ 只換那一個的 P
  |away| > 1，或 away 與 there 都不空 ⟹ 衝突，都不動
  其他                          ⟹ 原本的規則
Claude MCP 的 env.WORK_INTELLIGENCE_DB：和 App 資料庫是同一個檔 ⟹ 拿掉；是別的檔 ⟹ 衝突並說明（和 Codex 同一條規則、同一句話）
matcher 被改過：位置照跟、matcher 保留，結果加一行說明，不得回「已符合設定」；安裝與狀態檢查說同一件事
復原只做一半：新紀錄 = 移除前的紀錄 ⊕ 現在的紀錄 ⊕ 合併後的項目（資料夾欄位一定留著）
```
文字：沒有紀錄而別處有提醒、舊新位置各有一個，這兩種各一句新文字（中英），要有設定檔路徑、那個 hook 指向的位置、下一步（那個位置不用了就刪掉該 hook 再執行一次）。

## 原型的六個錯（每一個都要先寫成會變紅的測試）
文中的 exp 腳本你讀不到，照步驟重寫成測試。
~~~text
### M1 移除會被「別處的提醒」擋住，整個 Agent 都移不掉（原型的退步）

- 步驟（`exp3.mjs` U1）：全新安裝到 b（非接手）→ 使用者把 `PreToolUse` 那一組換成自己的 `{matcher:"Bash", hooks:[a 位置的提醒]}` → 移除。
- 基準：MCP、四個 hook、紀錄全部移除，使用者那一個留下。
- 原型：`Claude PreToolUse hook 已在安裝後修改；保留該 hook 與安裝紀錄。`，Claude 這一整份都沒移除（MCP、Stop hook、紀錄都還在）。
- 原因：`references` 放寬成「任何位置的提醒」（`hook-specs.ts:66`、`:76-79`），而 `spec.similar` 同時是移除的判斷（`plan.ts:622`、`entry-undo.ts:112` → `json-config.ts:382`）。規格寫「移除：規則不變」，實際變了。訊息也不對：那個 hook 不是 App 寫的，也沒有「在安裝後修改」。
- 最小修法：新增用的判斷和移除用的判斷分開。移除與復原繼續用原本「這次位置」的 `references`；只有 `addJsonSpec` 用放寬後的。補一個移除的固定案例，並讓隨機歷史裡的「移除」也對照真值（現在只有套用有對照）。

### M2 舊版寫進 Claude MCP 的 `WORK_INTELLIGENCE_DB` 從此永遠留著：MCP 和 hook 用不同資料庫，畫面說「已符合設定」（裁定 1）

- 步驟（`exp4.mjs` G1）：不帶 App 資料庫接手（1.6.54–1.6.60 的路徑，`adopt.ts:919-923` 會寫 `env.WORK_INTELLIGENCE_DB = <checkout>/data/work-intelligence.sqlite`）→ App 換位置，App 資料庫在別處。
- 基準：整項取代，`env` 消失，MCP 回到 App 的資料庫。
- 原型：`env.WORK_INTELLIGENCE_DB` 保留，MCP 讀 checkout 的資料庫，hook 走 App 的資料庫，沒有任何提示。
- 這批使用者現在（還沒換位置前）就是分開的；基準在換位置時順帶修好，原型把它變成永久。規格的說法「紀錄分不出是誰寫的」正確，但「當成使用者的、保留、另開一項」等於不處理。
- 同一個套件對 Codex 已有規則（`codex-mcp.ts:174-177`）：指向 App 資料庫的就拿掉；指向別的資料庫就衝突，文字是「…讓 MCP 不使用 App 的資料庫，而 hooks 仍使用 App 的資料庫」。
- 最小修法：Claude MCP 在目標是 App、且知道 App 資料庫時套同一條：`env.WORK_INTELLIGENCE_DB` 與 App 資料庫是同一個檔 → 拿掉（多餘，語意不變）；是別的檔 → 衝突並說明，不默默保留。這不需要知道是誰寫的。若這次不做，至少要在同一版開卡並標為信任問題，不能和一般後續並列。

### M3 接手的 hook 被改過 matcher：安裝說「已符合設定」，狀態說「缺少」（裁定 4）

- 步驟（`exp2.mjs` E6）：接手 `PreToolUse` 的提醒 → 使用者把 matcher 改成 `Bash` → App 換位置 → 再套用一次。
- 原型：位置跟上、matcher 保留；第二次套用回「…已符合設定；不需變更」。同時 `inspectAgentHooks` 回 `PreToolUse: missing`（`hook-command.ts:298-299`，matcher 不選到目標工具就不算）。
- 基準：另外加一個 matcher 正確的（舊的那個留在舊位置）。
- Codex 的 `PostToolUse` 是必要事件（`hook-command.ts:157-166`，matcher 必須完全相同），所以同樣的修改會讓整體狀態變「缺少」，而安裝一直說不用改。（Codex 這一段是讀碼，沒有實跑。）
- 接手當下也會發生：`scanHooks` 不看 matcher，matcher 是 `mine` 的手寫 hook 會被接手並保留。
- 最小修法（二選一，由主會話定）：(a) matcher 不合需求時回報衝突，文字直說「matcher 被改過，提醒不會在該觸發的工具上執行」；(b) 位置照跟，但在 `actions` 加一行同樣的說明，且不回「已符合設定」。兩種都要讓安裝與狀態說同一件事。

### M4 包裝過的提醒在別處時認不出來，仍會加第二個

- 步驟一（`exp1.mjs` B3，沒有紀錄）：`Stop` 裡有 `'/opt/a/…/work-intelligence-launcher' claude-finalize-reminder 2>/dev/null` → App 在 b 套用 → 兩個提醒，沒有衝突。
- 步驟二（`exp1.mjs` B2，有接手紀錄）：使用者把命令改成 `… || true` 並改了逾時 → App 換位置 → 加了第二個，而且紀錄的 `adopted` 被新的整項紀錄取代。只改命令不改逾時（B1）會衝突，因為 `sameManagedHookShape` 剛好擋住。
- 原因：`runsReminder`（`hook-specs.ts:43-52`）只認剛好兩個字的寫法（`commands.ts:230`、`hook-command.ts:230`）。這次位置用的是字串包含（`commands.ts:38-45`），所以同一種包裝在這次位置會衝突、在別處會重複。這正是規格拿 Ansible 說的「認不出來就重複」。
- 最小修法：「別處的提醒」也用寬的判斷，例如命令字串同時含執行檔檔名（`LAUNCHER_SHIM_BASENAMES`）和動作字，或含 `/apps/mcp/dist/<腳本名>`。`adopt.ts:470` 已經用 `finalize-reminder` 字串找候選，可共用。有紀錄時再加一條：命令含 `E` 裡的執行檔路徑也算。

### M5 使用者自己改到新位置但寫法不同：永久衝突，或紀錄沒跟上、下次換位置又衝突

- 步驟一（`exp2.mjs` E3）：接手後 App 搬到 b，使用者先手改成沒有引號的 `/opt/b/bin/work-intelligence-launcher claude-finalize-reminder` → 套用 → `已在安裝後修改；保留現有 hook…`，Claude 整份不動（MCP 也沒搬）。把 MCP 也手改好之後，每次套用仍是同一個衝突。沒有紀錄時同樣的檔案反而是「保留既有…不修改」。
- 步驟二（`exp2.mjs` E3m）：MCP 的 `command` 手改成等價但不相等的路徑（多一個斜線）→ 套用回「保留既有」，紀錄仍指向 a → 再搬到 c → `已有不同設定，保留且拒絕覆寫`。
- 原因：`json-config.ts:201` 只在 `h|P = D|P`（逐字相等）時更新紀錄，而 `there`（`:192`）已經用 `atTarget` 認得各種寫法。式子裡有兩種「在這次位置」。邊界清單第 2 條「自己改到新位置：只更新紀錄；下次換位置要能再跟上」只對逐字相等成立。
- 最小修法：第二列改成「`ours` 空、`there` 剛好一個 → 不動檔案，`E|P := 那一個的 P`」。式子少一個概念。要連同 `windows-hook.test.ts` 的舊寫法一起確認（那個寫法主機啟動不了，狀態會說 `shell-outdated`）。

### M6 沒有紀錄而別處有提醒：這個 Agent 什麼都裝不上，訊息不對也沒有下一步（問題 2）

- 步驟（`exp3.mjs` N1）：沒有紀錄，`Stop` 有一個指向不存在位置的提醒 → 套用。
- 原型：`Claude Stop hook 有已自訂的相似設定，保留且拒絕新增重複項目。`，MCP 沒寫、四個 hook 都沒寫（同一份一起停）。基準會全部寫入並多一個提醒。
- 誰會遇到：重裝 App、還原整個家目錄的人不會，紀錄在家目錄（`~/.work-intelligence-agent-setup.json`）會一起留下，走的是有紀錄的路。會遇到的是只同步 `~/.claude`、`~/.codex` 而沒同步紀錄的人，以及手動刪過紀錄的人。人數少，但遇到時完全沒有出路：App 的接手只處理 checkout 寫法（`adopt.ts:405-408`），執行檔寫法沒有接手的路。
- 訊息的問題：沒有人「自訂」；沒說是哪個檔、哪一行、指向哪裡；沒說該做什麼。「接手過但符合的不只一個」沿用的 `已在安裝後修改` 在「舊位置和新位置各一個」時也不是事實。
- 最小修法：這兩種情況各用一句新的字串，帶設定檔路徑和那個命令指向的位置，並說「那個位置不用了就刪掉該 hook 再執行一次」。規格的「不新增字串」這一點我不同意。git-lfs 在同樣情況會把現有 hook 的內容印出來（見前例）。

~~~

## 其他裁定
- 規格的「移除時改過整項仍保留並告知」寫進 docs/agent-setup.md。
- 「改了 App 寫的欄位」和「加了 App 沒寫過的欄位」目前是同一種衝突：不在這輪。
- 已經重複的提醒 `pnpm check` 看不出來：不在這輪。

## 真值要補（規格附的只對照了安裝）
包裝與改引號的修改；移除也要對照；使用者的 hook 欄位逐欄不變；「不需變更 ⟹ 狀態檢查不是缺少」。用隨機歷史跑 Linux 與 Windows 兩種寫法，至少 300 段。

## 提交切法
1. 補回的紀錄保留資料夾。
2. `place` 一個分類函式，新增、移除、復原各用自己的條件。
3. 接手過的項目只比 P；拿掉舊的 adopted 特例；資料庫路徑的規則。
4. matcher 說明、兩句新文字、文件與 CHANGELOG。
順序有相依時可調整，寫理由；每個提交各自全綠。


### #726 驗收清單
- 接手過的註冊在 App 換位置後再套用，只更新指向 App 的欄位；使用者自己的 `env` 與其他欄位不變。 → 提交 3，隨機歷史加固定案例
- 同一次接手的 hook 一起指向新位置；使用者改過的逾時時間保留。 → 提交 3，隨機歷史加固定案例
- 沒有安裝紀錄、設定檔留著舊位置的 hook 時，再套用後每個事件只有一個提醒；分不出是不是自己的，就照衝突處理，不自行刪除。 → 提交 2，含包裝與改引號
- 移除後只復原一半時，補回的紀錄仍寫明是哪一組設定資料夾，換一組資料夾會被擋下。 → 提交 1
- 使用者完全手寫、從未接手的註冊與 hook 行為不變。 → 原有測試不改，加移除的對照

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；`tests/agent-setup` 全部、`tests/server` 與 `tests/desktop-core` 裡 Agent 設定相關的測試全過；新測試每條都先證明修改前會紅。一律用暫存的假家目錄，不碰真正的設定。
- 錯版至少 8 個，每個實際改壞一次（不提交），`timeout 120` 包起來單獨跑，附變紅的斷言。新測試要能在 Node 24 與 Windows 跑。
- `docs/agent-setup.md`、`docs/troubleshooting.md`、`docs/releases/1.8.0-notes.md`（中英）與 `CHANGELOG.md` 更新；文字不用敬語。
- 每個提交都能單獨建置與過型別；訊息用英文，寫根因、式子與成本，寫「Not to be released on its own.」，不寫模型名稱；結尾兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。
- 不做前例研究：理由：設計已對照過前例（Kubernetes 欄位擁有權、git-lfs、chezmoi），這輪只實作。

## 四個自查問題（逐題回答，附證據：檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、罕見又複雜的列為限制、結果如實）。
依據：上面的規格與施工圖；不屬 Phase 2–4。
工作記錄查詢 S/wi-q/s-p210.out；盤點 S/redesign/research-p2-prestart-inventory.md；前例 S/redesign/research-prior-art-gaps.md。

## 資源與固定規則
- 資源：可跑測試：要實跑才能下結論。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景並分段；用 `timeout` 包起來，結束後確認沒有留下行程。
- 先讀 `.claude/skills/worklog-code-layout`。
- 不改任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/w2-setup-owner-impl`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 設定擁有權 實作回報」：一句結論；「基準：8e07e2262032d116617217835c6dd45cc417e0c9」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；每個錯版的變紅證據；介面文字全文；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
