# 設計紅隊：未結項由誰結案（closing-path-design 第 1 輪）

規則模型：無新規則（這是設計與審查的原文，規則由任務書與處置定）
例外：無

結論：方向對，`cur` 的式子可以用，隨機 4 萬組沒有遺失。開工前要補五處：`reopened` 少了先後條件；`closingDoubt` 沒出現會被讀成「已確認」；work_get_session 沒寫哪些讀法會帶狀態；規則和回條的修正已經歸 human-text-kept，要現在交過去；`closingDoubt` 的值和 evidence-stands 剛推的名稱撞在一起。六個提交可以減成三個。顧問說的兩個反例都重現了，另外多做出一個，會把使用者重開的項目再次結掉。

設計結論：H 0 M 5

- 基準 d4876f8f6。human-text-kept 讀本機的 215f67cf2。遠端後來到 73703319b，我用唯讀 API 比對過，outstanding-item-service.ts 沒有變，它的第 8 項仍未提交。
- 模型：models/closing-event.mjs。
- 重現：rtcp/ 的 repro.mjs、rev.mjs、p8.mjs、cost.mjs，輸出是同名的 .out。資料全是合成的。

## 要改的五件（M）

### M1 `reopened` 要寫成「結案在重開之前」
- **會遇到什麼**：使用者在網頁新增一個下一步，工作 S 在另一台把它做完，這台匯入後仍是待處理。照顧問原句「S 以前結過」實作，S 在這台再送會被拒，還說「有人重新開啟」，但沒有人重開過。
- **位置**：advice-closing-path.md 第 1 節 `reopened(S,i)`。
- **證據**：repro.out P4，`literalFormula_S=1`、`withBefore_S=0`。模型錯版「重開不看先後」604 組錯。
- **最小修法**：`reopened(S,i) ⟺ σ=pending ∧ ∃ w∈cur(i): w.source=web ∧ ∃ c: c.actor=S ∧ c.source=agent ∧ c.from=pending ∧ c.t < w.t`。建立事件不可能晚於結案，所以不必另寫例外。

### M2 `closingDoubt` 沒出現，會被讀成「已確認」
- **會遇到什麼**：結案工作沒跑驗證（not_run）或還在進行中，欄位不會出現。說明句卻寫「出現時要說已結案但未確認」，反過來讀就是「沒出現＝確認過」。使用者問的正是「測了沒」。
- **位置**：第 1 節 `doubt`、第 5 節的說明句。
- **證據**：盤點 out1 #6，failed、in_progress、not_run 都能結案；`doubt` 只列 failed。
- **最小修法**：把兩件事分開。
  - `closingDoubt` 只說「紀錄本身靠不靠得住」：沒有紀錄、說法不一、工作不在、已作廢。拿掉 `verification_failed`。
  - 驗證一律看 `verification` 的值，凡是有結案工作就帶，包括 not_run 與沒回報。
  - 說明句改成：`No closingDoubt means only that the record names its closer. It never means tested: read verification, and say so unless it is passed.`
  - 畫面在驗證不是「通過」時都顯示既有的驗證標籤。它是中性的狀態，不是警告，正常項目不會看起來有問題。

### M3 work_get_session 沒寫哪些讀法會帶狀態
- **會遇到什麼**：工具說明建議用 `view=handoff`。這條路另外組欄位，不會自動帶上新欄位。只改完整讀取的話，照建議讀的 Agent 還是只看到「尚未測試」。
- **位置**：session-agent-read-service.ts 的 `projected`；顧問第 5 節沒有提到。
- **證據**：repro.out P7，handoff 與 completion 都含 `session.workSummary.nextSteps`。
- **最小修法**：`nextStepStatuses` 跟著 `session.workSummary.nextSteps` 這個欄位走：選到原文就帶狀態。測試涵蓋完整、handoff、completion、只選該欄四種讀法。

