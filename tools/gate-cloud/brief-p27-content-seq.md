# 素材：內容序號做成 sessions 欄位、知識頁共用同一個序號、提醒指紋補測（雲端）

輪次：p27-content-seq 第 1 輪｜產品改動：無

不變式範圍：單點（只做可重跑的實驗；第二、三階段開工前的證據，不改產品）

共用狀態：無（實驗自己的暫存資料庫）
欄位讀者：實驗在副本上加 `sessions.content_seq` 與 `report_synthesis_requests.read_revision`；用 git grep 列出這兩張表的所有讀者，含 SELECT * 的查詢，並說明新欄位會不會流進匯出檔、API 或 MCP 回應。

基準：c4d4f67592f7651e9cb35985c856c95bd8d868d7
分支：claude/p27-content-seq。只新增 `docs/experiments/p27-content-seq/`。前兩份素材在別的分支，用 `git show 81663446aba2d3f872d041a05bdcfabf3c58ad40:docs/experiments/…`（報告來源異動）與 `git show aafb84184f3e6f52fdb3c03d56b18be4314954f5:docs/experiments/…`（提醒依據的事實）讀，需要的檔複製進自己的資料夾並註明來源。

盤點處置：依據檔的盤點只供主會話核對，本任務自己用 git grep 重列。
已覆蓋（報告來源的 30 個情境與 7 種提醒的 109 格有實驗腳本）／缺（以下 A 到 D）。

## 背景（已定案，不重開）
```
內容序號   content_seq(s) := data_revision，當 INSERT，或 UPDATE 且某個「內容欄」真的變了
讀取點     R := data_revision，在寫請求 started_at 的同一句 UPDATE 取得
異動(s) ⟺ s 不在這台（永久刪除、專案不在追蹤中、不存在）∨ content_seq(s) > R
沒有 R    ⟹ t(s) ≥ T 為有異動，否則「無法確認」，不得回沒變
```
欄位分類：sessions 每一欄恰屬一類：內容比值、狀態時間（只比有沒有值，例如 voided_at）、非內容、本機戳記。trigger 條件由分類表產生，不手寫欄名。
提醒指紋的集合部分改收「全部確定相關的 id」，不收（筆數、最新）；無法判定的紀錄不進集合；匯入不寫也不比 `attention_preferences`。

## 要回答
**A. 欄位版內容序號。** 在實驗副本上做成 sessions 欄位：由分類表產生條件，併進既有戳記 trigger 的同一句 UPDATE（`stampedTableSql` 的 `previous` 帶三個戳記）。
 1. 用 `PRAGMA table_info(sessions)` 列出每一欄的分類與理由（全表，交主會話看）；加一欄沒分類要紅。
 2. 12 種操作（本機改摘要、只加關聯、只附證據、改另一筆、作廢與還原、匯入相同內容、匯入對方改摘要、匯入對方只加關聯、維護指令遮蔽、同一毫秒再改、永久刪除後再匯入、還原整個備份）各自動不動，與預期比對。
 3. 計數器不得多動一次；不得多觸發搜尋標記或變更佇列；每次寫入多幾個 VM 步數與頁。
 4. 從 schema 46 與 schema 76 的資料庫升級：時間、大小、舊列的值、再開啟一次零寫入；升級改寫不得推動。
 5. 30 個報告情境用欄位版重跑，與獨立真值比對：漏報、誤報各幾次。
**B. 知識頁能不能共用同一個序號。** 讀完 `packages/storage/src/knowledge-page-progress.ts`、`session-receipt.ts` 與 `knowledge-page-service.ts` 的來源判斷。`sessions.receipt_revision` 與頁的 `reviewed_through_revision` 是另一套編號。
 1. 列出 `receipt_revision` 的每個寫入與讀取，和 `content_seq`、`change_seq` 比：何時動、誰依它排序。
 2. 三個做法各接到副本跑：甲 頁另加一個 `data_revision` 讀取點，只用在「來源改了」；乙 把 `receipt_revision` 的編號改成 `data_revision`（語意不變，只換計數器），讓兩者可比；丙 不動。各報：改幾處、要不要動已存的進度值與匯出格式、升級怎麼換、舊的審閱進度有沒有倒退或跳過（跳過一筆就算失敗）。
 3. 「來源在另一台改過、讀取之後才匯入」在三個做法下的結果。建議一個，附翻轉條件。已裁定不可改：只改摘要的紀錄算不算「較晚收到」維持現況。
**C. 提醒指紋。** 用全部 id 的集合重跑 109 格，另加：作廢一筆再匯入較舊一筆、缺資料與未結項兩種提醒的同一段、證據變少、集合成員經由連結進出、匯入不寫偏好列之後的兩列匯入情境。附隨機歷史（至少 20,000 段）與獨立真值。
**D. 成本。** 1 萬與 10 萬筆工作記錄：注意清單整份的時間與讀列數，現況與新指紋對照；命中上千筆時，在既有工作量上限停下並回「未查完」是否正確（不得套用隱藏，也不得把前 K 筆當整個集合）。

腳本一條指令重跑，單支約一分鐘內；README 寫起始 SHA、問題、做法、最小反例、真值怎麼來、原始量測、理由、未證明範圍。每一項至少一個錯版會變紅。沒有做到的寫成限制，不要寫成通過。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/ruling-p3-local-order.md、S/redesign/advice-p3-local-order.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；前例 S/redesign/research-p30-derived-gaps.md 與顧問檔的對照表；工作記錄查詢 S/wi-q/s-p345-1.out、S/wi-q/s-p345-5.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-change-queue claude/p27-report-source-change claude/p30-reminder-facts`，`git switch -c claude/p27-content-seq c4d4f67592f7651e9cb35985c856c95bd8d868d7`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 單一指令兩分鐘內，更久的放背景。只用合成資料。
- 要過：`pnpm lint`、`pnpm format:check`、`pnpm typecheck`、`node scripts/check-unused-exports.mjs`。commit 英文訊息，寫 `#659`；推送的內容不寫模型名稱。
- 只推 claude/p27-content-seq；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 3 小時內。

## 輸出
最後一則回覆，繁體中文，標題「# 內容序號素材結果」：起始與結束 SHA；A 到 D 各一句結論加數字；判定表全表；錯版變紅的證據；指令與實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`）；`## 同類`（附 git grep 指令；路徑寫資料夾本身）；`## 公式`；`## 測試`；`## 四問`（是不是根因、同類有沒有一起找、能不能改成公式、有沒有為過關動測試）；`## 未查`。
