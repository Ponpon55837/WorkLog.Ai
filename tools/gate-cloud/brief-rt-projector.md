# 紅隊：投影框架核心的實作（#659，P2-3 第 2 個提交）

輪次：p2-projector 實作紅隊 第 1 輪｜產品改動：無

不變式範圍：單點（只審這一個提交；佇列完整性、回收與重建的窮舉在設計階段已做完）

共用狀態：無（設計階段的模型已窮舉回收、建置、版本與兩行程；這輪驗的是程式有沒有照式子寫）

基準：e95245a7ae0a25f4dc98413563690e539a9651f6
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-projector，審最後一個提交；前面四個提交（佇列與證據）已審過。

## 要打破的主張
```
規則（每個擁有者 e）：D = derive(e)；O = 擁有者欄 = e 的現存列
    刪 keys(O) − keys(D)；寫 keys(D) − keys(O) 與值改變的；相同的列不動；雙指標合併 O(|O|+|D|)
主鍵決定擁有者（key → owner）；別的擁有者還握著的鍵 ⟹ 整片失敗，不是接收
檢查點 c' = 這一片全部處理完的最後一個 revision；同一個 revision 不拆；預算只在 revision 之間停
輸入群組列 = 寫入或重頭開始它的 walk
目前 ⟺ ready ∧ 版本相同 ∧ 沒有 walk ∧ 檢查點之後沒有它讀的型別
回收：revision ≤ COALESCE(MIN(位置), data_revision)（未停用的狀態列；building 取 COALESCE(build_from, last_revision)）∧ op <> 'upsert'，每片最多 maxEntities
一片 = 一個 IMMEDIATE 交易，不等鎖；拿不到就回 busy
靜止時：投影 = 從事實重建
```
1. **形狀**：現有測試只用兩個玩具投影。自己寫不同形狀的投影，和獨立寫的重建比對，隨機歷史至少數萬步：一個投影多張表；一個型別多個擁有者欄（一列有兩端，任一端變都要對）；兩種擁有者型別共用一張表；複合鍵含整數與 NULL 以外的 blob；沒有非鍵欄的表；帶計數的 onDifference 跨兩張表。仿照真正要做的三張：(session_id, path_exact)、(src_type, src_id, role, slot, dst_type, dst_id)、(node_session_id, relation, link_walk_seq)。
2. **擁有者欄**：由某端觸發重算時，O 用 OR 找列；derive 給的列是否一定等於那個集合？找出 derive 契約「所有擁有者欄找得到的列」容易寫錯的地方，並說明寫錯時是大聲失敗還是無聲。
3. **排序與型別**：SQLite 的 BINARY 排序與 JS 比較是否對所有會出現的值一致：非 BMP 字元、孤立代理、含 NUL 的字串、-0、大於 2^53 的整數（node:sqlite 會丟錯）、數字存進 TEXT 欄的親和性轉換（derive 給 1，存成 '1'，下次比較永遠不同）、REAL 與 INTEGER。
4. **walk**：同一群組在 walk 途中再變、成員加入或離開、成員的擁有者在 walk 已走過的位置之前新增、群組刪除、兩個群組互相搶；位置停在已刪的成員上。走完後是否真的等於重建。持續被重寫的群組會讓同投影的其他 walk 排不到（已知限制）。
5. **檢查點與中途失敗**：任一處丟錯（derive、expand、onDifference、寫入）後整片退回；下一片能繼續；另一個投影不受影響。onDifference 丟錯時計數與列一致。
6. **兩個真的子行程**：同一投影兩個行程同時跑片，加上第三個一直寫入；加殺行程（SIGKILL）在交易中間。結束後等於重建、busy_timeout 有還原。
7. **PRAGMA busy_timeout**：在已開交易的連線上呼叫、巢狀、丟錯時的還原；和既有 store 連線共用時有沒有把別人的等待改掉。
8. **成本**：10 萬列佇列、外來型別很多時，一片的 VM steps 與回收是否有上限；EXPLAIN QUERY PLAN 沒有全表掃描；PRAGMA table_info 與每次 prepare 的固定成本在 10 萬個擁有者時占多少（量一次，超過總時間兩成就列 M 並給最小修法）。
9. **測試有沒有牙齒**：自選 6 種錯法實際改壞（不要用提交說明裡的），看哪個測試變紅。

## 已定案，不當成發現
沒有人呼叫它，不得單獨發行；建置、版本、重設、略過、doctor、掃動、接 store、還原與永久刪除屬後面兩個提交；upsert 列長期保留；walk 片不看時間預算；零等待在緊迴圈會餓死另一行程（掃動要在片間讓出，屬後面）；帳本數字等使用者一次批准。「新投影不經建置就 ready」本提交擋不住，屬後面。

## 必讀清單
packages/storage/src/projector/projector.ts；packages/storage/src/{schema-migrations（migration 76）,change-map,sql-text-order,sqlite-transaction}.ts；tests/storage/{projector,projector-concurrency}.test.ts；tests/helpers/{projector-toy,projector-worker}.ts。
不做前例研究：設計與前例已定案（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md），這輪只找反例。
已覆蓋（projector、projector-concurrency 測試）：P→Q→R 且 Q 刪除、刪後重建、同鍵改值、未讀欄位、群組改名再改回、批次中途失敗；缺：本檔第 1、3、6、8 項。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己；同時在起點跑一次，說明是這次造成的還是原本就有。沒有反例就說沒有，不要湊數。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 60 分鐘內。不跑完整套件，驗收由主會話另外做。
- 不改產品檔、不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。測試檔放未追蹤檔案，全文貼進回報。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊 projector」：第一行「H <n> M <n> L <n>」與結論（可以合併／修後合併／停止並改設計）；每個發現的主張、位置、重現程式全文、最小修法（優先刪除或簡化）；逐項結果；## 四問（根因、同類、公式、有沒有動測試）；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（寫沿用）；## 未查。
