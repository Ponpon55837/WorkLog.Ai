# 任務：匯入時本機的延後與隱藏整列保留（雲端）

輪次：w2-pref-fix 第 1 輪｜產品改動：有

不變式範圍：單點（只決定匯入時這張表的一列怎麼合併；其他表的匯入規則不變）

共用狀態：有（使用者操作、匯入新增、匯入合併、匯入換 ID、舊資料升級都會寫；入口對照表在 redesign/w2-pref-merge-entries.md，窮舉輸出在 redesign/w2-pref-merge.model.out）

基準：6132d54dc06164c3b3de9e9937503ad32c00eedb
分支：claude/w2-pref-fix（從 origin/claude/exit-p2-b4-r1 的上述提交開）。
欄位讀者：只有 attention-service.ts 的讀取判斷與計數讀這張表；用 `git grep -nE "attention_preferences|SELECT a\.\*|SELECT \*" -- packages apps tests` 核對。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改這些寫入點，都不影響。

## 目的
在這台電腦延後或隱藏過的提醒，匯入較新的資料後，使用者還沒看過的新內容也被藏到期滿。根因：匯入只留本機的狀態與到期，卻換成檔案的版本，等於把舊選擇貼到新版本上。

## 設計（照做，兩個提交）
設計與模型在 `git fetch origin claude/w2-pref-merge` 的 `f13df80a`，docs/experiments/w2-pref-merge/（README、fix.patch、model.mjs、histories.mjs、cases.mjs）。
```text
merge(L, F) = L          這台電腦有那一列（同 ID，或同一組 專案＋類型＋來源）
            = visible(F) 這台電腦沒有
被藏起來 ⟹ 使用者在這台電腦看過這個版本，並對它按過延後或隱藏
```
- 套用 fix.patch 後逐行確認，不合現況就調整並說明。
- 已知不處理：未結項提醒的版本雜湊會相撞（關掉一筆再匯入一筆較舊的）。這會在之後把提醒的指紋改成「相關紀錄的集合」時一起解決；寫進更新說明的已知限制。
- 提交 1 一併改 `docs/rest-api.md`「比較前排除…attention 的隱藏／延後狀態」那句。
- **提交 2**：同類的另一處，`sessions.redaction_count`。匯入更新時文字取檔案、遮蔽筆數卻留本機，所以會顯示 0 處、實際 1 處。改成更新時一起取檔案的值，附重現測試。
- 用套用後建置的版本重跑 histories.mjs 與 cases.mjs，附輸出。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；project-data、attention 相關 storage 測試全過。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 與基準比，有差異就逐項列出原因，不登記。
- 錯版至少 8 個，每個實際改壞一次（不提交），`timeout 120` 包起來單獨跑，附變紅的斷言。新測試要能在 Node 24 與 Windows 跑。
- `docs/rest-api.md`、`docs/releases/1.8.0-notes.md`（中英）與 `CHANGELOG.md` 更新；文字不用敬語。
- 每個提交都能單獨建置與過型別；訊息用英文，寫根因、式子與成本，寫「Not to be released on its own.」，不寫模型名稱；結尾兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。
- 不做前例研究：理由：設計已對照過前例，這輪只實作。

## 四個自查問題（逐題回答，附證據：檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、罕見又複雜的列為限制、結果如實）。
依據：上面的規格與施工圖；不屬 Phase 2–4。
工作記錄查詢 S/wi-q/s-p210.out；盤點 S/redesign/research-p2-prestart-inventory.md；前例 S/redesign/research-prior-art-gaps.md。

## 資源與固定規則
- 資源：可跑測試：要實跑才能下結論。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景並分段；用 `timeout` 包起來，結束後確認沒有留下行程。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 不改任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/w2-pref-fix`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 匯入偏好 實作回報」：一句結論；「基準：6132d54dc06164c3b3de9e9937503ad32c00eedb」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；每個錯版的變紅證據；介面文字全文；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
