# 任務書：介面整合第二輪（閱讀區只留一份版面、報告連結、用字一致）

輪次：ui-stack 第 2 輪｜產品改動：有
不變式範圍：全部（守的是閱讀區兩欄版面與手機返回鈕：每一個用到的地方都只有同一份定義）
先前 WI：S/wi-q/q-ui-stack.out（已看過；第一輪收件複查的結果寫在下面）

基準：3a9ea585ed088b613574f871d44f6ce516bb0d00（GitHub 分支 claude/ui-stack，第一輪的最後提交；第一輪由另一個會話做）。
分支：claude/ui-stack（接著推，不改寫已推的提交）。S/ 開頭的檔案你讀不到，需要的都在本檔。

第一輪收下：疊合沒有改到已收下的內容，64 張截圖逐張看過。下面是看圖與讀程式找到的，以及外部紅隊確認過的一件。

## 要做的事（編號沿用原清單）
1. **「今天」的閱讀區自己抄了一份版面。** `Workbench.vue` 有共用的兩欄（容器寬 900、1100 兩個門檻），`AttentionReader.vue` 另寫一份（950、1100，還有自己的欄寬）。後果看得到：
   - 1440 寬英文：導覽列因 Connections 變寬約 14px，「今天」的資料欄掉到內文下面、內文往右移；同一筆決策在「待確認」正常。
   - 1800 寬中英文：同一筆決策在「今天」和「待確認」的資料欄位置不同。
   修法：刪掉那一份，改用共用的。不可以只調門檻數字。
   式子：同一筆紀錄 r、同一個視窗大小 ⟹ 內文欄與資料欄的左右邊界在「今天」與「待確認」相同（容許 1px）。寬度 1024、1280、1440、1800，中英文都量，加成常駐檢查，先看到紅再修。
   同類：用 `git grep -nE "@container (workbench-reader|side-panel)" -- apps/web/src` 逐一看，哪些是真的不同、哪些是抄的；歷程面板的寬版是已裁定的不同，不動。
2. **手機的返回鈕有三種畫法。** 今天、知識、待確認是「←」；歷程、未結項、管理是「‹ 清單」；報告是「‹」。收成一個共用元件，外觀用「←」、讀屏名稱照舊。脈絡（`ReaderBar.vue`）一起。
5. **分頁的字貼邊。** 英文「Knowledge pages」選中時，字貼到底色左緣（1024、1440、1800）。每個分頁左右留白要相同且不為 0；放不下時照現有規則縮，不可少字。加進常駐檢查。
6. **下拉選到其他長選項時少字又沒有刪節號**（第一輪寫「沒解決」的那件）：找出根治做法。能用瀏覽器原生的能力讓選中的字正常出現刪節號就做；不能就寫清楚試過什麼、為什麼不行，不要加一層補丁。
7. **逐字比對在我這裡有 6 條差異，第一輪回報是 0。** 我用 Google Chrome for Testing 159.0.8154.112（完整版與無視窗版結果相同），已裝 fonts-noto-cjk 與 fonts-noto-cjk-extra：
   ```
   log 寬 〔每頁 20 筆〕 96 → 93.5；log 圖示 x 圖示＠「1到10，共10筆」 164 → 161.5
   know 寬 〔每頁 10 筆〕 96 → 93.5；know 圖示 x 圖示＠「1到8，共8筆」 164 → 161.5
   manage y 「看工作」 502.5 → 505；manage y 「永久刪除…」 901.5 → 904
   ```
   位置量測 8 項全過，21 種錯版沒跑到（卡在前面）。報告寫出你用的瀏覽器版本與字型（`fc-match` 各字族），重現這 6 條並找出原因：是產品的寬度與行高跟著瀏覽器或字型變，還是量法。是產品就讓它由設計數值決定；是量法就寫明理由。不可放寬容差。


## 不用做
- 第 3、4 項（作廢預覽的報告連結、用字一致）由另一個會話在 `claude/ui-stack-b` 同時做，不要動 `SessionVoidImpact.vue` 與那些字串。
- storage 的「200 Sessions」步數上限：主會話已量過原因，另外處理，測試先維持紅。不要改那支測試，也不要改查詢。
- 1024 寬英文關聯清單折成兩行：內容都看得到，維持。

