# 素材：把已驗過的測試素材疊成一串

輪次：exit-material-stack 第 1 輪｜產品改動：無

不變式範圍：單點（可重跑的實驗；給之後實作者的證據）

共用狀態：無（只用實驗自己建立的暫存資料庫與檔案）
欄位讀者：不改欄位；引用產品查詢時附位置，核對指令 `git grep -nE "SELECT \*" -- packages/storage/src`。
不做前例研究：理由是這是整合，沒有設計決定。

本任務補第一階段的收尾證據，不屬 Phase 2–4。

基準：08266c76c53cb6ac4bc4d51221c9b667dc0d1022
分支：claude/exit-material-stack。允許的檔案見「共同要求」。

## 背景
十幾條分支各自交了可重跑的素材與測試，都已逐條審過，但基準不同、還沒疊在一起。最後才疊會在趕發行時撞衝突。這個任務把它們疊到同一個新基準上，不改內容。
分支與結束提交（依這個順序疊）：
```
claude/exit-materials          6c376313
claude/exit-silent-checks      77f1c929
claude/p20-session-paths       3577acfb
claude/p20-issue-repro         e43dcda4
claude/p20-issue-repro-r2      3a2a29fb
claude/p30-issue-repro         08f8044e
claude/p40-issue-repro         9cfa4dd8
claude/p30-time-buckets        ac663e46
claude/p30-derived-gaps        c4936fe2
claude/p40-version-trigger     15448ff6
claude/p40-deletion-rows       3e28089e
```

## 要回答
1. 逐條算出「只屬於這條分支」的提交（`git log --reverse 上一個共同祖先..結束提交`；有些分支疊在別條上，同一個提交只取一次），依序 cherry-pick 到新基準。開工前先核對每個結束提交和上表開頭相同，不同就停下回報。
2. 協作者行一律改成 `Co-Authored-By: Claude Code <noreply@anthropic.com>`，保留原本的 `Claude-Session` 行。其餘訊息不動。
3. 衝突只在共用的登記檔（knip、eslint、測試設定）解，逐一列出怎麼解。素材本身若因新基準而結果改變（例如題目已被修好），**不改素材**，把前後結果列成表。
4. 疊完後，在同一分支加一個提交，補三個「檢查什麼都沒檢查到也會綠」的洞：Scale 測試的 `--case` 篩不到任何案例時要失敗；讀取端豁免名單（檔名清單）裡不存在的檔要失敗；豁免對象已經不再違規時要失敗。式子：名單 ⊆ 實際存在；豁免 ⊆ 仍會違規；量到的集合非空。另加一個測試，用 ESLint 實際解析後的設定證明 `child_process` 的限制對產品檔有效。exit-silent-checks 已經做掉的就不重做。
5. 全部素材各跑一次，列出每支的結果與基準時的差異。

## 共同要求
- 腳本一條指令重跑，單支約一分鐘內；README 寫起始 SHA、問題、做法、最小反例、真值怎麼來、原始量測、理由、未證明範圍。
- 真值由獨立方法推出，不得和規則同形。每一項至少一個錯版會變紅。
- 量測寫工作量（VM 步數、列數、位元組），時間另外印並註明環境。
- 結尾寫「給實作者的清單」：要改的檔案與函式、會踩到的既有測試與登記檔、必測案例。沒有做到的寫成限制，不要寫成通過。
- 這個任務的分支可以動：上述分支原本就改的檔案，加上第 4 點的檢查與測試。產品程式（packages、apps 的 src）一行都不改；某條分支若改到產品程式就停下回報。
- 每個提交都要能單獨通過型別檢查與格式檢查；最後的提交跑過 `pnpm test:scripts`、storage 的 `test:coverage`、`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔與 GitHub issue。
依據：工作記錄查詢 S/wi-q/s-silent.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-666-stack-r2`，`git switch -c claude/exit-material-stack 08266c76c53cb6ac4bc4d51221c9b667dc0d1022`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 單一指令兩分鐘內，更久的放背景。只用合成資料。
- 要過：`pnpm lint`、`pnpm format:check`、`pnpm typecheck`、`node scripts/check-unused-exports.mjs`。commit 英文訊息，寫 `#659`；推送的內容不寫模型名稱，協作者寫 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。每完成一段就推送。
- 只推 claude/exit-material-stack；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 4 小時內；做不完就推目前完整的部分並說明剩下什麼。

## 輸出
最後一則回覆，繁體中文，標題「# 把已驗過的測試素材疊成一串結果」：起始與結束 SHA；每題一句結論加數字；情境全表；錯版變紅的證據；指令與實際輸出；給實作者的清單；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`，一兩個就夠）；`## 同類`（附 git grep 指令；路徑寫資料夾本身）；`## 公式`；`## 測試`；`## 四問`；`## 未查`。
