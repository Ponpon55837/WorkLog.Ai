# 規則之後的變更 紅隊報告
H 1 M 4 L 6

- 受審 `012c4020798f5537508cf198609b331503be1da4`，基準 `175836bac`（merge-base 已確認）。
- Node 26.15.1（SHASUMS256 相符），4 核 Linux，只用合成資料。受審工作樹乾淨，沒有推送。
- 腳本放在 `$SP/rt/`，以 `BASE=<checkout> tsx <檔案>` 執行；`$SP/base` 是基準版複本。
- 毫秒是單機數字，有些量測時機器同時在跑測試，這些會註明。

**結論：列算得對，沒有找到反例。問題在成本保護、複查失效條件、「還沒跟上」的說法，以及測試缺口。建議 H1、M1 修好再出版。**

## H1 投影比對沒有成本上限，一次合法寫入就能鎖住資料庫

**重現**
- `lock.ts`：10 個 Session × 20 檔（200 條相異長路徑）。另一個行程記錄一條規則，含 12 條樣式。
- `match-cost.ts`：同樣的資料，規則含 30 條樣式。
- 樣式各 16 顆星、最長 886 字元，`recordKnowledgeInputSchema` 判定合法。

```ts
// lock.ts 核心
const appliesTo = Array.from({length:12},(_,e)=>"*"+("a".repeat(60)+"*").repeat(14)+"a".repeat(e+1)+"*");
// Session s 的檔案：Array.from({length:20},(_,f)=>`${"a".repeat(960)}/${s}-${f}`)
// 行程 B：store.recordKnowledge({..., appliesTo})
// 行程 A：同時反覆 store.finalizeSession({..., changedFiles:["x.ts"]})
```

**輸出**
```
finalize in another process: 5063ms ERR_SQLITE_ERROR database is locked
finalize in another process: 5010ms ERR_SQLITE_ERROR database is locked
finalize in another process: 5007ms ERR_SQLITE_ERROR database is locked
finalize in another process: 2074ms finalized
recordKnowledge ms 17297
```
這次機器有其他負載。較空閒的那次是 11,731 ms，另一行程失敗兩次。

| 30 條樣式 | 受審版 | 基準版 |
|---|---|---|
| `recordKnowledge` | 28,298 ms | 3,508 ms |
| 之後一次 finalize | 2,763 ms | 158 ms |

**原因**
- `knowledge-waiting.ts` 的 `matching()`（237 行）、`matchedPaths()`、`lostBy()`（451 行）呼叫 `subject.matches(路徑)` 時都沒有給 budget。
- 切片的 50 ms 預算只在單位之間檢查。`finish()` 的重找不受它限制，而且在寫入交易內執行。
- 成本是「相異路徑 × 樣式 × 長度」，沒有上限。背景切片在 server 主執行緒走同一段程式。
- 匯入允許 100 條 × 4,096 字元，會更重（推論，未量）。

**平常的樣式不受影響**：L 級 20,000 條路徑、30 條一般 glob，記錄只要 145–258 ms。

**這原本有測試**
- 被刪的 `later-change-index.test.ts`「stops a 15-star entry … at the match ceiling」就是守這件事。
- `applies-to-glob.test.ts` 對重樣式的 `knowledgeToReviewTruncated: true` 斷言被拿掉。
- `docs/testing.md` 現在寫「模擬在寫入時由投影完成；案例只限制讀取的耗時」。

**最小改法**：投影比對帶固定預算。用完就把該規則記進 `projection_skips`，讀者已會回 `pending/skipped`。再補一個量寫入端工作單位的測試。

## M1 複查會收下沒看過後續工作的判決，並清掉旗標

**重現**（`review.ts`）
```ts
// 規則 created_at=2026-01-01，appliesTo ["src/a.ts"]
fin("newest", "2026-06-01T00:00:00.000Z");
// requestAgentReview → getAgentReviewContext（只看到 newest）
fin("backfilled while open", "2026-05-01T00:00:00.000Z");   // 複查開著時補登
// submitAgentReviewVerdicts([{ itemKind:"knowledge", itemId, verdict:"confirm", reason }])
```

**輸出**
```
受審版 outcome "applied"        之後 possiblyStale: null
基準版 outcome "skipped_stale"  之後 possiblyStale.sessionCount: 2
```

