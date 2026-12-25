# 任務：安裝位置一律以安裝紀錄為準，並改正停止提供的說明（#728 第一段第二輪）

輪次：plugin-notice 第 2 輪｜產品改動：有

不變式範圍：全部（安裝程式每一個決定「項目寫在哪裡」的動作：預覽、套用、移除、復原、中斷恢復、部分復原、檢查）

共用狀態：無（只有設定檔、安裝紀錄與操作日誌；不碰資料庫）；不屬 Phase 2–4

欄位讀者：不增減資料表欄位；`git grep -nE "claudeMcpPath|claudeConfigDirectory|codexHomeDirectory|SELECT \*" -- packages/agent-setup/src apps/server/src apps/desktop/src` 核對每個讀寫位置的地方，改完後直接讀紀錄欄位的只剩一處。

基準：5059c4ca74602d6b4ccf6d9725308826b1fe660b（分支 claude/plugin-notice；從它開 `claude/plugin-notice-2`，只推這個分支）
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動是第一階段出口、變更佇列、投影框架、搜尋投影與第三批造成的，與安裝程式無關，都不影響。

## 背景
第一輪的獨立審查 H0 M5 L9：正常流程與使用者自己的內容都沒問題，五個 M 中三個同一根因——「寫在哪裡」同時由環境變數、安裝紀錄、操作日誌決定。顧問定了下面這份規格，主會話全部採用。**不要逐洞補**，照規格把位置收成一處，並刪掉它列出的程式。

盤點 S/redesign/research-setup-location-inventory.md（重點）：移除跟著紀錄走，復原與恢復跟著環境變數走，預覽兩者都看。
依據 S/redesign/cloud/rt-plugin-notice.md、S/redesign/advice-plugin-notice.md、S/redesign/ruling-plugin-notice.md；工作記錄 S/wi-q/w2-setup-owner-1225.out。S 開頭的檔案你讀不到，需要的都在本檔。

## 規格
### 式子

名詞：Agent a 只有兩個，Codex 與 Claude Code。位置是一組資料夾：Codex 是 `(codexHome)`，Claude 是 `(設定資料夾, MCP 檔)`。

```
E(a)  = 由家目錄與環境變數算出的位置（現在）
R(x,a)= 紀錄 x 裡 a 有項目 ? x 記的位置（缺欄位＝預設位置） : 未定義
位置(a) = R(目前紀錄, a) ?? E(a)
```

| 動作 | 用哪個位置 | 條件 |
|---|---|---|
| 預覽、套用 | 位置(a) | R(目前,a) 有定義且 ≠ E(a) 時，a 的單位保留並說明，不寫入；其他 Agent 照常 |
| 移除 | R(目前,a) | 不讀環境變數 |
| 復原、中斷恢復 | P(a) = R(套用前紀錄,a) ?? R(目前紀錄,a) | 對每個 a：R(目前,a) 未定義或等於 P(a)；日誌的每個路徑都在 known(P) 裡。否則拒絕 |
| 部分復原 | 同上的 P(a) | 寫回的紀錄，a 的位置 = P(a)；a 沒有項目就不寫 a 的欄位 |
| 檢查、卡片、`pnpm check` | E(a)（Agent 實際讀的地方） | R(目前,a) ≠ E(a) 時顯示與預覽同一句 |

不變式（上表成立的原因）：一次操作前後，同一個 Agent 若兩邊都有項目，位置一定相同。因為有項目而位置不同時不寫入，只能先移除（移除後 R 變成未定義）。所以「套用前紀錄、套用後紀錄、目前紀錄」對同一個 Agent 至多記一個位置，P(a) 不必選邊。

套用前紀錄從日誌裡紀錄檔那一項的備份讀（備份必須是家目錄裡紀錄檔的同名備份，現有的 `isBackupSibling` 已檢查）。

各洞怎麼消掉：

- **M1**（升級後整批擋、復原被拒）：舊版紀錄 R(Claude) = `~/.claude`，新版 E(Claude) = D。預覽只保留 Claude 的兩個單位，Codex 的 R = E，照常更新。復原用 P = `~/.claude`，不看 E，所以通過。移除途中當掉後的恢復（紅隊 24 次失敗）同理。
- **M2**：見 c。式子保證新版永遠照紀錄移除；版本 3 讓舊版不要動它讀不懂的紀錄。
- **M4**（App 裝 → App 移除 → 終端機在 D 裝 → App 復原）：日誌是移除，P(Claude) = `~/.claude`（套用前紀錄），R(目前, Claude) = D，不相等，拒絕。
- **L1**：根因是紀錄替「沒有項目的 Agent」也記了位置（只設 Codex 時寫下 `claudeMcpPath`），部分復原再把它併回來。照 R 的定義，沒有項目就沒有位置，也不寫欄位，舊值無從併入。

