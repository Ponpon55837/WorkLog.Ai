# 任務：裁決以送達為界 第三輪，推翻不收回已經有人接手的規則（雲端，#608、#698）

輪次：verdict-delivered 第 3 輪｜產品改動：有

不變式範圍：全部（每一種可以推翻的 Agent 裁決：確認、封存、取代、決策提升、候選採納，以及 REST 與網頁兩個入口）

基準：5031bdc25d165ab6efba6182b4069ae9089c00e9（你自己的分支 claude/verdict-delivered）
分支：claude/verdict-delivered（在上面加新提交，不改寫既有提交、不強制推送）

共用狀態：有（Knowledge 的狀態欄位與裁決列）。入口對照表 S/redesign/rt-verdict-delivered-design-disposition.md；模型 S/redesign/verdict-delivered.model.out。S/ 開頭的檔案你讀不到，重點全在下面。
盤點：S/redesign/research-verdict-seen-r2-inventory.md；前例研究：S/redesign/research-evidence-missing-original.md。
顧問意見：S/redesign/advice-overturn-scope.md（本輪採用）。
退一步：考慮過三條路——把版本核對擴到每一筆（重新載入後仍會封存使用者改過的規則，不採）、只跳過被接手的那筆（會留下來源待確認而規則仍在用，不採）、停止。採顧問的做法：缺的是「這筆現在是誰的決定」這個判斷。若它又修不好就停止並回報。
先前 WI：S/wi-q/issue-census-1226.out、S/wi-q/issue-census-start-1226.out。

第二輪收件結果：差異全部讀過，接受。`supersedesId` 不在本專案又帶 `review` 回 `read_again`、重送封存回 `read_again` 都同意。

## 反例（外部紅隊找到，主會話重跑成立）
使用者開著「Agent 處理過」清單。清單列出一筆取代裁決：A 被 B 取代。之後 B 被使用者改寫，或設為慣例。使用者在舊清單上按「推翻」：只核對 A 的版本，B 沒有核對，於是**使用者剛改過的 B 被封存**。
同類（主會話實測）：推翻「決策提升」時，提升出來的規則被改寫或設為慣例後同樣直接封存，這條路完全沒有版本核對。候選採納走同一個封存函式，讀碼判斷相同，你要補測試證實。

## 式子
```
Created(d) = d 建立的那筆規則    當 d ∈ {取代, 決策提升, 候選採納}；其他為 ∅
人接手(b) ⟺ personStanding(b) ≠ ∅
          ∨ ∃ a ∈ knowledge_audit(b)：a.id 不是任何 Agent 裁決列的 id
              ∧ ( a.action ∈ {archived, restored}
                  ∨ (a.action = updated ∧ changed_fields(a) ∩ {title, body} ≠ ∅) )
保留(b)   ⟺ b 存在 ∧ status(b) = active ∧ 人接手(b)
允許(d)   ⟺ d 仍生效 ∧ （Knowledge 裁決：送來的版本 = version(A)，照現況）∧ ¬保留(Created(d))
不允許 ⟹ 整筆拒絕、零寫入；因「保留」而拒絕時回一個新的原因，帶 b 的 id
```
- 只放一個地方：`archiveCreated`（agent-review-service.ts，呼叫點兩個）。它回「保留」時，兩個呼叫點在任何寫入之前把拒絕往上傳。五種裁決、有沒有 request、REST 與網頁都經過這裡。
- `personStanding` 沿用 agent-verdicts.ts 的，不另寫定義。不加版本欄位、不把任何參數改成必填、不加資料表。
- `changed_fields_json` 可能是匯入帶來的任意 JSON：不是合法陣列就當成改過，先用 `json_valid` 擋。
- `archiveCreated` 裡 `updateKnowledge` 沒成功時現在會被當成「沒變」繼續做：改成丟例外，整筆回復。
- 已知的保守誤擋（裁定接受）：稽核列沒有記是誰改的，Agent 用一般工具改過 b 的內文也會被擋，使用者要個別封存 b、還原 A。寫進文件。
- 重複送同一個推翻，照舊回同一個成功加 duplicate，這個判斷在前面，順序不變。
- 網頁：新增一句拒絕文字（中英），收到時刷新那一列；意思是「這筆裁決建立的規則之後被改過、確認過或設為慣例，所以沒有推翻。要還原舊規則，請先封存新規則。」確認對話框的說明補同樣的意思。清單不加欄位。
- 不在這一輪：慣例 A 被 Agent 取代後推翻，A 還原但慣例標記沒回來。已另外登記，不要順手改。