**原因**：`knowledgeFingerprint` 由「之後的 Session 筆數」改成「最新一筆 `id@完成時間`」。較早的補登不會改變最新一筆，指紋就不變。同理，作廢或還原較早的 Session 也不會讓判決失效（推論）。

**最小改法**：開複查與收判決時，把之後所有 Session 的 `(id, completed_at)` 或筆數放進指紋。這只算單筆規則，成本與打開單一規則相同。

## M2 兩個索引都落後時只寫 `search`，沒有旗標會被看成仍有效

**重現**（`both.ts`）：另一條連線改一筆 Session，再 `BEGIN IMMEDIATE` 佔住寫入鎖，這時讀回想與開工脈絡。這是平常的並行寫入就會遇到的狀態。

**輸出**
```
一般   recall 命中 "Lease rule"，有 possiblyStale    completeness complete
並行   recall 命中 "Lease rule"，沒有 possiblyStale  completeness {"pending","projection":"search","reason":"behind"}
       context 同樣 0 個旗標，只寫 search
```

**原因**：`combinePending` 同嚴重度只留第一個。技能文件只說「`pending` on `session_paths` 時旗標可能不全」，`docs/mcp-tools.md` 對 `search`/`behind` 的說明是「照給結果」，所以 Agent 看不出旗標缺了。

**最小改法**：旗標沒給時另外寫明，或在 `COMPLETENESS_RULE` 與技能文件改成「任何 `pending` 都表示沒有 `possiblyStale` 不能當成仍有效」。

## M3 知識頁拿掉了「沒有標示不代表沒有變動」

**證據**（讀碼與語系檔，沒有開瀏覽器）：`KnowledgeView.vue` 改用通用的 `PendingNotice`，說的是「結果」不完整。實際上清單完整，缺的是旗標。

| 狀態 | 現在顯示 | 會被讀成 |
|---|---|---|
| rebuilding | 整理中：索引正在建立，完成後會自動顯示。 | 有知識還沒列出 |
| behind | …結果可能還少了剛寫入的內容。 | 少了幾筆知識 |
| skipped | 部分紀錄讀不出來，沒有算進結果。 | 有知識沒列出 |

被刪的原句是「沒有標『可能過時』不代表沒有變動」。L 級重建約 7.5 分鐘（實作報告的數字），升級後每位使用者都會看到一次。

**最小改法**：知識頁用自己的文案，例如「『可能過時』的標示正在整理，沒有標示不代表仍然有效」。

## M4 五個有意義的錯版沒有測試會紅

我植入 24 個錯版，每個先跑 186 案的相關群。存活的再跑較大的群。

| 錯版 | 較大群結果 | 實際影響 |
|---|---|---|
| 複查未就緒時照收判決 | 184 案全過 | 已重現：由 `rejected/staleness_pending` 變成 `applied`。測試裡找不到 `staleness_pending` 這個字 |
| `CHANGES_PER_PATH_LIMIT` 3→2 | 1,231 案全過 | 已重現：規則自己的 Session 最新時，重建後 `previous` 由 A 變空值，列與真值不同 |
| 大範圍改動算入規則自己的 Session | 354 案全過 | 已重現：`broadChangesSince` 由沒有變 1 |
| 提交後讀取失敗不說 `pending` | 354 案全過 | 寫入回應會像完整答案（推論） |
| 提醒未就緒時不回 `conflict` | 184 案全過 | 影響沒有另外重現 |

- 另有三個存活但影響不明：
  - 打開時算入同毫秒：單筆時 SQL 已先擋掉。
  - 每條規則各走一趟：只影響成本。
  - 舊完成時間照放：只跑了 186 案，擴大確認沒跑完。
- 其餘 16 個都紅。「提醒事實不說未定」在 186 案存活，在較大群才紅。
- **最小改法**：前三個各補一個案例，情境即上表。

## L1 兩個常用讀取變慢，只為了一個標籤
- `breadthWindowOf` 每次重讀最近 200 個 Session 的檔案清單來算 `appliesToBreadth`。
- S 級清單 1.7→30 ms（77→481 列），Session 詳情 1.4→17 ms（19→242 列）。L 級清單 20 ms，仍可接受。
- 不是必要的重算：這個視窗只在寫入時變。可用本連線的 `data_version` 與 `total_changes()` 快取，或由投影存好。

