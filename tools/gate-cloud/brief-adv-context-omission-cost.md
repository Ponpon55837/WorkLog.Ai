# 顧問：開工脈絡說出省略幾筆，多出的讀取量值不值得（雲端）

輪次：context-omission-cost 第 1 輪｜產品改動：無

不變式範圍：單點（只給判斷、比較與數字，不改產品）

共用狀態：無（只讀程式與合成資料，不改任何持久化狀態）

基準：f8382c9cc09f1ed65c16e6df6eeabbe29a96ac29（GitHub 分支 claude/context-omission-2；起點 2c17a44c054b96f07574ef80af63fdad591afe55，四個提交）。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動是第一階段出口、變更佇列、投影框架、搜尋投影與第三批造成的，已全部在基準裡；都不影響。
工作記錄：S/wi-q/context-omission-1226.out、S/wi-q/context-omission-redteam-1225.out；裁定：S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md、S/redesign/research-p2-prestart-inventory.md。S/ 開頭的檔案在雲端讀不到，需要的都寫在這裡。
欄位讀者：`git grep -nE "omitted|RankedMatches|titlesOf|SELECT \*" -- packages/storage/src apps/mcp/src` 列全 omitted 的讀者與寫者。

## 這批做了什麼
```
相關清單每類 t：left_t = |ranked_t| − |ranked_t ∩ shown|，每次裁切後重算；high 同樣計算
保底：每類最好的 min(5, |ranked_t|) 筆會被讀出，排在同類已入選紀錄之後，預算不夠時先讓出
剩餘空間附上沒顯示的前三名標題；每個清單第一個照剩餘空間，第二、三個只在 omitted 不超過 1,300 字元時附
recall／search 也回 omitted，recall 可指定 types
```

## 實作者的實測
### `test:work` 完整清單
除 vmSteps 外，上限等於登記值。

| 案例 | 項目：登記 → 現在 | 原因 |
| --- | --- | --- |
| getContext (related pending items) | executions 153→162、rows 30449→30464、bytes 2325265→2327057、appliesToUnits 12631048→12757287、結果雜湊 | 保底多讀紀錄、讀標題 |
| getContext (task only, no inference) | 133→134、24826→24829、1970464→1970653、雜湊 | 讀標題一句 |
| getContext (task only, inferred-path) | 146→147、27392→27395、2314752→2314941、雜湊 | 同上 |
| recall evaluator | 316→317、32835→32838、2371852→2372044、雜湊 | 同上 |
| getContext (paths, appliesTo) | 雜湊 | `omitted` 欄位改變 |
| recall（month range；20 Knowledge hits；paths, appliesTo） | 雜湊 | 新的 `omitted` |

**起點就紅（6 行）：**

| 案例 | vmSteps 登記（上限）→ 現在 | 雜湊 |
| --- | --- | --- |
| listThreads | 24428（23889..24967）→ 25070 | 也不同 |
| getThread | 4661（4517..4805）→ 4847 | 也不同 |
| listThreadOwed | 4661（4517..4805）→ 4847 | 相同 |
| listThreadSegment | 4661（4517..4805）→ 4847 | 相同 |

### 等值檢查逐案
forbidden／mismatched：W 2／7、S 6／10、M 6／9。

| 案例 | 差異 | 說明 |
| --- | --- | --- |
| getContext (task) 與「一週後」版 | forbidden `fact_wrong` | 「相關工作記錄顯示或省略數」5 → 40／981／3921：改成算全部命中 |
| 同上（S、M） | forbidden `new_extra` | 保底讓起點完全沒有的 Knowledge 出現，`knowledgeConfidence` 0 → 1 |
| 同上（S） | `budget_moved` 2 | 兩筆待處理事項被擠掉。換回短 `readWith` 實測是 1，多出的一筆是 L1 的代價 |
| 同上 | mismatched | `omitted`、`relevant.knowledge`、`knowledgeHint`、待處理清單 |
| getContext (paths)（S 1、M 8） | mismatched | `omitted` 新增的區段與欄位 |
| knowledge.appliesTo (getContext) | mismatched | W 是 `knowledgeHint`，S、M 是 `omitted[].high` |
| recall、recall (paths…)、knowledge.appliesTo (recall) | mismatched | 新的 `omitted` |

