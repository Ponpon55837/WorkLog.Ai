# 任務書：勾選幾個專案匯出成一個檔（第四階段，#742，雲端）

輪次：export-projects 第 1 輪｜產品改動：有
不變式範圍：全部（會進匯出檔的每一種列，與每個接受匯出範圍的入口；盤點在本檔）
共用狀態：無（只讀資料庫；瀏覽器記住上次勾選，失效的編號載入時濾掉）
欄位讀者：匯出檔檔頭的 `projectIds` 取代範圍種類，讀者：匯入預覽與套用、匯入歷程、CLI、桌面版、網頁；本檔第五節有盤點
先前 WI：S/wi-q/q-expimp-ctx.out、S/wi-q/q-expimp-rec.out、S/wi-q/q-expimp-kn.out（派工會話看，你不要讀）
設計紅隊：S/redesign/rt-export-projects-design.md、S/redesign/rt-export-projects-design-2.md；處置：S/redesign/advice-request-merge-keys.md（採納的部分已抄在本檔）
前例研究：S/redesign/research-export-projects.md（盤點 S/redesign/research-export-projects-inventory.md；需要的部分已抄在本檔）
Agent 看得到的回應：不變（MCP 沒有匯出入口；若盤點發現有，停下回報）
畫面基準：不適用（這次不做新畫面；網頁只改成送專案編號清單，現有的單選與全部照舊，外觀不變）

基準：claude/phase3-stack-8 的 440433c84f266de3e11846f5b2fb9247758c023f。分支：claude/export-projects（只推這個）。S/ 開頭的檔案你讀不到，需要的都在本檔。
**不在這次**：進行中請求怎麼帶入（照現況丟，另一條分支在做），所以 `request-merge.ts`、`request-statuses.ts` 不動；遷移不加；報告頁與清單頁的多選；勾選的新畫面（使用者已核准，等新版介面併入後另一張卡做，這次把它需要的伺服器資料備好）。

不變式：適用對象＝一次匯出選的專案集合 S（非空）｜時間點＝匯出的那份快照｜正確答案＝檔案 = { x : 屬於(x) ⊆ S 且 x 屬於要帶的種類 }，每列一次；S 的工作紀錄、知識點、知識頁少任何一列就停止匯出

## 使用者的要求（原話優先）
- 「網頁端 如果我只想勾選幾個專案來看或是匯出檔案報告 現在沒辦法 只能全部或是單一」；公司與個人專案要能混著選；只有自己用。
- 「報告本來就重新產生就好 工作記錄 知識點知識頁那些比較重要」「能重新產生的理論都不用帶」。
- 畫面：「照這張做」。

## 已定案的規則（不重新設計；有反例就停下回報）
不變式：適用對象＝一次匯出選的專案集合 S（非空）｜時間點＝匯出的那份快照｜正確答案＝檔案 = { x : 屬於(x) ⊆ S 且 x 屬於要帶的 29 種 }，每列一次；S 的工作紀錄、知識點、知識頁少任何一列就停止匯出

1. 報告四種（請求、摘要、排版、取代紀錄）一律不帶，選一個、幾個、全部相同（使用者：「能重新產生的理論都不用帶」）。
   更正顧問：使用者可以改寫報告段落（人工改稿，存在 report_presentations），這種重新產生不回來。照樣不帶，但匯出前若有人工改稿，要列出份數，說明要留就用整份備份。
