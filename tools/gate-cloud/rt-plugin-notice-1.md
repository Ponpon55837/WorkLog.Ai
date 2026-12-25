# 雲端紅隊 plugin 停止提供提示

H 0 M 5 L 9

**結論：修後合併。** 使用者自己的檔案內容在 1600 段隨機歷史裡沒有被動過，正常路徑（真 CLI 裝 plugin → 照指令移除 → App 套用）結果是工具和提醒各一份。要修的是 M1～M5：

| | 問題 | 起點有沒有 |
|---|---|---|
| M1 | 變數從沒改過的人，升級後 Codex 與 Claude 的更新一起被擋，復原也被拒 | 沒有，這次造成 |
| M2 | 新版紀錄交給舊版移除時顯示成功，實際留下孤兒 | 沒有，這次造成 |
| M3 | 只有部分手寫設定時叫人「只要移除 plugin」，照做後提醒是 0 份 | 狀態原有，錯的指示是這次的 |
| M4 | 過期的「復原上次變更」會造成重複與孤兒 | 原本就有，這次多一份 MCP |
| M5 | 沒有安裝紀錄的 plugin，照指令移除會失敗，畫面沒有別的出路 | 卡住原有，指令是這次的 |

起點 `01699fe8`，受審 `5059c4ca`。環境：Node 26.15.1（SHASUMS256 核對過）、Claude Code 2.1.358、codex-cli 0.180.0、PowerShell 7.5.4，全程只用合成資料，約 16 分鐘。

## 發現

重跑前置（`S` 是任意暫存資料夾，程式全文在文末）：

```sh
git worktree add --detach $S/new 5059c4ca && git worktree add --detach $S/old 01699fe8
for d in new old; do (cd $S/$d && pnpm install --frozen-lockfile && pnpm build); done
mkdir -p $S/fz $S/work      # 程式放 $S/work
export FZ_TMP=$S/fz SHIM=work-intelligence-launcher
# 真 CLI：npm i --prefix $S/cli @anthropic-ai/claude-code@2.1.358 @openai/codex@0.180.0
```

### M1 變數沒改過，升級後兩個 Agent 的更新都被擋，復原被拒
- **打破的主張**：同一個環境算出同一個位置；文件寫「Codex 的項目不受影響」。
- **位置**：`packages/agent-setup/src/plan.ts:506-514`（整批衝突）、`apply.ts` 的 `journalPathsAreOurs`（約 573 行）。
- **情境**：舊版 App 不看 `CLAUDE_CONFIG_DIR`，一律寫 `~/.claude`。新版 App 看得到同一個從沒改過的變數（Windows 用 `setx` 設的，或從終端機啟動）。
- **重現**：`node $S/work/cases.mjs $S/new $S/old` 的 `[A]`。

| | 起點版 | 新版 |
|---|---|---|
| 更新預覽 | 0 個整批衝突 | 整批衝突 |
| 只更新 Codex | committed | 整批衝突 |
| 復原舊的套用 | undone | refused `journal-paths-invalid` |
| 復原剛才的移除 | undone | refused，`~/.claude.json` 已清空 |

- **使用者看到什麼**：
  - 訊息說變數「已變更；請先用原設定解除安裝」，但他沒改過，其實直接按移除就可以。
  - 真 App 實跑時，按預覽之前卡片沒有任何衝突說明。
- **文件互相矛盾**：`docs/agent-setup.md:15` 說整批不寫，`:42` 說 Codex 不受影響，發行說明也只提 Claude Code。
- **試著推翻**：「套用後才改變數」是已定案的例外，但這裡變數沒變，變的是程式讀不讀它，所以不適用。移除後重裝確實可以走通，因此不列 H。
- **最小修法**：
  1. 把 `directoriesChanged` 拆成兩邊，Claude 資料夾變了只擋 Claude 的兩個單位。這項我沒有試改；最低限度是改正 `:42`、發行說明與訊息。
  2. `journalPathsAreOurs` 多認預設位置：`[...knownTargetPaths(location), ...knownTargetPaths({ homeDirectory })]`。已在複本驗證，兩種復原都變成 undone。**這會放寬已定案的「套用後改變數就拒絕復原」，要主會話決定。**

### M2 新版紀錄交給舊版，舊版說移除成功卻留下孤兒
- **打破的主張**：換位置後不留孤兒、不重複。
- **位置**：`packages/agent-setup/src/manifest.ts:62-70`。新欄位 `claudeMcpPath` 仍寫在 version 2，舊版會忽略它。
- **重現**：`cases.mjs` 的 `[B]`。
  - 舊版 App 移除：committed、保留 0 個、紀錄刪掉，但 `D/.claude.json` 仍有 server。之後新版說「沒有安裝紀錄；未移除任何設定」。
  - 舊版命令列再安裝：`~/.claude.json` 與 `D/.claude.json` 各一份；再用新版移除，D 那份留下。
  - 舊版 App 復原新版的套用：refused。
- **試著推翻**：只影響設了變數又混用新舊版（降版，或 App 與舊 checkout 並用）的人。但出貨後無法補救，修法又很小，所以列 M。
- **起點**：起點版單獨使用沒有這個分歧，是這次造成。
- **最小修法**：位置不同時紀錄寫 `version: 3`，新版接受 1、2、3。已驗證：舊版改成整批拒絕，紀錄留著，之後新版能清乾淨。

### M3 只有部分手寫設定時，提示說只要移除 plugin，照做後提醒是 0 份
- **打破的主張**：照做後工具和提醒各一份。
- **位置**：`packages/agent-setup/src/inspect.ts` 的 `inspectAgentPlugins`。`configured` 只要有任何一筆非 plugin 的項目就成立，手寫的一筆 MCP 也算。
- **重現**：`cases.mjs` 的 `[D]`。
  - 預覽說「不需要變更 App 的設定；只要移除 plugin」。
  - 照做後 hook 是 `missing`，再預覽時 `claude-code` 單位因手寫項目被保留。
  - Codex 只有手寫 hook 時同樣判成 configured。
- **試著推翻**：手寫 MCP 加 plugin 不是主流，但舊文件教過手動註冊。起點版給的說法是「保留一種接法」，不會保證不必重做。
- **最小修法**：刪掉「App 的設定保留，不必重做」與「不需要變更 App 的設定」，兩種狀態都說「移除後再按一次預覽」。

### M4 過期的「復原上次變更」造成重複與孤兒
- **位置**：`packages/agent-setup/src/apply.ts:638`，`undoAgentSetupOperation` 不核對目前的安裝紀錄是不是這份 journal 寫的。
- **重現**：`node $S/work/c2.mjs $S` 第 1 段：App 裝 → App 移除 → 終端機（有變數）裝 → App 按復原。

| | 起點版 | 新版 |
|---|---|---|
| 復原後 | 提醒兩份、MCP 一份 | 提醒兩份、**MCP 兩份** |
| 再移除後 | `~/.claude/settings.json` 留孤兒 | 該檔與 **`~/.claude.json`** 都留孤兒 |

- **起點**：原本就有，這次加重。隨機歷史 seed 30141 也自己找到同一條。
- **最小修法**：安裝紀錄目前的內容不等於 journal 記的「套用後」時拒絕復原。這項沒有試改。Agent 改寫的是別的檔案，不會改安裝紀錄，所以不影響一般復原。

### M5 照著指令移除會失敗，畫面沒有別的出路
- **位置**：`packages/agent-setup/src/plugins.ts` 的 `claudePluginRemoveCommands`，以及卡片與 `docs/plugins.md` 的說明。
- **情境**：`settings.json` 寫著啟用，但這台電腦沒有安裝紀錄（同步 dotfiles、換電腦）。
- **重現**：`bash $S/work/dead.sh $S`
  - `claude plugin uninstall …` → `not found in installed plugins`，exit 1，鍵仍為 `true`。
  - App 繼續顯示同一句，Claude 永遠寫 0 項。
  - `claude plugin disable …` → 成功，之後可以寫入 4 項。
- **起點**：起點版同樣寫 0 項，但沒有給這條行不通的指令。
- **試著推翻**：Codex 沒有這個問題，`codex plugin remove` 對未安裝的也會成功清掉。
- **最小修法**：文字補一句「顯示找不到時改執行 `claude plugin disable <鍵>`」。

### L