### 要改的檔案與刪掉的程式

新增一個函式（`manifest.ts`），所有讀紀錄位置的地方都改用它：

```ts
recordLocation(record, homeDirectory): { codex?: { codexHomeDirectory }, claude?: { claudeConfigDirectory, claudeMcpPath } }
```

- `claudeMcpPath` 只接受 `<家目錄>/.claude.json` 或 `<紀錄的設定資料夾>/.claude.json`，資料夾必須是絕對路徑；不符合就當成紀錄格式錯誤（理由見 b）。
- `recordBytes`：只替有項目的 Agent 寫位置欄位；寫了 `claudeMcpPath` 就是版本 3，否則版本 2。`parseManifest` 接受 1、2、3。

| 檔案 | 改動 |
|---|---|
| `plan.ts` 安裝 | 每個 Agent 比較 R 與 E，不同就保留該 Agent 的單位（沿用 #682 的保留機制） |
| `plan.ts` 移除 | 位置只取 `recordLocation` |
| `apply.ts` `journalPathsAreOurs` | 允許的路徑 = known(P)；加上「R(目前,a) 未定義或等於 P(a)」 |
| `apply.ts` `restoreManifest`、`entry-undo.ts` `ownedEntriesFor` | 位置取 P；寫回用 `recordBytes` |
| `inspect.ts`、桌面卡片、`doctor-core.ts` | R ≠ E 時帶出同一句說明（按預覽之前就看得到） |
| `docs/agent-setup.md:15`、`:42`、發行說明 | 改成「只有位置不同的那個 Agent 不寫入」 |

可以刪掉：

1. `plan.ts:506-514` 整批的 `directoriesChanged` 與 `SETUP_TEXT.directoriesChanged`。
2. `mcpMoved` 與 `!directoriesChanged` 的分支、`SETUP_TEXT.claudeMcpMoved`：併成同一個比較與同一句文字。
3. 移除計畫裡 `parsed.manifest.x ?? options.x` 三行（紀錄缺欄位＝預設，已在第二輪裁定；退回環境變數是多的）。
4. `AgentSetupRecoveryLocation` 的三個資料夾欄位：復原與恢復只收家目錄。桌面 `agents.ts:366`、`:454` 不再傳 `...claude`，紅隊錯版 6（App 復原不帶資料夾）的缺口隨之消失。
5. `apply.ts:260-279` 與 `entry-undo.ts:47-55` 兩串 `current ?? before` 以及 `{ ...before, ...current }` 的合併。
6. 盤點 T4 的 13 處 `manifest.(claudeMcpPath|claudeConfigDirectory|codexHomeDirectory)` 直接讀取，收成 `recordLocation` 一處。

### 各題的回答

#### b. 放寬復原的路徑規則安不安全

我的建議不是紅隊的「環境變數的位置加上預設位置」，而是「只認紀錄記的位置」，環境變數退出這條規則。判斷：**安全，但要加一條限制**。

- 日誌與紀錄在同一個資料夾（家目錄），能改日誌的人就能改紀錄，也已經能直接改那些設定檔。所以沒有多給誰權限。這條規則實際擋的是意外：壞掉的日誌、從別台電腦同步來的日誌。
- 反例 1（要擋）：紀錄的 `claudeMcpPath` 現在是任意完整路徑。照紀錄放行後，一份寫著 別的檔名的 `claudeMcpPath` 的紀錄配上一項「沒有備份」的日誌，復原會把那個檔刪掉（條件是日誌記的指紋等於檔案現況，偽造者寫得出來）。所以紀錄的 MCP 檔只能是上面兩種形狀，檔名固定。
- 反例 2（留下，寫成限制）：紀錄的資料夾仍可以是任意絕對路徑，所以最壞情況是任意資料夾 X 底下的 `settings.json`、`.claude.json`、`config.toml`、`hooks.json`、`skills/work-intelligence/SKILL.md` 被刪除或換成同資料夾裡的備份檔。現在的規則對環境變數也是這樣，範圍沒有變大，只是來源從「App 的環境」換成「家目錄的檔案」。
- 反例 3（誤用）：dotfiles 把紀錄與日誌一起同步到另一台電腦。路徑不存在或指紋不符，走逐項復原，只拿掉內容相符的項目。未實測。
- 紅隊的寫法（多認預設位置）在「紀錄在 D、日誌指向 `~/.claude`」時仍會放行，M4 就是這個形狀，所以不採用。

