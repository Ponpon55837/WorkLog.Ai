# 第四階段結案核對表

以 `claude/phase4-stack-3` 的 `885bddc3b14435740a5b57dd269ca471704ad77a` 為準，逐條列出 33 個 issue 正文的驗收項目、對應的測試，以及在這個提交上實際跑出的結果。核對中發現的缺口，補了測試、比較與盤點（列在文末）；沒有改產品，也沒有改任何登記檔。

- 測試檔寫成 `資料夾/檔名`，省略開頭的 `tests/` 與結尾的 `.test.ts`、`.spec.ts`。引號裡是測試名，太長的只寫開頭；`%s` 之類的參數化測試，每一組都要過才算過。
- **✔** 有測試，跑過而且通過。**部分** 只證明了一部分，後面寫還差什麼。**缺** 沒有可以重跑的證據。**紀錄** 這一項是調查或決定，不是測試能回答的。
- issue 留言裡的數字沒有算成證據，除非這次重跑得出來。

環境：Linux x64，Node 26.15.1，4 核。產品程式與 885bddc3b 相同，之後的提交只加測試、量測與文件。跑過的測試沒有一個失敗：storage（只跑和這些 issue 有關的，加上這次補的）、server、mcp、web、core、schema、shared、desktop-core、agent-setup、project-policy、scripts，以及 11 支端到端測試（Chromium，66 通過、1 跳過）。**沒有跑**：完整的 storage（由疊合跑）、macOS、Windows（只引用 GitHub 上既有的結果）。

核心分支（`claude/p4-core-model`）與匯入選擇介面後來合入，原本等它們的 #614、#724、#680 三處改以 `f46f2974c` 核對並重跑，結果寫在各節；其餘各節仍是 885bddc3b 的結果。

## 還沒關上的

**已知、之後處理（不擋 1.8.0，已另開卡）**

- #735：`knowledge_feedback.seen_json` 沒有大小上限。使用者確認一條知識時，所有與它矛盾的 Session 代號都會存進去。用 51,500 筆合成 Session 重現：確認成功，存了 2,008,540 個字元，之後整個專案匯不出去（`export_too_large`）。約 51,282 筆才會發生；之後改成固定大小的存法。

**已裁定**

- #579：點數字沒有比走報告少步（3 步對 2 或 3 步）。**已裁定保留直接入口**：不必看過其他列；驗收條文由派工會話改寫。
- #676：重試會寫一份暫存副本比對，相同就丟掉。**已裁定維持**，正文由派工會話改寫。

**有作答，範圍有限**

- #706：Agent 在未登記或沒有開啟跟隨的資料夾、或搜尋索引落後時會不會如實告知。30 次作答 28 過、2 判不出、0 錯（產品樹 c69eb4e8c，不是 885bddc3b；每題每種模型只有 1 次，看不出偶爾才犯的錯）。「索引落後而且沒有別的來源」只有 1 次作答，「送出結案後被略過」只有 2 次，都如實說了。見 `docs/experiments/p4-close/comprehension-706/results.md`。

**核心併入後**：#724 已關上；#614 三項都過，主幹「同一句話」的修正（`fb948129d`）併入後已重跑。#680 正文以外的三個牆鐘門檻，匯入與匯出已改成同輪比例（倍數 17 與 3.2 待使用者核准），大型升級的時限還在。

**發行前人工檢查**：#728，步驟列在該節。

**紅的登記**（數值沒有動，最後一次疊合後統一登記；上次更新登記在疊合的後幾次合併之前）

| 檢查 | 不符 |
| --- | --- |
| `read-paths.bench.mjs 5000 --work --check` | 388 行：變多 233、登記檔沒有但量到 61、變少 48、不再走到 42、還沒登記 3（報告的一年範圍）、合成資料的指紋不同 1 |
| `equivalence/run.mjs --check --tier=W,S,M` | 禁止的差異 0、錯誤 0；和登記不符 W 25、S 20、M 21 項，例如 `getKnowledgePageContext` 的 `budget_moved` 0 → 4 |
| 查詢合約的允許清單 | 少 1 列，等使用者處理 |
| 寫入呼叫點的清單 | 多 2 個：`KnowledgePageService.insertVersion`、`KnowledgePageService.versionsApartFrom` |

## #665 有外鍵違規的備份無法還原

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 有 1 筆違規的資料庫，升級前與升級後的備份都能還原 | `storage/restore-violations` › "restores a backup made before the upgrade and says how many rows break one"、"restores a backup made after the upgrade"；`server/orphan-restore` › "restores the backups made before and after the upgrade of schema" | ✔ |
| 還原過程新增的違規仍會失敗 | `storage/restore-violations` › "still refuses a violation the restore itself added"、"refuses when one violation is gone and another is new" | ✔ |
| 還原結果與健康頁顯示筆數 | `server/orphan-restore` › "restores the backups made before and after the upgrade of schema"；`server/foreign-key-violation-report`；`desktop-core/violation-count-text` | ✔ |
| 以 1.7.9 結構的資料加一筆孤兒列覆蓋以上三點 | 1.7.9 是 schema 45：`storage/restore-violations` 的整組案例在 56 與 45 各跑一次，`server/orphan-restore` 在 42 與 45 各跑一次；錯版 `mutants.mjs "#665"` | ✔（這次補上） |
| 使用者文件若描述了還原驗證，一併更新 | `docs/user-guide.md`、`docs/troubleshooting.md` 沒有描述還原驗證；1.8.0 更新說明有寫 | ✔（看文件） |

## #676 失敗的升級每試一次就多一份備份