| | 發現 | 起點 | 最小修法 |
|---|---|---|---|
| L1 | 部分復原把舊的 `claudeMcpPath` 併回紀錄，之後移除成功但 `~/.claude.json` 留下 server。條件很窄（`[C]`）。位置：`apply.ts` 的 `restoreManifest` | 這次 | 改用 `recordBytes({…, claudeMcpPath: location.claudeMcpPath}, …)`，已驗證 |
| L2 | Codex 的 plugin 表沒有 `enabled` 鍵時，真 Codex 視為啟用並載入，這裡判成沒啟用，不提示而且多寫一份（`[E]`） | 原有 | `enabled !== false` |
| L3 | 指令沒有引號。鍵含 `;` 或 `$(…)` 時，貼到 sh 與 PowerShell 都會執行別的東西；含空白會斷開（`[F]`） | 這次 | 鍵不符 `^[A-Za-z0-9][\w.-]*@[\w.-]+$` 時不給指令 |
| L4 | 變數有頭尾空白時被 `trim()`，真 Claude 不會，所以寫到別的資料夾（`[G]`） | 命令列要讀變數才有 | 刪掉 `.trim()` |
| L5 | 資料夾裡有舊的 `.config.json` 時，真 Claude 用那個檔，這裡仍寫 `.claude.json`（`[I]`） | 原有 | 文件補一句 |
| L6 | plugin 與 App 設定並存時，網頁全部顯示正常，不提 plugin 已停止提供（`web.mts`） | 原有 | `hookSource` 旁帶出 plugin 是否啟用 |
| L7 | 卡片外觀：並存時 Codex 的 MCP 列寫「plugin（已停止提供）」，Claude 寫「桌面 App」；多條指令後的那行以「，」開頭 | 這次 | 改同一規則與標點 |
| L8 | 測試缺口，見第 7、8 項 | 這次 | 補 3～4 個測試 |
| L9 | plugin 裝在自訂資料夾、終端機沒有該變數時，移除指令會失敗。指令沒帶資料夾 | 這次 | 文件補一句，或指令附上資料夾 |

L3 違反任務書第 5 項的字面要求。列 L 是因為真 Claude 拒絕含這些字元的 marketplace 名稱，只有手改設定檔才會出現。

## 逐項結果

**1. 不動壞使用者檔案：通過。**

| 模式 | 段數／步數 | 使用者內容被改 | 重複、殘留或孤兒 |
|---|---|---|---|
| 舊版升級到新版 | 600／6000 | 0 | 0 |
| 只有新版 | 500／5000 | 0 | 0 |
| 新舊交替 | 500／4959 | 0 | 有，歸因到 M2 與 M4 |

- 回滾與中斷恢復都是位元組相同。
- 前兩種模式唯一的失敗是「移除途中當掉，而 App 看到的資料夾與紀錄不同時，恢復被拒」。升級模式中新版 14 次、起點版 1 次；只有新版模式 10 次。與 M1 的復原被拒同一根因。

**2. 新舊版互讀**：新 → 舊有 M2。舊 → 新沒有反例，移除跟著紀錄走，`claude-code` 單位以衝突保留。

**3. App 與命令列看到不同環境**：移除都正確。兩邊看到不同資料夾時，再安裝是整批衝突（M1），不會寫第二份。復原有 M4。卡片會顯示實際使用的資料夾。

**4. 變數怪值**（真 Claude Code 實跑）

| 值 | 結果 |
|---|---|
| 未設、空字串、結尾斜線、不存在、連結、等於 `~/.claude` | 一致 |
| 相對路徑、`~/x` | 真 Claude 相對於目前資料夾；視為沒設是已定案 |
| 指向檔案 | 真 Claude 直接失敗；這裡保留 Claude 兩個單位、照寫 Codex |
| 頭尾空白、只有空白 | 不一致（L4） |
| Windows 純函式 | `C:\x`、`\\srv\s\d`、`//srv/s` 算絕對，`C:x` 不算。`\x` 與 `/c/Users/a` 也算絕對，但沒有磁碟機，會跟著目前磁碟機走 |