2. 回補請求整表不帶（只記排隊狀態，結果已在更正紀錄，沒有列引用它）。合併前列在事後清單給使用者看。提醒偏好整表不帶（匯入時狀態本來就一律改回顯示）。
3. 範圍只有一種寫法：檔頭 `projectIds`（去重、排序、非空）。「全部專案」是畫面上一次全勾，確認時展開成當時的清單。讀 1.7 的 `project`、`all` 要留；1.7 檔裡的報告與回補請求略過並說筆數。空清單在輸入檢查就拒絕，不可落到整份資料庫那條路。
4. 完整性：在同一個讀取交易、寫第一列之前檢查；用「上層的專案與列的專案不相等」與「該停的上層不存在」。引用清單只有一份，匯出入共用，用測試鎖住「檢查通過 ⟹ 匯入空庫衝突 0」。停下時列資料表、筆數、編號，不自動改標籤。
5. 關聯：兩端都在 S 才帶。分成兩個檔匯出就是會少，匯出前列筆數並請使用者一起勾；同一個檔分次匯入要和一次匯入相同：另一端本機已有就收。
6. `bundleForScope` 的事件過濾改看「檔內專案比這次選的多」，不看範圍種類。
7. 常用組合這次不做，只記住上次勾選（瀏覽器）；失效編號載入時濾掉。
8. 刪除專案的確認文字補：報告不在專案匯出檔，刪後只能重新產生，或還原整份備份。
9. 驗收：h(g(來源列)) = 匯入後的列，g、h 直接呼叫產品函式；例外只能寫（表、欄、理由），每項例外要有資料證明會變，非例外欄位各植入一次錯誤都要變紅；會帶的表逐表筆數相等（來源只造已結束的請求）。

## 設計審查找到、已採納的（都要做，各要有測試）
### M-1 檢查式只比專案與存不存在，擋不住「同專案但接錯 Session」
- 重現：作廢紀錄的 `session_id` 改成同專案的另一個 Session。專案相等、上層也在，裁定的檢查會通過；匯入判衝突，作廢紀錄 1→0。
- 同類（讀碼）：審查項目與決策的 Session（TR:1413）、清理項目與待辦的來源 Session、清理事件與提案的項目及狀態（`dependencyIssue`，TR:1432 起）。產品正常寫入會不會產生，沒有找到路徑。
- 建議：共用清單每項除了「上層」再加「兩邊必須相等的欄位組」（專案是其中一欄），檢查式寫成欄位組不相等。不要為這幾種各寫一段。

### M-2 檢查可能誤擋正常資料，而預定的測試只驗一個方向
- 重現：候選被 Agent 審過，之後永久刪除它的 Session。候選留下，審查項目的 `source_session_id` 指到不存在的 Session（刪除只清 decision 種類，見 `session-deletion-service.ts`）。現在匯出再匯入：衝突 0、筆數全等。
- 顧問第 2 節說可以不存在的「目前只有待辦事件的作者」，漏了這一種。若照抄標成「該停」，這位使用者選到該專案或全選都不能匯出，而且沒有修復方法。
- 建議：測試改成雙向：檢查通過 ⟺ 匯入端收下（來源只造已結束的請求；有進行中請求時只保證檢查通過 ⟹ 衝突 0，沿用現有 `import-open-requests*` 測試）。每個引用都各造「上層不在」與「上層在別專案」兩筆。

### M-3 「另一端本機已有就收」有三處要改，設計只看到兩處
- 重現：只改 `bundleForScope` 的過濾與 TR:1472 的兩端檢查時，先 A 再 B 有 1 條關聯判衝突「上層資料屬於另一個專案」，先 B 再 A 有 2 條。原因是 `parentOwnerIssue`（TR:1391）對沒有專案欄的表，要求 `session_id` 那端在這次選的列裡；結果取決於關聯的方向。
- 三處都改後：A→B、B→A、A→B→A、B→A→B，兩種策略，全部可匯出的列與一次匯入相同，再匯入新增 0。知識頁的位置與連到的 Session 也相同，只有本機流水號不同（只試一個小世界，見主張分級）。
- 建議：裁定第 5 點列出三處，驗收要含「關聯由哪一端發起」兩種方向。

### M-4 途中有專案被刪、檔頭清單與內容不符，裁定都沒寫
- 情境：勾 A、B，按下之前 B 被刪。用清單查 `projects` 只會得到 A，其他檢查都通過，檔頭卻寫 A、B。現在只有單一專案會查存在（EX:489、`project-data-export-stream.ts:237`）。
- 卡片採納了「專案不在就停下重新確認」，顧問第 1 節第 5 點要求匯入時檔頭清單＝檔內專案；兩條都沒進裁定。
- 建議：補一個式子，匯出與匯入各查一次：檔頭 `projectIds` = 檔內 `projects` 的編號集合，不等就停。

