# 任務書：匯入欄位形狀檢查，第二輪（照紅隊修完，接到第三階段底座，#659，雲端）

輪次：import-shapes 第 2 輪｜產品改動：有
不變式範圍：全部（匯入檔裡每一個 JSON 欄位，以及讀它的地方）
共用狀態：無（只檢查與解碼，不新增存下的狀態）
先前 WI：S/wi-q/q-impshape-ctx.out、S/wi-q/q-impshape-rec.out、S/wi-q/q-impshape-kn.out
研究：S/redesign/research-import-shapes-r2.md、S/redesign/research-early-dispatch-2.md；盤點：S/redesign/research-import-json-inventory.md；紅隊：S/redesign/rt-import-shapes-design.md（全文在同資料夾 import-shapes-rt.md）；顧問：S/redesign/advice-import-shapes.md（結論已寫進下面）

欄位讀者：不新增欄位、不加遷移；讀既有 JSON 欄位的地方用 `git grep -nE "parseJson|_json IS|SELECT [a-z]+\.\*" -- packages/storage/src` 列出並逐一寫處置。

基準：d1295310611a1089d70eaed603ec76e27ba456e1（分支 claude/phase3-stack-3；它之後若有修正，交回前 fetch 一次用 merge 接進來）。
分支：claude/import-shapes-2（從基準開，只推這個）。先把 origin/claude/import-shapes-proto 的 5 個提交（91af0f6f2..efd7f6607）逐個搬過來，再修。S/ 開頭的檔案你讀不到，需要的都在本檔與 import-shapes-rt.md。

## 白話
第一輪把「形狀不對」擋在寫入前，但擋得太嚴：1.7.36 的正常匯出檔只要補充過帶決策的摘要，就整份匯不進來。另外有幾處形狀合格卻讀了會壞。這一輪兩邊都補齊。

## 式子
```
written(v, c) = 版本 v 的任一寫入入口可能寫進欄位 c 的值
∀ v, c：written(v, c) ⊆ shape(c) ⊆ readable(c)
accept(檔) ⟺ 版本在支援範圍 ∧ ∀ 列、欄：形狀合格；先看版本，再看內容；不合就零寫入
```

## 要修的
1. **更新紀錄三欄**（`session_work_summary_updates` 的 work_summary、previous、resulting）共用一個形狀「JSON 物件」：沒有讀者看它的結構。第一輪那條「應拒絕帶物件的決策」的期望寫錯了，改正並說明。
2. **形狀表每一條限制都要指得出需要它的讀者**（檔案與函式）；指不出的就刪，報告列出刪了哪些。
3. **JSON null 只有一種意思：沒有。**
   - `stored-json.ts` 的 parseJson 改成 `JSON.parse(value) ?? fallback`；`context-recall-service`、`metadata-backfill-service`、`report-synthesis-service` 三份複本刪掉，補登服務自己那段防護也刪。
   - `review_json`、`convention_withdrawal_json` 現在解不出來會給假資料（「有矛盾」「已撤回」），改成解出來是物件才算有。
   - 可為 NULL 的欄（驗證結果、事件細節、前一版驗證、待確認、撤回、稽核前一版、審查完成頁）匯入時把 JSON null 存成 SQL NULL，因為有 SQL 讀者用 `IS NULL` 判斷。
4. **章節只有一個解碼函式**：讀 `sections_json` 的地方（`git grep -n sections_json -- packages/storage/src`，至少十處直接 parseJson）全部走 `parseStoredSections`，缺 `sourceSessionIds` 補空清單；比對的兩邊都走它。缺欄的檔：匯入、匯出、再匯入，全部略過、0 衝突；同一份匯兩次也是。
5. **版本先判**：版本不支援蓋過所有內容錯誤，不管版本寫在檔案哪裡（鍵的順序不保證）；串流照舊記下第一個問題，最後先判版本再丟。版本缺少或不是數字，兩條路徑都回 `invalid_input`。
6. **自動列舉**：由形狀表產生 41 欄的邊界值（每個選填鍵：沒有、null、最小值；清單：空、一筆；文字：空字串、`$x`、`\u0000`；頂層 null），兩條路徑匯入後走全部讀取入口、匯出、再匯入。可用 `z.toJSONSchema`，不行就說明。新加欄位要自動納入。
7. 知識歷史不把欄名當 JSON 路徑（紅隊 L1）；報告段落格式不合時不可以說「找不到」（L4）。L2 不做，另有卡。
8. 前後順序：先搬第一輪，再一項一個提交。改到的函式不變複雜。

## 前例（先讀原文，再自己補查至少一個不同領域的，附網址與差異）
- [Protocol Buffers 更新訊息型別](https://raw.githubusercontent.com/protocolbuffers/protocolbuffers.github.io/main/content/programming-guides/proto3.md)：新讀者不可以讀不了舊資料
- [ProtoJSON 的 null](https://protobuf.dev/programming-guides/json/)：等於沒有設定；[Apache Arrow 的舊檔測試](https://sources.debian.org/src/apache-arrow/23.0.1-4/r/tests/testthat/test-backwards-compatibility.R)：舊版真的產生的檔加上重產方法

## 驗收（貼實際輸出）
### #659 驗收清單
- [ ] 紅隊報告裡的最小重現整段放進測試，H1、M1、M2、M3、L1 全部變好；整份與串流兩條路徑
- [ ] 7 個舊版（1.4.0、1.6.0、1.6.40、1.6.75、1.7.12、1.7.36 等，照紅隊那組）用自己的程式寫、匯出，再由新版匯入；以及升級後自己匯出再匯入。不支援的版本兩條路徑都說版本不支援
- [ ] 1.7.36 那一份存成固定樣本進測試（合成資料，含帶決策的摘要更新、審查結果、報告、知識頁），以後少接受一種就會紅
- [ ] 紅隊沒被抓到的 6 個錯版補測試後全部變紅，第一輪的錯版也重跑
- [ ] 每一欄的最小合格值匯入後，走每一個讀取入口沒有例外，也沒有把讀不懂說成沒有
- [ ] build、typecheck、lint、format:check、未使用匯出、整潔關卡；storage、server、mcp、web 全套；1 萬、5 萬筆匯入時間與記憶體

## 資源與固定規則
- 資源：可跑測試：這是獨立容器。Node 26.15.1 從 nodejs.org 下載（核對 SHASUMS256.txt）。淺層複製先 `git fetch --unshallow`。先讀工作樹的 `.claude/skills/worklog-backend`、`worklog-code-layout`。長指令放背景。
- 不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。只推自己的分支，一般推送，不改寫已推的提交。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。S/ 開頭的檔案你讀不到，需要的都在本檔。
- 提交說明英文一句話開頭，結尾兩行固定為 `Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`；提交裡不寫模型名稱（執行環境若自動加了，提交前換掉）。
- 登記檔（各種 baseline、known-violations）的數值不改；會變的列成表交回，由使用者核准。

## 交回方式（全文：資料安全）
最後一則回覆用繁體中文，標題「# 匯入欄位形狀檢查 第二輪回報」：結論與最後提交完整 SHA；驗收輸出；「## 四問」「## 同類」「## 規則層級」「## 主張分級」（實測／讀碼／前例／推論）「## 反例嘗試」「## 前例搜尋紀錄」「## 與前例的差異」「## 未查」「## 程式碼品質」。完成或卡住時用 send_message 通知派工會話一句話。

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
