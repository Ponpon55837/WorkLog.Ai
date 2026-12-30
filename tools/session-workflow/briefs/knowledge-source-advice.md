# 顧問意見：規則的來源工作作廢或更正後怎麼標示（knowledge-source-state 第 1 輪）

## 結論與建議
不加欄位、不加投影、不比時間、不重用知識頁的 (k, P)。規則的來源狀態用現有事實直接算，併入既有的「待審查」（`needsReview`／`review`），規則是 `knowledge-feedback.ts` 那一條的延伸：
```
s(K)          = K.session_id 指到的同專案工作（沒有就是「無來源」，什麼都不標）
voided(K)     ⟺ s(K) 存在 ∧ s.voided_at IS NOT NULL
failed(K)     ⟺ s(K) 存在 ∧ s 的驗證狀態 = failed
independent(K)⟺ confirmed(K) > 0 ∨ K.convention_confirmed_at 有值
                （confirmed = 既有 REPORT_TOTALS_SQL：有效、未撤回、非衝突的 applied／manual_confirm）
unsupported(K)⟺ K.status = active ∧ voided(K) ∧ ¬independent(K)
in doubt(K)   ⟺ 既有的「有站得住的矛盾」 ∨ unsupported(K)
```
- 給 Agent：異常時才帶 `sourceState: "voided" | "verification_failed"`（兩者都成立回 voided）；`unsupported` 時另帶既有的 `needsReview: true`，完整記錄的 `review` 多一個 reason：`{reason:"source_voided", sessionId, at: s.voided_at}`。
- `failed` 只標示、不計入待確認：它說的是「來源現在是失敗」，不是「之後才改成失敗」。後者用現有可匯出的事實算不出來（見問題 1）。
- 改標題、摘要、檔案清單、commit：不標。改成在寫入當下呈現：作廢預覽（`readSessionVoidImpact`）現在只列知識頁與報表，漏了規則，這輪一起補。
- 不自動改規則狀態；還原來源後標示自己消失，因為整件事是目前狀態的函式。

## 逐題回答
1. 不變式：**一條使用中的規則，讀到的可信狀態只由「來源工作目前是否算數」與「目前有效的獨立確認」決定。**
   - 作廢：算。而且不必比先後：三條寫入路徑都拒絕以已作廢的工作為來源（knowledge-service.ts:922、knowledge-candidates.ts:985、agent-review-service.ts:1676），所以「K 存在且來源已作廢」本身就代表作廢在後。
   - 還原：不另立原因，標示消失即可。知識頁要 `source_restored_after_save` 是因為頁面文字可能已照作廢改寫；規則沒有對應的自動改寫。
   - 驗證改為失敗：只能標狀態。「更正」沒有可匯出的事件（只有 void_audit），本機的 content_seq／change_seq 不隨檔案走。規則從一開始就失敗的工作記下來（「這樣做會失敗」的 gotcha）是正當的，所以不能計入待確認。
   - 內容更正、只改標題、補檔案清單：不算。`SESSION_COLUMN_CLASSES` 把 title、summary、changed_files_json、commit_sha、verification_json 都列為 value，`work_update_session_metadata` 的例行補登就會推進 content_seq；知識頁的章節是來源的摘要，所以每次都要核對，規則是自己的文字，來源只是出處。照搬會讓補登過的來源底下每條規則都亮。
   - 永久刪除：`session-deletion-service.ts:124` 把 session_id 清成 NULL，之後等同無來源。**已作廢的來源再被永久刪除，標示會跟著消失**（M1，要主會話裁定）。
2. 有獨立確認：不進待確認，但 `sourceState: "voided"` 照樣帶，讓讀的人知道出處沒了。確認不限作廢之後：使用者按確認是他自己的判斷，別的有效工作用過沒衝突是獨立的實證，兩者都不靠 A。A 自己或其他已作廢工作的回報本來就無效（`query/validity.ts` 的 valid(f)）。使用者自己寫的規則沒有 session_id，無來源、不標。使用者設為慣例的規則算獨立確認，這一點必須成立，否則 `withdrawConventionsInDoubt` 會在作廢時自動撤掉慣例，等於替使用者決定。
3. 不自動改狀態。離開待確認的路只有：還原來源、使用者確認、別的有效工作套用、封存或取代（含 Agent 審查的裁定）。
4. 併入「待審查」，不併入「可能過時」，也不沿用頁面的 reasons。
   - 可能過時的定義是「之後的工作改到 appliesTo 涵蓋的檔案」，要有 appliesTo，而且路徑投影落後時整批不講（`told=false`）；來源作廢與兩者都無關，放進去會在沒有 appliesTo 的規則和投影落後時消失。
   - 待審查的定義是「依據被否定、等一個有效確認來解」，解法與來源作廢完全相同，下游（待確認計數、Agent 審查、精簡旗標 `needsReview`）都已存在。
   - 與知識頁共用的是「來源是否有效」這個判斷（voided_at），不是 (k, P)；(k, P) 解的是內容變動，這輪判定不算。
   - 回覆長度：清單型回覆不新增旗標種類，受影響的項目多 `"sourceState":"voided"`（24 字元）或 `"sourceState":"verification_failed"`（37 字元）；完整記錄的 review 約 110 字元。沒受影響的規則 0 字元。