### M-5 報告四表與回補表若從資料表清單移除，1.7 的檔會整檔被拒
- 重現：檔案多一張不認得的表，回 `invalid_input`「Unknown fields are rejected, not ignored」。1.7 的檔一定有這幾張表（`packages/schema/src/index.ts` 的 `projectDataTablesShape` 是 strict）。
- 相反地若原樣留著，壞掉的報告列仍會讓整檔被拒（`normalizeReportRows`，TR:700 起會丟錯），即使那些列根本不匯入。
- 裁定只說「略過並說筆數」，沒說這兩件事。匯入歷程也只認清單內的表（`project-data-import-history.ts` 的 `countsOf`），移除後舊歷程的報告筆數會消失。
- 建議：分兩份清單：「檔案裡認得的 35 張」與「會帶的 29 張」（後者由前者減去不帶的導出）。略過要在報告的檢查之前，但在來源雜湊之後；這樣摘要雜湊與計畫確認碼不受影響（TR:512、523 對整個檔算，讀碼）。

### L
- **L-1 超過單值上限的檔匯得出、整檔匯不回。** 重現：一個 2,000,001 字元的摘要（直接改庫），匯出成功，匯入整檔被拒。`docs/rest-api.md` 已列為已知限制（還有巢狀層數）。這比少一列更嚴重但少見；匯出逐列時順手比長度即可停下，成本是每值 O(1)。
- **L-2 移除過的關聯會被帶回。** 重現：匯入 A、B，移除關聯，再匯入 A 仍是移除（正確）；刪除專案 A，只匯入 A，關聯變回有效。顧問說「不會」，只在沒刪專案時成立；放寬前只選 A 不會這樣。可接受，但預覽的「會新增 n 條」要列，說明也要寫。
- **L-3 人工改稿的份數沒有定義算哪些。** 「全部專案」的改稿引用到 S 算不算？全選與部分選的數字會不同。建議：算 S 各專案的，加上引用到 S 任一工作紀錄的全部專案報告；只算每份最新一版還有改寫的，排版不算（表是 `report_presentations`，改寫在 `state_json.overrides`）。
- **L-4 檢查成本的位置。** 查了 25 個引用欄（清理類與只屬於 Session 的表沒查），只有 `void_audit.target_id`、`knowledge.last_confirmed_session_id` 沒有索引（實測查索引清單），「上層在 S、列在別專案」這半只有這兩欄要掃整表。冷讀時間仍沒量。
- **L-5 依範圍種類判斷的地方還有三處。** 匯入畫面用 `scope.type === "project"` 預選專案（`apps/web/src/stores/project-data-transfer.ts:203`）；檔案過大的訊息（`apps/server/src/http.ts`、`cli-core.ts:275`）；命令列檔名（`cli-core.ts:257`）。改成看清單長度。

## 之後的畫面需要伺服器給什麼（這次做端點，不做畫面）
兩份資料：(1) 全部專案各自的工作記錄、知識、知識頁筆數；(2) 給一串勾選的編號，回合計、連到沒勾選專案的工作關聯（只算有效、沒被移除的），依對方專案列筆數、手動改過而不會帶走的報告份數。都是真數字，不用「至少」；1,000 個專案時仍快；(2) 在同一份快照算，和匯出用同一套條件。暫停的專案照常可選、可匯出。

## 盤點（行號以 a587dcf4c 為準，先核對；改名與結構沒變）
## 一、盤點：35 種列

記號：`I` = `(SELECT value FROM json_each(?))`，綁定 S 的編號；`Σ` = `SELECT id FROM sessions WHERE project_id IN I`。
「現在單選」欄：P＝`project_id IN I`（I 只有一個，EX:366 的 `byProject`）；Q＝`session_id IN Σ`（EX:339-340 的 `sessionOwned`）。
「約束」欄：複合 FK＝外鍵含 `project_id`，資料庫保證同專案；無＝資料庫不保證。

