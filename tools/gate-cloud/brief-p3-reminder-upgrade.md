# 設計研究：提醒改用「相關紀錄的集合」辨識，升級後已隱藏的不重新出現（第三階段前置，#725，雲端）

輪次：p3-reminder-upgrade 第 1 輪｜產品改動：無

不變式範圍：單點（只定提醒的辨識值與升級換算；提醒的來源查詢不變）

共用狀態：無（這輪只有對照表、模型、補丁與測試，不合併產品程式）

基準：6132d54dc06164c3b3de9e9937503ad32c00eedb
分支：claude/p3-reminder-upgrade（從 origin/claude/exit-p2-b4-r1 的上述提交開）。
欄位讀者：引用欄位時用 `git grep -nE "SELECT \*"` 與 `git grep` 核對讀者與寫入者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改產品寫入點。

## 要讀的
- `git fetch origin claude/p30-rebase`，docs/experiments/p30-whole/ 全部（README、history.mjs、model.mjs、registries.md 與補丁）。起點是 fa06c42e，基準之後多了讀取改造與路徑索引，要重新核對。
- `git fetch origin claude/w2-census`，docs/experiments/w2-census/ 的 #725、#603、#623 素材。

- `git fetch origin claude/p30-reminder-facts`，docs/experiments 底下的提醒素材（讀不到就說明，用 p30-whole 的 `wired.patch`）。

## 主會話已定的
- 提醒的辨識值 = 種類、該提醒自己的事實、相關紀錄 ID 的集合；不含時間、不含全專案統計。集合變大或換人才重新出現；作廢後集合變小，不重新出現。
- 使用者裁決：隱藏的頁面提醒，遇到無法判定是否相關的紀錄，維持隱藏，只顯示「有 n 筆無法判定」；確定相關的仍會重新出現。
- 未結項提醒與補資料提醒現在用「筆數、最後時間、最大 ID」辨識，會撞在一起；一起改成集合。
- 升級換算放在 migration：凍結一份舊算法，同一個交易先讀舊值、再清空、最後寫新值；只碰沒有新前綴而且不是顯示中的列。
- 匯入時，辨識值與狀態是一對，一起留本機的，不拆開合併。
- 延後（snooze）沿用同一個辨識值；單筆未結項的延後（kind='outstanding'）已另有設計，不能擋到它。


## 要做的
1. 入口對照表（標題「## 入口對照表」）：每一種提醒一列：來源查詢、舊辨識值收了什麼、新辨識值收什麼、哪些寫入會讓它改變；另一張表列出 `attention_preferences` 的所有寫入者。
2. 獨立真值與窮舉模型：隱藏、延後、作廢、復原、無關寫入、相關寫入、匯入、升級的短歷史；狀態至少 1,000，反例 0；至少 10 個錯版都變紅。
3. 新辨識值與升級換算的原型補丁，套在基準上跑 storage 的 attention、匯入、migration、1.7 匯出檔相關測試。
4. 升級的大小：1,000 與 20,000 筆偏好列、知識頁各 200 張；時間與步數，要線性。
5. 讀取清單的成本前後對照：1,000 與 20,000 筆的 executions、rows、bytes、vmSteps。
6. 已釘住舊行為的測試（例如 `tests/storage/attention.test.ts` 裡知識頁那條）逐條列出：哪一條和使用者裁決不同、該怎麼改，等主會話裁定，不要自己改。
7. 前例兩個以上，讀到原始碼或官方文件才算查證。
8. 提交切法與說明。


原型、模型與測試放 `docs/experiments/p3-reminder-upgrade/`；產品改動只以 `.patch` 附上，不提交到產品檔。模型輸出另存 `model.out`，要有反例數、狀態數與每個錯版的結果。

## 四個自查問題（逐題回答，附證據：檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、罕見又複雜的列為限制、結果如實）。
依據：第二階段對照（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md，你讀不到，結論在此）：
- 提醒辨識值只收事實：已覆蓋（p30-reminder-facts 的真值與 14 個錯版）
- 本任務的主題：缺（升級換算沒有原型）
工作記錄查詢 S/wi-q/s-p210.out；盤點 S/redesign/research-p2-prestart-inventory.md；前例 S/redesign/research-prior-art-gaps.md。

## 資源與固定規則
- 資源：可跑測試：要實跑才能下結論。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景並分段；用 `timeout` 包起來，結束後確認沒有留下行程。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 不改產品檔與任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/p3-reminder-upgrade`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 提醒升級 設計回報」：一句結論；「基準：6132d54dc06164c3b3de9e9937503ad32c00eedb」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
