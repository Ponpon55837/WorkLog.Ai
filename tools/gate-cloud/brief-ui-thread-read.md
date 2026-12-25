# 任務：脈絡的清單與單條讀取（儲存層與 REST，雲端）

輪次：ui-thread-read 第 1 輪｜產品改動：有

不變式範圍：單點（只新增兩條讀取路徑；現有的圖、時間軸與連結寫入不變）

共用狀態：無（純讀取：沿連結走訪、有預算，不寫任何狀態）

基準：6132d54dc06164c3b3de9e9937503ad32c00eedb
分支：claude/ui-thread-read（從 origin/claude/exit-p2-b4-r1 的上述提交開）。
欄位讀者：不改資料表欄位；用 `git grep -nE "session_links|checkout|LINK_CANDIDATE_METER|SELECT \*" -- packages apps tests` 核對讀者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改這些寫入點，都不影響。

## 目的
關聯頁的關係圖要換成「脈絡」：同一件事分幾次做完，由「接續」連結串起來，用一條時間線呈現。這次只做儲存層、輸入驗證與 REST，不改網頁、不改 MCP。

## 規格（照做）
```text
上游(s) = s 的有效接續連結裡 walk_seq 最小那一條所指的工作；沒有就是空
起點(s) = 反覆取上游，直到沒有上游，或走到這次已走訪的工作為止
脈絡(r) = 起點等於 r 的所有工作；一筆不成脈絡

層(s)：0 起點與最新一筆｜1 現在還欠（驗證失敗、未執行、進行中；有待確認的決定；有開著的未結項）
      ｜2 有被推翻的決定｜3 有兩筆以上接在後面｜4 留下使用中的知識｜9 其他
n ≤ 2k−1：全部展開
n > 2k−1：展開 = 層 0 ∪ 其餘依（層↑，完成時間↓）取前 k−2 筆，層 9 不取；k = 12
列數 = 展開筆數 + 相鄰展開之間的收起段數（只隔一筆就直接列那一筆）≤ 2k−1
```
- 連結不保證是樹：可能有環、一筆接多筆、接到比自己新的、接到別的專案、中間有已作廢的。環走到已走訪的就停；其餘上游在那一列回「也接著」；作廢的照樣穿過、不顯示、另計筆數。列依完成時間排。
- 收起的段要回：筆數、其中幾筆還有事、幾筆失敗或推翻過、最後時間。「都順利」只有全是層 9 才成立。
- 還欠的事另回完整清單的總數與第一頁，不受名額影響；展開一段另外讀，一次一頁。
- 每一列回工作資料夾：已記錄在主資料夾、在哪個 worktree（只給名稱）、沒有記錄，三種分開；不回完整路徑。先確認基準存的欄位與格式。
- 清單：依專案、完成時間新到舊走工作（keyset，沿用 `idx_sessions_project_completed_walk`），同一請求內記住「工作 → 起點」；走到的那一筆等於這條脈絡最新一筆才出列。成本上限沿用 `readBounded` 的計量與 LINK_CANDIDATE_METER，讀不完帶游標回來並標未查完，不新增上限常數。一條超過上限時寫「至少」。
- 清單每列：起點標題、最新一筆標題與時間、筆數、還欠幾件、專案。可依專案篩選、可用文字找標題。
- 網址可以帶任何一筆成員的 id，讀取時往上走到起點。
- 不新增表、欄位、索引或投影。沿用現有「依 id 清單」的讀法與查詢契約（完整度、游標綁定條件）。放在 `packages/storage/src/query/` 的慣例位置，先看同目錄怎麼寫。

## 開工第一步
在基準上用合成資料確認：連結的方向、作廢的處理、工作資料夾存在哪個欄位。和規格不合就以程式為準並回報。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；相關 storage 測試與 apps/server 全過；另寫一份不依賴產品新程式的真值函式，隨機歷史（含環、多上游、作廢、跨專案）至少 200 段零不符，清單逐頁接起來等於真值；列數上界、計量上限各有測試。成本：1,000 與 20,000 筆的 executions、rows、bytes、vmSteps，並附一條 2,000 筆長脈絡的情況。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 與基準比，有差異就逐項列出原因，不登記。
- 錯版至少 8 個（例如把作廢的切斷、環不停、名額忽略還欠、未查完說查完、最新一筆算錯），每個實際改壞一次（不提交），`timeout 120` 包起來單獨跑，附變紅的斷言。新測試要能在 Node 24 與 Windows 跑。
- `docs/rest-api.md`、`docs/releases/1.8.0-notes.md`（中英）與 `CHANGELOG.md` 更新；文字不用敬語。
- 每個提交都能單獨建置與過型別；訊息用英文，寫根因、式子與成本，寫「Not to be released on its own.」，不寫模型名稱；結尾兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。
- 不做前例研究：理由：規格已對照 Git 歷史簡化等前例，這輪只實作。

## 四個自查問題（逐題回答，附證據：檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、罕見又複雜的列為限制、結果如實）。
依據：上面的規格；不屬 Phase 2–4。
工作記錄查詢 S/wi-q/s-p210.out；盤點 S/redesign/research-p2-prestart-inventory.md；前例 S/redesign/research-prior-art-gaps.md。

## 資源與固定規則
- 資源：可跑測試：要實跑才能下結論。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景並分段；用 `timeout` 包起來，結束後確認沒有留下行程。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 不改任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/ui-thread-read`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 脈絡讀取 實作回報」：一句結論；「基準：6132d54dc06164c3b3de9e9937503ad32c00eedb」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；每個錯版的變紅證據；介面文字全文；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