| # | 資料表（EX 行／CO 欄位行） | 屬於哪個專案 | 現在單選 | 可能指到別專案的欄位 | 約束 | 選 S 的式子 |
|---|---|---|---|---|---|---|
| 1 | projects（368／8） | 自己的 id | `id = ?` | 無 | 主鍵 | `id IN I` |
| 2 | sessions（369／9） | project_id | P | 無（無父工作欄位；接續寫在 session_links） | FK | P |
| 3 | work_events（370／37） | 經 Session | Q | details_json 是自由內容 | FK | Q |
| 4 | raw_snapshots（371／38） | project_id | P | session_id | 無 | P＋一致 |
| 5 | evidence（372／39） | project_id | P | session_id | 無 | P＋一致 |
| 6 | void_audit（373／51） | project_id | P | session_id、target_id | 無，且兩欄都沒有 FK（MI:1051） | P＋一致 |
| 7 | session_verification_updates（374／52） | 經 Session | Q | 無 | FK | Q |
| 8 | session_links（375／53） | **兩端** | 兩端都在 Σ（EX:378） | related_session_id，產品允許（`session-record-service.ts:559-572`） | 不要求同專案 | 兩端都 ∈ Σ |
| 9 | knowledge（380／63） | project_id | P | session_id、last_confirmed_session_id、supersedes_id | 前兩欄有觸發器（MI:2497-2505）；supersedes_id 連 FK 都沒有（MI:1104） | P＋一致 |
| 10 | session_decisions（381／84） | project_id | P | session_id、knowledge_id、review_request_id | 無 | P＋一致 |
| 11 | knowledge_pages（382／99） | project_id | P | checked_through_session_id、covered_through_session_id、sections_json 的來源編號 | 無；升級已清掉不一致的 checked_through（MI:2761-2767） | P＋一致 |
| 12 | knowledge_page_versions（383／116） | project_id | P | page_id、read_from_session_id | 無 | P＋一致 |
| 13 | session_diagrams（384／130） | project_id | P | session_id | 無 | P＋一致 |
| 14 | knowledge_audit（385／144） | project_id | P | knowledge_id | 無 | P＋一致 |
| 15 | knowledge_feedback（386／155） | project_id | P | knowledge_id、session_id、seen_json | 無 | P＋一致 |
| 16 | knowledge_candidate_requests（387／165） | project_id | P | source_session_ids_json | 無 | P |
| 17 | knowledge_candidates（388／176） | project_id | P，再用 `keep` 要求 request_id 在檔內（EX:358-365） | request_id、session_id、knowledge_id、review_request_id、overlaps_json（只有編號與分數） | 無 | P＋一致，**拿掉 `keep`** |
| 18 | report_synthesis_requests（389／197） | 專案或全域 | `(project AND project_id=?) OR (all AND 引用到)`（EX:335） | 全域列的 source_session_ids_json | 無 | `scope_type='project' AND P` |
| 19 | report_summaries（390／227） | 經請求 | request_id 在 18 | 全域列的正文 | FK | request_id ∈ 18 |
| 20 | report_summary_replacements（391／391） | 報告群組（含 project_id） | 群組在檔內有版本（EX:349-357） | 全域群組 | 無 | 同式，跟著 19 |
| 21 | report_presentations（392／215） | 經摘要 | summary_id 在 19 | 全域摘要 | FK | summary_id ∈ 19 |
| 22 | attention_preferences（393／216） | project_id | P | source_id | 無；匯入時狀態一律改為顯示（TR:916-921） | P |
| 23 | metadata_backfill_requests（394／250） | 專案或全域 | 同 18 | 全域列的 source_session_ids_json | 無 | `scope_type='project' AND P`；全域見問題 3 |
| 24 | session_summary_updates（395／262） | 經 Session | Q | 無 | FK | Q |
| 25 | session_work_summary_updates（396／272） | 經 Session | Q | 無 | FK | Q |
| 26 | outstanding_items（397／282） | project_id | P | source_session_id | 無（MI:1481-1484 是兩個獨立 FK） | P＋一致 |
| 27 | outstanding_item_events（398／293） | project_id | P | item_id、actor_session_id | 無，actor 沒有 FK（MI:1496-1505） | P＋一致 |
| 28 | outstanding_cleanup_requests（399／305） | project_id | P | 無 | FK | P |
| 29 | outstanding_cleanup_submissions（400／314） | project_id | P | request_id | 複合 FK（MI:1584） | P |
| 30 | outstanding_cleanup_request_items（401／315） | project_id | P | request、item、source_session、examined_submission | 複合 FK（MI:1602-1606） | P |
| 31 | outstanding_cleanup_proposals（402／329） | project_id | P | request、request_item、submission | 複合 FK（MI:1621-1625） | P |
| 32 | outstanding_cleanup_proposal_evidence（403／342） | project_id | P | proposal、session | 複合 FK（MI:1637-1638） | P |
| 33 | agent_review_requests（404／351） | project_id | P | completion_pages_json | FK | P |
| 34 | agent_review_submissions（405／364） | project_id | P | request_id | 複合 FK（MI:1890） | P |
| 35 | agent_review_request_items（406／373） | project_id | P | request（複合 FK，MI:1968）、source_session_id、knowledge_id、item_id | 部分 | P＋一致 |

