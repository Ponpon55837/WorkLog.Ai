# 素材：把「被取代者蓋住」和「人說封存」分開存，接到產品匯入驗證（雲端）

輪次：p40-import-flag 第 1 輪｜產品改動：無

不變式範圍：單點（只做可重跑的實驗；第四階段開工前的證據，不改產品）

共用狀態：無（實驗自己的暫存資料庫）
欄位讀者：實驗副本加一格 status_overridden；要用 git grep 列出 knowledge.status 的全部讀者與寫入者，含 SELECT * 與 k.* 的查詢。

基準：dd6e446199d196fe8db185cdc430e9c3cb598717
分支：claude/p40-import-flag。只新增 `docs/experiments/p40-import-flag/`；可以引用同層的 `p40-import-rule/`（上一輪，先讀 README.md）、`p40-version-vector/`、`p40-version-trigger/`。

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
## 這一輪要驗的設計
上一輪證明匯入尾端「有啟用中的取代者就封存舊的」會配發版本，看起來像人為修改，匯回時蓋掉真正的修改；`causes`（擋列到不動點）兩台為 0，但三台加全新取代者仍有 4 段缺口。這一輪從根因改：`status` 一格存了兩件事，把它們分開，尾端就不再寫內容。
```
own(x)     = status_overridden(x) ? 'active' : status(x)        內容欄、配發、比較、匯出都用它
held(x)    ⟺ own(x)='active' ∧ ∃ y：y 沿 supersedes_id 到得了 x、y 不在循環上、同專案、own(y)='active'
存的值     (status, status_overridden)(x) = held(x) ? ('archived',1) : (own(x),0)
合法狀態   CHECK (status_overridden = 0 OR status = 'archived')
待決清單   { x : status_overridden(x) = 1 }
```
- 匯入：列照向量判定寫入（寫的是 own，旗標先寫 0），之後對動到的取代鏈算一次 held：O(動到的鏈的列數)。立或清旗標不配發、不寫稽核列、不動慣例欄。被封存、被刪除的列要重算它的前代。
- 配發 trigger 的內容判斷把 `status` 換成 `CASE WHEN status_overridden THEN 'active' ELSE status END`。
- 本機人為動作不變：新增或啟用取代者照舊封存前代並配發；人改狀態的寫入把旗標清 0。
- 匯出檔的 status 寫 own。沒有版本的舊檔：own := status。
- 撤回確認（`revertConfirmations`）不動，照舊配發。`keepLocalVerdict`、`overruled` 對分歧列的自動定案在實驗副本裡拿掉。

## 要回答
**A. 真值不改，換規則重跑。** 用上一輪同一支真值與窮舉（`run-rule`、`run-chains two`、三台 replaced 與 added、隨機歷史、`run-choose`），把規則換成旗標：「沒列出就消失」「先列出後消失」都要是 0；沒有兩個版本同時顯示啟用；停下時各台相同或有待決。真值若必須改，逐字說明改了什麼、為什麼不是為了過關，並證明舊錯版（none、brief）仍然紅。補跑上一輪沒跑的三台 confirmed。
**B. 「有待決」算不算列出。** 被蓋住的列在匯入後進待決清單。把它當成列出與不當成列出各給一次數字；若只有前者為 0，說明使用者在哪台、什麼時候看得到。
**C. 模型沒有的情況。** 三代取代鏈、循環、取代者被作廢來源／永久刪除／封存、`merge` 與 `newer-wins`、選定流程的兩種選擇、一次匯入多條鏈、同檔再匯（零寫入）。每次匯入後都比對全表：存的值 = 式子重算的結果。
**D. 誰要知道狀態變了。** 旗標翻動時 `status` 會變但不配發版本。讀出並實測：搜尋索引、圖、知識頁、報告、資料版本計數器與各快取靠什麼知道 `knowledge.status` 變了；翻旗標後它們是否正確更新（用產品的搜尋與圖查詢驗證，不只讀碼）。列出一定要推進的本機序號。
**E. 寫入者與讀者全表。** 每個寫 `knowledge.status` 的地方（git grep 加逐欄突變：漏清旗標時哪個檢查會紅）；讀者不必改的理由。`applyItemSets` 寫待辦 `status` 會不會配發版本，實測回答；會的話是不是同一類根因，同一條式子能不能套用。
**F. 換成別的寫法會怎樣。** 至少比較「不加欄位、讀取時算 held」的查詢成本（10 萬筆合成資料、列表與搜尋各一）；給出選哪個與翻轉條件。
**G. 最小產品差異。** 列出接到產品要改的檔與行數估計、每個必測與會讓它變紅的錯版。

腳本一條指令重跑，單支約一分鐘內；README 寫起始 SHA、問題、做法、最小反例、真值怎麼來、原始量測、理由、未證明範圍。每一項至少一個錯版會變紅。**目的是推翻這個設計**：找到反例就停在最小反例，不要疊規則去補；沒有做到的寫成限制。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/ruling-p4-import-rule.md、S/redesign/advice-p4-import-rule.md、S/redesign/ruling-p4-version-moment.md、S/redesign/advice-p4-version-moment.md、S/redesign/ruling-external-prior-art-659.md；前例 S/redesign/research-p4-versions.md；工作記錄查詢 S/wi-q/s-p345-1.out、S/wi-q/s-p345-5.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/p40-import-rule`，`git switch -c claude/p40-import-flag dd6e446199d196fe8db185cdc430e9c3cb598717`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 單一指令兩分鐘內，更久的放背景。只用合成資料。
- 要過：`pnpm lint`、`pnpm format:check`、`pnpm typecheck`、`node scripts/check-unused-exports.mjs`。commit 英文訊息，寫 `#659`；推送的內容不寫模型名稱。
- 只推 claude/p40-import-flag；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 3 小時內。

## 輸出
最後一則回覆，繁體中文，標題「# 匯入旗標素材結果」：起始與結束 SHA；A 到 G 各一句結論加數字；判定表全表；錯版變紅的證據；指令與實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`）；`## 同類`（附 git grep 指令；路徑寫資料夾本身）；`## 公式`；`## 測試`；`## 四問`（是不是根因、同類有沒有一起找、能不能改成公式、有沒有為過關動測試）；`## 未查`。
