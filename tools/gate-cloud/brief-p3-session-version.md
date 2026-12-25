# 設計研究：匯入 Session 時，改用內容時間比新舊（第三階段提交 ②，雲端）

輪次：p3-session-version 第 1 輪｜產品改動：無

不變式範圍：單點（只換 Session 匯入比較用的欄位；其他表的版本規則不變）

共用狀態：無（這輪只有對照表、模型、補丁與測試，不合併產品程式）

基準：6132d54dc06164c3b3de9e9937503ad32c00eedb
分支：claude/p3-session-version（從 origin/claude/exit-p2-b4-r1 的上述提交開）。
欄位讀者：引用欄位時用 `git grep -nE "SELECT \*"` 與 `git grep` 核對讀者與寫入者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改產品寫入點。

## 要讀的
- `git fetch origin claude/p30-rebase`，docs/experiments/p30-whole/ 全部（README、history.mjs、model.mjs、registries.md 與補丁）。起點是 fa06c42e，基準之後多了讀取改造與路徑索引，要重新核對。
- `git fetch origin claude/w2-census`，docs/experiments/w2-census/ 的 #725、#603、#623 素材。

## 主會話已定的
- Session 比新舊改看 `content_updated_at`；`updated_at` 同時移出匯入比較。`session-version.patch` 是起點，不需要 migration。
- 正確性靠這條：任何會改變可攜內容的寫入，都必須讓 `content_updated_at` 前進；只改連結或本機推導的寫入不可以。逐一列出所有寫入者來證明，不能只抽查。
- 已知限制：兩份在同一時間作廢、內容時間不同時，可能分不出新舊。判斷它現在的實際結果，能用既有欄位解決才解決。


## 要做的
1. 入口對照表（標題「## 入口對照表」）：每個寫 `sessions` 或其子表的入口一列，寫明改了哪些可攜欄位、有沒有推進 `content_updated_at`、守著的測試。包含匯入、遮蔽、作廢與復原、還原、升級、更正。
2. 獨立真值與窮舉模型：兩台電腦、短歷史、雙向匯入與重送；狀態至少 1,000，反例 0；至少 8 個錯版都變紅。
3. 把補丁搬到基準上，跑完 storage、server、mcp、web、e2e 裡相關的測試；上次沒跑的 web 與 e2e 這次要跑。改到既有測試的地方，每一處寫理由，不得放寬斷言。
4. 1.7 匯出檔（只有 `updated_at` 前進、沒有 `content_updated_at`）匯入到新版的行為，逐情境寫出。
5. 前例：兩個以上知名軟體怎麼分「內容改了」與「列被碰過」，讀到官方文件或原始碼才算查證。
6. 匯入的成本前後對照：1,000 與 20,000 筆的 executions、rows、bytes、vmSteps。
7. 提交切法與說明。


原型、模型與測試放 `docs/experiments/p3-session-version/`；產品改動只以 `.patch` 附上，不提交到產品檔。模型輸出另存 `model.out`，要有反例數、狀態數與每個錯版的結果。

## 四個自查問題（逐題回答，附證據：檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、罕見又複雜的列為限制、結果如實）。
依據：第二階段對照（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md，你讀不到，結論在此）：
- 版本先後的證明：已覆蓋（version-rank-writes 測試逐一列舉公開寫入）
- 本任務的主題：缺（換欄位後的窮舉證明）
工作記錄查詢 S/wi-q/s-p210.out；盤點 S/redesign/research-p2-prestart-inventory.md；前例 S/redesign/research-prior-art-gaps.md。

## 資源與固定規則
- 資源：可跑測試：要實跑才能下結論。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景並分段；用 `timeout` 包起來，結束後確認沒有留下行程。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 不改產品檔與任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/p3-session-version`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 匯入新舊 設計回報」：一句結論；「基準：6132d54dc06164c3b3de9e9937503ad32c00eedb」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
