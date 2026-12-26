# 任務書：介面整合（udg-stack ＋ 第三、四輪介面 ＋ 外掛移除，#728）

輪次：ui-stack 第 1 輪｜產品改動：有
不變式範圍：單點（只把已收下的提交疊在一起，另修列出的小處；不新增功能）
先前 WI：S/wi-q/q-ui-stack.out（已看過；其中「撤回 Agent 的結果和推翻決策用字不同」已寫進小修）

基準：73512b1de81b66635554216f3cb692c82b76a32e（GitHub 分支 claude/udg-stack；起點 cc89b54963ca9b7dbfde7ec50200a6e54b77fdeb）。
分支：claude/ui-stack（從基準開，只推這個分支）。S/ 開頭的檔案你讀不到，需要的都在本檔。

## 要做的事
1. 依序接上 GitHub 分支 `claude/ui-consolidate-4` 的 `991cf9776..17efa6f98f66204281c9d7366767d68a6629f7e8`（15 個提交）。已試過，衝突只在：兩個語言檔（497afa837）、`ChangedFileList.vue`、`ThreadView.vue`、`DashboardView.vue`（8528e9057）、`docs/releases/1.8.0-notes.md`（60de8928f、df152de95）。基準多了「未驗證範圍、改動種類、進行中筆數」這些真實資料，兩邊都要留。
2. 接上 GitHub 分支 `claude/plugin-removal-2` 的 `d599453339..74bf60aa71e56905e941c03924f1b55c43e34da2`（5 個提交，用 `git log --oneline -6 74bf60aa7` 找起點 d59945333）。
3. 把 `73512b1de fixup!` 併進它指名的提交；其他提交照原樣，不壓平。
4. 改寫提交說明：任何提交說明與檔案都不能有模型名稱；署名一律用兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。
5. 小修（各自獨立提交）：
   - 英文導覽寫 Graph、頁面標題寫 Connections → 統一 Connections，390、1024、1440 都放得下；網址不改。
   - 英文「推翻」有 Reject 與 Overturn 兩種 → 統一 Overturn（按鈕、確認框、通知、紀錄同一個字）；只限「推翻一個決策」。「撤回 Agent 的結果」「不採納知識候選」是別的動作，現有用字刻意不同，不要併。
   - 英文知識頁「慣例」下拉的預設寫 Convention，看不出是不限；1024 寬少最後一個字母 → 換成看得懂又放得下的字，並讓常駐檢查抓得到「少字又沒有刪節號」。
   - 知識頁右側目錄：標題換成兩行時，和下一項、下一段黏在一起 → 換行項目的上下距離不小於單行項目之間的距離。定案檔同樣有，登記在 `tests/e2e/agreed/rulings.mjs`。
   - 順手：`text-match.md` 的「二十種」改成實際數量；英文有語病的句子（例如「on Today 11:52」「A work reported」「Work from Yesterday changed」）改通順，中文不動。
6. 若 1 之後逐字比對變紅：先看是不是真實資料多出來的內容。是，就在 `rulings.mjs` 具名登記並寫原因；不是，就修產品。不可放寬容差。

## 裁決（不能動）
- 版面、內容順序、標題與文字都以定案畫面為準：`git show origin/claude/exit-gate-scripts:tools/ui-preview/workbench.html`。所有功能都保留。只有深色。
- `rulings.mjs` 標「另列」的 10 條已採納，把 `by` 改成「裁定」。
- 外掛移除不做提示、不做偵測。
- 介面文字改動後，`tests/mcp/mcp-language.test.ts` 與 desktop-core 套件要重跑。

欄位讀者：`git grep -nE "verificationBuckets|changeKind|gaps|SELECT \*" -- packages apps` 核對疊合後每個讀者都還讀得到基準新增的欄位。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動已全部在起點裡；都不影響。
不做前例研究：理由：內容都是已收下的提交，本輪只疊合與小修。
共用狀態：無（不新增欄位、資料表或跨連線的狀態）。獨立產品項目，不屬 Phase 2–4。

### #728 驗收清單
（逐條對應 issue 原文；第 1、3、5、6 條由接上的外掛移除提交完成，疊合後重驗）
- [ ] 1.8.0 更新說明寫明 plugin 不再提供與移除方法；不辨認舊 plugin、不提示
- [ ] App 不擅自改動使用者的 plugin 設定
- [ ] 只有 plugin 才有的能力逐項列出替代或不再提供
- [ ] 三支共用程式搬家後，App、server、MCP、獨立版的啟動與打包測試全部通過
- [ ] 發行附件沒有 `.mcpb`；手動步驟指向 App 的啟動器
- [ ] 文件、介面文字、發行附件不再叫人安裝 plugin；過去的版本說明不改

### 介面驗收
- [ ] 八個畫面逐字比對 0 條，21 種錯版都變紅
- [ ] 基準新增的資料（未驗證範圍、改動種類、進行中筆數、期間知識數）在畫面上都還看得到

## 驗收（貼實際輸出）
- `pnpm build`、`typecheck`、e2e 的 tsc、`lint`、`format:check`、未使用匯出、web／desktop-core／mcp／server 四個套件的 `test:coverage`、storage 相關測試。
- e2e 三個瀏覽器全跑（`E2E_PROJECTS=… node scripts/run-e2e.mjs … --trace off`，分段跑，每段兩分鐘內或放背景）。
- 每個提交至少 build、typecheck、lint 要過。
- 八頁 × 1440 並排（左定案、右產品）、1024、390、1800，中英文截圖重拍，自己每張看過。
- 上面小修每一項先有會變紅的檢查，再修。

## 對照表與截圖
- 開工先列對照表：疊合時搬動或改名的欄位、按鈕、提示各到新畫面哪裡；現有功能一個都不能少。
- 交回和定案畫面的並排截圖（左定案、右產品），並逐條列差異與原因。

## 分階段推送
疊完 1 推一次、疊完 2 推一次、全部做完再推，各用一句話通知上層工作階段。

## 原則與證據
照 S/redesign/brief-principles.md 的內容（你讀不到，重點是：從根因處理、同類一起找、能用公式就用公式、不疊床架屋、不動測試求過關）。

## 資源與固定規則
- 資源：可跑測試：這是獨立容器。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt）。容器內已有 Chromium 與 Playwright；Firefox、WebKit 照上一輪的做法準備。
- 不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記、不改登記值檔案。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 介面整合 第一輪回報」：第一行寫結論與最後提交的完整 SHA；每處衝突怎麼解；比對結果；小修前後；驗收輸出；改過的既有測試逐條說明；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」；「## 未查」。
