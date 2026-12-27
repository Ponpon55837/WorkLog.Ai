# 任務書：匯入檔的 JSON 欄位寫入前就檢查形狀，設計與原型（#659）

輪次：import-shapes 設計與原型 第 1 輪｜產品改動：無（只推原型分支，不合併；之後獨立紅隊審過才收）
不變式範圍：全部（匯入檔裡每一個 JSON 欄位）
先前 WI：S/wi-q/q-impshape-ctx.out、S/wi-q/q-impshape-rec.out、S/wi-q/q-impshape-kn.out
研究：S/redesign/research-early-dispatch-2.md；盤點：S/redesign/research-import-json-inventory.md（全文在下面）

基準：91af0f6f29b15c91c79f267c0c8dca069455f134（分支 claude/page-state-2，已有知識頁章節的檢查）。
分支：claude/import-shapes-proto（從基準開，只推這個）。

## 白話
匯入檔裡有些欄位是一段 JSON 文字。文字合法、但內容形狀不對（例如該是清單卻是一個數字），現在會照樣寫進去，之後打開那一頁才出錯。要在寫入前擋下，說出是哪一列哪一欄。

## 不變式
```
∀ 列 r、JSON 欄位 c：寫入(r) ⟹ 形狀(c)(r[c])
有任何一格不符 ⟹ 整份不寫入，回 invalid_input，指出表、列、欄
任何產品版本匯出的檔 ⟹ 全部通過（不可以擋掉舊檔）
```
- **沿用，不另寫一套**：`packages/schema/src/index.ts` 已有 `stored…Schema`，`packages/storage/src/stored-json-shapes.ts` 已有逐欄的對照表，知識頁章節的檢查在基準裡已接好。把「欄位 → schema」做成一張資料表，一個地方檢查；先列出哪些欄位現在就已經檢查。
- 最重要的風險是**太嚴**：讀取端本來容忍的舊值（缺欄、null、已淘汰的列舉值、超長文字）不可以被擋。每一欄先找出讀取端實際能讀的範圍，檢查只擋「讀了會出錯或會被默默當成空的」。用匯出格式的每一個版本、升級測試裡的舊資料當反例。
- 檢查在寫入交易之前做完，不拉長鎖；匯入的時間與記憶體量改前改後（1 萬、5 萬筆）。
- 基準之後的 Session、知識與報告的讀取若還有「解析失敗就當空的」，列出來，不在這張改。

盤點（指令 `git grep -nE '"[a-z_]+_json"' <基準> -- packages/core/src/project-data-columns.ts`，自己重跑核對）：
- 工作：work_summary、changed_files、changed_files_provenance、changed_file_changes、verification；事件 details；驗證更新 previous、resulting；摘要更新 work_summary、previous_work_summary、resulting_work_summary
- 知識：tags、references、applies_to、review、convention_withdrawal；稽核 before、after、changed_fields；候選 tags、references、applies_to、overlaps；來源 seen
- 報告：calendar、source_session_ids、state、themes、highlights、verification、comparison、risks、decisions、next_steps；審查 completion_pages、results

## 前例（先讀原文，再自己補查至少一個不同領域的，附網址與差異）
- [Ajv 的錯誤位置](https://ajv.js.org/api.html)；另補查一個「整份檢查完才寫入」的成熟匯入工具。

## 驗收（貼實際輸出）
### #659 驗收清單
- [ ] 每一欄一個壞形狀，全部擋下，資料庫逐列不變；匯入預覽也說得出來
- [ ] 每一種舊版匯出檔、升級測試的資料、現有匯入測試全部照常通過
- [ ] 錯版都變紅：漏一欄、先寫後查、只查第一列、太嚴（擋掉缺欄的舊檔）
- [ ] build、typecheck、lint、format:check、未使用匯出；storage、server 全套；`test:work` 改前改後對照

## 資源與固定規則
- 資源：可跑測試：這是獨立容器。Node 26.15.1 從 nodejs.org 下載（核對 SHASUMS256.txt）。淺層複製先 `git fetch --unshallow`。先讀工作樹的 `.claude/skills/worklog-backend`、`worklog-code-layout`。長指令放背景。
- 不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。只推自己的分支，一般推送，不改寫已推的提交。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。S/ 開頭的檔案你讀不到，需要的都在本檔。
- 提交說明英文一句話開頭，結尾兩行固定為 `Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`；提交裡不寫模型名稱（執行環境若自動加了，提交前換掉）。
- 登記檔（各種 baseline、known-violations）的數值不改；會變的列成表交回，由使用者核准。

## 交回方式（全文：資料安全）
最後一則回覆用繁體中文，標題「# 匯入欄位形狀檢查 回報」：結論與最後提交完整 SHA；驗收輸出；「## 四問」「## 同類」「## 規則層級」「## 主張分級」（實測／讀碼／前例／推論）「## 反例嘗試」「## 前例搜尋紀錄」「## 與前例的差異」「## 未查」「## 程式碼品質」。完成或卡住時用 send_message 通知派工會話一句話。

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
