# 素材：匯入衝突的「回答」寫到整題的每一列，接到產品驗證（雲端）

輪次：p40-import-answer 第 1 輪｜產品改動：無

不變式範圍：單點（只做可重跑的實驗；第四階段開工前的證據，不改產品）

共用狀態：無（實驗自己的暫存資料庫）
欄位讀者：沿用上一輪實驗副本的 status_overridden；要用 git grep 列出 last_confirmed_at、last_confirmed_session_id、review_json 的讀者與寫入者，含 SELECT * 與 k.* 的查詢。

基準：0a164d9958b2daa6982fce97d8e337ca9d8c426e
分支：claude/p40-import-answer。只新增 `docs/experiments/p40-import-answer/`；引用同層 `p40-import-flag/`（上一輪，先讀 README.md 與腳本）、`p40-import-rule/`。

盤點處置：MIGRATION_UNIQUE、CHANGE_REVISIONS 的列數因變更佇列（尚未合併）而變；本任務基準沒有它，不影響。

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
## 上一輪的設計（保留）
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
- 撤回確認改由這一輪的式子處理。`keepLocalVerdict`、`overruled` 對分歧列的自動定案在實驗副本裡拿掉。

## 這一輪加的式子（要推翻的對象）
上一輪兩個反例的根因：（一）回答只寫其中一列，兩台各寫不同列，逐列的向量看不出兩個決定互斥；（二）匯入尾端仍寫「確認」這格人的內容。
```
共用規則   推導的寫入可以寫人的格並配發 ⟺ 它在本機交易裡、起因的寫入者看過被改的值
線         line(w) = {w} ∪ w 的前代 ∪ w 的後代（同專案、不含循環上的列）
題目       P(w) = { z ∈ line(w) : own(z)='active' ∧ ( held(z) ∨ ∃x ∈ line(w)：held(x) ∧ z 到得了 x ) }   寫入前算
回答       回答(w) ⟺ 本機交易改了 own(w) ∧ w ∈ P(w)
           回答(w) ⟹ 同一交易 ∀z ∈ P(w)∖{w}：vv(z)[本機] += 1（值不變也加；w 自己由 trigger 配發）
取代       人新增 R 取代一筆 held 的 O：own(O) := 'archived'、旗標清 0、配發；同一題其他啟用列照「回答」配發
確認三欄   (last_confirmed_at, last_confirmed_session_id, review_json)(k) = rederive(k)，不配發、不比較、不進選定
有效(f)    ⟺ f.reversed_at IS NULL ∧ (f.session_id IS NULL ∨ 該 Session 存在且未作廢)
rederive   最後確認 = max occurred_at（該 Session 對 k 的有效回報全是 applied，或 manual_confirm）
           最後反駁 = max occurred_at（全是 contradicted）；需要複查 ⟺ 最後反駁 > 最後確認 ∨ 同一 Session 兩種都有
回報合併   occurred_at 取最早、reversed_at 取非空的最早
慣例佔位   有標記 ∧ own='active' ∧ review_json 為空；至多 5
```
旗標翻動仍不配發，所以可檢查：本機交易裡旗標翻動的列一定有配發，匯入尾端翻動的列一定沒有。
小模型（兩代、無循環、無選定）的結果：兩台到 7 步、三台到 5 步都是 0；只配發被放行的那一列會剩 4 段，最短 `Ao Bn B>A Bxn A>B Axo`。模型以外都沒驗過，不要沿用它當證據。

## 要回答
**A. 接到產品重跑。** 上一輪全部的窮舉與指定歷史（兩台、三台、`answered`、`three`、`twice`），真值一字不改；另加兩種真值並列：遺失用 own（人說的話）、畫面三條（兩個同時啟用＝0；全部封存又沒列出＝0；停下時各台不同 ⟹ 有待決）。反例一的 16 段、上面那條 4 段都要是 0。
**B. 模型沒有的情況。** 三代以上的鏈、循環、選定之後再回答、人新增取代者、永久刪除取代者、還原備份、一次匯入多條鏈、同檔再匯零寫入，各至少一段；兩台到 6 步窮舉含三代鏈。
**C. 確認。** 反例二的歷史（各 4 段）改用 `rederive` 後：每一筆有效確認匯入後仍在、`reversed_at` 不會變回空、三欄等於式子重算、尾端配發 15 → 0。加「B 重新確認後匯入 A 的撤回」與「同一時間確認與反駁」。
**D. 假衝突的代價。** 待決的歷史比上一輪多多少（同一組歷史）；「一台回答、另一台同時改那筆內文」列出幾次，使用者要回答幾題。
**E. 慣例上限。** 5 筆加 1 筆 held 的慣例，封存取代者後佔位數不變；讀 `status` 的錯版會變 6。
**F. 升級。** 從最舊支援的 schema 升級後，整表重算改 0 列；升級步驟呼叫新版封存函式的錯版會失敗。
**G. 錯版。** 不替其他列配發、只配發被放行的列、寫入後才算題目、匯入尾端也配發、`CHAIN_COLUMNS` 讀 status、尾端照舊撤回並配發，各自變紅的檢查。
**H. 最小產品差異。** 要改的檔、函式、行數估計，必測清單。

腳本一條指令重跑，單支約一分鐘內；README 寫起始 SHA、問題、做法、最小反例、真值怎麼來、原始量測、理由、未證明範圍。每一項至少一個錯版會變紅。**目的是推翻這個設計**：找到反例就停在最小反例，不要疊規則去補；沒有做到的寫成限制。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/ruling-p4-import-flag.md、S/redesign/advice-p4-import-flag.md、S/redesign/ruling-p4-import-rule.md、S/redesign/advice-p4-import-rule.md、S/redesign/ruling-p4-version-moment.md、S/redesign/advice-p4-version-moment.md、S/redesign/ruling-external-prior-art-659.md；前例 S/redesign/research-p4-versions.md；工作記錄查詢 S/wi-q/s-p345-1.out、S/wi-q/s-p345-5.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/p40-import-flag`，`git switch -c claude/p40-import-answer 0a164d9958b2daa6982fce97d8e337ca9d8c426e`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 單一指令兩分鐘內，更久的放背景。只用合成資料。
- 要過：`pnpm lint`、`pnpm format:check`、`pnpm typecheck`、`node scripts/check-unused-exports.mjs`。commit 英文訊息，寫 `#659`；推送的內容不寫模型名稱。
- 只推 claude/p40-import-answer；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 3 小時內。

## 輸出
最後一則回覆，繁體中文，標題「# 匯入回答素材結果」：起始與結束 SHA；A 到 H 各一句結論加數字；判定表全表；錯版變紅的證據；指令與實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`）；`## 同類`（附 git grep 指令；路徑寫資料夾本身）；`## 公式`；`## 測試`；`## 四問`（是不是根因、同類有沒有一起找、能不能改成公式、有沒有為過關動測試）；`## 未查`。