## 裁決（不能動）
- 版面、內容順序與文字以定案畫面為準：`git show origin/claude/exit-gate-scripts:tools/ui-preview/workbench.html`。功能一個都不能少。只有深色。
- 逐字比對維持 0 條、21 種錯版都變紅；不可放寬容差，不可為了過關新增裁定。

欄位讀者：`git grep -n "readerFacts\|RecordFacts\|attention-reader" -- apps/web tests` 列出每個用到的地方，刪掉那份版面後逐一確認。
前例研究：S/redesign/research-ui-consolidate-r4.md（你讀不到；共用版面與閱讀欄寬的前例在第一輪已採用）。盤點：redesign/research-ui-reader-layout-inventory.md（你讀不到；結果：`@container workbench-reader` 8 處，只有 AttentionReader.vue 兩處是抄的；返回鈕 9 處：AttentionReader、KnowledgePageReader、KnowledgeReader、ReaderFrame、ReaderBar、OutstandingReader、SessionPanelHeader、ManageView、ReportsView:263；TodayWeek、ReportsView:211 是換期，SessionDiagramPanel 是回到同一筆工作，都不動）。
共用狀態：無（不新增欄位、資料表或跨連線的狀態）。獨立產品項目，不屬 Phase 2–4。

## 驗收（貼實際輸出）
- `pnpm build`、`typecheck`、e2e 的 tsc、`lint`、`format:check`、未使用匯出、web 的 `test:coverage`。
- e2e 三個瀏覽器全跑，`--trace off`。
- 每個提交至少 build、typecheck、lint 要過；每一項各自提交。

## 對照表與截圖
- 交回和定案畫面的並排截圖（左定案、右產品），並逐條列差異與原因。
- 有改到的頁面重拍（1440 並排左定案右產品，1024、390、1800，中英文），自己每張看過；沒改到的不用重拍。
- 對照表補上搬動的項目：返回鈕、資料欄。

## 原則與證據
照 S/redesign/brief-principles.md 的內容（你讀不到，重點是：從根因處理、同類一起找、能用公式就用公式、不疊床架屋、不動測試求過關）。先刪再加：第 1、2 項做完，程式行數應該變少，報告寫出增減行數。

## 資源與固定規則
- 資源：可跑測試：這是新的獨立容器。從 nodejs.org 下載 Node 26.15.1 與 24.24.0（核對 SHASUMS256.txt）；`pnpm install --frozen-lockfile`、`pnpm build`；Chromium 已裝好，webkit 與 firefox 沒有就照 `pnpm exec playwright install` 試一次，裝不起來照實寫。字型：fonts-noto-cjk、fonts-noto-cjk-extra。第一輪的任務書（含比對工具怎麼跑）在 claude/exit-gate-scripts 的 `tools/gate-cloud/brief-impl-ui-stack.md`。
- 不開 PR、不在 GitHub 留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記、不改登記值檔案。
- 只用合成資料；外部請求不含專案名稱或使用者資訊；提交與檔案不寫模型名稱，提交署名兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 介面整合 第二輪回報」：第一行寫結論與最後提交的完整 SHA；每項修前修後；增減行數；比對結果；驗收輸出；改過的既有測試逐條說明；「## 四問」；「## 同類」（附 git grep 指令與逐一處置）；「## 規則層級」；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」；「## 未查」。

## 共同原則（全文，必守）
以第一性原理出發思考：先找根因，不要一個反例一個反例地補，不要疊床架屋（別的機制已經在做的事不要再做一次），程式碼要乾淨。

規則或界線的優先順序：能用數學式就用數學式；其次用已知演算法（例如 heap、雙指標、keyset 分頁、單調佇列），提交說明寫出演算法名稱和成本；最後才寫一般程式碼。報告的「## 規則層級」要逐條標是哪一層，不是數學式的要說明為什麼不能往上一層。

審查四問，逐題回答並附證據：
1. 是不是從根因處理？
2. 同類的地方有沒有一起找過？（附搜尋指令、命中，以及每個命中怎麼處理）
3. 能不能改成用資料不變式算出來的公式？（附邊界：空、單一、全部、極大）
4. 有沒有為了過關而去動測試？（改了哪些期望值、為什麼）

同一處連續兩次修不好就停下，回報「方向可能錯了」和被否決的替代做法。