## L2 改標題也要付「打開單筆」的成本
- `trustedOnceCommitted` 在每次更新後都做完整的單筆讀取。
- S 級最舊的寬規則：改標題 34→79 ms，列數 983→10,350；L 級 245 ms。
- 打開單筆本身有必要，因為要數筆數；更新回應不需要。改法：更新只回存好的最新一筆。

## L3 組合字元不同的檔名有旗標、沒有提示
- `nfd2.ts`：規則寫 `é`、檔名是 `e`＋重音符，結果 `flag true … hints 0`，也沒有標截斷。兩邊寫法相同時 hints 是 1。
- 原因：提示的 `filesByKey` 沒做 NFC，投影有做。
- 基準版在這種檔名上連旗標都沒有，所以整體是改善。改法：共用同一個路徑鍵函式。

## L4 「稍後再開就會納入」有兩種情況不成立
- `newer_version`：說「索引會在背景跟上」，但舊版程式永遠不會跟上，該請使用者更新 App。
- 已有開著的請求：再開只會拿回同一個（`duplicate: true`）。升級後說「要重開」，但必須先讓每一項都有判決。實測兩項請求處理一項後仍是 `processing`。
- 網頁版文案連「沒有進行中的請求時」這個前提也沒寫。

## L5 匯出再匯入後，同毫秒的最新一筆會換人
- `imp.ts`：來源是 S24（次新 S15），匯入後是 S15（次新 S6），完成時間相同。原因是匯入重新編 `walk_seq`。
- 原因碼、時間、基準都相同，只有顯示的 Session 不同。改法：匯入時依來源順序編號，或寫明這是允許的差異。

## L6 先刪規則再刪回報會留下一筆永久佇列
- 直接用 SQL 重現：`rule then report … after settle+reclaim: queue [{"t":"knowledge","op":"upsert"}]`。
- 規則列正確消失，只多一筆收不掉的佇列。我沒找到會這樣做的產品路徑，實作報告也已自承。

## 四問
1. **根因？** 讀取端的重複比對確實從根本移除。但「比對可能很貴」沒有消失，只是搬到寫入交易裡，上限卻一起刪了（H1）。
2. **同類找過？** 投影內三處比對都沒有預算，讀取端單筆打開（`knowledge-staleness.ts` 187、306 行）也沒有。只有提示與「直接／區域」筆數有預算。
3. **能寫成不變式嗎？** 能。列＝未作廢、1–20 檔、非自己、相符的 Session 依 `(完成時間, walk_seq)` 取前二；`previous` 只在晚於基準時保留。空值、單一、全部相符都走同一條路。缺的是成本不變式：一個交易的比對單位 ≤ 固定值。
4. **有沒有為了過關動測試？** 欄位與最早改最新的期望值都符合裁決。但成本保護的斷言被拿掉而不是搬到寫入端，實作報告「沒有放寬斷言」這句不完整。

## 規則層級
- **數學式**：前二大與原因欄，由產生欄位保證一致。
- **已知演算法**：由新到舊走訪、達門檻停止。這一層不能再往上，因為刪掉最大值後，下一個值不能只從舊值算出。
- **一般程式碼**：重找的時機、`combinePending`、指紋。指紋可以升成數學式：指紋＝判決所依據全部輸入的雜湊。
- **成本**：目前沒有規則，應寫成上限式。

## 主張分級

| 實作報告的主張 | 我的結果 |
|---|---|
| 列等於從頭推導 | **已證實**（430 組歷史、10,382 次比對，0 差異） |
| 沒有讀者退回「規則 × 工作」 | **已證實**（S 實測，見下） |
| 工作上限不再需要 | **推翻**（H1） |
| 沒有放寬斷言 | **部分推翻**（H1、四問 4） |
| 重建最長段 2.2 s L／514 ms M | **量級相符**：L 2,545 ms；M 779 ms（有其他負載） |
| 開著的複查失效一次 | **已證實**，但「重開」有前提（L4） |
| 指紋改用最新一筆沒有損失 | **推翻**（M1） |

## 反例嘗試