「一致」是第三節的檢查，不是多一個 WHERE。

**每列的內容與 S 無關。** 遮蔽逐列做（EX:142-167），知識頁的位置只看自己的專案（`knowledge-page-export.ts`），Session 的遮蔽數只加同一個 Session 的列（EX:170-210）。所以 `E(S) = { f(x) : in(x, S) }`，f 不看 S；唯一例外是標籤不一致的列，檢查會先擋下。


## 三、完整性檢查

式子，對每個上層引用 `(t, 欄, 上層)`：

```
V(S) = { x ∈ t : x.欄 ≠ NULL 且 專案(上層(x.欄)) ≠ x.project_id 且 ( x.project_id ∈ S 或 專案(上層) ∈ S ) }
可以匯出 ⟺ V(S) = ∅，且 supersedes_id、last_confirmed_session_id 指到的列存在
```

- **用「不相等」，不是「一個在 S 一個不在」**：後者抓不到 X4。
- 為什麼有用：正確性由兩個獨立來源互相印證，一個是列上的 `project_id`，一個是上層的專案。拿同一個 WHERE 再數一次永遠相等，證明不了任何事。
- 引用清單**沿用** TR:1252-1292 的 `PARENT_REFERENCES`（30 項，其中 1 項標明可跨專案）。不在清單裡、要補的：void_audit 的 target、outstanding_items 的 source_session、outstanding_item_events 的 item 與 actor、knowledge_pages 的 checked_through。不要另寫第二份清單。這份清單在 TR，而匯出 worker 不能載入 zod（EX:30），所以要搬到不含 zod 的模組。
- 寫出列數對 `COUNT(*)`：抓寫檔途中掉列。`ExportFileWriter.rows`（ST:53）已經在數，但目前只數總數，沒有分表。
- 位置：同一個讀取交易內、寫第一列之前（ST:236-240）。交易期間專案被刪或暫停都不影響這份快照。

成本：每個引用是一次走訪加主鍵查找，共 `Σ_t N_t × 引用數_t`，沒有兩兩比對。實測（合成資料、記憶體、Python sqlite 3.55，不是產品）：20 萬列證據對 1 萬個 Session，一個引用中位 36 ms。全部引用的時間與磁碟冷讀沒有量。

模型輸出（合成的 WHERE 條件，不是跑產品）：

```
R1 links  A: {'lAA'} B: set() AB: ['lAA', 'lAB']
R2 evidence of sA labelled B  A: set() B: {'e1'}
R3 candidate of A under request of B  A: {'c1'} B: set() AB: {'c1'}
R3b after A has a request  A: set()
R4 knowledge  A: {'kA'} (kA cites kB, not in file)
check A: [('evidence', 'e1')]  C: []
additivity violations (300 worlds x 15 sets): 0
check over 200000 rows, 10k sessions: rows=0 median 36 ms (in-memory, python sqlite)
```

倒數第二行驗證：標籤一致時，專案內的列「多選＝逐一合起來」，而關聯多出來的恰好是兩端都選到的跨專案關聯。


## 五、入口與範圍型別的讀者

型別 `ProjectDataExportScope` 在 `packages/core/src/index.ts:5513`，14 個來源檔提到它。

