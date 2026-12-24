# 紅隊：投影框架的修正、重建、狀態檢查（#659，P2-3 第 2 到 4 個提交）

輪次：p2-projector-build 實作紅隊 第 2 輪｜產品改動：無

不變式範圍：單點（只審下列三個提交；設計已用模型窮舉過）

共用狀態：無（設計階段的模型 435 萬個狀態 0 反例；這輪驗的是程式有沒有照式子寫）

基準：81de43ecf52b0fd04c66fb27afb81e0b79e2898d
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-projector-r2。要審最後三個提交：dd16f146（核心，修了上一輪的發現）、f52e9d8c（重建、重設、略過）、81de43ec（doctor 與重建指令）。前面四個提交（佇列與證據）已審過。

## 退一步
上一輪找到四個中等問題（用文字判斷忙碌、擁有者身分漏了型別、每個擁有者重做固定成本、測試涵蓋不足）。這次把重建併成走訪，拿掉三個狀態欄。

## 要打破的主張
```
projection_state = (name, version, last_revision)；沒有列 = 待建
重設(p)   = 清空 p.tables ∪ p.aggregates ∪ p 的 walks ∪ p 的 skips，刪狀態列（在呼叫者的交易內）
開始(p)   ⟸ 沒有列 ∨ 存的版本 < 程式版本（IMMEDIATE 交易內判斷）：重設；寫 (程式版本, last_revision = data_revision)；放 walk ('', '', NULL)
walk      ('', '') 由 enumerate(位置, 上限) 給擁有者，其他由 expand 給；重建中變更片與群組 walk 照常
目前(p)   ⟺ 有列 ∧ 版本 = 程式版本 ∧ 沒有 walk ∧ 沒有 revision > last_revision 且型別歸 p 的佇列列
W         = COALESCE(MIN(last_revision), data_revision)；回收 op <> 'upsert' ∧ revision ≤ W，每片有上限
存的版本較高 ⟹ 不寫它的任何東西；它的列照樣擋回收
O(e)      = { r : r.型別欄 = e.type（有型別欄時）∧ r.id 欄 = e.id }，每個擁有者欄都在主鍵裡
規則      刪 keys(O) − keys(D)；寫 keys(D) − keys(O) 與值改變的；雙指標合併；別的擁有者握著的鍵 ⟹ 整片失敗
derive    丟出非 SQLite 的錯 ⟹ rows = ∅、略過 = derive_failed；SQLite 的錯照丟，整片退回；略過和列同一條規則取代
busy      ⟺ 錯誤有 SQLite 結果碼，且是 BUSY 或 LOCKED
靜止時    投影 = 從事實重建
```
1. **自己寫的投影**：不要用測試的玩具，仿照真正要做的三張各寫一個：(session_id, path_exact) 加計數聚合；(src_type, src_id, role, slot, dst_type, dst_id)，兩端任一變都要對；(node_session_id, relation, link_walk_seq)。和獨立寫的重建比對，隨機歷史至少數萬步，含重設、升版、舊版行程、壞資料、群組改變、刪後重建。
2. **重建中途**：任何時刻寫入、刪除、群組輸入改變、又被重設、又升版；enumerate 位置前後增刪；位置停在已刪的擁有者。走完必等於重建，過程中 `目前` 不得提早成立。
3. **兩個真的子行程加 SIGKILL**：同時開始重建、一新一舊版本、交易中間殺掉、第三個行程一直寫。
4. **略過**：derive 先壞後好、先好後壞、丟 SQLite 錯（FULL、CORRUPT、IOERR 能植入就植入）、包了一層的 SQLite 錯、丟非 Error 的值；聚合在略過時是否正確扣掉。
5. **重設**：在別人的交易裡呼叫、和同一交易的事實寫入混用、丟錯後整體退回；清空 100 萬列的時間與 WAL 大小。
6. **doctor 與 db:projections rebuild**：唯讀、不留 -wal／-shm、資料庫較舊或沒有這些表、被鎖住、名稱打錯、存的版本較高、桌面 App 正在使用時；輸出不含使用者文字；rebuild 要不要先備份是否合理。
7. **成本**：10 萬擁有者的重建時間與每片固定成本；10 萬列佇列、外來型別很多時一片的 VM steps；EXPLAIN 沒有全表掃描。
8. **測試有沒有牙齒**：自選 6 種提交說明裡沒有的錯法實際改壞，看哪個測試變紅。

## 已定案，不當成發現
還沒有產品投影，所以指令回「沒有投影可重建」、doctor 不印；三個提交不得單獨發行；掃動、接 store、還原、永久刪除、匯入屬下一個提交；清空在一個交易；upsert 列長期保留；derive_failed 的專案是空值（所有專案都算不完整，保守）；別的行程寫得比重建快時 rebuild 不會結束；derive 合約不寫入，沒有機制擋；讀者三態等第一個讀者；整套測試與三個凍結檢查由主會話驗收。

## 必讀清單
packages/storage/src/projector/{projector,maintenance,projections}.ts；packages/storage/src/{schema-migrations（migration 76）,change-map,sql-text-order,sqlite-errors,sqlite-transaction}.ts；apps/server/src/{cli-core,doctor-core}.ts；tests/storage/projector*.test.ts；tests/helpers/projector-*.ts。
不做前例研究：設計與前例已定案（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md），這輪只找反例。
已覆蓋（projector、projector-concurrency、projector-maintenance 測試）：重建中變更、升版、舊版行程、略過、兩型同 id、兩群組、忙碌；缺：本檔第 1、3（SIGKILL）、5、7 項。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己；同時在起點跑一次，說明是這次造成的還是原本就有。沒有反例就說沒有，不要湊數。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 60 分鐘內。不跑完整套件，驗收由主會話另外做。
- 不改產品檔、不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。測試檔放未追蹤檔案，全文貼進回報。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊 projector 第二輪」：第一行「H <n> M <n> L <n>」與結論（可以合併／修後合併／停止並改設計）；每個發現的主張、位置、重現程式全文、最小修法（優先刪除或簡化）；逐項結果；## 四問（根因、同類、公式、有沒有動測試）；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（寫沿用）；## 未查。
