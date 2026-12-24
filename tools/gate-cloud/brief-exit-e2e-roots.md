# 素材：三個偶爾失敗的瀏覽器測試找根因

輪次：exit-e2e-roots 第 1 輪｜產品改動：無

不變式範圍：單點（可重跑的實驗；給之後實作者的證據）

共用狀態：無（只用實驗自己建立的暫存資料庫與檔案）
欄位讀者：不改欄位；引用產品查詢時附位置，核對指令 `git grep -nE "SELECT \*" -- packages/storage/src`。
不做前例研究：理由是前例與方向已由主會話先前的研究定案，這裡只驗證。

本任務補第一階段的收尾證據，不屬 Phase 2–4。

基準：08266c76c53cb6ac4bc4d51221c9b667dc0d1022
分支：claude/exit-e2e-roots。只新增 `docs/experiments/exit-e2e-roots/`。

## 背景
三個測試偶爾失敗，原因未明：`tests/e2e/keyboard-layers.spec.ts`（WebKit，約 170 次一次）、`tests/e2e/session-editor-two-tabs.spec.ts`、`tests/e2e/work-intelligence.spec.ts` 裡「shows stale MCP connections and refreshes them from the system status API」與「loading, empty, and error states」（機器負載高時）。這類失敗每次都讓合併前的檢查多等一輪。

## 要回答
逐一回答：能不能穩定重現（用限制 CPU、延遲特定請求、重複 200 次以上等方法，寫出重現率）；失敗時畫面與請求的實際順序；根因是產品的競態、測試的假設、還是環境；修法。
- 是產品競態：寫出最小重現與建議的產品改法，**這輪不改產品**。
- 是測試假設：在實驗資料夾附上修改後的測試檔差異（patch），用同樣的壓力證明修改後 0 失敗、而產品真的壞掉時測試仍會變紅。不可用加長等待、重試或跳過來解決。
- 同類：掃過 `tests/e2e`，列出有同樣假設的其他測試。

## 共同要求
- 腳本一條指令重跑，單支約一分鐘內；README 寫起始 SHA、問題、做法、最小反例、真值怎麼來、原始量測、理由、未證明範圍。
- 真值由獨立方法推出，不得和規則同形。每一項至少一個錯版會變紅。
- 量測寫工作量（VM 步數、列數、位元組），時間另外印並註明環境。
- 結尾寫「給實作者的清單」：要改的檔案與函式、會踩到的既有測試與登記檔、必測案例。沒有做到的寫成限制，不要寫成通過。
- 瀏覽器若容器已內建就用內建的；缺 WebKit 時照儲存庫的安裝方式裝，裝不了就用 CI 上的紀錄推論並寫明沒實跑。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔與 GitHub issue。
依據：工作記錄查詢 S/wi-q/s-web-focus.out、S/wi-q/s-web-dialog.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-666-stack-r2`，`git switch -c claude/exit-e2e-roots 08266c76c53cb6ac4bc4d51221c9b667dc0d1022`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 單一指令兩分鐘內，更久的放背景。只用合成資料。
- 要過：`pnpm lint`、`pnpm format:check`、`pnpm typecheck`、`node scripts/check-unused-exports.mjs`。commit 英文訊息，寫 `#659`；推送的內容不寫模型名稱，協作者寫 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。每完成一段就推送。
- 只推 claude/exit-e2e-roots；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 4 小時內；做不完就推目前完整的部分並說明剩下什麼。

## 輸出
最後一則回覆，繁體中文，標題「# 三個偶爾失敗的瀏覽器測試找根因結果」：起始與結束 SHA；每題一句結論加數字；情境全表；錯版變紅的證據；指令與實際輸出；給實作者的清單；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`，一兩個就夠）；`## 同類`（附 git grep 指令；路徑寫資料夾本身）；`## 公式`；`## 測試`；`## 四問`；`## 未查`。