官方文件與這次的規則相符：[env-vars](https://code.claude.com/docs/en/env-vars) 說設定、歷史與 plugin 都放在該目錄，[claude-directory](https://code.claude.com/docs/en/claude-directory) 明寫包含 `.claude.json`，[settings](https://code.claude.com/docs/en/settings) 說在設定檔的 `env` 裡要寫絕對路徑。

**文件還說 Claude 的使用者 `settings.json` 的 `env` 也能設這個變數。** 這種設法 App 與命令列都看不到，我沒有實跑。

**5. 八格**
- 「都沒有」「只有 plugin」「只有 App」「並存」四種狀態、兩個 Agent，卡片都正確。預覽與卡片用同一份判斷。
- 多個鍵各列一條指令；停用的不提示。設定檔截斷或有 BOM 時不提示，但也不寫入。
- 一般的鍵在 sh 用真 CLI 跑過，在 PowerShell 7.5.4（Linux）用替身函式確認參數正確。特殊字元見 L3。

**6. 文字**
- 網頁不含指令，只指向桌面 App。
- 狀態頁的警告只影響 Agent 區塊的計數。用 grep 查過，系統匣沒有用到它。
- 截圖中英各 6 張，自動檢查沒有溢出，長指令會換行。我親眼看過 8 張；`1-en`、`3-zh`、`5-en`、`6-en` 只有自動檢查。

**7. 既有斷言**
- `no-command-copy.test.ts`：允許清單多的兩句是指定例外。但它只比對範本，代入 `{commands}` 後的文字不檢查，所以並存那句帶指令也不會被抓到。
- 兩份 golden（加上 `language-zh-TW.txt` 共三份）：變動都是舊 plugin 說法換成新說法，沒有變寬鬆。
- `inspect.test.ts` 刪掉兩個測試後，少了「別的 plugin 前綴不算」「壞掉或不存在的 `config.toml` 回空」「讀取不改檔」。
- doctor 與 plugin 測試由 ok 改成 warning，符合新規則。

**8. 改壞測試**（10 種；跑 agent-setup 全部，加上 desktop-core 與 server 的相關檔）

| 改壞 | 變紅 |
|---|---|
| 1 部分移除的紀錄漏寫 `claudeMcpPath` | **0** |
| 2 `restoreManifest` 不用紀錄位置 | 2 |
| 3 `ownedEntriesFor` 不用紀錄位置 | 1 |
| 4 不去頭尾空白 | 0（正是 L4 的修法） |
| 5 `knownTargetPaths` 固定用 `~/.claude.json` | 1 |
| 6 App 復原不帶資料夾 | **0** |
| 7 App 卡片偵測 plugin 不帶資料夾 | **0** |
| 8 `configured` 只看 MCP | 1 |
| 9 拿掉 `!directoriesChanged` | 0（只多一則訊息，不算漏洞） |
| 10 首次啟動偵測不帶資料夾 | **0** |

6、7、10 在 Electron 主程序，桌面 smoke 也沒有設變數的案例。

**桌面 smoke**：跑了 agents、shell-window、language、desktop 四個 spec，35 passed、2 skipped、1 failed。失敗的是 `desktop.spec.ts:137`，橋接清單少列 `restoreToLocal`；起點的 preload 已有這個方法，測試檔這四個提交沒動，與本次無關。

### #728 驗收清單

| 驗收 | 結果 |
|---|---|
| 升級後說明已停止提供並給步驟，照做後各一份 | **部分做到**。真 CLI 端到端後，兩個 Agent 都是 server 1、Stop 1（`c2.mjs` 第 2 段）。M3 與 M5 的情況沒做到 |
| App 不擅自改動使用者的 plugin 設定 | **做到**。1600 段歷史中使用者內容改動 0 次，內容包含 plugin 鍵 |
| 只有 plugin 才有的能力逐項列出 | 不適用（`docs/plugins.md` 已有表格） |
| 共用程式搬家、`.mcpb`、文件不再叫人安裝 | 不適用 |

## 四問
1. **根因**：
   - M1、M2、M4、L1 是同一個：「項目寫在哪裡」同時由目前的變數、安裝紀錄與 journal 決定，三者沒有以紀錄為準。
   - M3、M5 是提示只看「鍵在不在」，沒有確認照做後會到達什麼狀態。
2. **同類**：見下節。`CODEX_HOME` 有同樣形狀，已另開。
3. **公式**：
   - 移除、復原、恢復的位置 = 紀錄裡的位置，不看目前變數。
   - 可以復原 = 目前紀錄的內容 = journal 記的套用後內容。
   - 不必重做 = MCP 與 hook 都由 App 管理。
4. **有沒有動測試**：沒有動既有測試，也沒有動產品檔。修法只在暫存複本試過：M1 的復原部分、M2、L1 三處一起套用後，agent-setup 測試 701 passed、28 skipped；新舊交替 250 段只剩 M4 那一條。套用後沒有重跑另外兩種模式。

## 同類
```sh
git grep -nE "claudeMcpPath|claudeConfigDirectory" 5059c4ca -- packages/agent-setup/src apps/desktop/src apps/server/src
git grep -nE "homeDirectory: (home|homedir)|CLAUDE_CONFIG_DIR" 5059c4ca -- apps packages scripts ':!*.md'
git grep -n "directoriesChanged" 5059c4ca -- packages/agent-setup/src
```
- 桌面 `agents.ts` 的檢查、復原、恢復呼叫都已帶資料夾，沒有找到漏改的地方。
- `directoriesChanged` 的 Codex 那一半有相同的整批行為，屬於另開的 `CODEX_HOME`。
- `journalPathsAreOurs` 由復原與中斷恢復共用，修一處兩邊都好。

## 主張分級

| 主張 | 結果 |
|---|---|
| 啟用中的 plugin 判斷 | Claude 成立；Codex 缺 `enabled` 鍵時不成立（L2） |
| 八格一致 | 卡片與預覽成立；網頁並存時不提示（L6）；部分手寫時指示錯（M3） |
| plugin 設定位元組不變 | 成立（實測） |
| Claude 設定目錄的公式 | 成立，頭尾空白除外（L4） |
| MCP 檔位置的公式 | 成立，`.config.json` 除外（L5） |
| 寫入、檢查、移除、復原同一位置 | 寫入、檢查、移除成立；復原不成立（M1、M4、L1） |
| 換位置不留孤兒、不重複 | 升級與只用新版沒有反例；混用舊版（M2）、過期復原（M4）不成立 |

## 反例嘗試
試過但沒有打破：
- 中途失敗與當掉後恢復，都還原成原來的位元組。
- 變數在五種值之間來回切換後移除，沒有孤兒。
- 結尾斜線與無斜線判成同一處；變數指向檔案時沒有誤寫。
- Claude 的啟用值是陣列時，真 Claude 不載入，與這裡一致。
- marketplace 來源資料夾不見時，移除指令仍然成功。

測試器早期有過 ENOENT 假警報，是我自己沒重建資料夾造成的，已修正重跑，上面的數字都是重跑後的。

## 與前例的差異
沿用已定案的設計，沒有另做比較。

## 前例搜尋紀錄
沿用。

## 未查
- Windows 與 macOS 實機；PowerShell 只在 Linux 上用替身函式跑。
- 使用者 `settings.json` 的 `env` 裡設 `CLAUDE_CONFIG_DIR` 的情況。
- 其餘桌面 smoke（change-port、crash-recovery、first-run、restore、performance 等）與完整套件。
- M1 的拆分、M3、M4、M5 的修法沒有實作驗證。
- 沒有逐字比對 `pnpm check` 在八格的輸出，只看了它的 golden 與網頁用的同一份檢查結果。

## 重現程式全文

<details><summary><code>cases.mjs</code>（M1～M3、L1～L5）：<code>node $S/work/cases.mjs $S/new $S/old</code></summary>

```js
// node cases.mjs <newRoot> <oldRoot>
import fs from "node:fs";import path from "node:path";import{pathToFileURL}from"node:url";
const{join}=path;const[,,nr,or]=process.argv;const load=r=>import(pathToFileURL(join(r,"packages/agent-setup/dist/index.js")).href);const N=await load(nr),O=await load(or);
let t=0;function world(){const root=fs.mkdtempSync(join(process.env.FZ_TMP,"c-"));const home=join(root,"home"),D=join(root,"claude-dir");fs.mkdirSync(join(home,".codex"),{recursive:true});fs.mkdirSync(join(root,"rt/bin"),{recursive:true});
 const shim=join(root,"rt/bin/work-intelligence-launcher");fs.writeFileSync(shim,"#!/bin/sh\n",{mode:0o755});const sk=join(root,"S.md");fs.writeFileSync(sk,"# s\n");
 const base=()=>({homeDirectory:home,repositoryRoot:home,platform:"linux",language:"zh-TW",now:new Date(Date.UTC(2026,0,1)+1000*++t)});
 const app=(x={})=>({...base(),target:{kind:"launcher",shimPath:shim,skillSourcePath:sk},...x});
 return{root,home,D,sk,base,app,journal:N.agentSetupJournalPath(home),show:s=>String(s).replaceAll(root,"…")}}
const servers=p=>fs.existsSync(p)?Object.keys(JSON.parse(fs.readFileSync(p)).mcpServers??{}):"(無檔)";
const tx=(L,w,p)=>p.conflicts.length?"整批衝突":L.applyAgentSetupTransaction(p,{journalPath:w.journal}).outcome;
{console.log("\n[A] 舊版 App 裝好(看不到變數的寫法)→新版 App 看得到同一個、從未改過的 CLAUDE_CONFIG_DIR");
 for(const[n,L]of[["起點版",O],["新版",N]]){const w=world();const loc=L===N?{claudeConfigDirectory:w.D}:{};
 console.log(" 舊版安裝:",tx(O,w,O.createAgentSetupPlan(w.app())));fs.writeFileSync(w.sk,"# s v2\n");
 const p=L.createAgentSetupPlan(w.app(loc));console.log(` ${n} 更新預覽: 整批衝突=`,p.conflicts," 要寫的檔=",p.mutations.length);
 const c=L.createAgentSetupPlan(w.app({...loc,agents:["codex"]}));console.log(` ${n} 只更新 Codex: `,tx(L,w,c));
 const u=L.undoAgentSetupOperation(w.journal,{homeDirectory:w.home,...loc});console.log(` ${n} 復原: `,u.status,u.code??"");
 }
 for(const[n,L]of[["起點版",O],["新版",N]]){const w=world();const loc=L===N?{claudeConfigDirectory:w.D}:{};tx(O,w,O.createAgentSetupPlan(w.app()));
 console.log(` ${n} 移除:`,tx(L,w,L.createAgentSetupPlan({...w.base(),...loc},"uninstall")));const u=L.undoAgentSetupOperation(w.journal,{homeDirectory:w.home,...loc});console.log(` ${n} 復原剛才的移除:`,u.status,u.code??"","~/.claude.json=",servers(join(w.home,".claude.json")))}}
{console.log("\n[B] 新版寫的紀錄交給起點版");const w=world();const loc={claudeConfigDirectory:w.D};tx(N,w,N.createAgentSetupPlan(w.app(loc)));
 const p=O.createAgentSetupPlan(w.base(),"uninstall");console.log(" 起點版 App 移除:",tx(O,w,p),"保留單位=",O.keptUnits(p).length,"安裝紀錄還在=",fs.existsSync(join(w.home,".work-intelligence-agent-setup.json")),"D/.claude.json=",servers(join(w.D,".claude.json")));
 const q=N.createAgentSetupPlan({...w.base(),...loc},"uninstall");console.log(" 之後新版再移除:",q.actions," D/.claude.json=",servers(join(w.D,".claude.json")));
 const w2=world(),l2={claudeConfigDirectory:w2.D};tx(N,w2,N.createAgentSetupPlan(w2.app(l2)));console.log(" 起點版命令列(有變數)再安裝:",tx(O,w2,O.createAgentSetupPlan(w2.app(l2))),"~/.claude.json=",servers(join(w2.home,".claude.json")),"D=",servers(join(w2.D,".claude.json")));
 const r=N.createAgentSetupPlan({...w2.base(),...l2},"uninstall");console.log(" 再換新版移除:",tx(N,w2,r),"~=",servers(join(w2.home,".claude.json")),"D=",servers(join(w2.D,".claude.json")));
 const w3=world(),l3={claudeConfigDirectory:w3.D};tx(N,w3,N.createAgentSetupPlan(w3.app(l3)));const u=O.undoAgentSetupOperation(w3.journal,{homeDirectory:w3.home});console.log(" 起點版 App 復原新版的套用:",u.status,u.code)}
{console.log("\n[C] 部分復原把舊的 claudeMcpPath 併回紀錄");const w=world();const E={claudeConfigDirectory:join(w.home,".claude")};
 console.log(" 1 變數=~/.claude，只設 Codex:",tx(N,w,N.createAgentSetupPlan(w.app({...E,agents:["codex"]}))));const man=join(w.home,".work-intelligence-agent-setup.json");console.log("   紀錄 claudeMcpPath=",w.show(JSON.parse(fs.readFileSync(man)).claudeMcpPath));
 console.log(" 2 沒有變數，設 Claude:",tx(N,w,N.createAgentSetupPlan(w.app({agents:["claude-code"]}))),"紀錄=",JSON.parse(fs.readFileSync(man)).claudeMcpPath);
 const cj=join(w.home,".claude.json");const j=JSON.parse(fs.readFileSync(cj));j.mcpServers["work-intelligence"].args.push("--mine");fs.writeFileSync(cj,JSON.stringify(j,null,2)+"\n");
 const u=N.undoAgentSetupOperation(w.journal,{homeDirectory:w.home});console.log(" 3 使用者改過 MCP 後復原:",u.status,u.manualRepairPath&&w.show(u.manualRepairPath));
 const m=fs.existsSync(man)&&JSON.parse(fs.readFileSync(man));console.log("   紀錄 claudeMcpPath=",w.show(m.claudeMcpPath),"有 claudeMcp=",m.components?.some(c=>c.id==="claudeMcp"));
 const jj=JSON.parse(fs.readFileSync(cj));jj.mcpServers["work-intelligence"].args.pop();fs.writeFileSync(cj,JSON.stringify(jj,null,2)+"\n");
 console.log(" 4 使用者改回來，再移除:",tx(N,w,N.createAgentSetupPlan(w.base(),"uninstall")),"~/.claude.json=",servers(cj),"紀錄還在=",fs.existsSync(man))}
{console.log("\n[D] 只有部分自有設定時的『兩者並存』");const w=world();const S=join(w.home,".claude/settings.json");fs.mkdirSync(join(w.home,".claude"));fs.writeFileSync(S,JSON.stringify({enabledPlugins:{"work-intelligence@worklog-ai":true}}));fs.writeFileSync(join(w.home,".claude.json"),JSON.stringify({mcpServers:{"work-intelligence":{command:"node",args:["/old/apps/mcp/dist/index.js"]}}}));
 const f=N.inspectAgentPlugins(w.base())["claude-code"];console.log(" configured=",f.configured,N.createAgentSetupPlan(w.app()).notes);fs.writeFileSync(S,JSON.stringify({enabledPlugins:{}}));console.log(" 照做後：hook=",N.inspectAgentHooks(w.base())["claude-code"].state,"預覽要寫=",N.createAgentSetupPlan(w.app()).mutations.map(m=>w.show(m.path)),"保留=",N.keptUnits(N.createAgentSetupPlan(w.app())).map(u=>u.id));
 const w2=world();fs.writeFileSync(w2.home+"/.codex/config.toml",'[plugins."work-intelligence@a"]\nenabled = true\n');fs.writeFileSync(w2.home+"/.codex/hooks.json",JSON.stringify({hooks:{Stop:[{hooks:[{type:"command",command:"node /old/apps/mcp/dist/codex-finalize-reminder.js"}]}]}}));console.log(" codex 只有手寫 hook, configured=",N.inspectAgentPlugins(w2.base()).codex.configured)}
{console.log("\n[E] 真的 Codex 視為啟用、這裡視為沒有：缺 enabled 鍵");for(const[n,L]of[["起點版",O],["新版",N]]){const w=world();fs.writeFileSync(w.home+"/.codex/config.toml",'[plugins."work-intelligence@worklog-ai"]\n');console.log(` ${n}:`,L.codexPluginEnabled({plugins:{"work-intelligence@worklog-ai":{}}}),tx(L,w,L.createAgentSetupPlan(w.app({agents:["codex"]}))),"config.toml 有 mcp_servers=",/mcp_servers/.test(fs.readFileSync(w.home+"/.codex/config.toml","utf8")))}}
{console.log("\n[F] 指令引號");const w=world();fs.mkdirSync(join(w.home,".claude"));const keys=["work-intelligence@a b","work-intelligence@x; touch PWNED","work-intelligence@$(touch PWNED2)","work-intelligence@it's","work-intelligence@l\nrm x"];fs.writeFileSync(join(w.home,".claude/settings.json"),JSON.stringify({enabledPlugins:Object.fromEntries(keys.map(k=>[k,true]))}));const c=N.inspectAgentPlugins(w.base())["claude-code"].commands;console.log(c);
 const{execFileSync}=await import("node:child_process");const b=join(w.root,"b");fs.mkdirSync(b);fs.writeFileSync(join(b,"claude"),'#!/bin/sh\nprintf "[%s]" "$@"; echo\n',{mode:0o755});for(const x of c.slice(0,3))try{console.log("  sh→",execFileSync("sh",["-c",x],{cwd:b,env:{PATH:b+":/usr/bin:/bin"}}).toString().trim())}catch(e){console.log("  sh→ 失敗")}console.log("  產生的檔案:",fs.readdirSync(b))
 const w2=world();fs.writeFileSync(w2.home+"/.codex/config.toml",'[plugins."work-intelligence@x; touch P"]\nenabled = true\n');console.log(N.inspectAgentPlugins(w2.base()).codex.commands)}
{console.log("\n[G] claudeLocation");for(const v of["","  "," /a","/a ","/a/","~","~/x","rel","C:\\x","\\\\srv\\s"])console.log(" ",JSON.stringify(v),JSON.stringify(N.claudeLocation({CLAUDE_CONFIG_DIR:v})));const{win32}=path;for(const v of["C:\\x","C:x","\\x","\\\\srv\\s\\d","//srv/s","/c/Users/a"])console.log("  win32.isAbsolute",v,win32.isAbsolute(v),"resolve→",win32.resolve(v))}
{console.log("\n[H] 連結到 ~/.claude 與結尾斜線、大小寫");const w=world();const ln=join(w.root,"ln");fs.mkdirSync(join(w.home,".claude"));fs.symlinkSync(join(w.home,".claude"),ln);tx(N,w,N.createAgentSetupPlan(w.app()));const p=N.createAgentSetupPlan(w.app({claudeConfigDirectory:ln}));console.log(" 沒變數裝→變數=連結:",p.conflicts.length?"整批衝突":"可",);const w2=world();tx(N,w2,N.createAgentSetupPlan(w2.app({claudeConfigDirectory:w2.D+"/"})));console.log(" 結尾斜線裝→無斜線:",N.createAgentSetupPlan(w2.app({claudeConfigDirectory:w2.D})).conflicts.length?"衝突":"一致")
 const w3=world();fs.writeFileSync(w3.D,"file");const q=N.createAgentSetupPlan(w3.app({claudeConfigDirectory:w3.D}));console.log(" 變數指向檔案:",q.conflicts.length?"整批":"", N.keptUnits(q).map(u=>[u.id,w3.show(u.conflicts[0])]),tx(N,w3,q))}
{console.log("\n[I] .config.json 舊位置");const w=world();fs.mkdirSync(w.D);fs.writeFileSync(join(w.D,".config.json"),"{}");tx(N,w,N.createAgentSetupPlan(w.app({claudeConfigDirectory:w.D})));console.log(" 寫入檔:",fs.readdirSync(w.D))}
{console.log("\n[J] 壞掉／讀不到的設定檔");const w=world();fs.mkdirSync(join(w.home,".claude"));for(const[n,b]of[["截斷",'{"enabledPlugins":{"work-intelligence@a":true}'],["BOM",'\ufeff{"enabledPlugins":{"work-intelligence@a":true}}'],["陣列值",'{"enabledPlugins":{"work-intelligence@a":["1"]}}']]){fs.writeFileSync(join(w.home,".claude/settings.json"),b);const p=N.createAgentSetupPlan(w.app({agents:["claude-code"]}));console.log(" ",n,N.inspectAgentPlugins(w.base())["claude-code"].commands,"保留",N.keptUnits(p).map(u=>u.id),"寫",p.mutations.length)}}
```
</details>

<details><summary><code>c2.mjs</code>（M4 與真 CLI 端到端）：<code>node $S/work/c2.mjs $S</code></summary>

`$S/pl/market` 是合成 marketplace：名稱 `worklog-ai`，內含名為 `work-intelligence` 的 plugin。

```js
import fs from "node:fs";import path from "node:path";import{execFileSync}from"node:child_process";const{join}=path;const S=process.argv[2];const N=await import(join(S,"new/packages/agent-setup/dist/index.js")),O=await import(join(S,"old/packages/agent-setup/dist/index.js"));
// 1. journal 之後由命令列在別的資料夾重裝，再按復原
for(const[n,L]of[["起點版",O],["新版",N]]){const r=fs.mkdtempSync(join(S,"fz/j-")),h=join(r,"h"),D=join(r,"D"),sh=join(r,"rt/bin/work-intelligence-launcher");fs.mkdirSync(join(h,".codex"),{recursive:true});fs.mkdirSync(join(r,"rt/bin"),{recursive:true});fs.writeFileSync(sh,"#!/bin/sh\n",{mode:0o755});fs.writeFileSync(join(r,"S"),"x");let t=0;const o=x=>({homeDirectory:h,repositoryRoot:h,platform:"linux",language:"zh-TW",now:new Date(1e12+ ++t*1000),target:{kind:"launcher",shimPath:sh,skillSourcePath:join(r,"S")},...x});const J=L.agentSetupJournalPath(h);
L.applyAgentSetupTransaction(L.createAgentSetupPlan(o()),{journalPath:J});L.applyAgentSetupTransaction(L.createAgentSetupPlan({...o(),target:undefined},"uninstall"),{journalPath:J});L.applyAgentSetupPlan(L.createAgentSetupPlan(o({claudeConfigDirectory:D})));const u=L.undoAgentSetupOperation(J,{homeDirectory:h});
const has=p=>fs.existsSync(p)&&/work-intelligence/.test(fs.readFileSync(p,"utf8"));console.log(n,"App 裝→App 移除→終端機(D)裝→App 復原:",u.status,{"~/.claude.json":has(join(h,".claude.json")),"~/.claude/settings":has(join(h,".claude/settings.json")),"D/.claude.json":has(join(D,".claude.json")),"D/settings":has(join(D,"settings.json"))},"紀錄資料夾",JSON.parse(fs.readFileSync(join(h,".work-intelligence-agent-setup.json"))).claudeConfigDirectory?.replace(r,"…"));
L.applyAgentSetupPlan(L.createAgentSetupPlan({...o(),target:undefined},"uninstall"));console.log("  再移除後:",{"~/.claude.json":has(join(h,".claude.json")),"~/.claude/settings":has(join(h,".claude/settings.json")),"D/.claude.json":has(join(D,".claude.json")),"D/settings":has(join(D,"settings.json"))})}
// 2. 真 CLI：plugin → 照卡片移除 → App 套用 → 各一份
{const r=join(S,"e2e-"+Date.now()),h=join(r,"h");fs.mkdirSync(h,{recursive:true});const env={PATH:process.env.PATH,HOME:h},run=(c)=>execFileSync("sh",["-c",c],{env:{...env,PATH:join(S,"cli/node_modules/.bin")+":"+env.PATH},stdio:["ignore","pipe","pipe"],timeout:40000}).toString();
run(`claude plugin marketplace add ${S}/pl/market && claude plugin install work-intelligence@worklog-ai && codex plugin marketplace add ${S}/new && codex plugin add work-intelligence@worklog-ai`);
const sh=join(r,"rt/bin/work-intelligence-launcher");fs.mkdirSync(path.dirname(sh),{recursive:true});fs.writeFileSync(sh,"#!/bin/sh\n",{mode:0o755});fs.writeFileSync(join(r,"S"),"x");const o={homeDirectory:h,repositoryRoot:h,platform:"linux",language:"zh-TW",target:{kind:"launcher",shimPath:sh,skillSourcePath:join(r,"S")}};
const p=N.inspectAgentPlugins(o);console.log("真 CLI 偵測",JSON.stringify(p));for(const a of Object.values(p))for(const c of a.commands)run(c);console.log("移除後偵測",JSON.stringify(N.inspectAgentPlugins(o)));console.log("套用",N.applyAgentSetupPlan(N.createAgentSetupPlan(o)).applied);
const cj=JSON.parse(fs.readFileSync(join(h,".claude.json"))),st=JSON.parse(fs.readFileSync(join(h,".claude/settings.json")));console.log("claude server",Object.keys(cj.mcpServers),"Stop",st.hooks.Stop.length,"codex:",run("codex mcp list 2>/dev/null").trim().split("\n").length-1,"Stop",JSON.parse(fs.readFileSync(join(h,".codex/hooks.json"))).hooks.Stop.length)}
```
</details>

<details><summary><code>dead.sh</code>（M5）：<code>bash $S/work/dead.sh $S</code></summary>

```sh
# dead.sh <S>：設定檔寫啟用，但這台電腦沒有 plugin 的安裝紀錄（同步 dotfiles、換電腦）
S=$1; H=$(mktemp -d "$S/fz/d-XXXX"); mkdir -p $H/.claude $H/.codex
echo '{"enabledPlugins":{"work-intelligence@worklog-ai":true}}' > $H/.claude/settings.json
C="env -i PATH=$PATH HOME=$H $S/cli/node_modules/.bin/claude"
show(){ for v in old new; do node --input-type=module -e '
const A=await import(process.argv[1]+"/packages/agent-setup/dist/index.js");const h=process.argv[2];
const p=A.createAgentSetupPlan({homeDirectory:h,repositoryRoot:h,platform:"linux",language:"zh-TW",agents:["claude-code"],target:{kind:"launcher",shimPath:h+"/bin/work-intelligence-launcher",skillSourcePath:h+"/S.md"}});
console.log("  ",process.argv[3],"要寫",p.mutations.length,"整批衝突",p.conflicts.length,p.notes)' $S/$v $H $v; done; }
mkdir $H/bin; printf '#!/bin/sh\n' > $H/bin/work-intelligence-launcher; chmod +x $H/bin/work-intelligence-launcher; echo x > $H/S.md
show; echo "> uninstall"; $C plugin uninstall work-intelligence@worklog-ai; echo "exit=$?"; cat $H/.claude/settings.json; show
echo "> disable"; $C plugin disable work-intelligence@worklog-ai; echo "exit=$?"; cat $H/.claude/settings.json; show
```
</details>

<details><summary><code>fuzz.mjs</code>（第 1、2 項）：<code>node $S/work/fuzz.mjs $S/new $S/old 30000 250 mixed</code>（模式另有 <code>upgrade</code>、<code>newonly</code>）</summary>

```js
// node fuzz.mjs <newRoot> <oldRoot> <seedStart> <count> <mode: upgrade|mixed|newonly>
import fs from "node:fs"; import path from "node:path"; import os from "node:os"; import {pathToFileURL} from "node:url";
const [,, newRoot, oldRoot, s0, cnt, mode] = process.argv;
const load = (r) => import(pathToFileURL(path.join(r,"packages/agent-setup/dist/index.js")).href);
const N = await load(newRoot), O = await load(oldRoot);
const {join,dirname} = path;
function rng(seed){let a=seed>>>0;return()=>{a=(a+0x6D2B79F5)|0;let t=Math.imul(a^(a>>>15),1|a);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296}}
const WI=/finalize|work-intelligence(-|\.)?/;
const isWiCmd=(h)=>typeof h?.command==="string"&&/finalize-reminder|launcher\.sh|bin\/work-intelligence|hook (claude|codex)/.test(h.command);
function tree(root){const m=new Map();const w=(d)=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=join(d,e.name);e.isDirectory()?w(p):m.set(p,{b:fs.readFileSync(p),mode:fs.statSync(p).mode})}};w(root);return m}
function restore(root,m){fs.rmSync(root,{recursive:true,force:true});fs.mkdirSync(join(root,"home",".codex"),{recursive:true});for(const[p,{b,mode}]of m){fs.mkdirSync(dirname(p),{recursive:true});fs.writeFileSync(p,b,{mode})}}
function wiOf(p){ // {mcp, stop, any, userText}
  if(!fs.existsSync(p))return{mcp:0,stop:0,any:0,user:"{}"};const t=fs.readFileSync(p,"utf8");
  if(p.endsWith(".toml")){const has=/^\[mcp_servers\.work-intelligence\]/m.test(t);const user=t.replace(/^\[mcp_servers\.work-intelligence\]\n(?:(?!\[).*\n?)*/m,"").replace(/\n+/g,"\n").trim();return{mcp:+has,stop:0,any:+has,user}}
  const j=JSON.parse(t);let mcp=0,stop=0,any=0;
  if(j.mcpServers&&"work-intelligence" in j.mcpServers){mcp++;any++;delete j.mcpServers["work-intelligence"];if(!Object.keys(j.mcpServers).length)delete j.mcpServers}
  for(const ev of Object.keys(j.hooks??{})){j.hooks[ev]=j.hooks[ev].map(g=>({...g,hooks:g.hooks.filter(h=>{const w=isWiCmd(h);if(w){any++;if(ev==="Stop")stop++}return!w})})).filter(g=>g.hooks.length);if(!j.hooks[ev].length)delete j.hooks[ev]}
  if(j.hooks&&!Object.keys(j.hooks).length)delete j.hooks;
  if(j.mcpServers&&!Object.keys(j.mcpServers).length)delete j.mcpServers;
  return{mcp,stop,any,user:JSON.stringify(j)}}
const fails=new Map();let steps=0,done=0;const stat={};
for(let seed=+s0;seed<+s0+ +cnt;seed++){
  const r=rng(seed*7919+13),pick=(a)=>a[Math.floor(r()*a.length)],chance=(p)=>r()<p;
  const root=fs.mkdtempSync(join(process.env.FZ_TMP??os.tmpdir(),"fz-"));const home=join(root,"home"),D1=join(root,"d1"),D2=join(root,"d2"),RT=join(root,"rt");
  const world=join(root); fs.mkdirSync(join(home,".codex"),{recursive:true});fs.mkdirSync(join(RT,"bin"),{recursive:true});
  const shim=join(RT,"bin","work-intelligence-launcher");
  const skillN=join(RT,"SKILL-new.md"),skillO=join(RT,"SKILL-old.md");
  const shimName=process.env.SHIM;const shimPath=join(RT,"bin",shimName);fs.writeFileSync(shimPath,"#!/bin/sh\n",{mode:0o755});fs.writeFileSync(skillN,"# new\n");fs.writeFileSync(skillO,"# old\n");
  // checkout build
  const repo=join(root,"repo");fs.mkdirSync(join(repo,"apps/mcp/dist"),{recursive:true});fs.mkdirSync(join(repo,".agents/skills/work-intelligence"),{recursive:true});fs.writeFileSync(join(repo,".agents/skills/work-intelligence/SKILL.md"),"# repo\n");
  for(const f of["index.js","launcher.js","finalize-reminder.js","codex-finalize-reminder.js"])fs.writeFileSync(join(repo,"apps/mcp/dist",f),"//\n");
  const cdirs={home:join(home,".claude"),D1,D2};
  const files=[join(home,".claude.json"),...Object.values(cdirs).flatMap(d=>[join(d,".claude.json"),join(d,"settings.json")]),join(home,".codex/hooks.json"),join(home,".codex/config.toml")];
  const claudeF=files.slice(0,7),codexF=files.slice(7);
  const wj=(p,v)=>{fs.mkdirSync(dirname(p),{recursive:true});fs.writeFileSync(p,JSON.stringify(v,null,2)+"\n")};
  const rj=(p)=>fs.existsSync(p)?JSON.parse(fs.readFileSync(p,"utf8")):{};
  // user seeds
  for(const f of claudeF)if(chance(.4))wj(f,f.endsWith("settings.json")?{theme:"x"+Math.floor(r()*99),hooks:{Stop:[{hooks:[{type:"command",command:"echo mine"}]}]}}:{numStartups:3,mcpServers:{other:{command:"o",args:["1"]}}});
  if(chance(.6))fs.writeFileSync(join(home,".codex/config.toml"),'model = "m"\n');
  const user=()=>Object.fromEntries(files.map(f=>[f,wiOf(f).user]));
  let env=undefined;let expect=user();const log=[];const journal=join(home,".work-intelligence-agent-setup.journal.json"),man=join(home,".work-intelligence-agent-setup.json");
  let tampered=false,lastKept=[],lastPlugin=false,lastAgents=true,newSeen=false;const upAt=mode==="newonly"?0:Math.floor(r()*6)+1;
  const envs=[undefined,D1,D2,join(home,".claude"),D1+"/"];
  const cc=(L,e)=>L===N?N.claudeLocation(e?{CLAUDE_CONFIG_DIR:e}:{}):(e?{claudeConfigDirectory:e}:{});
  const bad=(k,x="")=>{const key=k;if(!fails.has(key))fails.set(key,{n:0,ex:[]});const f=fails.get(key);f.n++;if(f.ex.length<3)f.ex.push({seed,x:String(x).slice(0,300),log:log.slice(-9).join(" | ")})};
  const strip=(s)=>s.replaceAll(root,"");
  let t=0;
  for(let i=0;i<10;i++){steps++;
    const L=mode==="newonly"?N:mode==="upgrade"?(i>=upAt?N:O):(chance(.5)?N:O);const v=L===N?"N":"O";
    const appEnv=chance(.5)?env:undefined; // App opened from the desktop, or with the variable
    const appLoc=L===N?cc(N,appEnv):{};
    const now=new Date(Date.UTC(2026,0,1)+(++t)*1000);
    const cliOpt={homeDirectory:home,repositoryRoot:repo,platform:"linux",language:"en-US",now,...cc(L,env)};
    const appOpt=(adopt,agents)=>({homeDirectory:home,...appLoc,repositoryRoot:adopt?repo:home,platform:"linux",language:"en-US",now,target:{kind:"launcher",shimPath,skillSourcePath:L===N?skillN:skillO},appDatabasePath:join(home,"db.sqlite"),...(agents?{agents}:{}),...(adopt?{adopt:{repositoryRoots:[repo]}}:{})});
    const act=pick(["cliI","appI","appI","appA","cliR","appR","undo","undo","env","env","plug","edit","edit","crash","rb"]);
    const before=user();const es=(e)=>e?strip(e):"-";
    log.push(`${v}:${act}(term=${es(env)},app=${es(appEnv)})`);
    const run=(plan,app,opt={})=>{lastKept=L.keptUnits(plan).map(u=>u.id);lastPlugin=plan.notes.some(n=>/claude plugin/.test(n));lastAgents=plan.units.some(u=>u.id==="claude-code");if(plan.conflicts.length)return"conflict";return app?L.applyAgentSetupTransaction(plan,{journalPath:journal,...opt}).outcome:(L.applyAgentSetupPlan(plan).applied?"committed":"failed")};
    let res="",removed=false;
    try{
      if(act==="cliI")res=run(L.createAgentSetupPlan(cliOpt,"install"),false);
      else if(act==="cliR"){const p=L.createAgentSetupPlan(cliOpt,"uninstall");res=run(p,false);removed=res==="committed"&&!L.keptUnits(p).length}
      else if(act==="appI"||act==="appA"){res=run(L.createAgentSetupPlan(appOpt(act==="appA",pick([undefined,undefined,["codex"],["claude-code"]])),"install"),true)}
      else if(act==="appR"){const{target,...o}=appOpt(false);const p=L.createAgentSetupPlan({...o,appDatabasePath:undefined},"uninstall");res=run(p,true);removed=res==="committed"&&!L.keptUnits(p).length}
      else if(act==="rb"){const p=L.createAgentSetupPlan(appOpt(false),"install");const k=Math.floor(r()*Math.max(1,p.mutations.length));const b4=tree(root);res=run(p,true,{afterWrite:(_m,ix)=>{if(ix===k)throw new Error("x")}});if(res==="rolled-back"){const af=tree(root);for(const f of files){const a=b4.get(f)?.b?.toString(),b=af.get(f)?.b?.toString();if(a!==b)bad("rollback-not-bytes",f)}}}
      else if(act==="crash"){const rem=chance(.4);const{target,...o}=appOpt(false);const p=rem?L.createAgentSetupPlan({...o,appDatabasePath:undefined},"uninstall"):L.createAgentSetupPlan(appOpt(false),"install");if(!p.conflicts.length&&p.mutations.length){const k=Math.floor(r()*p.mutations.length);let snap;const orig=tree(root);L.applyAgentSetupTransaction(p,{journalPath:journal,afterWrite:(_m,ix)=>{if(ix===k)snap=tree(root)}});if(snap){restore(root,snap);const rec=L.recoverAgentSetupJournal(journal,{homeDirectory:home,...appLoc});res=(rem?"rm:":"in:")+rec.status+(rec.code??"");if(rec.status==="recovered"){for(const f of files){const a=orig.get(f)?.b?.toString(),b=fs.existsSync(f)?fs.readFileSync(f,"utf8"):undefined;if(a!==b)bad("recover-not-bytes",f)}}else bad(`${v} crash recovery ${res} same-env`+(rem?"":" install"),p.mutations.map(m=>strip(m.path)))}}}
      else if(act==="undo"){const u=L.undoAgentSetupOperation(journal,{homeDirectory:home,...appLoc});res=u.status+(u.code??"");}
      else if(act==="env")env=pick(envs);
      else if(act==="plug"){const d=pick(Object.values(cdirs)),f=join(d,"settings.json");if(chance(.7)){const j=rj(f);const k="work-intelligence@"+pick(["a","b"]);j.enabledPlugins={...(j.enabledPlugins??{}),[k]:chance(.4)};wj(f,j)}else{const c=join(home,".codex/config.toml");let x=fs.existsSync(c)?fs.readFileSync(c,"utf8"):"";x=x.replace(/\n?\[plugins\."work-intelligence@a"\]\nenabled = \w+\n/,"");if(chance(.6))x+=`\n[plugins."work-intelligence@a"]\nenabled = ${chance(.4)}\n`;fs.mkdirSync(dirname(c),{recursive:true});fs.writeFileSync(c,x)}}
      else if(act==="edit"){const f=pick(files);if(f.endsWith(".toml"))fs.mkdirSync(dirname(f),{recursive:true}),fs.appendFileSync(f,`\n[u${t}]\nk = ${t}\n`);else{const j=rj(f);if(chance(.12)&&j.mcpServers?.["work-intelligence"]){delete j.mcpServers["work-intelligence"];}else j["u"+t]=t;wj(f,j)}}
    }catch(e){bad("throw "+act+" "+e.message.slice(0,80).replaceAll(root,""),e.stack);res="throw"}
    log[log.length-1]+=`=${res}`;stat[act+"="+res]=(stat[act+"="+res]??0)+1;
    if(L===N&&mode==="mixed")newSeen=true;
    const u=user();
    if(!["env","plug","edit"].includes(act)){for(const f of files){const a=before[f],b=u[f];
       if(a!==b&&!(a==="{}"&&b==="")&&!(a===""&&b==="{}"))bad(`${v} user content changed by ${act}`,strip(f)+" "+a+" => "+b)}}
    const sum=(fs_,k)=>fs_.reduce((n,f)=>n+wiOf(f)[k],0);
    const c={cm:sum(claudeF,"mcp"),cs:sum(claudeF,"stop"),xm:sum(codexF,"mcp"),xs:sum(codexF,"stop")};
    if(c.cm>1)bad(`${v} claude mcp>1 (all places)`,claudeF.filter(f=>wiOf(f).mcp).map(strip));if(c.cs>1)bad(`${v} claude stop>1`);if(c.xm>1)bad(`${v} codex mcp>1`);if(c.xs>1)bad(`${v} codex stop>1`);
    if(removed&&files.some(f=>wiOf(f).any))bad(`${v} leftovers after ${act}`,files.filter(f=>wiOf(f).any).map(strip));
    if(removed&&fs.existsSync(man))bad(`${v} manifest left after full removal`);
    if(L===N&&["cliI","appI"].includes(act)&&res==="committed"&&!tampered){const e=act==="cliI"?env:appEnv;const truth=e?join(path.resolve(e),".claude.json"):join(home,".claude.json");const set=join(e?path.resolve(e):join(home,".claude"),"settings.json");
      const m=claudeF.filter(f=>wiOf(f).mcp),h=claudeF.filter(f=>wiOf(f).stop);const kept=lastKept;if(!kept.includes("claude-code")&&!lastPlugin&&lastAgents){if(m.length!==1||m[0]!==truth)bad("installed MCP not where Claude reads",m.map(strip));if(h.length!==1||h[0]!==set)bad("installed hook not where Claude reads",h.map(strip))}}
    // orphan oracle: a removal by the new version, under any variable, takes everything out
    {const snap=tree(root);const p=N.createAgentSetupPlan({homeDirectory:home,repositoryRoot:home,platform:"linux",language:"en-US",now:new Date(Date.UTC(2027,0,1)),...cc(N,pick(envs))},"uninstall");
     if(!p.conflicts.length&&!N.keptUnits(p).length){N.applyAgentSetupPlan(p);const left=files.filter(f=>wiOf(f).any);if(left.length){bad(`orphan after ${v}:${act}`,left.map(strip)+" rec="+(snap.get(man)?.b.toString().replaceAll(root,"").slice(0,170)??"none").replace(/\s+/g," "));restore(root,snap);break}}
     restore(root,snap)}
  }
  fs.rmSync(root,{recursive:true,force:true});done++;
}
console.log(JSON.stringify({mode,histories:done,steps}));if(process.env.STAT)console.log(JSON.stringify(stat));
for(const[k,f]of[...fails].sort((a,b)=>b[1].n-a[1].n)){console.log(`## ${k}: ${f.n}`);for(const e of f.ex)console.log(`   seed ${e.seed}: ${e.x}\n      ${e.log}`)}
```
</details>

<details><summary><code>mut.mjs</code>（第 8 項）：<code>node $S/work/mut.mjs &lt;新版的獨立複本&gt; 1 2 3 …</code></summary>

```js
import fs from "node:fs";import{join}from"node:path";import{spawnSync}from"node:child_process";const[,,root,...ids]=process.argv;const A="packages/agent-setup/src/";
const M={
1:["部分移除的紀錄漏寫 claudeMcpPath",A+"plan.ts","          claudeMcpPath: options.claudeMcpPath,\n          components: remaining,","          components: remaining,"],
2:["restoreManifest 忘了用紀錄位置",A+"apply.ts","    claudeMcpPath: recordedClaudeMcpPath(currentBytes ? currentManifest : beforeManifest, dirname(item.path)),\n",""],
3:["ownedEntriesFor 忘了用紀錄位置",A+"entry-undo.ts","    claudeMcpPath: recordedClaudeMcpPath(current.manifest.components.length ? current : before, homeDirectory),\n",""],
4:["不去頭尾空白",A+"paths.ts","environment.CLAUDE_CONFIG_DIR?.trim()","environment.CLAUDE_CONFIG_DIR"],
5:["knownTargetPaths 仍用 ~/.claude.json",A+"paths.ts","    claudeMcpPath: resolve(claudeMcpPath({ ...location, homeDirectory })),\n  };\n  return new Set","    claudeMcpPath: join(homeDirectory, \".claude.json\"),\n  };\n  return new Set"],
6:["App 復原不帶資料夾","apps/desktop/src/main/agents.ts","undoAgentSetupOperation(journalPath, { homeDirectory: home, ...claude })","undoAgentSetupOperation(journalPath, { homeDirectory: home })"],
7:["App 卡片外掛偵測不帶資料夾","apps/desktop/src/main/agents.ts","inspectAgentPlugins({ homeDirectory: home, ...claude,","inspectAgentPlugins({ homeDirectory: home,"],
8:["只看 MCP 決定 configured",A+"inspect.ts",'entry.agent === agent && entry.source !== "plugin"','entry.agent === agent && entry.kind === "mcp" && entry.source !== "plugin"'],
9:["兩個目錄都變時仍加 MCP 衝突（少了 !directoriesChanged）",A+"plan.ts","if (mcpMoved && !directoriesChanged) {","if (mcpMoved) {"],
10:["首次啟動偵測不帶資料夾","apps/desktop/src/main/first-run.ts","      ...claudeLocation(process.env),\n",""],
};
const run=(c)=>spawnSync("bash",["-c",c],{cwd:root,encoding:"utf8",timeout:110000});
for(const id of ids){const[n,f,a,b]=M[id];const p=join(root,f),o=fs.readFileSync(p,"utf8");if(o.split(a).length!==2){console.log(id,"套不上");continue}fs.writeFileSync(p,o.replace(a,b));
const bl=run("pnpm --filter @work-intelligence/agent-setup build");const T=["--config packages/agent-setup/vitest.config.ts tests/agent-setup","--config packages/desktop-core/vitest.config.ts tests/desktop-core/plugin-notice.test.ts tests/desktop-core/agents-kept.test.ts tests/desktop-core/shell-agent-setup.test.ts $(grep -lE 'first-run|createAgentsPage' tests/desktop-core/*.test.ts | tr '\\n' ' ')","--config apps/server/vitest.config.ts tests/server/agent-setup.test.ts tests/server/doctor.test.ts tests/server/plugin.test.ts"];
let red=[];for(const t of T){const r=run(`pnpm exec vitest run --root . ${t} 2>&1`);red.push(...(r.stdout.match(/^ FAIL .*$/gm)??[]));if(!/Tests /.test(r.stdout))red.push("(沒跑起來) "+r.stdout.slice(-200))}
console.log(`#${id} ${n}: 建置=${bl.status} 變紅=${new Set(red).size}`,[...new Set(red)].slice(0,3));fs.writeFileSync(p,o)}
```
</details>

<details><summary><code>web.mts</code>（L6）：把 <code>&lt;S&gt;</code> 換成實際路徑，放進 <code>$S/new/apps/server/</code> 後執行 <code>pnpm exec tsx zz-web.mts</code></summary>

```ts
import{inspectAgentConnections,collectDoctorFindings}from"<S>/new/apps/server/src/doctor-core.ts";import*as A from"<S>/new/packages/agent-setup/dist/index.js";import fs from"node:fs";import{join}from"node:path";
for(const both of[false,true]){const r=fs.mkdtempSync("<S>/fz/w-"),h=join(r,"h"),sh=join(r,"rt/bin/work-intelligence-launcher");fs.mkdirSync(join(h,".claude"),{recursive:true});fs.mkdirSync(join(h,".codex"));fs.mkdirSync(join(r,"rt/bin"),{recursive:true});fs.writeFileSync(sh,"#!/bin/sh\n",{mode:0o755});fs.writeFileSync(join(r,"S"),"x");
const o:any={homeDirectory:h,repositoryRoot:h,platform:"linux",language:"zh-TW",target:{kind:"launcher",shimPath:sh,skillSourcePath:join(r,"S")}};if(both)A.applyAgentSetupPlan(A.createAgentSetupPlan(o));
const s=join(h,".claude/settings.json");const j=fs.existsSync(s)?JSON.parse(fs.readFileSync(s,"utf8")):{};j.enabledPlugins={"work-intelligence@worklog-ai":true};fs.writeFileSync(s,JSON.stringify(j));fs.appendFileSync(join(h,".codex/config.toml"),'\n[plugins."work-intelligence@worklog-ai"]\nenabled = true\n');
const c=inspectAgentConnections({homeDirectory:h,repositoryRoot:r,environment:{HOME:h}} as any);console.log(both?"both":"plugin-only",JSON.stringify([c.codex,c.claudeCode].map((x:any)=>[x.mcpRegistered,x.hook,x.hookSource])),"card hook:",JSON.stringify(Object.values(A.inspectAgentHooks({...o,shimPath:sh})).map((x:any)=>[x.state,x.source])))}
```
</details>

<details><summary><code>zz-redteam.spec.ts</code>（截圖與 M1 的真 App 重現）：放進 <code>apps/desktop/tests/desktop-smoke/</code>，執行 <code>RT_OUT=$S/shots xvfb-run node apps/desktop/scripts/run-smoke.mjs --trace off zz-redteam.spec.ts</code></summary>

```ts
import { test, type ElectronApplication } from "@playwright/test";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { createSandbox, launchApp, waitForManagedSnapshot, closeQuietly, removeSandbox } from "./helpers.js";
const OUT = process.env.RT_OUT as string;
const put = (p: string, t: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, t); };
const claude = (keys: string[]) => JSON.stringify({ enabledPlugins: Object.fromEntries(keys.map((k) => [k, true])) }, null, 2) + "\n";
const codex = (keys: string[]) => keys.map((k) => `[plugins."${k}"]\nenabled = true\n`).join("\n");
const K = ["work-intelligence@worklog-ai"];
const LONG = [K[0]!, "work-intelligence@a-very-long-marketplace-name-that-someone-chose-for-their-own-team-and-never-shortened-in-any-way-0123456789"];
for (const locale of (process.env.RT_LOCALE ?? "zh-TW,en").split(",")) {
  test(`cards ${locale}`, async () => {
    const sandbox = await createSandbox({ withDatabase: true });
    let app: ElectronApplication | undefined;
    const env: Record<string, string> = locale === "zh-TW" ? { LANGUAGE: "zh_TW", LC_ALL: "zh_TW.UTF-8", LANG: "zh_TW.UTF-8" } : {};
    const S = join(sandbox.home, ".claude", "settings.json"), T = join(sandbox.home, ".codex", "config.toml");
    const open = async (extra: Record<string, string> = {}) => {
      app = await launchApp(sandbox, { ...env, ...extra }, ["--open-agent-setup", ...(locale === "zh-TW" ? ["--lang=zh-TW"] : [])]);
      await waitForManagedSnapshot(app);
      const w = await app.firstWindow({ timeout: 45_000 });
      await w.waitForSelector(".card, article, section", { timeout: 20_000 });
      const s = await w.context().newCDPSession(w);
      await s.send("Emulation.setDeviceMetricsOverride", { width: await w.evaluate(() => innerWidth), height: 1500, deviceScaleFactor: 2, mobile: false });
      return w;
    };
    const shoot = async (w: Awaited<ReturnType<typeof open>>, name: string) => {
      await w.waitForTimeout(500);
      const over = await w.evaluate(() => [...document.querySelectorAll("body *")].filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 && getComputedStyle(e).overflowX !== "hidden").map((e) => `${e.tagName}.${e.className} ${e.scrollWidth}>${e.clientWidth}`).slice(0, 5));
      await w.screenshot({ path: join(OUT, `${name}-${locale}.png`), fullPage: true });
      console.log(`[rt] ${name} ${locale} width=${await w.evaluate(() => innerWidth)} overflow=${JSON.stringify(over)}`);
    };
    const call = (w: any, fn: string, ...a: unknown[]) => w.evaluate(([f, x]: any) => (globalThis as any).workIntelligenceRepair[f](...x), [fn, a]);
    const again = async (extra = {}) => { await closeQuietly(app); return open(extra); };
    try {
      let w = await open();
      await shoot(w, "1-neither");
      put(S, claude(K)); put(T, codex(K)); w = await again(); await shoot(w, "2-plugin-only");
      put(S, claude(LONG)); put(T, codex(LONG)); w = await again(); await shoot(w, "5-two-long-keys");
      put(S, "{}\n"); put(T, ""); w = await again();
      const p = await call(w, "agentsPreview", false).catch((e: Error) => String(e)); const st = await call(w, "agentsGetState");
      console.log("[rt] preview", JSON.stringify(p).slice(0, 120), await call(w, "agentsApply", (st as any).preview?.id).then((x: any) => JSON.stringify(x).slice(0, 60)));
      w = await again(); await shoot(w, "3-app-only");
      const D = join(sandbox.root, "claude-dir");
      w = await again({ CLAUDE_CONFIG_DIR: D }); await shoot(w, "6-upgraded-with-variable");
      await call(w, "agentsPreview", false); console.log("[rt] variable preview conflicts", JSON.stringify(((await call(w, "agentsGetState")) as any).preview?.conflicts), JSON.stringify(((await call(w, "agentsGetState")) as any).cards?.map((c: any) => [c.id, c.state, c.keptUnits])));
      w = await again();
      const j = JSON.parse(readFileSync(S, "utf8")); j.enabledPlugins = { [K[0]!]: true }; put(S, JSON.stringify(j, null, 2)); put(T, (existsSync(T) ? readFileSync(T, "utf8") : "") + "\n" + codex(K));
      w = await again(); await shoot(w, "4-both");
    } finally { await closeQuietly(app); removeSandbox(sandbox); }
  });
}
```
</details>

<details><summary>PowerShell 測試（L3 與第 5 項）：在空資料夾執行 <code>pwsh -NoProfile -File t.ps1</code></summary>

```powershell
function claude { "claude argc=$($args.Count): " + ($args -join '|') }
function codex { "codex argc=$($args.Count): " + ($args -join '|') }
foreach ($c in @('claude plugin uninstall work-intelligence@worklog-ai','codex plugin remove work-intelligence@worklog-ai',"claude plugin uninstall work-intelligence@worklog-ai`ncodex plugin remove work-intelligence@worklog-ai",'claude plugin uninstall work-intelligence@a b','claude plugin uninstall work-intelligence@a"b"','claude plugin uninstall work-intelligence@x; New-Item PWNED3 | Out-Null','claude plugin uninstall work-intelligence@$(New-Item PWNED4 | Out-Null)')) { "> $c"; try { Invoke-Expression $c } catch { "ERR $_" } }
```
一般鍵得到 3 個參數，最後一個是完整的鍵；含 `;` 與 `$(…)` 的產生了 `PWNED3`、`PWNED4`。
</details>

<details><summary>已在複本驗證的修法（M1 的復原、M2、L1）</summary>

```diff
--- packages/agent-setup/src/apply.ts
-import { parseManifest, recordedClaudeMcpPath }
+import { parseManifest, recordBytes, recordedClaudeMcpPath }
-  const manifest = { ...beforeManifest.manifest, ...currentManifest.manifest, components };
-  const next = Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8");
+  const next = recordBytes({ ...beforeManifest.manifest, ...currentManifest.manifest, claudeMcpPath: location.claudeMcpPath, components }, location.homeDirectory);
-  const targets = [...knownTargetPaths(location)].map(comparablePath);
+  const targets = [...knownTargetPaths(location), ...knownTargetPaths({ homeDirectory })].map(comparablePath);
--- packages/agent-setup/src/manifest.ts
-(parsed.version !== 1 && parsed.version !== 2)
+(parsed.version !== 1 && parsed.version !== 2 && parsed.version !== 3)
-    version: 2,
+    version: moved ? 3 : 2,
--- packages/agent-setup/src/types.ts
-  version: 2;
+  version: 2 | 3;
```
</details>