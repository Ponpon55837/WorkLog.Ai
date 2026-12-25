# App 換位置後，接手過的註冊保留使用者自己的設定（#726）

設計研究，沒有改產品。規格以 `f868c3e6`（#682）為起點，分支開在 `6132d54d`；`6132d54d` 還沒有 #682，所以原型以 `prototype.patch` 附上，不套在這個分支。

重跑：`docs/experiments/w2-setup-owner/run.sh <新資料夾>`。

## 式子

- `E`：安裝紀錄裡這一項的 `expected`。`F`：設定檔現在的那一項。`D`：這次要寫的值。
- `P`：指向 App 的欄位。MCP 是 `command`、`args`；hook 是 `command`、`shell`。
- 屬於我們的欄位：`O(E) = E.adopted ? P : 全部欄位`。

接手過的項目只在 `P` 上比：

| 條件 | 檔案 | 紀錄 |
| --- | --- | --- |
| `F\|P = D\|P` | 不動 | `E := E ⊕ D\|P` |
| `F\|P = E\|P` | `F := F ⊕ D\|P` | `E := E ⊕ D\|P` |
| 其他 | 走原本的規則（衝突） | 不動 |

`⊕ D|P` 是只換 `P` 裡的欄位；`D` 沒有的欄位就刪掉（例如不再需要的 `shell`）。`adopted` 一直留著。

hook 在一個事件的所有群組裡找，單位是一個 hook，不是一個群組。`matcher` 和同群組的其他 hook 是使用者的。令 `ours = {h : h|P = E|P}`，`there = {h : 已在這次的位置}`，`away = ours − there`：

| 條件 | 結果 |
| --- | --- |
| `away` 空、`ours` 不空 | 不動 |
| `away` 空、`ours` 空、有 `h\|P = D\|P` | 只更新紀錄 |
| `away` 空、其他 | 走原本的規則 |
| `\|away\| = 1`、`there` 空 | 改那一個 hook |
| `\|away\| > 1`，或 `away` 與 `there` 都不空 | 衝突，不改 |

沒有紀錄時：`事件裡有任何位置的本 Agent 提醒 ∧ 不在這次的位置 ⇒ 衝突`。不新增，也不刪除。

復原只做一半時：`新紀錄 = 移除前的紀錄 ⊕ 現在的紀錄 ⊕ 合併後的項目`。資料夾欄位因此一定留著。

## 現有紀錄夠不夠

夠，不加欄位。`adopted` 已經寫明「這一項原本是使用者的」，接手時 App 寫進去的就是 `P`，而 `E|P` 就在 `expected` 裡。舊紀錄不用轉換，直接照上面的式子讀。

有一個例外不處理：1.6.54–1.6.60 的 App 接手時會在 Claude MCP 的 `env` 寫 `WORK_INTELLIGENCE_DB`，紀錄分不出這是 App 還是使用者寫的。這裡當成使用者的，保留。

## 根因

| 現象 | 位置（`f868c3e6`） | 原因 |
| --- | --- | --- |
| 1、2 | `packages/agent-setup/src/json-config.ts` 的 `addJsonSpec` | `expected` 是整項，比對和取代都用整項；三個 `adopted` 特例只決定「不動」 |
| 3 | `packages/agent-setup/src/hook-specs.ts` 的 `references` | 只認得這次的執行檔位置，別處的提醒當成不存在 |
| 4 | `packages/agent-setup/src/apply.ts` 的 `restoreManifest` | 新紀錄由移除後的紀錄組成，那份已經沒有資料夾欄位 |

## #682 之後還剩什麼

| 驗收 | `f868c3e6` 上的結果 |
| --- | --- |
| 1 | 仍會錯。MCP 的 `env.MINE`、`timeout` 不見 |
| 2 | 仍會錯。單獨成組的 hook 逾時不見；與使用者 hook 同組的 hook 留在舊位置；接手後改過逾時的，會多出第二個 |
| 3 | 一半已解決。MCP 註冊也在舊位置時，#682 的「一個單位一起停」擋住了；MCP 不存在或已在新位置時仍會有兩個提醒，Claude、Codex 都是 |
| 4 | 仍會錯。補回的紀錄沒有資料夾 |
| 5 | 正確，不能弄壞 |