#### c. 版本 3

實測（`rep.mjs` 的 `[M2]`），起點與 1.7.36 結果相同；origin/main 的 `manifest.ts:59` 是同一行判斷：

| 舊版看到 | 版本 2 而且有 `claudeMcpPath`（現況） | 版本 3 |
|---|---|---|
| 移除 | 顯示成功、紀錄刪掉、`D/.claude.json` 留下 server | 整批拒絕「安裝紀錄格式不受支援；保留且拒絕修改」，紀錄與設定都留著 |
| 安裝 | 寫第二份到 `~/.claude.json` | 整批拒絕，沒有寫入 |
| 復原新版的套用 | 拒絕 | 拒絕 |
| 卡片 | 照常顯示 | 照常顯示（卡片不讀紀錄） |

- 從 1.7.36 升級：舊紀錄是版本 1 或 2，新版照讀。沒設變數的人，新版寫出的仍是版本 2，內容與舊版相同。
- 降版：只有設了 `CLAUDE_CONFIG_DIR` 而且新版設定過 Claude 的人會拿到版本 3。舊版對他什麼都不做，要用新版移除。這是限制，寫進文件一句。
- App 與舊 checkout 並用：舊 checkout 的 `pnpm setup:agents` 被拒絕，不會寫第二份。
- 版本 3 的條件用「紀錄裡有 `claudeMcpPath`」，不用紅隊的 `moved`：兩者在有 Claude 項目時相同，沒有 Claude 項目時新規則不寫欄位，仍是版本 2。

#### d. 紅隊的 M4 條件會不會誤擋

會。實測（`d.mjs`），條件是「目前紀錄的指紋等於日誌記的套用後指紋，或套用前指紋」：

| 情境 | 結果 |
|---|---|
| 套用後立刻復原；只更新 skill；Agent 改了自己的設定檔；命令列重跑但沒有變更 | 通過 |
| 部分復原（你改過同一個檔）之後修好再按一次 | **誤擋**。第一次復原自己改寫了紀錄 |
| App 套用 → 在 checkout 用命令列更新 skill → App 復原 | **擋下**。命令列沒有日誌，紀錄已變 |
| M4 | 擋下 |

改用式子裡的位置條件後，前六種的位置都沒有變，應該通過，M4 仍擋下（推論，位置條件沒有寫成程式跑過）。位置相同的過期復原交給現有的逐檔指紋處理，實測（`e.mjs`）「裝 → 移除 → 命令列在同位置重裝 → 復原」結果是工具與提醒各一份，再移除後沒有殘留。

多出一種拒絕：全新安裝的日誌，之後被命令列整個移除，兩份紀錄都沒有該 Agent 的位置，復原會被拒絕。這時本來就沒有東西可復原，建議回報「沒有可復原的變更」。

#### f. L1 到 L9

| | 處置 |
|---|---|
| L1 | 併入式子 |
| L2 | 一行修正：`enabled !== false`（與真 Codex 一致） |
| L3 | 一行修正：鍵不符 `^[A-Za-z0-9][\w.-]*@[\w.-]+$` 時不給指令，改顯示「文字全文」第 4 句 |
| L4 | 一行修正：刪掉 `.trim()`。只有空白的值會變成相對路徑，照已定案的規則當成沒設 |
| L5 | 寫成限制：文件補「設定資料夾裡有舊的 `.config.json` 時，Claude Code 讀那個檔，App 仍寫 `.claude.json`」 |
| L6 | 一行修正，這輪做：網頁在 plugin 仍啟用時不能顯示正常（屬於「看起來確定但其實錯」） |
| L7 | 一行修正：兩個 Agent 的 MCP 列用同一規則；多條指令後不以「，」開頭 |
| L8 | 併入驗收 |
| L9 | 寫成限制：文件補「plugin 裝在自訂資料夾時，要在設了同一個變數的終端機執行」。不把資料夾放進指令，因為各 shell 寫法不同 |

#### g. Codex 那一半

式子是按 Agent 寫的，「比較 R 與 E、各自保留」這輪就同時涵蓋 Codex，沒有額外成本，而且拆掉整批衝突本來就要動到它。