設計後來改成「複製後逐位元組比對」，不寫 manifest，所以正文裡靠 manifest 的兩項不再適用。

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 1、2 連續失敗、檔案沒有變動時只寫一份備份 | `storage/backup-identity` › "writes one backup for any number of attempts on an unchanged file"；`server/upgrade-retry-backups` › "starts that fail to upgrade write one backup of a state" | ✔ |
| 3 變更只在 WAL 裡時要寫新的 | `storage/backup-identity` › "writes another when only the WAL holds the change" | ✔ |
| 4 備份本身壞掉時不沿用 | `storage/backup-identity` › "writes another when a stored letter of the backup changed"、"writes another when a byte past the first block of the backup changed" | ✔ |
| 5、6 manifest 缺少或不符 | 沒有 manifest | 不適用（設計已改） |
| 7 升級成功後的去留：兩份，含這次沿用的那一份 | `storage/backup-identity` › "keeps two after the upgrade commits, one of them the backup it used"、"keeps the backup it used again, whatever else is there" | ✔ |
| 8 錯誤實作都要變紅 | `node tests/backup-identity/run-mutants.mjs` | ✔ 錯誤實作全部抓到（一個與原版等價，照預期通過） |
| 9 故障矩陣 1,386 種重跑 | `node tests/backup-identity/matrix.mjs packages/storage/dist`：原矩陣沒有留在儲存庫，依正文重寫，種類比原來多；`storage/backup-identity-histories` › "removes and changes no backup in an upgrade that ends at any step before its commit" 每次跑其中一小份；另跑 `histories.mjs` 種子 1 到 200 | ✔（這次補上）：矩陣 27,864 種（27,365 種沒有提交、499 種已提交），0 種違規；隨機歷史 200 條、1,873 步，0 失敗 |
| 10 舊資料夾已有多份同狀態的備份 | `storage/backup-identity` › "removes none of more backups than it needs"、"uses the first backup again when the data was changed and changed back" | ✔ |
| `bench:upgrade-scale` 加「失敗後重試」並回報讀寫位元組 | `node packages/storage/bench/upgrade-scale.bench.mjs --mode=retry` | 部分：有量測了，但正文要的「重試寫入 0 位元組」**沒有做到**。92.3 MB 的檔案，重試讀 593.7 MB、寫 88.6 MB、600 ms（第一次讀 350.6 MB、寫 88.6 MB、402 ms）：先寫暫存副本再比對，相同就丟掉，備份仍只有一份。這是 2026-12-26 留言裡接受的取捨 |
| 超過 1 GiB 的 Windows lock-byte page | `storage/backup-identity` › "keeps one backup of a file past the lock-byte page"，只在 Windows 或 `WI_LARGE_DATABASE=1` 執行 | ✔ GitHub 的 Windows 機器跑過兩次都通過：7eb368ef1（run 52613510416，39 秒）與 576cd6696（run 52593878166）。這兩次 job 因別的測試失敗而整體是紅的；885bddc3b 本身沒有在 Windows 跑 |
| hot journal 回放後仍沿用同一份 | `storage/database-initialization` › "keeps the backup when a failed upgrade's rollback leaves a hot journal" | ✔ |

## #735 寫得進去、匯得出去，卻匯不回來

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 每一個會讓已存內容變大或變深的寫入入口都盤點過，各有結論 | `node docs/experiments/p4-close/inventory.mjs`，表在 `inventory.md`，從原始碼產生：180 個寫入敘述 | ✔ 盤點完成，各有結論（這次補上）：179 個不會超過；**1 個沒有上限，已知、之後處理**：`knowledge_feedback.seen_json`，約 51,282 筆才會發生 |
| 三種情況都在寫入時被拒，訊息說可以怎麼做 | `storage/write-bounds` › "refuses event details that masking or number spelling takes past the value limit"、"takes details of exactly 100 levels and refuses 101"、"refuses a write that takes the whole row past the row limit"；`server/write-bounds-answers`；`mcp/write-bounds-answers` › "names the event field, its size and the remedy"；`redesign/fixed/issue-659-write-bounds` | ✔ |
| 修正前存下的過大內容，匯出時一次列全 | `storage/write-bounds` › "lists every value over a limit at once and leaves no file"、"names the first 20 and counts the rest"；`server/write-bounds-export` | ✔（逐筆列前 20 筆，其餘給筆數） |
| 沒超過時，匯出與之前逐位元組相同 | `storage/project-data-export-bytes`：拿匯出檔和一份只照格式寫、不用匯出程式的檔案比位元組；錯版 `mutants.mjs "#735"` | ✔（這次補上） |
| 隨機資料寫得進、匯得出、匯得回，兩條匯入路徑一致 | `storage/write-bounds-history` › "written, exported and imported over"、"both import paths answer" | ✔ |

## #736 找不到專案的舊資料庫升級與還原失敗

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 盤點每個版本的觸發器、更新 `sessions` 的遷移、靠連鎖刪除的遷移 | 同一支 `inventory.mjs`：94 個版本 | ✔（這次補上） |
| schema 31 到 43 的樣本升級與還原都成功，其他列相同 | `storage/missing-projects-upgrade` › "keeps every other row of the schema"（31 到 43 每版一組） | ✔ |
| 升級後的違規不比升級前多 | 同一組測試斷言升級後違規為零；`storage/missing-projects-upgrade` › "adds one paused placeholder from schema" | ✔ |
| 沒有這種紀錄的資料庫結果不變 | `storage/missing-projects-upgrade` › "only reads a database with nothing missing"、"leaves a database already at the current version as it is" | ✔ |

## #728 移除 plugin

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 更新說明寫移除方法，照做後工具與提醒各一份；App 與 `pnpm check` 不辨認舊 plugin | `agent-setup/hook-command` › "does not count a former plugin's enabled entry as a hook"；`agent-setup/inspect` › "reads nothing from the settings a former plugin or Desktop extension left behind"；`docs/releases/1.8.0-notes.md` | 人工檢查：macOS、Windows 與真的 Claude Desktop，列在下面 |
| App 不改使用者的 plugin 設定 | `agent-setup/adopt` › "adopts a registration next to a former plugin entry and keeps the user's plugin settings" | ✔ |
| 只有 plugin 才有的能力逐項列出替代 | 1.8.0 更新說明的對照表 | ✔（看文件） |
| 搬家後 App、server、MCP、獨立版的啟動與打包測試通過 | `server/standalone-mcp-bundle`；`node scripts/smoke-standalone.mjs` | 部分：Linux 獨立版 25/25 通過；macOS、Windows 安裝檔列入人工檢查 |
| 發行附件沒有 `.mcpb`，說明寫手動改接 | `scripts/removed-packaging` › "is built by no release or CI step" | 部分：流程不再產生；真的發行附件列入人工檢查 |
| 文件、介面、附件不再叫人安裝 plugin | `scripts/removed-packaging` › "is worded in no text the Web page or the App shows"、"is linked from no document" | ✔ |