## 讀取路徑、索引、預算

這個功能不用資料庫：executions、rows、vmSteps 都是 0，沒有索引，也沒有「未查完」的回答。讀的檔案和原本的計畫完全相同（同樣次數、同樣位元組），多出的只有記憶體裡對同一個事件的 hook 走一遍。

中位數，單位毫秒，同一台機器，每格 7 次；斜線隔開的是不同輪：

| hook 數 | 情況 | 讀檔次數 | 讀取位元組 | `f868c3e6` | 原型 |
| ---: | --- | ---: | ---: | ---: | ---: |
| 1,000 | 全新安裝 | 4 | 657,727 | 12.2／17.3 | 15.9／19.5 |
| 1,000 | 接手後換位置 | 15 | 667,444 | 15.2／14.2 | 14.6／10.9 |
| 20,000 | 全新安裝 | 4 | 13,293,727 | 215.6／230.4／265.0 | 325.8／362.7／418.0 |
| 20,000 | 接手後換位置 | 15 | 13,303,444 | 219.0／249.6 | 196.1／235.6 |

全新安裝在 20,000 個 hook 時慢約一半以上（多 0.1–0.2 秒）：每個不相干的 hook 多解析一次命令。這是 4.4 MB 的設定檔，按一次「預覽變更」才發生，不需要預算。

## 介面

- REST、MCP：不改。
- 網頁、桌面卡片：不改。衝突沿用現有的「保留未動」顯示。
- 命令列：指令不變；`setup:agents` 遇到別處的提醒會列出衝突並以 1 結束（原本是新增第二個並以 0 結束）。

## 文字

不新增字串，沿用兩句：

| 情況 | 鍵 | 中文 | 英文 |
| --- | --- | --- | --- |
| 沒有紀錄，別處已有提醒 | `similarCustom` | …有已自訂的相似設定，保留且拒絕新增重複項目。 | …has a similar customized setting, so it is kept as is and no duplicate entry is added. |
| 接手過，但符合的不只一個 | `hookModifiedNoDuplicate` | …已在安裝後修改；保留現有 hook 並拒絕新增重複項目。 | …was modified after the install; the current hook is kept and no duplicate entry is added. |

`docs/agent-setup.md` 要加一段（實作時和第 2 個提交一起）：

- 中文：「接手過的項目，App 之後只更新指向 App 的欄位：MCP 的 `command`、`args`，hook 的 `command`、`shell`。`env`、逾時、matcher 和其他欄位是你的，換位置後也保留。」
- 英文（CHANGELOG 用）：「An entry the App took over keeps your own fields when the App moves: only the command that points at the App is updated.」

## 錯誤與空結果

- 設定檔不是有效 JSON、不是陣列、群組格式不對：照舊衝突，不寫。
- 紀錄裡的 `expected` 沒有可比的 hook：不套新規則，走原本的規則。
- 項目已被使用者刪掉：照原本的規則重新加入，這次由 App 完整擁有。
- 移除：規則不變。使用者改過整項時，仍回報衝突並保留。

## 命令列沒有安裝紀錄時

| 命令 | 現在的行為 | 會誤判的情況 |
| --- | --- | --- |
| 移除 `setup:agents --uninstall` | 印「沒有安裝紀錄；沒有移除任何設定」，以 0 結束 | 提醒和註冊其實還在、還會跑，沒有提到 |
| 狀態 `pnpm check` | 只看設定檔，不看紀錄 | (a) 新舊兩個提醒並存：打勾，看不出重複。(b) 舊位置的執行檔還在：打勾。(c) 舊位置的執行檔不在：正確警告。(d) 舊位置的 MCP 且執行檔不在：只說「不是 Work Intelligence」 |
| 套用 `setup:agents` | 見上面的驗收 3 | 新舊並存時說「已指向這份，不更動」，不提舊的那一個；原型沒有改這一點 |