### M4 規則和回條的修正已經是 human-text-kept 的工作
- **會遇到什麼**：human-text-kept 任務書第 8 項已寫明「收成一份規則，兩處共用」「取全部」「closedBy 用同一組事件」，和顧問的提交 1、2 大半重複。照順序等它合入再改，會先合進兩個錯的述詞，再改同一段第二次。
- **位置**：prompt-human-text-kept.md 第 8 項；human-text-kept 的 `REOPENED_SQL`、`closedByActorSession`。
- **證據**：下一節 P1 到 P3。
- **最小修法**：現在把 M1 的 `reopened` 與顧問的 `applied` 交給 human-text-kept，併進第 8 項，附 P1 到 P4 當必紅測試。本卡只接它的片段來加欄位。

### M5 `closingDoubt` 的值和別處同字不同義，整理審核也沒有式子
- **會遇到什麼**：
  - 決定那邊的 `reason: missing` 是「項目不在這台」，這裡的 `missing` 是「結案工作不在這台」。
  - evidence-stands 已推的 `sourceState` 用 `verification_failed`，也把工作不在算成 `voided`。Agent 會在同一份 work_get_session 裡同時讀到兩套。
  - 說法表說整理審核的存疑「依 evidence-stands」，第 1 節的 `doubt` 卻只看 closer，整理審核永遠沒有存疑。
- **位置**：第 1 節 `doubt`；evidence-stands 的 core/index.ts、query/validity.ts、query/cleanup-evidence.ts。
- **證據**：`git diff d4876f8f6 origin/claude/evidence-stands -- packages/core/src/index.ts packages/storage/src/query`。顧問說找不到這個分支，現在本機已有。
- **最小修法**：
  - `missing` 改名 `closer_not_here`。
  - 補一行 `doubt = voided 若 by=cleanup_review ∧ ¬CLEANUP_STANDS_SQL(提案)`。
  - 還算不算數直接用 `SESSION_STANDS_SQL` 與 `CLEANUP_STANDS_SQL`，不另寫。

## 1. 式子對不對

| 部分 | 判定 | 依據 |
|---|---|---|
| `cur` 與上界 | 對 | 模型遺失 0。拿掉上界 1,375 組錯，不分狀態 938 組錯 |
| `by`、`closer` 全體一致才說 | 對 | 用編號挑一則 400 組說錯人 |
| `doubt` | 要改 | M2、M5 |
| `applied` | 對 | 只看狀態相同 6,442 組錯 |
| `reopened` | 少先後 | M1 |
| `level` | 沒有另外打 | 屬 human-text-kept 與 evidence-stands |

**上界會不會選錯**：檔案較早時不會，因為資料列的時間跟著被採用的那一份走（模型走到 11,224 次）。資料列被往後推時有兩個窄縫：

- **保留選擇**：往後推 1 毫秒，要另一台剛好在下一毫秒有同狀態的事件才會錯。模型故意讓時間很擠，4 萬組中 11 組。接受。
- **1.7.36 留下的資料**：舊版在項目換位置時會更新資料列時間而不留事件（v1.7.36 outstanding-item-service.ts:545、562）。另一台若在這段時間也結了同一項，會說成另一台的工作（P6 重現；我直接改資料列時間來模擬舊版，沒有跑舊版）。兩邊都確實結過，狀態也沒錯，列為已知限制。

我試過換成「先取最後時刻，再看狀態」。三種界線情況都沒有比較好（80、1,206、787 組，對原式的 11、497、786 組），所以不建議換。

## 2. 隨機模型

`bash S/rule-check.sh run S/models/closing-event.mjs` 的輸出：

```
通過：closing-event.mjs（隨機 40000，遺失 0）
```

模型本身的輸出（節錄，每個錯版只列組數）：

