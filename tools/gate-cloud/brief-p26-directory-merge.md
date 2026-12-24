# 素材：目錄成員用多路合併讀取

輪次：p26-directory-merge 第 1 輪｜產品改動：無

不變式範圍：單點（可重跑的實驗；給之後實作者的證據）

共用狀態：無（只用實驗自己建立的暫存資料庫與檔案）
欄位讀者：不改欄位；引用產品查詢時附位置，核對指令 `git grep -nE "SELECT \*" -- packages/storage/src`。
不做前例研究：理由是前例與方向已由主會話先前的研究定案，這裡只驗證。

本任務是第二階段實作前的素材。約束：變更佇列另有分支在做，這裡不碰它，也不占用正式的 migration 編號。

基準：08266c76c53cb6ac4bc4d51221c9b667dc0d1022
分支：claude/p26-directory-merge。只新增 `docs/experiments/p26-directory-merge/`。

## 背景
第二階段的檔案歷史要能列出一個目錄直接底下所有檔案的 Session（issue #637）。定案的做法是不加索引：
```
P = 目錄直接底下的路徑（來自每個路徑一列的統計表）
每個路徑的 Session 已依 (completed_at 新→舊, walk_seq 大→小) 排好（索引 (project_id, path_key, completed_at, walk_seq)）
輸出 = 對 P 條有序串流做 k 路合併（heap），相鄰相同的 Session 去重
讀一頁成本 O(|P| + (頁大小 + 重複) · log |P|)
```
路徑列的儲存形狀：`session_paths(session_id, project_id, path_key, role, completed_at, walk_seq)`，目錄只算 `role = 'changed'`；已作廢的 Session 不算。

## 要回答
**A.** 在實驗資料庫建出這兩張表與索引，實作 heap 合併與游標續讀（游標 = 最後一筆的排序鍵加指紋）。
**B.** |P| = 10、100、1,000、10,000，每個路徑 1 到 1,000 個 Session；一個 Session 同時改了目錄下 1、50、500 個檔（重複最多的情形）。逐格量第一頁、第二頁、最後一頁的 VM 步數、列數、時間。
**C.** 兩個替代方案同表比較：(甲) `path_stats` 多一個目錄鍵與索引；(乙) 路徑列加目錄鍵索引。列出讀取成本、檔案大小、寫入成本，說明在哪個規模合併法會輸。
**D.** 正確性：與「全部取出、去重、排序」的真值逐頁相同；翻頁途中新增、作廢、刪除 Session 時不重複、不漏（漏掉的要能由游標契約解釋）。
**E.** 給出建議門檻：|P| 超過多少要回報「不完整」或換做法，理由用數字。

## 共同要求
- 腳本一條指令重跑，單支約一分鐘內；README 寫起始 SHA、問題、做法、最小反例、真值怎麼來、原始量測、理由、未證明範圍。
- 真值由獨立方法推出，不得和規則同形。每一項至少一個錯版會變紅。
- 量測寫工作量（VM 步數、列數、位元組），時間另外印並註明環境。
- 結尾寫「給實作者的清單」：要改的檔案與函式、會踩到的既有測試與登記檔、必測案例。沒有做到的寫成限制，不要寫成通過。


## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔與 GitHub issue。
依據：issue #637；工作記錄查詢 S/wi-q/s-p26q.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-666-stack-r2`，`git switch -c claude/p26-directory-merge 08266c76c53cb6ac4bc4d51221c9b667dc0d1022`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 單一指令兩分鐘內，更久的放背景。只用合成資料。
- 要過：`pnpm lint`、`pnpm format:check`、`pnpm typecheck`、`node scripts/check-unused-exports.mjs`。commit 英文訊息，寫 `#659`；推送的內容不寫模型名稱，協作者寫 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。每完成一段就推送。
- 只推 claude/p26-directory-merge；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 3 小時內；做不完就推目前完整的部分並說明剩下什麼。

## 輸出
最後一則回覆，繁體中文，標題「# 目錄成員用多路合併讀取結果」：起始與結束 SHA；每題一句結論加數字；情境全表；錯版變紅的證據；指令與實際輸出；給實作者的清單；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`，一兩個就夠）；`## 同類`（附 git grep 指令；路徑寫資料夾本身）；`## 公式`；`## 測試`；`## 四問`；`## 未查`。