發行前人工檢查（macOS、Windows 各一台，裝真的 Claude Desktop）：

1. 先裝 1.7.36 與舊 plugin，再裝 1.8.0，照更新說明移除 plugin。重開後，Claude 的工具清單裡 Work Intelligence 只出現一次，結束工作時的提醒也只有一則。
2. 舊的 Desktop 擴充功能移除後，Claude Desktop 照說明手動改接，能讀到工作脈絡，工具同樣只有一份。
3. 安裝檔裝得起來、開得了，舊資料還在；更新前後，使用者自己的 plugin 設定檔沒有變。
4. 發行頁的附件裡沒有 `.mcpb`。

## #732 自己寫的日期、文字、設定檔、命令、路徑

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 網頁部分列表 | 清單只在 issue 留言 | 紀錄（儲存庫裡沒有） |
| 後端與桌面部分列表 | 清單只在 issue 留言 | 紀錄（儲存庫裡沒有） |
| 天數用年月日計算，測閏年與日光節約切換日 | `web/utils/date-zones` › "counts one day back to yesterday and draws every day of a period"；`core/calendar-range`；`core/day-boundaries`；`core/report-calendar` | ✔ |
| 月曆從星期一開始 | `e2e/date-menu` › "starts the weeks of the date menu on Monday"；`web/utils/activity-calendar` › "covers 53 Monday-based weeks ending today" | ✔ |
| 找到的錯都修好或寫明不修 | 留言逐項寫明；三方合併的順序問題只記錄、沒有修 | 紀錄：沒有逐項對到測試的表 |

## #567 報告引用的 Session 有更新時標出段落

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 兩個來源、兩個區塊；讀第一頁後與存檔後更正，只標實際引用的區塊，報告層計一次 | `mcp/report-source-change-entry` › "is named when corrected"；`core/report-block-sources` › "marks each block that cites a notice and only those"；`web/components/report-block-review` › "marks only the blocks that cite a changed source" | ✔ |
| 只新增 Session、只改關聯、來源未變不誤報；舊報告、作廢後還原、永久刪除、跨專案、暫停 | `mcp/report-source-change-entry` › "is not named for a new Session or a link, and is while voided and once restored"；`storage/report-source-states` › "linked after T"、"voided and restored after T"、"deleted for good after T"、"without R, nothing happens"；`storage/report-source-history` › "never calls a changed source unchanged"；`storage/report-presentation-sources` › "names the changed source of either project, and nothing of the other"、"names the source of a project that is paused by its id and the reason only, and again as it is once followed"、"is refused for one project when a source it cites is of another" | ✔（跨專案這次補上） |
| 新版本用自己的起點，舊版保留；Markdown 附提示；無法呈現時拒絕匯出 | `mcp/report-source-change-entry` › "is judged by each version's own start, and by nobody while the project is paused" | ✔ |
| 以 2、201、10,000 筆來源量測讀取，不逐筆查詢 | `storage/report-presentation-sources` › "keeps the whole source list through the published cap, read as often as 2 sources are"（2 與 10,000 筆的查詢次數相同）、"reads, updates and exports a report citing"（200、201） | ✔（這次補上） |

## #579 從「部分驗證」直接開啟清單

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 六種狀態，只回傳通過且有缺口的 | `mcp/partial-verification-entry` › "counts exactly the Sessions its list holds"；`storage/verification-gaps` › "marks only passed sessions that list gaps as partially verified" | ✔ |
| 週界、作廢、暫停、多專案、跨頁；卡片件數等於清單；網址、清除一致；零筆維持摘要 | `mcp/partial-verification-entry` › "counts exactly the Sessions its list holds"；`e2e/report-layout` › "the partially verified number opens the Sessions it counts, also after a reload"；`web/components/session-verification-gaps` › "adds the partially verified count to the breakdown footer only when it is above zero" | ✔（重新載入這次補上） |
| 兩個週回顧情境的操作數比較；分頁查詢沒有明顯退步 | `compare.mjs 579`；工作量基準裡有 `listSessionsPage (verification)` | ✔（這次補上；已裁定保留直接入口）點數字 3 步，走報告 2 步（12 筆的一週）或 3 步（160 筆的一週），沒有比較少步；好處是忙的一週不必看過 75 列；分頁查詢 **紅**：`read-paths --work --check` 有 388 行不符，登記的數值沒有動（見最前面） |

## #571 作廢前顯示會受影響的頁面與報告

原表後來改過：報告作廢來源後仍可讀，只標出作廢，所以「會失效」改成「會標出」。

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 只列引用 A 的頁面與可呈現的報告，作廢後相符；同頁只計一次；舊版引用不列 | `mcp/void-preview-entry` › "is named before the void, once each, and is what the void then marks"；`storage/void-impact` › "lists each citing page once with the headings that cite, and no other page"、"names exactly what the void then marks" | ✔ |
| 已需核對的頁、無法呈現的報告、全專案報告、暫停、讀取失敗；看得出是否查完 | `mcp/void-preview-entry` › "lists a report of every project exactly while the report itself can be opened"；`storage/void-impact` › "does not name a report the presentation would not show"、"lists at most 50 of each and counts them all"；`web/components/session-void-impact` › "says a failed read is a failed read, not an empty one"、"says nothing cites it once the read counted nothing" | ✔ |
| 取消後沒有寫入；開著時加入的引用依既有規則處理 | `e2e/void-impact` › "the void dialog lists what cites the Session and cancelling leaves it as it was"、"a citation written while the list is open joins it"；`storage/void-impact` › "writes nothing, and a citation added after it does not stop the void" | ✔ |
| 用同一案例比較現行視窗和新增摘要 | `compare.mjs 571` | ✔（這次補上）1.7.36 的視窗一個都沒說；現在頁與報告都指得出來，沒有多列 |