### 成本
起點與本分支交錯 20 次。這次量測在加標題上限之前；上限不增加 SQL。

| 帶任務的開工脈絡 | 執行次數 | rows | bytes | VM steps |
| --- | --- | --- | --- | --- |
| 1,000 筆 | 131→136 | 3813→3823 | 318638→320741 | 101493→101707 |
| 20,000 筆 | 131→136 | 70655→70665 | 5432456→5434551 | 1796617→1796831 |

- **時間：** 上一輪建表多出的 5–9% 已消失。20,000 筆帶任務三次為 232.9→232.3、232.5→231.3、223.5→249.7 ms，落在雜訊內。
- **recall：** 20,000 筆仍慢 4–9%（184.8→194.2、171.3→185.9、229.1→238）。執行次數、rows、VM steps 不變。
- **不帶任務、search：** SQL 成本不變。


## 問題
固定讀取成本有登記值，超過要使用者核准，所以每一格都要是必要成本。請實測並回答：
1. 重現上面 test:work 的本分支紅燈（Node 26.15.1），確認數字；把每一格的增加拆到是哪幾句 SQL、哪個功能（保底多讀、讀標題、信任狀態）。
2. appliesToUnits 多約 1%（12,631,048 → 12,757,287）從哪裡來，能不能不重複比對。
3. 有沒有更省又不少資訊的做法：標題與信任狀態併成一次讀、保底只在某一類被另一類擠光時才讀、不讀標題只給編號。每種做最小原型（不推送）並給數字，說明 Agent 少了什麼。
4. recall 在 20,000 筆慢 4–9% 但 SQL 不變：量測雜訊還是真的？用交錯 30 次、比中位數判定，找到位置。
5. 第二、三個標題受 1,300 字元限制：是不是合理的界線，有沒有更直接的不變式。
結論給：推薦做法、還超出登記值的每一格與「多提供了什麼資訊」、資料變多時（1,000、5,000、20,000、100,000 筆）成長是常數、線性或更糟。

## 必讀清單
- packages/storage/src/context-recall-service.ts、packages/storage/src/search-repository.ts
- packages/storage/bench/work-baseline.json 的對應案例、packages/storage/bench/read-paths.bench.mjs
- tests/storage/context-omission.test.ts、tests/mcp/response-size.test.ts

## 參考資料對照
查兩個同類做法對「總命中數」與「每類保底」怎麼算成本（例如 Elasticsearch 的 track_total_hits、Lucene 的分組搜尋、SQLite FTS5 官方文件），引用要附網址與原文重點；連不上就列「未讀」。

## 主張分級
每個主張標明：實跑成立／讀程式推得／讀過原文／未驗證。

## 反例嘗試
對推薦的做法至少找五個會讓省略數算錯或少讀的情形（同一紀錄同時在近期清單與相關清單、Knowledge 取代來源、索引落後、專案外紀錄、預算極小），實跑說明結果。

## 四問
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
照 S/redesign/brief-principles.md（重點：從根因處理、同類一起找、能用公式就用公式、不疊床架屋、能刪就刪、不動測試求過關）。使用者另外說過：「毫秒級基本上就忽略不計了吧」，但登記值超出仍要逐格說明。

## 資源與固定規則
- 資源：可跑測試：只跑量測與原型相關的測試，不跑整套。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt）。單一指令兩分鐘內，總計 75 分鐘內。
- 不改產品檔、不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。腳本放未追蹤檔案，關鍵的全文貼進回報。
- 不查敏感資訊遮蔽的程式；碰到就跳過，不要在回報裡描述。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 開工脈絡省略成本 顧問報告」：先給結論與核准表，再給比較表與成長表；「## 主張分級」「## 反例嘗試」「## 四問」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