沒有涵蓋的是 E(Codex) 本身：桌面 App 目前不把 `CODEX_HOME` 傳給寫入端（`agents.ts:203` 只拿來顯示），伺服器端與 `doctor-core.ts` 各自 `trim()`。補齊要加一個 `codexLocation(env)` 並換掉四個呼叫點，約 15 行加測試。**建議這輪不做**：它會讓設了 `CODEX_HOME` 的人升級後遇到與 M1 相同的情況，需要自己的紅隊（真 Codex 對相對路徑、不存在的資料夾怎麼處理我沒有查），而且已經另開卡。這輪做完後，那張卡只剩「換 E 的來源」。

### 文字全文

1. 卡片與預覽，只有 plugin、或 plugin 與 App 設定並存，都用同一句（並存時前面多第一句）：
   - 中：「（plugin 和 App 的設定同時存在，工具或提醒會重複。）Work Intelligence 已停止提供 plugin，舊 plugin 不會再更新。請在終端機執行 {commands}，再回到這裡按一次「預覽變更」，照預覽的內容套用。App 不會改動你的 plugin。」
   - 英：`(Both the plugin and the App's settings are in place, so tools or reminders appear twice.) Work Intelligence no longer provides the plugin, and the old one gets no updates. Run {commands} in a terminal, then come back and press "Preview changes" once more and apply what it shows. The App does not change your plugin.`
   - 刪掉「App 的設定保留，不必重做」「不需要變更 App 的設定；只要移除 plugin」，以及 `docs/plugins.md:13`、`docs/troubleshooting.md:190` 的同義句。
2. Claude Code 才加的一句（M5）：
   - 中：「如果終端機說找不到這個 plugin，改執行 {disableCommands}。」（每個鍵一條 `claude plugin disable <鍵>`）
   - 英：`If the terminal says the plugin is not found, run {disableCommands} instead.`
3. 位置不同時（取代 `directoriesChanged` 與 `claudeMcpMoved`）：
   - 中：「上次設定 {agent} 時寫在 {from}，{agent} 現在讀的是 {to}，所以這次不寫入 {agent} 的設定。請先按「移除 Agent 設定」（或執行 pnpm setup:agents --uninstall），再按一次預覽。」
   - 英：`The last setup wrote {agent}'s settings in {from}, and {agent} now reads {to}, so nothing is written for {agent} this time. Press "Remove Agent setup" (or run pnpm setup:agents --uninstall) first, then preview again.`
4. 鍵含特殊字元、不給指令時（L3）：
   - 中：「{agent} 仍啟用已停止提供的 plugin，名稱含有不能直接貼到終端機的字元。請打開 {path}，把它停用，再按一次預覽。」
   - 英：`{agent} still has the discontinued plugin enabled, and its name has characters that cannot be pasted into a terminal as they are. Open {path}, turn it off there, then preview again.`
5. 復原因位置不同被拒：
   - 中：「上次變更之後，設定已經換到另一個資料夾，無法復原。要拿掉設定，請按「移除 Agent 設定」。」
   - 英：`The settings have moved to another folder since the last change, so it cannot be undone. To take the settings out, press "Remove Agent setup".`
6. 文件限制一句（降版）：「設了 CLAUDE_CONFIG_DIR 並用 1.8.0 以上設定過的人，舊版會顯示安裝紀錄格式不受支援；請用新版移除設定。」

### 驗收細目

1. **真值獨立重寫**：測試裡另寫一個不引用產品程式的模型：每個 Agent 一個「位置」變數，全新安裝時設成當時的環境位置，整個移除時清掉，其他動作不改。每一步之後斷言：磁碟上所有屬於安裝程式的項目都在模型的位置上；每種項目至多一份；整個移除後沒有殘留、沒有紀錄。
2. **混用新舊版的隨機歷史**：沿用紅隊 `fuzz.mjs` 的 `mixed` 模式，舊版要跑起點與 1.7.36 兩份，環境變數在五種值之間切換，App 與終端機看到的環境各自獨立。至少 500 段，重複與孤兒都是 0（紅隊修前的失敗種子 30141 要在內）。`upgrade`、`newonly` 各重跑一次，恢復被拒要從 24 次降到 0。
3. **每個動作一個錯版，都要變紅**：
   - 預覽：Claude 位置不同時仍整批擋 Codex。
   - 移除：改回讀環境變數。
   - 復原：`journalPathsAreOurs` 改回用環境變數；另一個是拿掉「R(目前) 等於 P」。
   - 部分復原：寫回時保留沒有項目的 Agent 的欄位（L1）。
   - 紀錄：有 `claudeMcpPath` 仍寫版本 2；`claudeMcpPath` 不檢查形狀。
   - 檢查：卡片在 R ≠ E 時不顯示說明。
   - 紅隊錯版 1、7、10（目前 0 個測試變紅）也要各有一個測試變紅。