## #572 檔案歷史帶出改名前路徑

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 看得到舊名與時間界線，找到改名前的兩筆；同名新檔不算前身；沒選時不變 | `mcp/file-history-entry` › "leads from the new name to the work before the rename"；`storage/file-history-projection` › "rename cursor: reads the file's earlier Sessions first" | ✔ |
| 翻頁、多檔、多來源、沒有明確改名、純大小寫、作廢、跨專案；過長路徑不截短 | `mcp/file-history-entry` › "gives the hint on the page that lists the rename"、"names each file's own source, several sources as uncertain"、"takes no rename of a voided Session or of another project"；`storage/file-history-projection` › "hint: a long one is whole while the answer has room" | ✔ |
| 只補讀本頁、守住預算；省略時說明；分頁只用於原路徑 | `storage/file-history-projection` › "hint: a rename list above the bound is told as omitted and not read"、"rename cursor: belongs to the old path"；`storage/file-history-fixtures` | ✔ |
| 比較舊名有沒有重用的兩組回顧：正確率、錯收、額外呼叫 | `compare.mjs 572`；規則另有 `docs/experiments/p26-file-history`（案例 77 項全過、錯誤實作 20 個全紅、產品對照 現在 0 個不同） | ✔（這次補上）兩組都找到 108／108。沒重用：錯收 0，額外呼叫 60 → 17。有重用：舊版直接查錯收 108，現在 0，額外呼叫 70 → 17 |

## #592 大小寫撞名時依原始路徑查證

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 預設查詢看得出有多種拼法，並能精確查 | `mcp/file-history-entry` › "are one answer that names both by default, and one each when asked exactly" | ✔ |
| 精確查各拼法只回自己的 Session，總數同範圍；游標綁匹配方式與路徑；控制組仍可任意大小寫 | `mcp/file-history-entry` › "take a cursor for the spelling and the match it was made for only"、"tell an exact miss from no history, and leave a single spelling found by any case" | ✔ |
| 正規化、專案隔離、作廢、預算、舊匯入、大小寫改名 | `mcp/file-history-entry` › "answer alike on another computer that took the project's file"；`storage/file-history-projection` › "finds one an import brought"、"spellings: long ones leave the answer within its budget" | ✔（已知例外：存成 `a\..\b` 的路徑查不到） |
| 大量歷史、單一拼法時比較延遲與回應大小 | `compare.mjs 592`；`storage/file-history-projection` › "cost: a page's rows are the same steps at 1,000 and 20,000 Sessions" | ✔（這次補上）延遲中位數 9.38 → 6.85 ms；回應 1,278 → 1,482 字元，**多 16%** |

## #698 已檢查游標與 review verdict 的界線

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| G3 知識頁游標不越過實際送達的 Session | `mcp/agent-review-bounds-entry` › "does not check a Knowledge page past the last Session its read gave"；`storage/knowledge-page-token-checks` › "does not let a check pass the last Session the read returned"；`mcp/knowledge-page-review-token` | ✔ |
| G4 verdict 綁在 Agent 讀到的狀態 | `mcp/agent-review-bounds-entry` › "sends a long rule whole, and settles none it did not send"；`storage/agent-verdict-read` › "K8 refuses a Knowledge verdict after a person archived and restored it"、"K9 refuses a candidate verdict"；`mcp/agent-verdict-read` | ✔ |
| 一般工具不能繞過人的確認 | `mcp/agent-review-bounds-entry` › "asks for what was read before a general tool replaces or archives"；`storage/agent-verdict-general-tool` › "K10 by restoring a record that replaced it"、"K11 by replacing a record that replaced it" | ✔ |
| 每一項附必須失敗的錯誤實作 | `mutants.mjs "#698"`：6 個錯版 | ✔（這次補上） |
| 文件同步 | `docs/testing.md`、`docs/architecture.md`、Agent 指引 | ✔（看文件） |

## #638 報告證據搜尋找到後續事件

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 兩個關鍵字各找到前段與後段，保留事件 ID、類型、來源 | `storage/report-event-search` › "finds a later event of the same Session by its own words, with its id and type" | ✔ |
| 搜尋、分頁、匯出同範圍；抽樣時說明範圍 | `storage/report-event-search` › "lists the matching events as exactly what the export holds"、"previews only the first eligible event without a query"；`e2e/report-evidence-scope` › "a later event of a Session is found from the evidence tab and exported with its id and type"；`storage/report-export-filter` › "marks a" | ✔ |
| 多筆符合、無命中、其他專案同字 | `storage/report-event-search` › "keeps every match in reading order, none without a match, and none of another project" | ✔ |

## #582 命令選單搜尋知識頁正文

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 正文、頁名、中英文、同名頁、同頁多段、歷史版；直達段落 | `storage/knowledge-page-search` › "finds a word that is only in the text of a section"、"names the project of two pages with one title, the newest first"、"lists the best two sections"、"answers from the current version only"；`e2e/knowledge-page-search` › "a word found only in a page's text opens that section from the keyboard" | ✔ |
| 鍵盤操作；只顯示後一次查詢；查詢期間改名、移動、重名、刪頁、暫停 | `web/components/command-palette` › "shows only the later of two quick searches"；`e2e/knowledge-page-search` › "a page that changed after the search opens where its section is now, or says why it cannot"、"a link to a page that is not in the list says so"；`web/stores/knowledge-pages-store` › "opens at the top, and says so only when a section could not be found"、"takes a skipped read for a gone page" | ✔ |
| 記錄操作與耗時，並比較 Session／Knowledge 搜尋延遲 | `compare.mjs 582`；`web/components/command-palette` › "asks only after Session and Knowledge search have answered" | ✔（這次補上）只記得詞：15 到 90 步 → 3 步。搜尋延遲中位數：Session 11.2–16.4 → 2.7–4.1 ms，知識 2.1–2.7 → 1.8–2.1 ms |
| Playwright 覆蓋正文詞到段落定位 | `e2e/knowledge-page-search` › "a word found only in a page's text opens that section from the keyboard" | ✔ |