| 地方 | 現在 | 改成編號集合時 |
|---|---|---|
| core 5513、5523、5637 | `all` 或單一 | 新型別；單一就是一個元素的集合 |
| schema SC:2399、3083-3088、3123-3142 | 檔頭與請求各一份 | 去重、非空、每個編號 1-200 字。讀舊檔的 `project` 要留（1.7 的檔）；寫只有一種 |
| EX:317-408 | `scope.projectId` | 三處改 `IN I`；拿掉全域分支與 `keep` |
| EX:489、ST:237 | 同一個存在檢查寫兩次 | 收成一處，回報缺少的**每一個**編號 |
| ST:193-206 | 檔頭照寫 scope | 不用改。編號要排序，同一組選取才得到同一檔頭；檔頭也進匯入摘要（`project-data-spill.ts:123`） |
| TR:810、**TR:867**、TR:951 | 見結論 7 | 867 改為「檔案的專案多於這次選的」，不看 scope 種類 |
| `backup-export-store.ts:78、89`、`store.ts:1278、1282`、TR:3760、3764 | 轉手 | 只換型別 |
| `backup-worker-client.ts:39、285`、`backup-worker.ts:97`、`server.ts:204`、`router.ts:56` | 轉手 | 只換型別 |
| REST `POST /api/export`，`routes/system.ts:278-298` | `{scope, projectId}`；空物件＝整份 SQLite | 接受編號清單。**空清單不可落到 `{}` 那條**，否則會變成整份資料庫 |
| 錯誤文字 `http.ts:40-66、264、282` | 依 `all`／`project` 給建議 | 多一種：「分成幾次匯出」。只選一個時維持「用整份備份」 |
| CLI `db:export`，`cli-core.ts:92、257-262、694-719`、`cli-text.ts:66、93、508-514` | `--project` 一次 | 參數解析已經收成陣列，只有 701 行擋第二個。改可重複；檔名規則要定 |
| CLI `db:import --project`，`cli-core.ts:732` | 一次一個 | 不是這張卡必要，但會遇到「同一檔分兩次匯入少關聯」 |
| 網頁 `BackupSection.vue:87-98、189-196、386-404` | 下拉選單 | 換成勾選，沿用 `UsageControls.vue` 的做法 |
| 網頁 `api/projects.ts:177-183`、`stores/project-data-transfer.ts:203、411` | 203 行：單一專案檔會預選那個專案 | 多選檔不預選＝全部 |
| 桌面版 | 沒有自己的入口，用同一個網頁；`apps/desktop/tests/desktop-smoke/change-port.spec.ts:95` 呼叫同一個 API | 只有測試 |
| MCP | 沒有匯出工具（`apps/mcp/src` 搜尋 0 筆） | 無 |
| 文件 | `docs/rest-api.md:130、339-341`、`docs/user-guide.md:299-300`、`README.md:203` | 同步更新 |

檔頭大小：匯入端單一檔頭值上限 1 MiB（`project-data-import-stream.ts:83`），編號最長 200 字，約可放 5,000 個。


## 要做的事（每項一個提交，先寫會紅的測試）
1. 範圍改成專案編號集合（schema、匯出、串流、REST、CLI、桌面版）；空集合在輸入檢查就拒絕；讀 1.7 檔的舊範圍留著。
2. 會帶的種類與「檔案認得的種類」分兩份，報告四種、回補請求、提醒偏好不帶；1.7 檔裡的這些列略過並回報筆數。
3. 完整性檢查：引用清單一份，匯出入共用；雙向測試（定義域同上：來源只造已結束的請求）。查詢只走既有索引：作廢紀錄由 `session_id` 找並要求兩邊 Session 相等；`last_confirmed_session_id` 靠現有觸發器、不另查；關聯用 `session_id` 開頭的唯一索引。作廢紀錄標在沒選的專案、目標卻在所選專案的情況查不到，產品寫不出來，列進「已知不查」。
4. 匯入：檔內專案比選的多時的事件過濾；「另一端本機已有就收」三處；檔頭清單等於檔內專案。
5. 預覽數字的端點；網頁現有的單選與全部改送編號清單；刪除專案確認文字；使用說明與 CHANGELOG（中英），不寫「完整」：進行中的請求這次仍不帶入。