5. 會變大，但只有一個量：`N = |{K 使用中、專案追蹤中：voided(K) ∧ ¬independent(K)}|`。沒有 migration，升級後第一次讀就全部出現。數字是真的，不遮、不分批顯示；要處理就走既有的 Agent 審查或「收起來」。出貨前由派工會話在副本上量 N 與 failed 的筆數（查詢見下）。
6. 成本：讀 k 條規則，多 1 個陳述式、最多 k 次 sessions 主鍵查找（只讀 voided_at 與驗證狀態；無來源的規則 0 次）；confirmed 是 `evidenceFor` 已經讀的，不重讀。待確認計數多一段：`V_p + Σ(r_s + f_K)`，V_p 是專案內已作廢的工作數（部分索引 idx_sessions_project_voided_walk），r_s 是各自的使用中規則數（idx_knowledge_session_active），f_K 是該規則的回報數。不需要衍生欄位。
7. 已經擋了，而且要留著：三條路徑都回 `cause: "session_voided"`，它正是公式不必比時間的前提。實作者要確認 update 路徑不能把 session_id 改指到已作廢的工作（我沒讀到那段）。匯入可以帶進「規則＋已作廢來源」，那是事實，照標。
8. 會一致。公式的輸入（sessions.voided_at、verification_json、knowledge.session_id、status、convention_confirmed_at、knowledge_feedback）都在匯出檔裡，沒有用到任何本機戳記。匯入時清掉外專案引用的規則（`FOREIGN_SESSION_CITATIONS_SQL`）兩邊結果也相同。
9. 見「反例嘗試」。

## 實作時三個必須一起改的地方（同類搜尋）
- `knowledge-feedback.ts`：`IN_DOUBT_SQL`、`DOUBTED_AT_SQL`、`reviewSql` 與記憶體版 `standsInDoubt` 要同一條規則；`ifContradicted` 的捷徑（沒有矛盾回報就不走）要多一個入口。矛盾與來源作廢同時成立時，review 報矛盾。
- `knowledge-doubt.ts` 的 `CONTRADICTED_SQL` 從矛盾回報索引出發，找不到只有來源作廢的規則；要加一段從已作廢工作出發的來源，並維持「每條規則只算一次」（`IN_DOUBT_COUNTS_SQL` 的註解靠這個不變式）。
- `projector/knowledge-waiting.ts` 的 `doubted_at` 由 `DOUBTED_AT_SQL` 導出，規則自己的來源工作被作廢或還原時，這一列要重算；現在 latest(k) 刻意排除自己的來源，我沒有確認作廢來源會不會讓這一列重新導出（M2）。
- `void-impact.ts`：加 `knowledge: { items, total }`，用 idx_knowledge_session_active 一次範圍讀。

## 量測查詢（主會話在副本上跑；我沒有跑）
```sql
SELECT COUNT(*) FILTER (WHERE s.voided_at IS NOT NULL) AS voided_source,
       COUNT(*) FILTER (WHERE s.voided_at IS NULL AND json_extract(s.verification_json,'$.status')='failed') AS failed_source
FROM knowledge k JOIN sessions s ON s.id = k.session_id AND s.project_id = k.project_id WHERE k.status = 'active';
```
voided_source 是 N 的上界（還沒扣掉有獨立確認的）。failed_source 很大的話，`verification_failed` 標示就是雜訊，要回頭討論。

## 主張分級
- 實測：無。我沒有跑任何程式；任務書的重現是主會話做的，我沒有重做。
- 讀碼（基準 fb948129，git show）：
  - 回報的有效性已依工作是否作廢（query/validity.ts:24、knowledge-feedback.ts 開頭的規則）；規則自己的來源沒有這個判斷。
  - 記規則時擋已作廢來源（三處，行號見問題 1）；永久刪除清空 session_id。
  - content_seq 的欄位分類（schema-migrations.ts:326-361）；知識頁的 needsCheck 公式（knowledge-page-source-marks.ts）。
  - 待審查只有 `reason: "contradicted"`（core index.ts 的 KnowledgeReview）；`knowledge_waiting.reason` 1 矛盾、2 可能過時。
  - 作廢預覽只回 pages 與 reports（core index.ts:1060-1066）。
  - 兩個索引存在：idx_sessions_project_voided_walk、idx_knowledge_session_active。
- 前例：只有本專案內的兩個（回報有效性、知識頁來源標記）。照任務書沒有做外部研究。
- 推論（沒有讀到程式碼佐證）：
  - 設為慣例不會寫一筆 manual_confirm，所以公式要另外讀 convention_confirmed_at。
  - Agent 審查的「確認」會留下一筆算數的確認。
  - 所有精簡回覆（work_get_context、work_recall、work_search_knowledge）的旗標都來自 `withKnowledgeTrustMany` 這一條路。apps/mcp/src/server.ts 的處理函式與 apps/web 的元件我只讀了 store 與文案，沒有逐一追。
  - 成本公式是由索引定義推出來的，沒有量過讀取列數。