## 邊界清單

1. 接手後改過逾時、matcher、`env`：保留，不算衝突。
2. 接手後自己把 `command` 改到新位置：只更新紀錄；下次換位置要能再跟上。
3. 接手後自己把 `command` 改成別的東西：衝突。
4. 接手的 hook 與使用者的 hook 同組：只改那一個，順序不變。
5. 使用者複製了一份接手的 hook：衝突，兩個都不動。
6. 舊位置和新位置各有一個：衝突，都不動。
7. Windows 舊寫法已在這次位置：不改寫（`windows-hook.test.ts` 已釘住）。
8. 手寫的 `& "…"`：也算提醒。
9. 換位置後立刻復原：逐位元組回到換位置前，紀錄也是。
10. 連續換兩次位置，再移除：要能移除乾淨，不留使用者以外的東西。
11. App 完整寫入、使用者改過的 hook（非接手）：仍是衝突。
12. 移除時用自訂的 `CODEX_HOME`、`CLAUDE_CONFIG_DIR`，復原一半：紀錄保留資料夾，換一組被擋。

## 提交切法

順序是實測的：先做第 3 個會讓既有的特例把接手過的 hook 留在原地。

1. `apply.ts`：補回的紀錄保留資料夾。測試 3a。既有 547 項不變。
2. `json-config.ts`、`hook-specs.ts` 的 `atTarget`、`types.ts`：接手過的項目只比 `P`，拿掉三個舊特例；文件。測試 1a–1k。既有 547 項不變。
3. `hook-specs.ts` 的 `references`：認得任何位置的提醒；CHANGELOG。測試 2a–2d。`tests/agent-setup/language.test.ts` 的全文多一行衝突，要經裁定才更新。

## 測試

- `oracle.ts`：真值函式，自己寫出命令，不匯入產品程式。
- `histories.test.ts`：隨機歷史（接手、換位置、改逾時、改 matcher、加 `env`、複製、刪除、遺失紀錄等），Linux 與 Windows 寫法；另有復原一半的隨機測試。
- `cases.test.ts`：固定案例。`6a` 記錄目前「舊提醒藏在新提醒後面」的行為，不是這次要改的。
- `mutants.mjs`：18 個錯版。
- `cost.mjs`：成本。

錯版腳本會先跑一次沒改的原型；它不是全綠，錯版的結果就不算數。

## 前例

都讀了發行套件裡的原始碼。

| 軟體 | 思路 | 這裡的取捨 |
| --- | --- | --- |
| Kubernetes server-side apply（`structured-merge-diff` 6.4.2 `merge/update.go`） | 記下每個管理者擁有哪些欄位；別人的欄位不動，相衝就拒絕；只刪自己上次寫過、這次不寫的欄位 | 同樣以欄位為單位；欄位集合由 `adopted` 和種類算出，不另存 |
| Kubernetes 三方合併（`apimachinery` 0.38.0 `strategicpatch/patch.go`） | 比「上次寫的、現在的、要寫的」三份；同一欄位改得不同就是衝突 | 就是 `E`、`F`、`D`；完整由 App 寫入的項目維持整項比對 |
| git-lfs（3.8.1 `lfs/hook.go`） | hook 檔內容要等於已知版本才升級或移除；不認得就報錯，不加也不刪 | 沒有紀錄時同樣保守；接手過的有紀錄，可以更細 |
| chezmoi（2.75.0 `internal/cmd/config.go`） | 比上次寫入與現在的整檔；被改過就問。沒有紀錄時預設直接覆寫 | 沒有紀錄時不跟進：這裡一律當衝突 |
| Ansible `blockinfile`（ansible-core 2.22.1） | 用標記行圈出自己的區塊；標記認不出來就會重複插入 | JSON 放不了標記；「認不出來就重複」正是第 3 項的錯 |