**1. 列＝推導**
- 自寫 glob 與真值，兩條連線交錯。涵蓋補登、改檔、改時間、作廢還原、更正、換專案、改名、改根、刪除、取代與重建，沒有反例。
- 遮罩沒有單獨驗證。合併工作樹沒有單獨操作，只以搬移 Session 間接涵蓋。

**2. 刪除與佇列**
- 作廢 30 筆、一次刪 4 個專案，沒有殘列，增量等於重建。先更新後刪正確；例外只有 L6。

**3 與 4. 讀者與退回成本**
- S 級重建中：清單約 2 ms、打開約 1 ms、finalize 約 44 ms，都比正常狀態便宜，且標 `pending`。
- finalize 的 MCP 回條有 `{"partial":true}`。等候清單要看各組的 `state`。時間軸與檔案歷史不帶規則旗標。

| 正常狀態，毫秒／語句／列 | S | M | L |
|---|---|---|---|
| 規則清單 | 30／20／481 | 30／23／541 | 20／24／595 |
| 只看可能過時 | 34／38／1,104 | 33／42／2,504 | 70／40／10,479 |
| 等候清單 | 73／83／6,654 | 169／97／16,612 | 608／141／45,352 |
| 開工脈絡 | 未量 | 247／172／56,180 | 1,150／174／201,654 |
| 回想 | 121／44／23,669 | 236／46／70,002 | 1,129／44／280,050 |
| 複查等候 | 20／8／2,023 | 57／8／9,194 | 363／8／54,446 |
| 打開最舊規則 | 83／16／10,309 | 123／16／18,371 | 273／16／20,342 |
| finalize 20 檔 | 51／115／2,003 | 133／115／7,710 | 503／115／26,260 |

M 欄量測時有一批測試同時在跑，毫秒偏高。

**5. 變慢處**：清單與詳情見 L1，更新見 L2。打開最舊規則要數筆數，屬必要；我的 L 資料是 273 ms，沒有重現 834 ms。

**6. 背景**

| 情況 | 結果 |
|---|---|
| M 重建中的前景 finalize | 270 次，最長 837 ms，0 錯誤 |
| L 重建中的前景 finalize | 133 次，p50 422、最長 694 ms，0 錯誤 |
| L 重建最長切片（另一次） | 2,545 ms，前景可能等這麼久（推論） |
| 作廢最新 30 筆，單片最長 | M 283、L 397 ms |
| 專案改名，單片最長／總時間 | M 154 ms／1.2 s；L 244 ms／6.4 s |
| S 級連續寫入 40 秒 | 1,059 次，最多欠 2 筆，最長 0.54 秒沒追平 |

切片超過 50 ms，發生在單一單位很重，或同一片有規則失去最新一筆而要重找。沒有看到永遠追不平。

**7. 兩個以上行程**
- 收尾、確認／作廢／刪除、切片與重建三個行程交錯 40 秒：7,421 次操作、0 錯誤、最長 1,137 ms，最後增量等於重建。
- 重建中刪 4 個專案：每個 1.6–3.1 秒，沒有殘列。
- 匯入與背景整理沒有同時跑，只驗證匯入後等於重建，重複匯入也相同。

**8. 遷移 82**
- 81→82 正常並自動備份，重開不重跑，`integrity_check` ok，匯出不含衍生表。
- 舊版開新檔被拒，並顯示「請更新 Work Intelligence」。
- 開著的請求：建好前整批回 `rejected/staleness_pending`；建好後項目顯示 `stale`，判決回 `skipped_stale`。

**9. 刪掉的測試現在由誰守**

| 被刪的案例 | 現在 |
|---|---|
| later-change-index：隨機參考答案、分專案 | knowledge-waiting、knowledge-staleness-reads 的隨機歷史 |
| 同檔：合法歷史低於上限、每頁 50 筆 | 效能門檻，只量讀取 |
| **同檔：15 星在比對上限停止** | **沒有人守（H1）** |
| 同檔：歷史上限 | 讀取端已不需要；單筆清單過大由 `skipped` 案例守 |
| 同檔：路徑名稱還原 | 類別已刪；路徑拼法由 knowledge-waiting、equivalence 守 |
| knowledge-shared-index 7 案 | 共用索引已刪，5 案不再需要；寬度視窗由 staleness-breadth 守；「每專案一趟」由 knowledge-waiting 守投影，打開與複查那側沒人守 |
| staleness-budget-order | 讀取預算已刪，不再需要；寫入端沒有對應的測試 |
| knowledge-staleness-cache 5 案 | 翻轉、確認、跨連線由 staleness-reads 守；快取兩案不再需要 |