```
隨機 40000
遺失 0
走到：已結案 603513，同刻說法不同 3827，人看過才重開 36540，匯入 52510（檔案較早 11224），保留選擇往後推 1155
基準 現在的清單規則（同狀態的最後一則，沒有上界） 紅    1755 組
錯版 拿掉上界（同刻仍取全部） 紅                        1375 組
錯版 同刻用編號挑一則 紅                                400 組
錯版 最後一則不分狀態 紅                                938 組
錯版 已套用不看現在的結案者 紅                          6442 組
錯版 重開看沒有上界的最後一則 紅                        289 組
錯版 重開不看先後（顧問原句「以前結過」照字面） 紅      604 組
```

- 標準答案：每份資料列帶著「造成它的那次操作」，操作帶著「寫的人當時讀過誰的結案」。匯入只會整份採用或整份不採用。
- 只有兩處用到事件時間：判斷「可以不說」時，看有沒有同刻而說法不同的事件；判斷「沒人重開卻說重開」時，看結案是否早於重開。
- 主測裡保留選擇推的量小於事件間隔。真的推 1 毫秒的情況另外印成「界線」，沒有藏起來。

## 3. human-text-kept 的兩個述詞

在 w-nd 的 dist 上用公開入口做出資料，再跑從該分支抄出的 SQL。

| # | 情境 | human-text-kept | 正確 |
|---|---|---|---|
| P1 | A 結 → 人重開 → B 結 → A 重送 | `closedByActorSession` 說 A 已套用 | 現在是 B 結的 |
| P2 | 使用者在本機結，檔案帶進 A 較晚的結案 | 說 A 已套用 | 現在是使用者結的 |
| P3 | S 結，使用者在 B 台重開；另一台由 T 再結；B 台匯入選本機 | `REOPENED_SQL` 匯入前 1，匯入後變 0 | 仍是使用者重開 |

- 顧問的兩個反例（P1、P2）成立。
- **P3 比顧問寫的嚴重**：變成 0 之後，S 重送會通過 `AND NOT REOPENED_SQL`，把使用者重開的項目再結一次。述詞的值是實測；「會再結一次」是讀 `transitionPendingInTransaction` 得出，因為該分支沒有建置。換成 M1 的式子後答 1。

## 4. Agent 看得懂嗎

除了 M2、M3、M5：
- `later_session` 遇到 not_needed 是「被取代」，不是做完。說明句要加：`With status not_needed it was replaced or dropped, not done.`
- 字典裡只有結案工作帶 `verification`，來源工作不帶。要寫明「沒有這個欄位＝這裡沒說」，否則會讀成沒驗證。
- 沒跑驗證要不要提醒：要說出來，但不要當成疑慮（M2）。
- 有使用者決定的工作，work_get_session 現在就會在 `decisions[].followUp.parts` 說結案者（rev.out）。盤點寫「完全不說」只對沒有這種決定的工作成立。兩處要讀同一段 SQL，並各有一條相等測試。

## 5. 使用者看得懂嗎

| 說法表的句子 | 問題 | 建議 |
|---|---|---|
| 整理審核結案／整理審核：列為已知限制 | 會以為有人審過；介面寫明「Agent 的判斷會立即生效」，而且「整理審」在語系檔 0 處 | Agent 整理未結項時結案，依據 n 筆工作／Agent 整理時列為已知限制 |
| 來源工作更新時移除（沿用） | 不是沿用；現在是「來源 Session 更新時移除」 | 兩種字選一種，全部一起改 |
| 手動標為不需要 | 既有的字是「不再需要」 | 手動標為不再需要 |
| 編輯來源工作時從清單移除 | 看不出是誰做的 | 併入「手動結案」（見第 6 節） |
| 升級舊資料時帶入的狀態 | 不懂內部的人不知道是什麼 | 舊版留下的狀態，未記錄由誰結案 |
| 沒有結案紀錄 | 和狀態「已完成」並排像矛盾 | 未記錄由誰結案 |
| 有多筆同時的結案紀錄，無法指明 | 太長，也不知道要做什麼 | 兩台電腦同時結案，無法確定是哪一筆 |
| 由「標題」結案＋「驗證失敗」標籤 | 標籤貼在項目旁，像是項目本身失敗 | 標籤放在工作標題後面，寫「該工作驗證失敗」 |
| 結案的工作不在這台電腦上 | 可以 | 不改 |
| 由「標題」結案，該工作已作廢 | 可以，和「來源工作已作廢」一致 | 不改 |