## 反例嘗試
五個最小反例與測試（每個都要先植入錯版確認會變紅）：
1. A 作廢、K 沒有任何回報 → `needsReview`、`review.reason = source_voided`、待確認 +1；還原 A → 三者都消失、K 的列沒有被寫過（change_seq 不變）。錯版：自動封存。
2. A 作廢、K 只被 A 自己或另一筆已作廢的 B 套用過 → 仍是 unsupported。錯版：confirmed 用未過濾有效性的回報數。
3. A 作廢、K 有使用者確認或被設為慣例 → 不進待確認、`sourceState: "voided"` 仍在、慣例沒有被撤。錯版：independent 漏掉慣例。
4. K 同時有站得住的矛盾、可能過時、來源作廢 → 待確認只算 1，清單也只出現一次。錯版：計數多加一段 UNION ALL 而沒有去重。
5. 匯出後匯入空資料庫 → 每條規則的 sourceState、needsReview 與待確認總數兩邊相同；另外對 A 做一次 `work_update_session_metadata` 補檔案清單 → 沒有任何規則多出標示。錯版：用 content_seq 比 walk_seq。
另外三個要釘住的行為：路徑投影落後（told=false）時來源標示照樣回；A 作廢後永久刪除（照 M1 的裁定寫斷言）；A 一開始就是失敗的 gotcha → 只有 `sourceState`，沒有 `needsReview`。

三個看起來對、其實錯的版本：
- **照搬知識頁：`content_seq(s) > k(K)`，k 取 K 的 walk_seq 或 change_seq。** 例行補登就會亮；兩個戳記都是本機的，同一份資料匯到第二台不會亮；K 被任何寫入碰過（清引用、匯入合併）就自己熄掉。要做對得加一個隨檔案走的欄位再加落地規則，等於再做一套 (k, P)。
- **當成可能過時的新原因。** 沒有 appliesTo 的規則永遠不標；投影落後時不標，而介面寫著「沒有標示不代表仍然有效」，剛好是這次要消除的情況；基準線是「最後一次確認」，確認過就蓋掉，與「來源還是作廢的」不符。
- **作廢時自動封存（或撤銷確認），還原時自動復原。** 替使用者決定；有獨立確認的規則被一起收掉；使用者在中間手動改過狀態時，還原不知道該不該復原。比時間的版本（`voided_at > K.created_at`）也在這一類：另一台電腦的時鐘會讓它錯，而且有寫入閘門後根本不需要。

## 參考資料對照
| 來源 | 這裡怎麼用 |
|---|---|
| knowledge-feedback.ts 的 valid(f)／in doubt(k) | 公式的本體：把「來源」當成同一條有效性規則的另一個事實 |
| knowledge-page-source-marks.ts 的 needsCheck | 只共用「來源是否作廢」；(k, P) 與時間基準不用，理由見問題 1、4 |
| knowledge-candidates.ts 的 sourceBlocksKnowledge | 既有寫入閘門，公式不比時間的前提（問題 7） |
| projector/knowledge-waiting.ts、knowledge-doubt.ts | 待確認的計數與清單，要跟著同一條規則改（M2） |
| void-impact.ts | 同類缺口：預覽沒列規則 |
| WI 記錄 1.6.39、1.7.24（q-ksrc-*.out） | 只確認沒有先前裁定；1.7.24「待確認涵蓋全部過時」表示新增的集合會直接進數字 |
| #641、#603、#605、#620 | 我沒有讀 issue 內文，沒有對照 |

## 設計上的發現
- M1：已作廢的來源被永久刪除後，標示消失。兩個選法：接受（刪除是使用者明確的永久動作，刪除預覽列出受影響規則），或讓刪除不清 session_id 的「曾作廢」資訊（要新事實）。建議前者。
- M2：`CONTRADICTED_SQL` 的出發點與 `knowledge_waiting.doubted_at` 的重算時機沒有涵蓋「只有來源作廢」；不一起改，清單與計數會不一致。
- M3：「驗證之後才改為失敗」算不出來，只能標目前狀態；failed_source 的實際筆數沒量，量完才知道這個標示值不值得出。
- M4：independent 必須包含慣例，否則既有的 `withdrawConventionsInDoubt` 會在作廢時自動撤慣例。
- L：內容更正在寫入當下回「這筆工作底下有 n 條規則」的提示，建議另開後續卡片，不放這輪。

審查四問：根因是來源沒有套用回報已有的有效性規則，這裡補的是那條規則而不是各個回覆；同類找過頁面、回報、候選、作廢預覽、刪除（搜尋：`git grep -n -i -E "staleness|knowledge_trust|possiblyStale|doubt"`、`sourceBlocksKnowledge|liveSourceIds`、`content_seq`、`voided`，都在基準上）；整個判斷是目前事實的公式；沒有碰任何測試。

設計結論：H 0 M 4
