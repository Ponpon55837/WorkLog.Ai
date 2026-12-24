# 素材：版本向量裝到產品 schema，匯入時該在哪一刻寫版本（雲端）

輪次：p40-version-vector 第 1 輪｜產品改動：無

不變式範圍：單點（只做可重跑的實驗；第四階段開工前的證據，不改產品）

共用狀態：無（實驗自己的暫存資料庫）
欄位讀者：不改欄位；引用程式用 git grep 附位置，含 SELECT * 的查詢另外標出。

基準：15448ff6830aa0a82ffdbaa3660877bc7f65bbc1
分支：claude/p40-version-vector。只新增 `docs/experiments/p40-version-vector/`；可以引用同層既有的 `docs/experiments/p40-version-trigger/`（上一輪的素材，26 種列變動與 8 個錯版都在裡面，先讀它的 README.md）。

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

## 要回答
**A. 匯入的後續寫入。** 列出產品匯入（packages/storage/src/project-data-transfer.ts 與它呼叫的每支服務）在寫完某一列之後，同一個交易裡還會對哪些表的哪些欄再寫一次；逐條標「會不會改到內容欄」。清單要由機器得出，不靠讀碼：在產品 schema 上裝 TEMP trigger 記錄每次列變動的順序，跑既有匯入測試用的各種資料形狀（新增、更新、跳過、衝突、合併、對應到別的專案、含已刪資料）。以逐欄植入（暫時多寫一欄）證明記錄器不會漏。
**B. 寫版本的時刻。** 兩種做法都接到產品匯入跑：
 (甲) 寫一列後緊接著把檔案的 vv 寫進去，之後的後續寫入照常由 trigger 判斷；
 (乙) 該列所有寫入都做完、交易結束前才寫。
兩台與三台電腦來回互匯直到沒有任何寫入。每種各報：幾輪停、停下時兩台逐欄是否相同、有沒有「版本相同但內容不同」、有沒有假分歧。真值由操作歷史推出（哪台看過哪次修改），不得和規則同形。給出該選哪一種與翻轉條件。
**C. 向量 trigger 的成本與正確。** 在產品 schema 對五張表（sessions、knowledge、session_decisions、outstanding_items、knowledge_pages）重跑上一輪的 26 種列變動與 8 個錯版；每次寫入多出的 VM 步數與頁寫入；一次操作配發幾次（`updateSessionMetadata`、`saveKnowledgePage`、`finalizeSession` 必測）；`author` 含引號或點時 JSON 路徑是否正確。
**D. 空向量。** 升級前的資料沒有版本。窮舉：一邊空、兩邊空、內容同與不同，並證明不會無聲蓋掉。

腳本一條指令重跑，單支約一分鐘內；README 寫起始 SHA、問題、做法、最小反例、真值怎麼來、原始量測、理由、未證明範圍。每一項至少一個錯版會變紅。沒有做到的寫成限制，不要寫成通過。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/ruling-p4-version-trigger.md、S/redesign/advice-p4-version-trigger.md、S/redesign/ruling-external-prior-art-659.md；前例 S/redesign/research-p4-versions.md；工作記錄查詢 S/wi-q/s-p345-1.out、S/wi-q/s-p345-5.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/p40-version-trigger`，`git switch -c claude/p40-version-vector 15448ff6830aa0a82ffdbaa3660877bc7f65bbc1`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 單一指令兩分鐘內，更久的放背景。只用合成資料。
- 要過：`pnpm lint`、`pnpm format:check`、`pnpm typecheck`、`node scripts/check-unused-exports.mjs`。commit 英文訊息，寫 `#659`；推送的內容不寫模型名稱。
- 只推 claude/p40-version-vector；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 3 小時內。

## 輸出
最後一則回覆，繁體中文，標題「# 版本向量素材結果」：起始與結束 SHA；A 到 D 各一句結論加數字；後續寫入清單全表；錯版變紅的證據；指令與實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`）；`## 同類`（附 git grep 指令；路徑寫資料夾本身）；`## 公式`；`## 測試`；`## 四問`（是不是根因、同類有沒有一起找、能不能改成公式、有沒有為過關動測試）；`## 未查`。
