# 任務：匯入與專案匯出為什麼變慢，從根因修掉（雲端）

輪次：import-speed 第 1 輪｜產品改動：有

不變式範圍：單點（只讓同樣的答案少做重複的工作；檔案內容、匯入結果、錯誤訊息逐位元組不變）

共用狀態：無（不加欄位、表、快取）；不屬 Phase 2–4。

欄位讀者：不增減欄位；`git grep -nE "readInstant\(|readStoredTime\(|import_cited_sessions|SELECT \*" -- packages apps` 列出每個用到的地方。

基準：4410b8499ba3a2eacc2acfbd85e6e84495eb3290（GitHub 分支 claude/backend-redesign-1.8-b9）
分支：claude/import-speed（從基準開，只推這個分支）
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動已在基準裡，不影響。
不做前例研究：理由：是去掉重複計算，答案用窮舉與隨機比對證明不變。先前 WI：S/wi-q/wallclock-gates-1226.out。你讀不到 S/，需要的都在這裡。

## 已量到的事（獨立容器，5,000 筆合成資料，和 1.7.36 交錯各 5 輪）
| 操作 | 1.7.36 | cc89b549 | 每次多出的工作 |
| --- | --- | --- | --- |
| 匯入已存在的資料 | 887 ms | 1,083 ms | 時間欄位重新解讀約 127 ms；檔案讀取約 40 ms（原因未查）；計畫與清單檢查約 43 ms（正確性修正，保留） |
| 專案匯出 | 198 ms | 248 ms | 寫檔前多走一趟全部 Session，讀整列但只用 id 與 work_summary_json，約 50 ms |

## 式子
```
標準寫法：text = YYYY-MM-DDTHH:mm:ss.SSSZ，四位年、各欄位合法 ⟹ readInstant(text) = { instant, text }（恆等，不用換算再拼回）
匯出：每個 Session 的 work_summary_json 只讀一次、只遮蔽一次；ΔR ≤ 2 × Δ檔案列數 + 2 × ΔSession 數（現在是 3）
```

## 要做的事（每項一個提交）
1. `packages/core/src/instant.ts` 的 `readInstant`：欄位檢查通過後，已是標準寫法就直接回原字。不可另寫第二套檢查規則；整個函式能更簡單就更簡單。證明恆等：對年 0000–9999 的每一天、閏年規則、邊界時分秒，加上 100 萬個隨機字串（含看起來像但不合法的），新舊逐一比對。
2. `project-data-export-stream.ts`：前一趟只讀需要的欄位，並且不重複遮蔽。先試「一趟就做完」；做不到再退一步，寫清楚為什麼（項目列要用 Session 遮蔽後的清單，Session 列又要等其他表的遮蔽計數）。記憶體高點要量，不可因為留結果而隨資料量大增。
3. 匯入的檔案讀取多了約 40 ms：查出多讀了什麼（次數、位元組、哪個提交），能去掉就去掉；去不掉要寫出理由。
4. 匯入逐 Session 寫暫存表 `import_cited_sessions`：刻意的（省記憶體），保留；但 `tests/storage/project-data-import-work.test.ts` 的資料沒有 Knowledge，所以看不到它。補 Knowledge 列，把式子改成確切值（語句數的成長 = Session 數成長，其他一律不成長），並確認原有四個錯版仍會紅。
5. 新增專案匯出的工作量測試：語句數不隨列數變、讀取列數符合上面的式子、別的專案變大時不變、計畫裡沒有 `SCAN sessions`／`SCAN work_events`。五個錯版：多一次全表掃描、每個 Session 多一次查詢、索引失效、漏了專案過濾（這四個要紅）、每列多做序列化（這個抓不到，如實寫）。
6. 查因、不修：L 級升級後等索引建好的時間，12-25 起從 0.9–2.3 分變成 7–22 分（GitHub 的「Upgrade of a schema 46 file at tier L」紀錄）。用紀錄與程式找出是哪個提交、多做了什麼、是不是只是機器，交回結論與建議修法。

## 驗收
- 匯出檔與匯入結果：隨機資料 200 份，新舊版逐位元組相同（兩條匯入路徑、兩種策略、含非標準寫法與不合法的時間）。
- 時間：1.7.36（0c4533f3bdf522a2da1a3b12ace4909ac6e0f304）、基準、本分支三者同機交錯各至少 5 輪 × 10 次，報 p90 與中位數、處理器時間；量測時不跑別的。
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs` 都 0；core、storage、server 的 `test:coverage`；Node 24.24.0 與 26.15.1 都跑新測試。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 在基準與本分支各跑一次，不同的案例列表交回。**帳本、時間上限、規模上限一律不可改。**

## 四問（逐題有根據地回答）
根因、同類（還有哪些地方對同一個值重複解讀或重複讀整列）、公式、有沒有為了過關動測試。

## 限制
- 不開 PR、不在 GitHub 留言、不建立工作階段；只用合成資料。
- 產品文字、註解、提交說明不寫模型名稱、其他專案名稱、個人資料；提交寫明根因與成本，結尾用 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 遮蔽規則一個字都不能動；提交說明不描述遮蔽細節。
- 資源：可跑測試：這是獨立容器。

## 原則與證據
S/redesign/brief-principles.md（從根因處理、同類一起找、能用式子就用式子、不為過關動測試；每個主張附指令與輸出）；S/redesign/ruling-external-prior-art-659.md；S/redesign/ruling-p2-0-supplement.md。

## 輸出
最後一則回覆，繁體中文，標題「# 匯入匯出變慢 第一輪回報」：第一段寫結論；提交與完整 SHA；三方時間表；恆等與逐位元組比對的次數；錯版表；第 6 項的查因；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