## 6. 過頭了沒有

- **不做提交 6**（閱讀面板列整理依據）：整理面板現在已列理由與證據，使用者沒有損失。
- **不加 `user_edit`**：畫面寫「手動結案」就涵蓋兩種。顧問說「既有值只有一處變」也不對：`user` 會變窄，還多了 `unknown`。
- **三個提交就夠**：
  1. 儲存層與型別：接 human-text-kept 的片段，加結案工作、驗證、存疑，拿掉 `superseded`。
  2. Agent 兩個出口與說明：清單字典、work_get_session。
  3. 網頁。
- **revision 的副作用**：
  - 確實要改。rev.out：沒有使用者決定的工作，後續事項結案後帶舊 revision 得到 `session_unchanged`，三種結法都一樣。
  - 升級後每筆有後續事項的工作會重讀一次。沒有後續事項時不要輸出空陣列，那些工作的 revision 就不變。
  - 結案工作改標題或更正驗證時，來源的 revision 也會變。決定那邊帶標題，已經是這樣，可以接受。
  - revision 每次現算；搜尋 `sessionDetailRevision|sameSessionRevision` 只命中 session-agent-read-service.ts，沒有存進投影或快取。知識頁的 `session.revision` 是另一個數字，不受影響。
  - store.ts:2238 的註解說 Agent 的讀取不帶狀態，要一起改。

## 7. 撞檔與開工時間

| 分支 | 會不會改到同一段 | 怎麼排 |
|---|---|---|
| human-text-kept | 會：`CLOSED_BY_SQL`、回條兩個述詞、`partsOf` 選事件 | 等它的第 8 項提交；M1、M4 現在就交過去 |
| evidence-stands | 會：decision-follow-up.ts 的 `partsOf`、`followUpSql`、`readFollowUp`，core 的 `DecisionFollowUpPart` | 疊在它後面；它的三個相關提交已推 |
| true-totals | server.ts 不同段；和 human-text-kept 合併時已有一處衝突（work_apply_metadata_backfill 的說明），不是本卡的段落 | 不必等 |
| search-fold | 只碰清單的文字篩選與 docs/mcp-tools.md:394，本卡改它上一行（:393） | 不必等，文字可能要手動合 |
| decision-web | 遠端還沒有這個分支；會用到決定的後續狀態與同一組狀態字 | 本卡不畫決定區塊；狀態字放 utils/status.ts 共用 |

最早開工：human-text-kept 第 8 項提交並推上去之後，就可以疊在它與 evidence-stands 的合併上做提交 1，不必等它們進主線。提交 3 要等使用者看過圖。

## 其他（L）

| # | 內容 | 證據 | 處置 |
|---|---|---|---|
| L1 | 匯入時使用者選「保留已結案」，仍寫「來源更新時移除」，也會被「隱藏來源…移除」藏起來；程式註解說這種算使用者結的 | P5 | 列已知限制；要修就讓那次選擇留一則事件 |
| L2 | 1.7.36 推後資料列時間而沒留事件 | P6，模型 497 組 | 已知限制 |
| L3 | `notNeededByActorSession` 同樣只看狀態 | P8，A 算 1、式子算 0 | 做不出公開入口的錯；一起改讀 `cur` |
| L4 | 檔案少了事件時可能說錯人 | 模型 786 組 | 沒做出產品會少事件的路徑，先不處理 |
| L5 | 顧問說成本隨「比資料列晚的事件」變多，其實不會，上界直接跳過 | cost.out | 改掉說明即可 |