## 測試（先在 5031bdc25 看到紅）
- 五種裁決 × {完全沒改、只改 A（用新版本）、B 改內文、B 設為慣例、B 封存再還原、B 被人工確認、B 又被下一筆取代、B 已永久刪除、重送同一個推翻}。會建立規則的三種裁決，B 被接手的四格都是拒絕且零寫入；其餘和第二輪相同。
- B 被兩個 Session 回報套用、被 Agent 補標籤之後，推翻仍要成功（防誤擋）。沒有 request 的匯入列也要涵蓋。
- 隨機歷史 3,000 段以上，真值由測試自己的模型算，三條不變式：
```
I1 不蓋人：k ≠ item(d) ∧ k ∈ 人接手過 ⟹ change_seq(k) 前後相等
I2 零寫入：被拒絕 ⟹ change_revisions.data_revision 前後相等
I3 不越界：成功 ⟹ 動到的規則 ⊆ {item(d)} ∪ Created(d)
```
- 錯版至少：只看慣例、只看內文、不看封存再還原、判斷放在寫入之後、只守取代不守提升與採納、沒有 request 的匯入列不守、把 Agent 裁決的稽核列當成人、把結案回報的稽核列當成人改過。
- 第一、二輪的 22 種錯版在最終提交上全部重跑。

欄位讀者：用 `git grep -nE "expectedKnowledgeRevision|knowledgeRevision\(|archiveCreated" -- packages apps tests` 列出並逐一處理。

## 驗收
### #608 驗收清單
- 「推翻仍生效的 Agent 封存時，依既有流程還原控制組」→ 矩陣的「封存 × 完全沒改」，附測試名。
- 「Agent 封存後，使用者還原並重新封存，推翻舊裁決保留撤回歷程、狀態不變、無額外還原紀錄」→ 第一輪的既有測試在最終提交重跑，附測試名與結果。
- 「以裁決與變更歷程核對狀態歸屬，含同一毫秒的先後操作及舊資料對照」→ 人接手(b) 依稽核列判斷、不比時間；加同一毫秒與舊資料（沒有稽核列）的對照。

- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs` 都 0；每個提交單獨可過。
- storage、mcp、schema、server、web 的測試套件；和推翻有關的端對端測試；MCP 固定閱讀總量與完整度資源上限不可超過。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`（26.15.1）只交回與第二輪不同的案例與原因。
- 使用者文件與 1.8.0 更新說明：推翻被擋下時會看到什麼，中英各一句。

## 原則與證據
S/redesign/brief-principles.md（全文附在最後；每個主張附指令與輸出）。

## 四問（逐題有根據地回答）
根因、同類、能不能用公式、有沒有為了過關動測試。同類要列出所有會推翻裁決的入口，以及每個入口在哪一行經過這個判斷。

## 限制
- 不開 PR、不在 GitHub 留言、不建立工作階段；只用合成資料；登記檔與門檻不可改；不跳過測試。
- 產品文字、註解、提交說明不寫模型名稱、其他專案名稱、個人資料；提交寫明式子與成本，結尾用 `Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`。
- 資源：可跑測試：這是獨立容器。
不做前例研究：理由：設計紅隊已查條件寫入，顧問已逐項比較三種做法。

## 交回方式（全文：資料安全）
最後一則回覆，繁體中文，標題「# 裁決以送達為界 第三輪回報」：結論；提交與完整 SHA；反例修前紅修後綠；錯版表；隨機歷史；讀取量不同的案例；清單畫面中英文截圖；「## 四問」「## 同類」「## 規則層級」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。完成時用 send_message 通知派工的會話一句話。

## 共同原則（全文，必守）
以第一性原理出發思考：先找根因，不要一個反例一個反例地補，不要疊床架屋（別的機制已經在做的事不要再做一次），程式碼要乾淨。

規則或界線的優先順序：能用數學式就用數學式；其次用已知演算法（例如 heap、雙指標、keyset 分頁、單調佇列），提交說明寫出演算法名稱和成本；最後才寫一般程式碼。報告的「## 規則層級」要逐條標是哪一層，不是數學式的要說明為什麼不能往上一層。

審查四問，逐題回答並附證據：
1. 是不是從根因處理？
2. 同類的地方有沒有一起找過？（附搜尋指令、命中，以及每個命中怎麼處理）
3. 能不能改成用資料不變式算出來的公式？（附邊界：空、單一、全部、極大）
4. 有沒有為了過關而去動測試？（改了哪些期望值、為什麼）

同一處連續兩次修不好就停下，回報「方向可能錯了」和被否決的替代做法。
