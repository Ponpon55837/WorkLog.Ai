# 任務：整份備份還原前，預覽哪些工作記錄會被替換（#568，雲端）

輪次：w2-restore-preview-impl 第 1 輪｜產品改動：有

不變式範圍：單點（只多一次唯讀比較與換檔前的核對；沒有傳核對值時，還原的行為與現在完全相同）

共用狀態：無（不新增存下的狀態；比較是唯讀，核對值只在一次還原流程的記憶體裡）

基準：6132d54dc06164c3b3de9e9937503ad32c00eedb
分支：claude/w2-restore-preview-impl（從 origin/claude/exit-p2-b4-r1 的上述提交開）。
欄位讀者：不改資料表欄位；用 `git grep -nE "restoreDatabase\(|RESTORE_FAILURE_REASONS|FAILURE_OF_STATUS|COPY_STATUS_OF_RESTORE|SELECT \*" -- packages apps tests` 核對讀者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改這些寫入點，都不影響。

## 目的
### #568 驗收清單
- [ ] 重跑表中案例，預覽顯示 1／1／1。覆蓋補登的舊完成日期、同筆驗證與作廢狀態同時改變、兩端一致、只改正文，以及空白資料庫。只改正文時，提示僅說所比較的狀態沒有變化。
- [ ] 在 Windows 和 macOS 驗證：預覽期間服務仍可讀寫，取消後目前庫與備份內容相同。確認期間新增 Session 或以相同筆數的檔案換掉備份，舊預覽不可觸發替換。保護備份與原有還原檢查照常執行。
- [ ] 覆蓋目前庫缺失或損毀、舊 schema、不同 lineage 與無法讀取的備份，確認仍可辨識可用還原點。以 5,000 與 20,000 筆合成 Session 量測時間和記憶體，預覽應可取消。
- [ ] 如果目前版本還無法可靠驗證預覽與實際還原來源一致，先保留備份與目前庫的並列資料及「明細無法確認」提示，等可安全覆核時再提供差異。首版的決策點是選對備份，不需要逐筆還原或全表差異。

## 設計（照做，五個提交）
規格、式子、協定、中英文字、14 條邊界與提交切法：`git fetch origin claude/w2-restore-preview && git show 18b1cc3c:docs/experiments/w2-restore-preview/README.md`（真值、固定案例與錯版腳本在同目錄）。

主會話裁定：
1. 確認後、停服務前不再比一次；子程序內的核對不能少。
2. 比較逾時或失敗時仍可還原，文字寫明「確認後的變動也不會被檢查」。
3. 時限沿用 `quickCheckMs`，修復視窗在比較時給「取消」。
4. 命令列 `db:restore` 首版不做。
還原是會取代資料的動作：任何不確定都要停在「什麼都沒動」，不能停在一半。修復視窗沿用現有元件與只有深色的樣式。


## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；storage 還原與備份、apps/server、desktop-core 相關測試全過；設計附的固定案例、隨機歷史與真的 API 程序腳本，改成跑產品程式後全過。Windows 與 macOS 本機沒有，列出要在 CI 看的測試。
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
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`、`worklog-ui`。
- 不改任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/w2-restore-preview-impl`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 還原預覽 實作回報」：一句結論；「基準：6132d54dc06164c3b3de9e9937503ad32c00eedb」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；每個錯版的變紅證據；介面文字全文；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