## 驗收（貼實際輸出）
### #742 驗收清單
- [ ] 選 1、2、n−1、全部個專案，預覽端點的數字、匯出、匯入結果彼此一致，並和逐一專案加總相同（跨專案關聯另計）；報告頁不在這次
- [ ] 沒選任何專案時不會變成全部：網頁、REST、CLI 各一個測試
- [ ] 選取的專案被刪除、暫停、改名：端點與匯出怎麼回應；按下前被刪就停並說明
- [ ] 匯出再匯入到空庫，內容等於選的專案；沒選的專案名稱、路徑、編號、文字都不在檔案裡（植入唯一字串搜尋整個檔）；分次匯入各種順序和一次匯入相同，重匯新增 0
- [ ] 查詢步數不隨沒選的專案成長；匯出時間與記憶體和基準相比（M 級），列數字
- [ ] 桌面與手機寬度、中英文、鍵盤操作：新畫面不在這次；現有畫面改前改後截圖相同，例外是刪除確認文字與匯入結果多一行 1.7 檔略過的筆數
### 其他
- [ ] 錯版至少 8 個變紅：空集合當全部、漏一種列、多帶一種、檢查漏一條引用、事件過濾看範圍種類、關聯只收一個方向、檔頭與內容不符、略過後不報筆數
- [ ] storage 全套 Node 26.15.1 與 24.24.0 各一次，server、web、desktop-core 全套 26.15.1、相關 E2E 三個瀏覽器；和基準比紅；build、typecheck、lint、format:check、未使用匯出、整潔關卡

## 後端四問（改到資料庫、服務、API 或 MCP 就要答；和審查四問並用）

**先寫不變式，再動手。** 任務書要有一行：
`不變式：適用對象＝…｜時間點＝…｜正確答案＝…`
接著用公式定義「正確性」與「成本」，再選已知演算法，最後才寫必要的程式碼。

**每一問都要附最小反例和可觀察的證據**（指令輸出、查詢數、列數、步數、時間、測試名）。只寫「有考慮」「不受影響」不算；真的不適用，要寫出為什麼。

1. **掃多少？** 答案大小固定，把無關資料加到 10 倍，列出哪些成本跟著長：SQL 子查詢、排序、回表、JSON 解析、應用層迴圈。每一項寫：不長／長多少／為什麼避不掉。
2. **誰來算？** 列出重複做的工作，能省就直接省。改成背景維護的，寫出寫入、追趕、重建、資料落後各付多少，並和「每次現算」比。
3. **重來會怎樣？** 四種都要守住不變式：同時寫、提交後斷線重送、舊工作晚完成、途中終止後重啟。
4. **呼叫端知道多少？** 「完整但為空、未查詢、尚未追平、部分完成、失敗」五種要分得出來，而且各自知道下一步做什麼。清單變短就要說變短了。

**同根因的其他入口**一起找，附搜尋指令、每個命中怎麼處理。
**測試**：已有的能抓到反例就沿用，寫出測試名；缺哪個情境才補哪個。
**調整測試或成本門檻**：先證明舊判定哪裡錯，再示範故意改壞的版本仍會紅。登記數字的調整照原規定，列表由使用者核准。

報告要有「## 後端四問」：先不變式與兩個公式，再逐問用這個格式：
```
### 1 掃多少
結論：…
反例：最小的會出錯的例子
證據：指令與輸出
```

## 資源與固定規則
- 資源：可跑測試：這是獨立容器。Node 26.15.1 與 24.24.0 從 nodejs.org 下載（核對 SHASUMS256.txt）；平常用 26，交回前 storage 全套兩版各跑一次（結果和基準比紅）（24 沒有 VM 步數，只略過步數斷言）。淺層複製先 `git fetch --unshallow`。先讀工作樹的 `.claude/skills/worklog-backend`、`worklog-code-layout`。長指令放背景。
- 不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。只推自己的分支，一般推送，不改寫已推的提交。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。S/ 開頭的檔案你讀不到，需要的都在本檔。
- 提交說明英文一句話開頭，結尾兩行固定為 `Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`；提交裡不寫模型名稱（執行環境若自動加了，提交前換掉）。
- 登記檔（各種 baseline、known-violations）的數值不改；會變的列成表交回，由使用者核准。

## 交回方式（全文：資料安全）
最後一則回覆用繁體中文，標題「# 勾選專案匯出 回報」：結論與最後提交完整 SHA；驗收輸出；「## 四問」「## 後端四問」「## 同類」「## 規則層級」「## 主張分級」（實測／讀碼／前例／推論）「## 反例嘗試」「## 前例搜尋紀錄」「## 與前例的差異」「## 未查」「## 程式碼品質」。完成或卡住時用 send_message 通知派工會話一句話。