## 入口對照表

| 出口 | 設計後讀什麼 | 判定 |
|---|---|---|
| E1–E3 清單與改狀態回應 | 同一段 `cur` | 可以 |
| E4 篩選、全選 | 同一段放 WHERE | 可以；`unknown` 要能篩，否則各值加總不等於總數 |
| E5 工作詳情 | 物件陣列 | 可以；空白項目現在回 `unknown`，要留 |
| E6 決定 | `partsOf` 改接 | 等 evidence-stands |
| E7 work_list_decisions | 不動 | 可以 |
| E8 work_get_session | 要跟著欄位走 | M3 |
| E9 整理面板 | 不動 | 可以，已有證據 |
| E10 回條 | `applied`、`reopened` | M1、M4 |
| E10b 完成存檔的取代清單 | 顧問漏列 | L3 |
| E11 匯出 | 不動 | 可以 |

## 四問

1. **根因**：是。根因是「造成現在狀態的事件」有多份定義。M4 讓它只改一次。
2. **同類**：搜尋 `git grep -nE "ORDER BY [a-z.]*created_at DESC, [a-z.]*id DESC LIMIT 1" d4876f8f6 -- packages/storage/src`，命中兩處（service:193、decision-follow-up:34），都在設計內。搜尋 `actor_session_id`（不含遷移）另外找到 service:1186（P1、P2）與 :1202（L3）。
3. **公式**：可以。邊界：
   - 沒有事件：未記錄。
   - 單一事件：照說。
   - 同刻全部一致照說，不一致就不說。
   - 極大：1 萬則較晚的事件，每次約 1.8 微秒，和 0 則相同；其他項目多 100 倍也相同（cost.out，簡化的表）。
4. **動測試**：沒有。產品檔與測試都沒改。

## 規則層級

| 規則 | 層級 |
|---|---|
| `cur`、`by`、`closer`、`doubt`、`applied`、`reopened` | 數學式 |
| 有效件數（作廢、整理依據） | 數學式，沿用 evidence-stands |
| `nextStepStatuses` 跟著欄位走 | 一般程式碼：是欄位對照，沒有式子可化簡 |
| 說法與分類名稱 | 文字：列舉對照 |

## 主張分級

- **實測**：模型全部數字；P1、P2、P4 到 P8；P3 的述詞值；revision 三種結法；成本；兩兩合併的衝突（`git merge-tree`，用本機的 215f67cf2、6a2389011、bafd441a5）。
- **讀碼**：P3 之後會再結一次；1.7.36 不留事件；`projected` 另外組欄位；evidence-stands 的名稱；search-fold 改的位置。
- **前例**：沒有新增，沿用前例研究。
- **推論**：Agent 會把「沒出現」讀成確認過（沒有跑理解實測）；三個提交夠用；畫面用字的建議。

## 反例嘗試

- **做出來的**：P1 到 P6、P8，以及 `session_unchanged`。
- **沒做出來的**：
  - 檔案較早時上界選錯。
  - 三台輪流匯入後，沒有同刻事件卻說錯人。
  - 作廢、還原、永久刪除結案工作後存疑說錯。
  - 使用者重開再由別人結時指回第一個人。
- 模型第一版對規則報了 1 組錯，追到是保留選擇推的 1 毫秒撞上別台事件，所以改成獨立的「界線」列出。

## 未查

- human-text-kept 沒有建置，P3 的最後一步沒有實際執行。
- 沒有跑 1.7.36 本身；P6 是模擬。
- 模型沒有來源工作的作廢與永久刪除，也沒有暫停的專案。
- 整理審核加匯入沒有在產品上重現，只在模型裡有。
- 每頁約 52 筆、真正 SQL 的讀取量、Node 24 都沒有量。
- 沒有開網頁，用字只比對語系檔；沒有跑 Agent 理解實測。
- decision-web 沒有程式可讀，只讀了任務書。
