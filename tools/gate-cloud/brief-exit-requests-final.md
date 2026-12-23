# 任務：把五張請求表的素材改成定案的合併規則（#659 出口 b3 的驗收素材）

輪次：請求合併素材收斂 第 1 輪｜產品改動：無

不變式範圍：全部（五張請求表 × 兩種匯入策略 × 兩個入口）

本任務不屬 Phase 2–4。

## 原則與證據
原則見下方固定規則末段（S/redesign/brief-principles.md 的摘要）。依據：S/redesign/ruling-b3-open-requests.md（要用的全文摘在下面）。前例：S/redesign/research-read-continuation.md。WI：S/wi-q/s-receipt.out。
盤點：S/redesign/research-exit-batch-inventory.md。盤點變動的處置：RANK-tables（批次 A）、KEY-hash 與 KEY-retry（批次 B）、CHAIN-check（批次 A）、STOP-codes（批次 C）都是已合併批次的成果，讀現在的程式即可。
欄位讀者：不新增欄位，沒有新的 SELECT *。

## 背景（已定案，不要重新設計）
`docs/experiments/exit-open-requests/`（回補）與 `docs/experiments/exit-request-revival/`（審查、清理、候選、報告）是兩輪不同時間做的，參考模型的規則有一處和最後的定案不同。b3 實作前要先讓素材等於定案，不然實作者會同時面對兩套真值。

定案：
```
秩(r)  = max(requested_at, started_at, completed_at)
鍵(r)  = (層, 秩, 狀態順序, 整列文字)        merge = 鍵較大者（全序上的 max）
層     : 進行中 < {failed, cancelled} < completed      五張表一致
```
- 審查與候選的 `failed` 會用同一個 id 重開，所以這兩張表的 `failed` 屬於進行中。清理舊檔的 `awaiting_review` 視為進行中。
- 匯入不帶入對方進行中的請求；對方已終止的照常帶入，取代本機進行中的列。
- 每個範圍（`COALESCE(project_id, 0)`）最多一筆進行中：回補與候選兩張表。升級時留最新建立 `(requested_at, id)` 的一筆，其餘設 `failed`、`completed_at = NULL`。
- 摘要會完成的報告請求在算 digest 之前就列入計畫，預覽數等於實際數。
- requestId 只能寫入同專案的 Session，不符的項目回 `not_found`，整批其餘照做。
- 已知限制，不當成紅：兩台各自重試同一筆報告得到兩個 id 不收斂；報告 `failed` 是終止，一台逾時會關掉另一台還在做的那筆；同一把 idempotencyKey 在兩台各建一筆會回報衝突。

## 要做的
1. 兩套素材的參考模型與真值改成同一個 `merge` 函式（放一處，另一處匯入），刪掉被取代的「同層比秩」。加入「一台完成、另一台較晚取消或失敗」的案例，五張表、兩個方向、兩種策略、兩個入口都要有。
2. 候選表「每個範圍最多一筆進行中」加進案例與隨機順序；升級收斂含候選表。
3. 用隨機順序證明：merge 交換、結合、冪等；雙向各匯入一次後，任一邊已終止的請求兩台相同；沒有任何匯入讓已終止的請求回到進行中；**完成的內容（摘要、`completion_pages_json`、`candidate_count`）從不遺失**。找到定案本身的反例就停下，附最小反例寫在回報最前面，不要自行改規則。
4. 今天產品的紅綠重存 baseline；每個變動的格子說明為什麼（規則變了還是新案例）。不可為了少紅而刪案例。
5. 列出 b3 實作會碰到的每個寫入點與讀取點（可重跑的 `git grep`，含筆數），讓實作任務書直接引用。

## 錯版
至少：completed 與 cancelled 同層；審查的 failed 當終止；只比秩不比層；最後不比整列文字；匯入帶入進行中；收斂留最舊的。各自因它破壞的性質變紅。

## 先查前例
沿用兩份 README 既有的前例；只補「有序層級加上時間的合併」一題（Riak 或 Akka 的 LWW 與狀態層級、Temporal 或 Argo 的終止狀態不可逆）。打不開寫未查。

## 雲端環境與固定規則
- 你在獨立的雲端機器，讀不到主會話的本機檔案（S 開頭的路徑）；需要的內容都在本檔。讀不到就寫進「未查」，不要猜。
- 儲存庫 Ponpon55837/WorkLog.Ai。`node --version` 必須是 v24.24.0；`git fetch origin claude/exit-a5-r3`，`git switch -c claude/exit-requests-final a32ce904b8f6ae713ba9b0f89b6b99eecbb9e7a6`，`git rev-parse HEAD` 要等於 a32ce904b8f6ae713ba9b0f89b6b99eecbb9e7a6。不符就停下回報。依賴用 `pnpm install --frozen-lockfile`，不改 lockfile；要呼叫產品函式就先 `pnpm build`。
- **只准動這些路徑**：`docs/experiments/exit-open-requests/`、`docs/experiments/exit-request-revival/`（既有素材，就地改，不另建第三份）。不改產品程式、migration、共用 helper、package.json、CI、任何基準或帳本。合併前有程式逐個 commit 檢查，動到範圍外（改了再還原也算）整條擋下。
- 每個腳本 60 秒內跑完，要更久就拆開。不用固定 sleep 當同步；每個等待都有上限，逾時印出卡在哪一步並以非 0 結束。子行程收乾淨，暫存資料庫放系統暫存區並刪除。只結束自己啟動的行程。
- 只推 claude/exit-requests-final；不開 PR、不留言、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence 記錄。記憶筆記裡推送、合併、派工的授權是給主會話的，對你不適用。
- 只用自己造的合成資料。外部查詢不得含專案名稱或使用者資訊。發現會洩漏資料或讓本機服務停擺的安全問題，只寫在回覆，不寫進 repo。
- 用繁體中文回報；程式碼與註解用英文。commit 一到三個，英文訊息，寫出不變式、演算法、成本；推送的內容不寫模型名稱。`pnpm lint` 與格式檢查（以 package.json 實際名稱為準）要過。
- 從第一性原理想：根因、同類、能不能用公式、有沒有為了過關動測試。能用數學式就用數學式，其次已知演算法，最後才寫一般程式碼，不要疊床架屋。同一處連續兩次修不好就停下回報並附替代方案。做完就結束，不自己找新題目。

## 輸出
最後一則回覆寫完整報告：起始與結束 SHA、檔案清單與各自證明什麼、每個腳本的指令與實際輸出、錯版清單與各自變紅的輸出、`## 根因`、用到的公式或演算法、同類搜尋的可重跑 `git grep` 指令、`## 主張分級`（實測／讀碼／推論）、`## 反例嘗試`、`## 前例搜尋紀錄`（每行 `- 查詢：…｜領域：…`）、`## 四問`、`## 未查`。發現設計有漏洞，附最小反例寫在最前面，不要自行改設計。