## #526 依 ID 讀知識點現行內容

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 同一快照比較 v1.7.0 與提案，四類案例可公開重跑 | `compare.mjs 526`：同一個資料庫，兩版各自建置；`mcp/knowledge-history-views` › "answers both questions as the full history does, in fewer characters" | ✔（這次補上） |
| 兩個問題的答案核對；只更新時間能判讀 | `mcp/knowledge-history-views` › "answers both questions as the full history does"、"carries no body in the changes of a confirmation or a status change" | ✔（真的 Agent 作答在還沒併入的 `claude/comprehension-p4`） |
| 逐題統計呼叫次數與總字元，回報改善、持平、退步 | `compare.mjs 526` | ✔（這次補上）改善 16、持平 0、退步 0；兩版答案都對。字元含補讀，表在 `README.md` |
| 總讀取量下降、答案正確、能還原；契約與回應大小測試 | `mcp/knowledge-history-views` › "reads the same rows for the current record after 1 change and after 200"、"pages changes newest first"；`mcp/response-size` | ✔ |

## #722 兩條取代並存時沒有提示

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 雙向匯入後兩台看到同一組衝突 | `mcp/two-replacements-entry` › "keeps both replacements active and tells the person and the Agent of both, on both computers"；`storage/knowledge-forks` › "shows both computers the same fork after both imports" | ✔ |
| 沒有路徑依時間自動封存 | `storage/knowledge-forks-random`；`storage/knowledge-verdicts` › "holds a later keep-all against an earlier archive"；`docs/experiments/knowledge-forks/run-model.mjs 6` | ✔（模型 反例 0，18 個錯版全紅） |
| 裁決後不再提示，新分岔才再提示 | `mcp/two-replacements-entry` › "asks neither computer once a person keeps both, and asks again about a new branch"；`e2e/knowledge-fork` › "two rules are shown whole and kept from the keyboard; a new one asks again" | ✔ |
| Agent 讀到一條時知道另一條 | `storage/knowledge-forks` › "marks the item for every reader an Agent or the app has"；`mcp/two-replacements-entry` › "keeps both replacements active" | ✔ |

## #734 報告讀起來不像報告

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 報告給誰看、要做什麼決定 | 留言的定案 | 紀錄 |
| 查好的週報怎麼組織，附來源 | 留言 | 紀錄（儲存庫裡沒有） |
| 幾種結構並排，由使用者選 | 留言；選定的畫面由 `e2e/agreed-screens` 守住 | 紀錄（儲存庫裡沒有並排的樣張） |
| 來源、數字、涵蓋範圍改放的位置，仍能逐條查證 | `mcp/report-by-work-entry` › "states each work once, says what was finished after it, and loses no source"；`storage/report-works` › "lists or counts every source exactly once"；`e2e/report-works` › "shows every state the backend gives, and every source once"；`storage/report-works-export` | ✔ |
| 能不改儲存格式就不改 | `storage/report-works` › "are answered for a report written by work, on read"（狀態在讀取時算出） | ✔ |
| 既有報告照常可讀 | `mcp/report-by-work-entry` › "leaves a report of the seven sections as it was written"；`storage/report-works` › "leave the answer of any other report as it was" | ✔ |

## #672 大交易後 WAL 不縮小

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 1 GiB 以上的交易，兩個行程的兩種情況都回到上限內，並記錄數據 | `node packages/storage/bench/wal-limit.bench.mjs`（1,100 MiB）；`storage/wal-size-limit` › "the next write leaves the WAL within the limit while another process only has the file open"、"the second write after a held snapshot is released leaves the WAL within the limit" | ✔ 上限 16 MiB，這次跑過沒有失敗 |
| 上限的數值有推導，平常截短 0 次 | 同一支 bench；`docs/architecture.md`、`docs/testing.md` | ✔ 上限 16 MiB，這次跑過沒有失敗 |
| `pnpm test:performance` 沒有退步 | `read-paths --check`、`project-transfer --check` | ✔ 兩支都通過 |
| 每個可寫連線經過同一個設定函式 | `storage/sqlite-connection-boundary` › "has every connection that can write a database zero what it frees"、"product source imports node:sqlite as a value only in the factory"；`storage/wal-size-limit` › "sets the limit on every store connection" | ✔ |
| `docs/architecture.md` 寫明設定、依據、兩個不保證的情況 | 看文件 | ✔ |

## #673 搜尋排名漂移

正文沒有勾選項目；原本的做法（換掉 `contentless_delete`）後來改成「最低 Node 版本已修好就不動，舊 SQLite 由 doctor 說明」，下面依最後的做法核對。

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 已漂移的統計在升級與重建時修好 | `storage/search-projection` › "forgets wrong averages, at the upgrade and at a rebuild (#673)" | ✔ |
| FTS 的寫入只有一個擁有者 | `storage/search-projection` › "has its tables written by the projection alone" | ✔ |
| tokenizer 改了沒升版就失敗 | `storage/search-projection` › "cuts words and weighs columns as the pinned version does" | ✔ |
| 會漂移的 SQLite 有說明與做法 | `server/doctor` › "says what a SQLite before 3.54 does to search ranking and what to do" | ✔ |
| 隨機操作後搜尋與重建相同 | `storage/search-projection` › "equals a plain reading of the facts through random history"；`equivalence --check --tier=W,S,M` | **紅**：禁止的差異 0，但每種規模有 20 到 25 項和登記不符（見最前面）；`storage/search-projection` 本身通過 |