其他改動的測試：
- 多數是先建投影、換欄位、把最早改最新，或加入新表名。
- 查詢允許清單少一條，是變嚴。
- 複查收據上限加大 33 字元，是真的多了內容。
- `applies-to-scan-reads` 兩次掃描改一次，合理。
- `stored-text-bounds` 刪掉「讀入前先計價」與「所有候選只掃一趟」，讀取端已不需要。

**10. 看得到的文字與欄位**

| 項目 | 會不會誤讀 |
|---|---|
| 清單、回想、複查的 `possiblyStale` 不再有 `sessionCount`、`directSessions`、`areaSessions`；`broadChangesSince` 只在打開單筆時有 | 不會，文件已寫 |
| `possiblyStale.sessionId` 由最早改成最新 | 可能，欄位同名但意思變了 |
| 新增 `completeness: pending`，移除 `stalenessUnchecked` | 會（M2） |
| `COMPLETENESS_RULE`：「pending: read again later…」 | 會，沒說旗標可能缺 |
| 「之後工作改動的索引還沒跟上，這次沒有納入『可能過時』的 Knowledge。稍後再開一次請求就會納入。」 | 會（L4） |
| 「部分紀錄讀不出來，『可能過時』的 Knowledge 可能有遺漏。」 | 不會 |
| 「之後共有 {n} 筆 Session 改過適用路徑」 | 不會 |
| 知識頁通用提示 | 會（M3） |

## 前例搜尋紀錄
- 查過「增量維護 MIN/MAX 刪除極值」「pg_ivm min max」「Doorstop suspect fingerprint」「GitHub 核可失效」。
- 讀了原始來源的有三個：
  - **資料庫**：[pg_ivm README](https://raw.githubusercontent.com/sraoss/pg_ivm/main/README.md) 與 `matview.c`。刪到最小或最大值時從底表重算受影響的群組，並明說「it can takes a long time」。
  - **需求管理**：[Doorstop 項目文件](https://raw.githubusercontent.com/doorstop-dev/doorstop/develop/docs/reference/item.md) 與 `item.py`。審查時記下整個內容的指紋，不同就算未審查。
  - **程式碼審查**：[GitHub 受保護分支](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)。核可綁定當時的整份差異，差異一變就失效。
- DBSP、DBToaster 只看到搜尋摘要，不引用。pg_trickle 的文件被網路擋下，沒讀到。

## 與前例的差異
- **與 pg_ivm 相同**：失去極值才回底表重找。
- **與 pg_ivm 不同**：這裡用背景切片，多存一個次新來減少重找，並用由新到舊的索引提早停止。pg_ivm 明說重算可能很久，這裡的文件沒有寫到最壞情況。
- **與 Doorstop、GitHub 不同**：兩者的指紋涵蓋審查者看到的全部內容，這裡只涵蓋最新一筆，正是 M1 的洞。

## 參考資料對照

| 前例的做法 | 這裡 | 對應發現 |
|---|---|---|
| pg_ivm：重算只限受影響的群組 | 有做，但單次工作沒有上限 | H1 |
| pg_ivm：明寫重算可能很久 | 文件只給讀取門檻 | H1 |
| Doorstop：指紋＝審查依據的全部內容 | 只取最新一筆 | M1 |
| GitHub：核可後有任何差異就失效 | 較早的補登不失效 | M1 |

## 未查
- L 級完整重建沒跑完，我只觀察了兩段各約 70 秒；456 秒是實作報告的數字。
- 遷移中途被強制中止、從備份檔還原，沒有自己做；只看到既有的 `migration-interruption.test.ts`。
- 匯入 100 條 × 4,096 字元的最壞成本，沒有量。
- 匯入與背景整理同時進行，沒有量。
- 瀏覽器實際畫面與 e2e 沒有跑，M3 只依程式與語系檔。
- 完整測試套件沒有跑，只跑了上面列出的測試群。
- Windows 與 macOS 沒有測。
