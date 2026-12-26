# 任務書：介面整合第二輪乙（作廢預覽的報告連結、用字一致）

輪次：ui-stack-b 第 2 輪｜產品改動：有
不變式範圍：單點（作廢預覽的報告連結，與列出的幾處文字）
先前 WI：S/wi-q/q-ui-stack.out（已看過；第一輪收件複查的結果寫在下面）

基準：3a9ea585ed088b613574f871d44f6ce516bb0d00（GitHub 分支 claude/ui-stack，第一輪的最後提交；第一輪由另一個會話做）。
分支：claude/ui-stack-b（從基準新開，只推這個；之後由派工的會話併回 claude/ui-stack）。S/ 開頭的檔案你讀不到，需要的都在本檔。

第一輪收下：疊合沒有改到已收下的內容，64 張截圖逐張看過。下面是看圖與讀程式找到的，以及外部紅隊確認過的一件。

## 要做的事（編號沿用原清單）
3. **作廢預覽的報告連結會開到別份（#571）。** `SessionVoidImpact.vue` 拿到報告 ID，卻只把期間與日期放進網址；同一週在不同時區各有一份報告時，兩個連結相同。
   式子：open(link(r)) ∈ {r 本身, 明說無法開啟}。連結帶報告 ID；那份已不在或不能呈現時說原因，不顯示別份。按日期瀏覽的其他連結不變。
   常駐檢查：兩份同週不同時區的報告，瀏覽器真的點進去，核對開到的報告 ID；刪掉其中一份再點，要看到說明。
   既有行為一起驗，不可退步：報告的附件來源點進去是選的那一筆附件（#636）；知識頁看舊版時，標籤、正文、來源都是同一版（#655）。
4. **用字一致**（只改介面文字）：
   - 英文管理頁同一個狀態，清單寫 Tracked、切換鈕寫 Recording → 同一個字。中文兩邊都是「記錄中」，所以用 Recording。
   - 英文清單分組標題「Project」列的是多個 → Projects。
   - 英文「今天」寫 Item 3 of 8，其他頁寫 1 of 8 → 同一種寫法，用同一個字串鍵。
   - 中文報告裡被推翻的決策寫「已拒絕」（`reports.decisionRejected`）→「已推翻」。候選的「拒絕」是別的動作，不動。
   - `README.md` 還把關聯頁叫 Graph → Connections；用 `git grep` 看其他使用者文件有沒有同樣情形，過去的版本說明不改。

## 不用做
- 第 1、2、5、6、7 項（閱讀區版面、返回鈕、分頁留白、下拉、逐字比對）由另一個會話在 `claude/ui-stack` 同時做，不要動 `AttentionReader.vue`、`Workbench.vue`、`ReaderBar.vue`、`UiSegmentedControl.vue`、`UiSelect.vue`。
- storage 的「200 Sessions」步數上限：主會話已量過原因，另外處理，測試先維持紅。不要改那支測試，也不要改查詢。
- 1024 寬英文關聯清單折成兩行：內容都看得到，維持。

## 裁決（不能動）
- 版面、內容順序與文字以定案畫面為準：`git show origin/claude/exit-gate-scripts:tools/ui-preview/workbench.html`。功能一個都不能少。只有深色。
- 逐字比對維持 0 條、21 種錯版都變紅；不可放寬容差，不可為了過關新增裁定。

欄位讀者：`git grep -n "readerFacts\|RecordFacts\|attention-reader" -- apps/web tests` 列出每個用到的地方，刪掉那份版面後逐一確認。
前例研究：S/redesign/research-ui-consolidate-r4.md（你讀不到；共用版面與閱讀欄寬的前例在第一輪已採用）。盤點：redesign/research-ui-reader-layout-inventory.md（你讀不到；結果：`@container workbench-reader` 8 處，只有 AttentionReader.vue 兩處是抄的；返回鈕 9 處：AttentionReader、KnowledgePageReader、KnowledgeReader、ReaderFrame、ReaderBar、OutstandingReader、SessionPanelHeader、ManageView、ReportsView:263；TodayWeek、ReportsView:211 是換期，SessionDiagramPanel 是回到同一筆工作，都不動）。
共用狀態：無（不新增欄位、資料表或跨連線的狀態）。獨立產品項目，不屬 Phase 2–4。

### #571 驗收清單
- [ ] 作廢視窗列出直接引用的知識頁與報告，連結各自開到那一份
- [ ] 報告已不在或不能呈現時說原因，不顯示別份
- [ ] 讀取失敗或沒有列全時照現有的提示，不說成沒有引用
- [ ] 作廢、還原、理由與稽核流程不變

## 驗收（貼實際輸出）
- `pnpm build`、`typecheck`、e2e 的 tsc、`lint`、`format:check`、未使用匯出、web 的 `test:coverage`。
- e2e 三個瀏覽器全跑，`--trace off`。
- 每個提交至少 build、typecheck、lint 要過；每一項各自提交。

## 對照表與截圖
- 交回和定案畫面的並排截圖（左定案、右產品），並逐條列差異與原因。
- 有改到的頁面重拍（1440 並排左定案右產品，1024、390、1800，中英文），自己每張看過；沒改到的不用重拍。
- 對照表補上搬動的項目：返回鈕、資料欄。

## 原則與證據
照 S/redesign/brief-principles.md 的內容（你讀不到，重點是：從根因處理、同類一起找、能用公式就用公式、不疊床架屋、不動測試求過關）。報告寫出增減行數。

## 資源與固定規則
- 資源：可跑測試：這是新的獨立容器。從 nodejs.org 下載 Node 26.15.1 與 24.24.0（核對 SHASUMS256.txt）；`pnpm install --frozen-lockfile`、`pnpm build`；Chromium 已裝好，webkit 與 firefox 沒有就照 `pnpm exec playwright install` 試一次，裝不起來照實寫。字型：fonts-noto-cjk、fonts-noto-cjk-extra。第一輪的任務書（含比對工具怎麼跑）在 claude/exit-gate-scripts 的 `tools/gate-cloud/brief-impl-ui-stack.md`。
- 不開 PR、不在 GitHub 留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記、不改登記值檔案。
- 只用合成資料；外部請求不含專案名稱或使用者資訊；提交與檔案不寫模型名稱，提交署名兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 介面整合 第二輪乙回報」：第一行寫結論與最後提交的完整 SHA；每項修前修後；增減行數；比對結果；驗收輸出；改過的既有測試逐條說明；「## 四問」；「## 同類」（附 git grep 指令與逐一處置）；「## 規則層級」；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」；「## 未查」。

## 共同原則（全文，必守）
以第一性原理出發思考：先找根因，不要一個反例一個反例地補，不要疊床架屋（別的機制已經在做的事不要再做一次），程式碼要乾淨。

規則或界線的優先順序：能用數學式就用數學式；其次用已知演算法（例如 heap、雙指標、keyset 分頁、單調佇列），提交說明寫出演算法名稱和成本；最後才寫一般程式碼。報告的「## 規則層級」要逐條標是哪一層，不是數學式的要說明為什麼不能往上一層。

審查四問，逐題回答並附證據：
1. 是不是從根因處理？
2. 同類的地方有沒有一起找過？（附搜尋指令、命中，以及每個命中怎麼處理）
3. 能不能改成用資料不變式算出來的公式？（附邊界：空、單一、全部、極大）
4. 有沒有為了過關而去動測試？（改了哪些期望值、為什麼）

同一處連續兩次修不好就停下，回報「方向可能錯了」和被否決的替代做法。
