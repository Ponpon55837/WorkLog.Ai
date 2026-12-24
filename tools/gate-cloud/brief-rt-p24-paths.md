# 紅隊：路徑投影 session_paths 與 path_stats（#659，P2-4）

輪次：p24-paths 實作紅隊 第 1 輪｜產品改動：無

不變式範圍：單點（只審下列三個提交；設計已由另一輪紅隊用原型打過，H0 M0）

共用狀態：無（一列只有一個擁有者 session；佇列與框架的共用狀態已用模型窮舉並審過）

基準：8ed6083bb8a7eb257119bcee235a506897db961c
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-paths。要審最後三個提交：e8262b1c（路徑鍵）、fefa2d3a（表、migration 77、投影）、8ed6083b（量測）。起點是 8d706656。
素材：claude/p24-session-paths 6208fba3f39332a1e9bb3bc220ea7eb58fcc06a3（設計階段的原型、真值、歷史產生器，在 docs/experiments/p24-session-paths）。

## 要打破的主張
```
pathExact(s) = 落單代理字元 → U+FFFD，'\\' → '/'，連續 '/' 併一個，去掉每個開頭的 './'，去掉一個結尾 '/'；空或含 U+0000 ⟹ 不是路徑
pathKey(x)   = NFC(toLowerCase(NFC(x)))
session_paths(s) = 有效 Session s 的每個不同 pathExact 一列（changed 清單 ∪ 改名清單兩端），只由它自己的 sessions 列算出；
                   作廢或刪除 ⟹ 0 列；不同路徑 > 2,000、或任一 JSON 欄超過位元組上限 ⟹ 0 列加 oversized
key_hash = SHA-256(project_id ‖ 0x00 ‖ pathKey) 的前 48 位元；exact_hash 同理用 pathExact；雜湊只縮小範圍，文字一定要核對
key_head = 同一 Session 同一 key 裡，依（在 changed 清單、不是改名舊端、位元組序）的第一個拼法
counted  = key_head = 1 ∧ role = 'changed' ∧ file_count ≤ 20
path_stats = SELECT project_id, path_key, COUNT(*), SUM(failed), SUM(not_run), MAX(completed_at) FROM session_paths WHERE counted GROUP BY 1, 2
維護       Δ(k) = Σ新增 − Σ移除；計數與最新時間都不變 ⟹ 不寫；最新時間那一列離開且沒有一樣新的進來 ⟹ 走 idx_session_paths_narrow 重查一列
所有 JSON 只在 JS 解析；verification_json 是 NULL ⟹ not_supplied；不是四種已知狀態 ⟹ not_supplied 加 invalid_json；超過 1 MiB ⟹ oversized
投影升版 ⟹ schema 升版（測試釘住）
兩張表不匯出；還原與遮蔽清空，不看存的版本；永久刪除在同一個交易清掉
```

## 必做
1. **獨立真值**：不要用提交裡的真值程式。自己用另一種寫法（例如純 SQL 或素材的真值）從 `sessions` 算兩張表，走產品自己的寫入入口跑隨機歷史至少三萬步：finalize、更正檔案清單、更正完成時間、更正驗證、作廢、還原、永久刪除 Session 與專案、匯入、專案改名與換根、直接寫壞 JSON、投影重設與部分追平。
2. **聚合**：同一片裡同一 key 又減又加；最新時間並列；一筆從 20 檔變 21 檔又變回來；file_count 用重複元素灌大；同 key 兩種拼法換代表；丟錯的那句「不得為負」有沒有正常資料走得到（走到就是整個投影永久卡住，屬 H）。
3. **片與重建**：重建中途被殺、別的行程寫入、版本較低與較高；2,000 檔的 Session 連續一百筆時一片持鎖多久（走訪與變更片都是一次一個擁有者、看時間預算）。
4. **升級**：從舊 schema 升到 77 的檔，第一次開啟、讀取、掃動；兩個行程同時開；1.7.36 的檔（schema 46）一路升上來。升級後在沒有人讀寫時投影多久變成目前。
5. **寫入成本**：起點與終點各量 finalize（5、20、200 檔）、作廢、匯入 1,000 筆的步數與時間；前景寫入不應該多做事（只有既有的佇列 trigger）。背景推進會不會讓前景寫入變慢，在 API 行程開著時量一次。
6. **查詢計畫**：三個索引各自給下一批讀者用的句子（key 明細依時間、exact 明細、narrow 最新五筆），在有與沒有 ANALYZE 時都走該索引、沒有排序器。
7. **不該留下的字**：永久刪除、作廢、遮蔽、還原之後，兩張表與略過表裡找不到該 Session 的路徑文字。
8. **測試有沒有牙齒**：自選 6 種提交說明裡沒有的錯法實際改壞（用 `timeout 120` 包起來），看哪個測試變紅。
9. 平台差異：路徑鍵依賴 Node 的 Unicode 資料；在 Node 24.24.0 與 26.15.1 上對全部 BMP 加常用補充平面字元比 `pathKey` 是否相同。不同的話列出來，並評估同一個檔被兩個版本輪流開時會怎樣。

## 已定案，不當成發現
大小寫不同的兩個檔案共用一個 key；`.`、`..` 照字面；行號與專案名前綴不去掉；超過 2,000 個檔案的 Session 不列入並標不完整；20 檔以上不進統計；還沒有讀者，不得單獨發行；`enumerate` 的 limit 參數之後會拿掉；工作量帳本在起點就是紅的（等核准）；`exact` 索引現在沒有讀者（下一批就有）；整套測試由主會話驗收。

## 必讀清單
packages/core/src/path-key.ts；packages/storage/src/projector/{session-paths,projector,sweep,maintenance,derived-tables,projections}.ts；schema-migrations.ts 的 76 與 77；三個 *-deletion-service.ts；tests/storage/session-paths*.test.ts、tests/helpers/session-paths-*.ts、tests/storage/projection-versions.test.ts。
不做前例研究：設計與前例已定案（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md），這輪只找反例。
已覆蓋（session-paths、projector 測試）：增量 = 重建、雜湊碰撞、壞 JSON、位元組上限、永久刪除、還原與遮蔽；缺：本檔第 1（獨立真值）、3、4、5、6、9 項。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己；同時在起點跑一次，說明是這次造成的還是原本就有。沒有反例就說沒有，不要湊數。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 90 分鐘內。不跑完整套件，驗收由主會話另外做。
- 不改產品檔、不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。測試檔放未追蹤檔案，全文貼進回報。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊 p24 路徑投影」：第一行「H <n> M <n> L <n>」與結論（可以合併／修後合併／停止並改設計）；每個發現的主張、位置、重現程式全文、最小修法（優先刪除或簡化）；逐項結果；## 四問（根因、同類、公式、有沒有動測試）；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（寫沿用）；## 未查。
