# 素材：匯入時本機規則會改掉的列、merge 模式與人選定之後（雲端）

輪次：p40-import-rule 第 1 輪｜產品改動：無

不變式範圍：單點（只做可重跑的實驗；第四階段開工前的證據，不改產品）

共用狀態：無（實驗自己的暫存資料庫）
欄位讀者：不改欄位；引用程式用 git grep 附位置，含 SELECT * 的查詢另外標出。

基準：19f0c58eac85dd9aa6ee46f966111967d8e3eaa2
分支：claude/p40-import-rule。只新增 `docs/experiments/p40-import-rule/`；可以引用同層既有的 `docs/experiments/p40-version-vector/` 與 `docs/experiments/p40-version-trigger/`（前兩輪素材，先讀它們的 README.md）。

盤點處置：MIGRATION_UNIQUE、CHANGE_REVISIONS 的列數因變更佇列（migration 76，尚未合併）而變；本任務基準沒有它，不影響。

## 背景（已定案，不重開）
兩台電腦以匯出檔互相匯入。每列的版本放在另一張表 `row_versions(tbl, id, vv)`，`vv` 是版本向量 `{作者代號: 次數}`，作者代號代表一台電腦：
```
配發        內容欄真的變了才配發：vv[本機] := vv[本機] + 1            純 trigger，既有戳記 trigger 不改
x 包含 y    ⟺ ∀a：x.vv[a] ≥ y.vv[a]
相同 ⟺ 互相包含；檔案包含本機 ⟹ 套用；本機包含檔案 ⟹ 跳過
內容相同    ⟹ vv 逐項取 max
任一邊 vv 是空的 ∧ 內容不同 ⟹ 順序未知，保留本機並列出
其他        ⟹ 分歧，保留本機並列出
還原備份、從匯出檔取回已刪資料 ⟹ 換新的作者代號
```
內容欄：狀態時間（voided_at、reviewed_at、last_confirmed_at）只比有沒有值；`retired_at`、`position` 與決策、待辦的 `text` 由所屬 Session 那一列代表；知識頁只有 `title`、`question` 配發，`version`、`sections_json`、`last_author`、`sourced_through` 與檢查進度都不配發。

寫版本的時刻已定（上一輪 `docs/experiments/p40-version-vector/` 的「甲」加比較）：
```
p = 計劃要寫的列   f = 檔案的列（已套升級改寫）；兩者都在記憶體
寫完那一列緊接著：vv := 內容(p) = 內容(f)（只差被清空的引用也算相同） ? f.vv : f.vv 再 vv[本機]+1；之後的寫入由 trigger 判斷
內容相同的列：判定當下 vv := 本機.vv ⊔ 檔案.vv（不加一），再匯同一檔零寫入
升級起點：每列 vv := {本機作者: 1}；舊格式檔案的列沒有 vv ＝ 空向量 ＝ 順序未知
選定（分歧、順序未知）：內容 := 選的那份；vv := 本機.vv ⊔ 檔案.vv，再 vv[本機]+1，選本機或選檔案都一樣
```
**已重現的漏洞**（上一輪 `replacedItemComesBack` 這段歷史）：A 把舊知識 O 重新啟用並封存取代者 N；同時 B 改了 N 的內文。B 匯入時 N 分歧、保留本機的 N，產品的尾端規則「有啟用中的取代者就封存舊的」於是把 O 再封存並配發版本；A 匯回時檔案包含本機，O 被套用成封存，A 的人為修改無聲消失，也沒有被列出。

## 要回答
**A. 本機規則會改掉的檔案列不套用。** 把這條規則接到產品匯入的實驗副本：
```
計劃要套用 x、本機已有 x、尾端規則（archiveKnowledge、revertConfirmation）會改 x 的內容 ⟹ 不套用，保留本機並列出，附起因的列
本機沒有 x ⟹ 新增後由 trigger 配發
被擋的列會改變其他列的推導 ⟹ 算到不再增加（集合只增不減的 worklist；寫出演算法名稱與成本）
```
跑上一輪的 6 段指定歷史、全部窮舉與隨機歷史；兩台與三台。真值改為「任何一台人為做過、對方沒看過的修改，不得在沒列出的情況下消失」，由操作歷史推出，不得和規則同形。上一輪的真值把這個漏洞算成「匯入改的」，要說明新真值怎麼抓到它，並證明不加規則會紅。找得到更簡單的做法（例如讓尾端規則不由分歧中的列推導）就一起比較，給出選哪個與翻轉條件。
**B. merge 模式。** 產品預設是 merge：檔案較新的列是列成衝突，不是套用。把向量判定的每一格（相同、檔案包含、本機包含、分歧、順序未知、內容相同）在 merge 與 newer-wins 各跑一次，列出每格的動作、列出的原因、vv 前後。
**C. 選定之後。** 接一個最小的選定流程（同一次匯入內對指定列選本機或選檔案）。跑：兩台選相同、兩台選相反、三台、選定後再各改一次、選定後再匯同一檔、選了 N 的兩種結果後 O 的狀態。各報幾輪停、停下時是否相同、有沒有無聲蓋掉。A 的規則與這裡合起來要一起跑。
**D. 寫入的列和檔案不同的三處。** `overruled`（待辦狀態換成本機值）、`keepLocalVerdict`、`chosenCitations`：在向量下各自還會不會被走到，用記錄器實測；走不到的列為可刪，走得到的給出 vv 該怎麼寫。
**E. 升級起點。** 用 `{本機作者: 1}` 重跑上一輪的空向量窮舉，確認蓋掉、漏掉、無聲分歧都是 0，並列出和空向量相比多列與少列的歷史數。

腳本一條指令重跑，單支約一分鐘內；README 寫起始 SHA、問題、做法、最小反例、真值怎麼來、原始量測、理由、未證明範圍。每一項至少一個錯版會變紅。沒有做到的寫成限制，不要寫成通過。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/ruling-p4-version-moment.md、S/redesign/advice-p4-version-moment.md、S/redesign/ruling-external-prior-art-659.md；前例 S/redesign/research-p4-versions.md；工作記錄查詢 S/wi-q/s-p345-1.out、S/wi-q/s-p345-5.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/p40-version-vector`，`git switch -c claude/p40-import-rule 19f0c58eac85dd9aa6ee46f966111967d8e3eaa2`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 單一指令兩分鐘內，更久的放背景。只用合成資料。
- 要過：`pnpm lint`、`pnpm format:check`、`pnpm typecheck`、`node scripts/check-unused-exports.mjs`。commit 英文訊息，寫 `#659`；推送的內容不寫模型名稱。
- 只推 claude/p40-import-rule；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 3 小時內。

## 輸出
最後一則回覆，繁體中文，標題「# 匯入規則素材結果」：起始與結束 SHA；A 到 E 各一句結論加數字；判定表全表；錯版變紅的證據；指令與實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`）；`## 同類`（附 git grep 指令；路徑寫資料夾本身）；`## 公式`；`## 測試`；`## 四問`（是不是根因、同類有沒有一起找、能不能改成公式、有沒有為過關動測試）；`## 未查`。