4. **舊版互讀**：測試直接載入 v1.7.36 的程式庫讀版本 3 的紀錄，斷言整批拒絕而且檔案位元組不變。
5. **文字**：`no-command-copy.test.ts` 要檢查代入 `{commands}` 之後的句子；補回 `inspect.test.ts` 被刪的三個斷言。
6. M3、M5 用紅隊的 `cases.mjs [D]` 與 `dead.sh` 的情境各一個測試：照畫面的話做完再預覽，工具與提醒各一份。

## 提交怎麼分
1. 位置收成 `recordLocation` 一處、版本 3、每個 Agent 各自保留（含刪除清單、M1、M2、M4、L1）。拆得開就拆，但每個都要能單獨建置並通過相關測試。
2. plugin 說明文字與指令（M3、M5、L2、L3、L6、L7）。
3. L4。
4. 文件（含三條限制、L5、L9）。

## 完成條件
- 規格「驗收細目」六項全部做到，列出每項的指令與結果；先寫會紅的測試再改，列出修前紅的斷言。
- 隨機歷史的真值不引用產品程式；`upgrade`、`newonly`、`mixed` 各至少 500 段，舊版含起點 01699fe8 與標籤 v1.7.36。種子 30141 要在內。
- 真的 Claude Code 與 Codex 加假家目錄端到端各走一次：只有 plugin、並存、部分手寫、沒有安裝紀錄的 plugin。
- 刪除的程式行數與新增行數都要報；規格裡每個「可以刪掉」逐條寫刪了或為什麼沒刪。
- agent-setup、desktop-core、server、web 相關測試、`pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node_modules/.bin/tsc -p tsconfig.e2e.json --noEmit` 都是 0；`xvfb-run pnpm test:desktop-smoke` 的 agents、first-run、language 相關檔案跑一次。
- App 卡片四種狀態的中英文截圖自己看過，長指令不溢出。
- 不做前例研究：理由：顧問已查 PEP 376、npm、Windows Installer（安裝時的紀錄決定移除位置）。

### #728 驗收清單
- 升級後說明已停止提供並給步驟，照做後工具和提醒各一份：本任務做，四種狀態都要有測試。
- App 不擅自改動使用者的 plugin 設定：本任務要有測試，設定位元組不變。
- 只有 plugin 才有的能力逐項列出：第一輪已在 `docs/plugins.md` 列表，請對照 plugin 目錄核一次有沒有漏。
- 三支共用程式搬家後啟動與打包測試通過：不在這一段。
- 發行附件沒有 `.mcpb`，已裝的人看得到不再有新版：不在這一段。
- 文件、介面文字、發行附件不再叫人安裝 plugin：這一段只改停止提供的說明，其餘在移除時做；過去的版本說明不改。

## 四個自查問題（逐題回答，附證據：檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
照 S/redesign/brief-principles.md（同一份在 main 的 `tools/session-workflow/brief-principles.md`）：根因、公式優先、不疊床架屋、能刪就刪。依據：設計與前例 S/redesign/research-728-plugin-removal.md（同內容在分支 claude/plugin-removal）；裁定 S/redesign/ruling-728.md；工作記錄查詢 S/wi-q/s-setupunit.out（主會話已用過，雲端不需要）；盤點 S/redesign/research-p2-prestart-inventory.md。
先讀 `.claude/skills/worklog-code-layout`、`worklog-docs-writing`、`worklog-ui`。

## 資源與固定規則
- 資源：可跑測試：整台機器都是你的；單一指令十分鐘內，長的放背景。Node 用 26.15.1（從 nodejs.org 下載並核對 SHA256），測試另需 24.24.0。
- 一律用暫存的假家目錄，不登入任何帳號、不碰真的設定。只用合成資料。
- 只推 `claude/plugin-notice-2`。不開 PR、不留言、不派子代理、不建立工作階段、不加 repo。被拒的操作不繞過，回報即可。
- 提交訊息英文，寫根因、式子、成本；結尾兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。不寫模型名稱。

## 輸出
最後一則回覆就是報告，標題「# plugin 停止提供的提示 第二輪實作回報」，繁體中文：起訖 SHA 與每個提交；逐項結果；修前紅；錯版表；八格實際輸出；CLAUDE_CONFIG_DIR 的證據與限制；改過的既有期望值與理由；使用者看得到的文字全文（中英）；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