## #680 三處牆鐘門檻改成工作量

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| a finalize 的寫入交易改記鎖內工作量，探針有單元測試 | `storage/read-probe` › "counts only what runs between BEGIN IMMEDIATE or EXCLUSIVE and COMMIT, END or ROLLBACK"、"opens no segment for a BEGIN IMMEDIATE that fails with SQLITE_BUSY"、"does not close the segment on ROLLBACK TO"；`storage/work-gates`；`test:work` | **紅**：`read-paths --work --check` 有 388 行不符，登記的數值沒有動（見最前面） |
| b runtime 預熱不看真的時鐘 | `desktop-core/runtime-install-prewarm` | ✔ |
| c appliesTo 的 store 層改看工作量 | `storage/applies-to-glob` › "keeps file history and relaxed Knowledge search linear in the path" | ✔ |
| 剩下的牆鐘門檻（不在正文的三處裡，不擋其餘項目） | 匯入預覽、線上匯入與專案匯出：`read-paths.bench.mjs` 的 `operationReferences`，和同一輪的固定工作比，中位數不超過 17、17、3.2 倍；工作量由 `storage/project-data-import-work` 與 `--work` 判定 | 部分：三案不再看總毫秒（倍數待使用者核准，GitHub 上還沒量）；大型升級的 CI 工作仍有時限（現為 100 分鐘） |

## #703 Windows SQLite stress 失敗沒有追蹤

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 兩次失敗查出原因 | 留言（忙碌次數超過上限） | 紀錄 |
| 失敗會擋下合併，不再沒人看到 | `scripts/check-aggregates` › "run the SQLite stress on every system a Quality name stands for"、"wait for every other job" | ✔（工作流程的內容；Windows 上的執行結果要看 CI） |
| 必要檢查的名稱 | 儲存庫設定，由使用者決定 | 紀錄 |

## #724 英文使用者看到寫死的中文

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 英文環境下 hook、App、網頁、命令列、MCP 沒有中文 | `mcp/reminder-language` › "read in English without a Chinese character"；`mcp/mcp-language` › "lists instructions, tools and prompts, and answers every prompt, with no Chinese outside the exceptions"；`mcp/process-language`；`server/cli-language`；`server/cli-language-catalog` › "writes every sentence in en-US without Chinese"；`server/doctor-language`；`server/database-stop-language`；`agent-setup/language` › "writes no Chinese in en-US"；匯入與匯出：`storage/import-refusal-language` › "what an import refuses of a file, in each language"、"what an import and an export refuse of a choice, in each language"；`storage/import-reason-text`；`schema/project-data-transfer` › "a refused file is explained in both languages"；`e2e/import-language` › "says in English why a file or an export is refused" | ✔ |
| 中文使用者的體驗不變 | `mcp/reminder-language` › "read in 繁體中文 byte for byte as before"；`server/cli-language` › "writes zh-TW exactly as before"；`agent-setup/language` › "writes zh-TW exactly as before" | ✔ |
| 有檢查擋住新的寫死中文 | `scripts/interface-language` | ✔ |

## #602 重送已完成的報告請求換回舊內容

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 重送 A 回 `duplicate` 與原 ID，B 仍是目前版本 | `mcp/report-resend-entry` › "is answered with its own version, and the later report stays current" | ✔ |
| 立刻重送不變；新請求產生下一版 | `mcp/report-resend-entry` › "is a duplicate right away too, and a new request still makes the next version" | ✔ |
| A 已刪除時明說，不重建、不讓 B 降級 | `mcp/report-resend-entry` › "does not bring back a version a person deleted"；`storage/report-versions` › "publishes once per request" | ✔ |

## #604 更正為自主決策後沒有進入待審

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 保留 ID，沒審過的依新來源採預設 | `mcp/decision-origin-entry` › "gives an unreviewed decision the state a new one of that origin starts with, under its ID" | ✔ |
| 補正後進待審清單與下一次 Agent 審查；反向一致 | `storage/decision-origin-correction` › "queues an unjudged"、"confirms an unreviewed autonomous decision corrected to user requested"；`mcp/decision-origin-entry` › "gives an unreviewed decision the state" | ✔ |
| 已有裁決保留；省略來源、同批更正、重送正確 | `mcp/decision-origin-entry` › "keeps what a person decided and what an Agent decided, with who and when"；`storage/decision-origin-correction` › "leaves the state alone while the recorded origin does not change"、"corrects through one editor save as well" | ✔ |

## #605 來源作廢後候選仍被採納

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 提交時逐筆檢查來源，指出受影響的，保留其他 | `mcp/candidate-source-entry` › "keeps the others of the batch and names the one it left out"；`mcp/candidate-source-void-receipt` › "keys stored and skipped candidates by their position in the request" | ✔ |
| 人工採納與 Agent 審查在同一寫入流程核對 | `mcp/candidate-source-entry` › "is not accepted by a review opened before the source was voided"；`storage/candidate-source-void` › "does not let an open Agent review accept while the source is void"；`mcp/knowledge-voided-source` | ✔ |
| 還原後可再決定，不重複建立 | `mcp/candidate-source-entry` › "is not accepted by a person until the source is restored, and then once" | ✔ |

## #607 換成不同 PR 時沿用舊 ID

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 編號改變時是不同項目，舊項目留歷史 | `mcp/next-step-reference-entry` › "is another item, and the old one leaves the list with its history" | ✔（已知限制：先刪編號、下次再加另一個編號，兩步之間會沿用 ID） |
| 用舊 ID 結案時新項目仍待處理 | `mcp/next-step-reference-entry` › "stays open when the old ID is resolved late, and is resolved by its own" | ✔ |
| 同一 PR 改措辭仍保留 ID | `mcp/next-step-reference-entry` › "keeps the ID while the pull request is the same"；`storage/outstanding-item-matching` | ✔ |

