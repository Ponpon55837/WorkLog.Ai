# 素材：刪除後的逐列擋下、被清空的引用，接到產品匯入跑（雲端）

輪次：p40-deletion-rows 第 1 輪｜產品改動：無

不變式範圍：單點（只做可重跑的實驗；第四階段開工前的證據，不改產品）

共用狀態：無（實驗自己的暫存資料庫）
欄位讀者：不改欄位；引用程式用 git grep 附位置，含 SELECT * 的查詢另外標出。

基準：15448ff6830aa0a82ffdbaa3660877bc7f65bbc1
分支：claude/p40-deletion-rows。只新增 `docs/experiments/p40-deletion-rows/`；可以引用同層既有的 `docs/experiments/p40-version-trigger/`（上一輪素材：刪專案後匯入的 8 個情境 `run-project.mjs`、清空引用的模型 `run-clear.mjs`，先讀它的 README.md）。

## 背景（方向已定，這裡驗證在產品上成不成立）
```
擋(x) ⟺ (表(x), id(x)) ∈ 刪除紀錄 ∨ 擋(x 在檔案裡的上層)        上層用檔案的原始 ID，不是對應後的 ID
刪除紀錄只存：專案本身，加上直屬專案的列（Session、Knowledge、知識頁、請求、報告等）；三種永久刪除（Session、知識頁、專案）共用一張 ID 集合
取回 = 把那些 ID 從刪除紀錄移除

邏輯值 = 欄位值 ?? 紀錄值
欄位值 = 邏輯值指到的 Session 在本機 ? 邏輯值 : 空，並把邏輯值記進紀錄
匯出送邏輯值；Session 之後出現 ⟹ 放回欄位並刪掉紀錄
紀錄的壽命跟著引用它的那一列，和可還原內容分開存
欄位清單 = ON DELETE SET NULL 的外鍵欄 ∩ 內容欄（由 schema 算出），加上確認那一對（last_confirmed_session_id 與 last_confirmed_at 當一個值）
```

## 要回答
**A. 逐列規則。** 在實驗裡包一層，讓產品匯入用上式過濾檔案（不改產品檔，例如匯入前依規則改寫檔案，或在副本上掛函式；說明做法和真正改產品差在哪）。跑上一輪的 8 個情境，加：5a 另一台在同一個已刪專案新增、這台沒看過的列（應擋）；5b 另一台自己登記的同資料夾專案新增的列（不應擋）；6 只取回一部分；7 只有專案 ID 的舊刪除紀錄；8 重複刪除同一個 ID。真值由操作歷史推出，不得和規則同形。逐情境列出加回的列、被誤擋的列。
**B. 刪除紀錄的大小與查詢。** 只存直屬列時，M 與 L 規模各幾筆、多大；匯入時以 ID 批次比對的 VM 步數，對照現在匯入的步數。
**C. 清空引用接到產品。** 四個必測情境，各跑兩台來回互匯到沒有寫入：空的電腦先匯新檔再匯舊檔；由某個 Session 確認過的 Knowledge，刪掉那個 Session 再匯出；撤回手動確認（要還原的 Session 已不在）；升級前就清空、沒有紀錄的列。另加：檔案的引用指到本機沒有的 Session，現在的匯入會怎樣（列出錯誤或行為與程式位置），照規則應該清空並記紀錄。
**D. 匯出格式。** 列出要改的欄與相容性：舊版匯出檔匯入新版、新版匯出檔給舊版讀（舊版會不會拒絕），逐一實跑或說明沒跑。
**E. 遺漏掃描。** 由 schema 算出全部表，逐表說明落在哪一類：直屬專案（要記）、有上層（由上層擋）、兩者皆非（列出並說明）。新增一張表而沒分類時，檢查要變紅。

腳本一條指令重跑，單支約一分鐘內；README 寫起始 SHA、問題、做法、最小反例、真值怎麼來、原始量測、理由、未證明範圍。每一項至少一個錯版會變紅。沒有做到的寫成限制，不要寫成通過。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/ruling-p4-version-trigger.md、S/redesign/advice-p4-version-trigger.md、S/redesign/ruling-external-prior-art-659.md；前例 S/redesign/research-p4-versions.md；工作記錄查詢 S/wi-q/s-p345-1.out、S/wi-q/s-p345-5.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/p40-version-trigger`，`git switch -c claude/p40-deletion-rows 15448ff6830aa0a82ffdbaa3660877bc7f65bbc1`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 單一指令兩分鐘內，更久的放背景。只用合成資料。
- 要過：`pnpm lint`、`pnpm format:check`、`pnpm typecheck`、`node scripts/check-unused-exports.mjs`。commit 英文訊息，寫 `#659`；推送的內容不寫模型名稱。
- 只推 claude/p40-deletion-rows；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 3 小時內。

## 輸出
最後一則回覆，繁體中文，標題「# 刪除逐列規則素材結果」：起始與結束 SHA；A 到 E 各一句結論加數字；情境全表；錯版變紅的證據；指令與實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`）；`## 同類`（附 git grep 指令；路徑寫資料夾本身）；`## 公式`；`## 測試`；`## 四問`（是不是根因、同類有沒有一起找、能不能改成公式、有沒有為過關動測試）；`## 未查`。