## 原則與證據
## 共同原則（全文，必守）
以第一性原理出發思考：先找根因，不要一個反例一個反例地補，不要疊床架屋（別的機制已經在做的事不要再做一次），程式碼要乾淨。

規則或界線的優先順序：能用數學式就用數學式；其次用已知演算法（例如 heap、雙指標、keyset 分頁、單調佇列），提交說明寫出演算法名稱和成本；最後才寫一般程式碼。報告的「## 規則層級」要逐條標是哪一層，不是數學式的要說明為什麼不能往上一層。

審查四問，逐題回答並附證據：
1. 是不是從根因處理？
2. 同類的地方有沒有一起找過？（附搜尋指令、命中，以及每個命中怎麼處理）
3. 能不能改成用資料不變式算出來的公式？（附邊界：空、單一、全部、極大）
4. 有沒有為了過關而去動測試？（改了哪些期望值、為什麼）

同一處連續兩次修不好就停下，回報「方向可能錯了」和被否決的替代做法。

整潔關卡（收件時由程式檢查）：分支數 = 1 + 判斷的個數。改到或新增的函式，分支超過 15 而且比基準多就退回；要加功能，先把那個函式依職責拆開再加，拆開和加功能分成兩個提交。報告附上改到的函式改前改後的分支數與行數。不可以為了過關把一段程式切成沒有意義的小函式：每個拆出來的函式都要能用一句話說明它負責什麼。

## 程式碼品質（和功能一樣是驗收條件）

使用者原話：「派出的平行也要讓他們做好程式碼品質，不是只有寫好數學式、演算法、功能能用就叫做好」。

1. **一個函式只負責一件事**，能用一句話說明。新增或改到的函式以 15 個分支為上限（分支數 = 1 + 判斷的個數）；原本就超過的，這次改完不能更多，改到的檔案「超過 15 的部分加總」也不能增加。新規則要有自己的家（資料表的一列、一個階段），不是在最近的大函式再加一個 `if`。要在很長的函式裡加東西，先把它依職責拆開（一個只搬移、不改行為的提交），再加功能（另一個提交）。
2. **一種事情只有一種寫法**。動手前先找現成的函式、元件、查詢建構方式並沿用；同一段邏輯出現第二次就收成一份，不要複製改兩個字。
3. **放在對的地方**：照該資料夾既有的分層與檔案順序（repo 的 `.claude/skills/` 有後端、前端、程式排列的慣例，先讀對應的那幾份）。不要把新功能塞進已經超過 1,000 行的檔案，除非它本來就屬於那裡的職責。
4. **用框架與語言的正規做法**：Vue 用元件、props、插槽，不從父元件改子元件的樣式，不手動改畫面節點；TypeScript 不用 `any`、不用 `as unknown as` 蓋過型別；SQL 一律綁定參數。非得繞過時，寫明為什麼沒有正規做法，並在報告列出。
5. **沒用到的就刪**：被取代的程式、欄位、文字、測試一起刪，不留相容層。
6. **名稱說得出用途**；註解只寫程式看不出來的原因，數學式寫在它對應的函式上。推導過程與審查經過寫在報告，不寫進程式；連續 8 行以上的註解要在報告說明。
7. 不可以為了過關把一段程式切成沒有意義的小函式。判斷方法：拆完之後，下一條同類的規則有沒有明確的地方放。
8. 拆既有的函式要先證明行為不變：新舊並排跑差異 0，而且逐條植入錯誤都要變紅（只用隨機資料不夠，曾經 52 萬列差異 0 卻抓不到植入的錯）。比對走公開入口，不為拆分改測試。

整潔關卡：交回前自己跑，把輸出貼在報告（`<ts home>` 是裝了 typescript 的 repo 根目錄）：
```
git fetch origin claude/exit-gate-scripts && git show FETCH_HEAD:tools/session-workflow/tidy-check.mjs > /tmp/tidy-check.mjs
node /tmp/tidy-check.mjs <repo> <基準> <最後提交> <ts home>
```
有「變差」就先處理；確實不能拆的逐一說明理由。有「說明」的項目逐一說明。報告多一節「## 程式碼品質」：上面八點各一句，加上改到的函式改前改後的分支數與行數、淨增減行數。
