# 任務：英文化 A、C 兩批疊到補件串流，並修紅隊剩下的英文缺口（#724，雲端）

輪次：exit-english-ac 第 1 輪｜產品改動：有

不變式範圍：單點（只有命令列、診斷、Agent 設定與 MCP 契約的固定文字；儲存層訊息在 B 批）

共用狀態：無（語言記錄檔只讀，寫入規則在第 0 批已定）
欄位讀者：不碰資料庫欄位，不新增 SELECT *；核對指令 `git grep -nE "SELECT \*" -- apps/server/src`。

本任務是 1.8.0 發布前的英文化，不屬 Phase 2–4。

基準：33087caa9f33b4dac686d6592ae6b04222f6a86f
分支：claude/exit-english-ac。

不做前例研究：理由是設計與兩輪審查已完成，這次只疊合並修已定案的缺口。

## 根因
A、C 兩批各自從較早的起點寫成；Windows 提醒（補件串流）後來新增了只有中文的診斷文字。文字在產生的地方就固定語言的還有幾處，命令列只是轉印。

## 式子
```
英文輸出 = 英文表 ∪ 使用者資料 ∪ 已列明的例外
顯示語言是中文 ⟹ 輸出與疊合前逐位元組相同（新增的診斷文字以補件串流的中文為準）
```

## 要做
1. 依序 cherry-pick：A 批 `9790881e89a9917f246af218aa92eff793c60598..19923bd77e938908c14cc4af46e2baeeaaeeadec`（分支 claude/exit-english-a-r3，4 個提交），再 C 批 `bd5847fb0124281d4ece0bc18fad5de697bd871f..395a845e81d667ef75875f2545767afb0ac40f32`（分支 claude/exit-english-c-r2）。C 批的修正提交合併進它修的提交，最後 C 批不超過 3 個提交；每個提交都要能單獨建置、型別檢查通過。
2. 已知衝突：`apps/server/src/doctor-core.ts`、`packages/agent-setup/src/adopt.ts`、`hook-specs.ts`、CHANGELOG、發行說明。兩邊的內容都要在；CHANGELOG 同一件事不要出現兩條。
3. 補件串流新增的中文診斷文字（`git grep -n "shell-outdated\|SHELL_OUTDATED_FIX"`）放進 C 批的語言表，附英文。用 `git diff 9790881e 33087caa -- apps packages | grep -nP "^\+.*\p{Han}"`（先 `export LC_ALL=C.UTF-8`）逐行確認沒有別的新增中文漏掉，註解與測試資料除外。
4. doctor 的「MCP runtime」那一行：預設環境就會印中文。訊息在 `packages/shared/src/mcp-runtime.ts`，doctor 依狀態（不是比對文字）從自己的語言表取字；shared 的中文訊息給 MCP 與網頁用，不改。
5. `apps/server/src/track-cli.ts` 的 `Dashboard：` 移進語言表；`cli-language` 兩個測試的掃描式加上全形標點 `[\p{Script=Han}，。：；！？（）「」、]`，掃到的其他漏網一起修。
6. CHANGELOG 的限制補兩句：儲存層產生的錯誤（遮蔽、匯入、資料庫整理）目前仍是繁體中文；`usage` 報告改跟著顯示語言，不再只看 LANG。英文與中文發行說明同步。

## 驗收
- 每個提交：`pnpm build`、`pnpm typecheck`。最後一個：`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`pnpm exec tsc -p tsconfig.e2e.json --noEmit`、`pnpm test:scripts`，以及 agent-setup、desktop-core、server、mcp、storage 各自的 `test:coverage`（放背景、一次一個）。
- 第 3、4、5 項各附「改前紅、改後綠」的輸出。
- 中文下 doctor、setup 預覽、track、usage 的輸出和基準逐位元組比對，差異逐條列出。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。
依據：S/redesign/design-724-english-v4.md、S/redesign/rt-english-c.md；工作記錄查詢 S/wi-q/s-p345-6.out。

## 雲端環境與固定規則
- Node 26.15.1。`git fetch origin claude/exit-p1-supp-r2 claude/exit-english-a-r3 claude/exit-english-c-r2`，`git switch -c claude/exit-english-ac 33087caa9f33b4dac686d6592ae6b04222f6a86f`，`git rev-parse HEAD` 要等於基準；`pnpm install --frozen-lockfile`、`pnpm build`。
- 單一指令兩分鐘內，更久的放背景。只用合成資料。commit 英文訊息，寫 `#724` 與式子；trailer 只用 `Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 Claude-Session，不寫模型名稱。
- 只推 claude/exit-english-ac；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。被拒的操作不繞過，回報即可。總計 2 小時內。

## 輸出
最後一則回覆，繁體中文，標題「# 英文化疊合結果」：起始與結束 SHA、提交清單；衝突逐處怎麼解；逐項改前紅、改後綠的輸出；`## 根因`；`## 公式`；`## 同類`（附 git grep 指令與逐項判斷）；`## 測試`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 四問`；`## 未查`。