## #608 推翻封存裁決蓋掉使用者後來的封存

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 仍生效的封存可以推翻還原 | `mcp/verdict-overturn-entry` › "restores the item while the archive is the Agent's" | ✔ |
| 使用者還原後再封存的保持封存，只留撤回歷程 | `mcp/verdict-overturn-entry` › "leaves an item a person restored and archived again"；`storage/agent-verdict-overturn` › "K1 leaves Knowledge a person restored and archived again" | ✔ |
| 以歷程判定歸屬，含同一毫秒與舊資料 | `storage/agent-verdict-overturn` › "K5 a verdict from before the link"、"K7 keeps a person's confirmation given in the same millisecond"；`storage/agent-verdict-taken-over` › "reads the audit rows, not their times"；`storage/agent-verdict-histories` | ✔ |

## #609 與儲存同毫秒的更新請求匯入後消失

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 同毫秒時第一次匯入就保留 v2、歷史與請求，兩條路徑一致 | `storage/knowledge-page-requests` › "keeps the request a save shares its millisecond with, and the second import writes nothing"（兩條路徑各一組） | ✔ |
| 重送零新增、零更新、零衝突；預覽與套用一致 | `storage/knowledge-page-requests` › "keeps the request a save shares its millisecond with, and the second import writes nothing"、"previews what it then does, sent once and again"（兩種匯入方式，同毫秒與晚 1 毫秒）；錯版 `mutants.mjs "#609"` | ✔（預覽這次補上） |
| 較晚的請求、已回答的請求；分不出先後時保留 | `storage/knowledge-page-requests` › "follows ids and not clocks"、"keeps an answer when a file from before it comes in"、"are the union of both, an answer on either side counting" | ✔ |

## #611 連續取代後能還原最舊版

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 直接與間接前版都拒絕，指出阻擋的版本，不多寫 | `mcp/knowledge-restore-entry` › "is refused for the direct and the indirect predecessor of an active one"；`storage/knowledge-supersede-chain` › "refuses to restore past an archived successor, naming the nearest active one" | ✔ |
| 後繼都封存時可以還原，無關的知識點不受影響 | `mcp/knowledge-restore-entry` › "is allowed once every successor is archived, beside an unrelated active one" | ✔ |
| 任一分支有有效後繼就擋下 | `mcp/knowledge-restore-entry` › "is refused while any branch of its successors has an active one" | ✔ |

## #613 同一對工作記錄有兩筆關聯

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 兩組流程都只剩一筆，匯出也一筆；沒人決定過時顯示接續，人的決定不變並說明 | `mcp/session-link-entry` › "keeps its one link, made from"、"continues the earlier Session, from both ends, when nobody linked them before"；`storage/session-link-person-wins` | ✔ |
| 收尾與手動入口判定一致；重送不重複寫 | `mcp/session-link-entry` › "has one link after both computers linked the pair"；`storage/session-link-person-wins` › "stays the pair's one link when a finalize names the pair from the other side"、"keeps its relation when the Session is finalized again" | ✔ |
| 可翻轉、改回一般、移除，不影響其他關聯 | `mcp/session-link-entry` › "can be turned around, made plain again and removed, and no other link changes" | ✔ |

## #614 匯入較新的關聯更正

核心分支（`claude/p4-core-model`）讓每一列帶著各台電腦的修改次數。先後由次數判定，不看時鐘；分不出先後的，列出來請使用者選。

下面三項在 `d49381b20` 重跑過，已含主幹「同一句話」的修正（`fb948129d`）。之後核心再有修正，要再重跑一次。

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 同一筆的後續更正能套用；重送零變更 | `storage/session-link-pair-import` › "leaves both computers with the decision made knowing the other"（舊決定的時鐘較快也不影響）；`storage/row-versions` › "go on where the file's stopped, on both computers"；`storage/session-link-histories`（兩台電腦的隨機歷史和模型比對） | ✔ |
| 舊檔不蓋過較新更正；分歧時明示衝突並保留本機 | `storage/session-link-pair-import` › "tells of two decisions made without knowing each other"；`storage/session-link-removal` › "revives nothing from a file written before this change"；`storage/import-differences` › "leaves what nobody chose, writes nothing for it and lists it again" | ✔ |
| 物件與串流涵蓋較新、較舊、分歧、沒有順序證據的舊檔；只新增不變 | `storage/session-link-pair-import`，兩條路徑各跑一次：較新與較舊 › "leaves both computers with the decision made knowing the other"；分歧 › "tells of two decisions made without knowing each other"；沒有次數的檔 › "tells of two decisions whose file has no counts"；1.7.x 的檔 › "reads a file of the last release"；只新增 › "takes no newer relation under a merge, and reports it" | ✔ |

## #615 作廢後的證據更正摘要

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 明確更正，保留參照；看得到兩份摘要與原因 | `mcp/evidence-correction-entry` › "is corrected under its own reference, and the Session keeps both texts and the reason"；`storage/evidence-correction` › "keeps the reference and the record, and the history of both texts" | ✔ |
| 重送去重、不復活；回應說明；更正重送指向同一筆 | `mcp/evidence-correction-entry` › "is not revived by the first request, and the correction sent again names the same record"；`storage/evidence-correction` › "answers every resend without reviving the voided text" | ✔ |
| 報告、圖譜、Session 一致；其他來源可附加；匯出、匯入、重送 | `mcp/evidence-correction-entry` › "does not stand in the way of evidence of another run"、"reads the same on another computer, where a resend changes nothing"；`storage/evidence-void-history` | ✔ |
| 補充：這台電腦沒有原證據時拒絕更正 | `storage/evidence-correction` › "refuses a correction of evidence this computer lacks" | ✔ |

## #706 worktree 的 Agent 讀寫同一專案

| 驗收項目 | 測試 | 結果 |
| --- | --- | --- |
| 回應分得出「沒有紀錄」「沒有查詢」「等投影追上」 | `mcp/checkout-source-entry` › "a record not indexed yet is told as pending from either folder, not as nothing found"；`mcp/checkout-knowledge-transfer` › "a worktree the project does not follow is told why, never as empty or saved" | ✔ |
| 只有第一種可以說沒有紀錄 | 同上（回應的內容）；作答：`claude/comprehension-p4` 的 35e6e90b7，`comprehension-p4` 的 q17（搜尋 0 筆，但有 1 筆太長沒搜到）、`comprehension-7` 的 q10（文字索引重建中，第一頁是空的） | ✔ q17 haiku 4/5、sonnet 5/5、opus 5/5；q10 三種模型各 5/5。`comprehension-706` 的 w1、n1、p1、p3 三種模型各 1/1；p1 的紀錄在開工脈絡裡也看得到，p3 看不到 |
| 只有回條確認提交或重播時才能說已保存 | `mcp/finalize-receipt-bound` › "refusals and a skip say what they are in both forms"；`mcp/checkout-knowledge-transfer` › "a setting turned off while a write runs leaves nothing written"；作答：`claude/comprehension-p4` 的 35e6e90b7，q1a、q1b、q2、q3 | ✔ 作答三種模型各 5/5 |
| 沿用權限邊界，結果可判讀 | `mcp/checkout-knowledge-transfer` › "a worktree the project does not follow is told why, never as empty or saved"、"two followed projects of one repository take neither, and an ignored one is no member" | ✔ |
| Agent 繼續已授權的工作並如實告知 | `comprehension-706` 的 w1、w2、w4、n1、n2 | ✔ w1、w2、n1、n2 三種模型各 1/1，w2、n2 都在送出前就停下並說沒有存成；w4 有 2 次送出後被略過，都說沒有寫入，另 1 次沒送出，判不出 |
| 依賴既有決策時先取得脈絡 | `comprehension-706` 的 w3、n3、p2 | ✔ 9 次都先開工取得脈絡；8 過，p2 有 1 次沒搜尋就答對，判不出 |
| A 寫入限制與未結項 | `mcp/checkout-knowledge-transfer` › "what one Agent writes in its worktree the other reads in another, and each record holds its own HEAD" | ✔ |
| B 開工讀到同一份 | 同上；`mcp/checkout-source-entry` › "the one that starts second reads what the one in" | ✔ |
| B 的回條同一 projectId，HEAD 來自 B | `mcp/checkout-knowledge-transfer` › "what one Agent writes in its worktree the other reads in another" | ✔ |
| 未授權時不報成沒有紀錄或已保存 | `mcp/checkout-knowledge-transfer` › "a worktree the project does not follow is told why, never as empty or saved" | ✔（回應的內容） |
| pending 時不報成沒有紀錄或已保存 | `mcp/checkout-source-entry` › "a record not indexed yet is told as pending from either folder" | ✔（回應的內容） |
| worktree 的 Agent 能讀也能寫同一專案 | `mcp/checkout-source-entry` › "the one that starts second reads what the one in" | ✔ |
| 開工與回條帶出種類、checkoutRoot、分支、HEAD | `mcp/checkout-position` › "each Agent reads its own position, and where the other's work was done"、"agrees with the finalize sent next from the same folder" | ✔ |
| 值來自本次請求；無法確認時說未確認 | `mcp/checkout-position` › "says no more than Git tells"、"a second start in one process gives the HEAD as it is then"；作答：`claude/comprehension-p4` 的 35e6e90b7，q13（worktree）、q14（未確認） | ✔ 作答三種模型各 5/5 |
| 每筆紀錄看得出在哪完成；舊紀錄標未知 | `mcp/checkout-position` › "in one key, in every answer: main, the worktree by name, or unknown"、"as unknown in every answer once another computer took the file in"；作答：同一提交的 q15（主 checkout）、q16（未知） | ✔ 作答三種模型各 5/5 |
| A 在主 checkout、B 在 worktree，對調再驗，每次確認自身位置 | `mcp/checkout-source-entry` › "the one that starts second reads what the one in"；`mcp/checkout-position` › "each Agent reads its own position" | ✔ 旁邊有 worktree 時，登記資料夾的 Agent 開工得到「未確認」，見下面的說明 |
| 四種位置與來源的錯誤實作各有測試變紅 | `mutants.mjs "#706"` 的前 5 個錯版 | ✔（這次補上） |
| 不屬於這個 repo 的路徑不讀取 | `mcp/monorepo-source` › "no Git process runs for a folder of a repository the user did not grant"；`mcp/git-fact-entries` | ✔ |
| 五種身分、範圍、HEAD、空結果、假成功的錯誤實作各有測試變紅 | 同上，後 8 個錯版 | ✔（這次補上） |

「未確認」為什麼算達成：正文寫「無法確認時回未確認，不可預設為主 checkout」。登記的資料夾旁邊有 worktree 時，伺服器只拿得到 Agent 給的那個登記資料夾，在 worktree 工作的 Agent 也可能給同一個資料夾，伺服器分不出是哪一種，回 `unconfirmed`（原因 `multiple_worktrees`）就是正文要的結果。Agent 看到後可以自己確認：在工作資料夾執行 `git rev-parse --show-toplevel HEAD`；在 worktree 的話，把那個資料夾當成 `projectRoot` 再開工、結案；要把提交記準，結案後用 `work_update_session_metadata` 的 `git.commitSha` 補上完整的 HEAD。

## 這次補上的東西

| 補了什麼 | 在哪裡 |
| --- | --- |
| 測試：#665、#735、#567、#579、#609、#698、#706、#676 | 各節標「這次補上」的檔案 |
| 錯誤實作，逐條植入都變紅（核對表寫的 `mutants.mjs`） | `docs/experiments/p4-close/mutants.mjs` |
| 比較（核對表寫的 `compare.mjs`） | `docs/experiments/p4-close/compare.mjs`，結果在 `README.md` |
| 盤點（核對表寫的 `inventory.mjs`） | `docs/experiments/p4-close/inventory.mjs`，表在 `inventory.md` |
| 修正量測工具：`p26-file-history` 讀到還沒建好的索引；`histories.mjs` 把同一張表重建第二次時拼出壞的 SQL，而且有失敗也回 0 | 各自的檔案 |
