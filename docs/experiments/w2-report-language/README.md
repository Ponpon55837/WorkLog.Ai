# 基本報告的 Markdown 跟隨介面語言（#626）：規格與原型

基準 `6132d54dc06164c3b3de9e9937503ad32c00eedb`。沒有改產品。

## 式子

```
L(REST)  = ?locale ?? 語言標頭 ?? 記錄的語言 ?? 系統語言          今天就是這樣，不改
L(MCP)   = zh-TW                                                  今天就是這樣，不改
風險     = [(code, sourceSessionIds)]，筆數 = |sourceSessionIds|    從列出的 Session 算出
證據文字 = f(kind, 該筆 Session, L)                                從事實算出，不從已寫好的文字反查
markdown(report, L) = lines(TEXT[L], inLanguage(report, 風險, L))
inLanguage(report, 風險, zh-TW) = report                          所以繁體中文逐位元組不變
json(report)        = 不經過 inLanguage                           所以 JSON 的欄位名稱與固定文字不變
搜尋證據            = 對原本保存的文字比對，再換語言                 所以兩種語言留下同一批證據
```

不變式：同一份報告，兩種語言逐行的形狀、日期、數字、使用者文字與編號相同；英文版除了使用者文字以外沒有中文字或全形標點。

## 現況

- 語言已經傳到 `ReportReadService.exportReport`（`report-service.ts:741`）。網頁的預覽與下載都帶 `locale`（`reports.ts:93-95`），切換語言會關掉舊預覽（`ReportCopyButton.vue` 的 watch）。
- 期間摘要與篩選註記已經有英文。
- 還缺最後一步：`toMarkdown`（`report-builder.ts:38`）沒有語言參數，固定文字全是中文。風險與證據的文字在 `report-service.ts`、`report-source-evidence.ts` 先寫成中文。今天的英文匯出因此中英混雜。

## 最小的改法

不加欄位、表、索引、設定或查詢參數。

| 位置 | 改什麼 |
| --- | --- |
| `report-summary-text.ts` | 加入 `text.mjs` 的文字，每個 key 的中英文放在一起；缺一種語言，型別檢查就失敗 |
| `report-service.ts` 的風險 | 先算 `(code, sourceSessionIds)`，再用文字表寫成中文；`readReport` 把這份事實一起回給 `exportReport`（和今天的 `range` 相同做法） |
| `report-source-evidence.ts` | 標籤與說明改由 `f(kind, session, L)` 產生，建立時固定用 zh-TW |
| `report-builder.ts` | `toMarkdown(report, risks, language, note)`；不留寫死的文字或標點 |
| REST、MCP、網頁 | 程式不用改 |

- **讀取路徑、索引、預算**：不變，沒有新 SQL。語言只在資料讀完後使用。
- **沒查完的情況**：本期或上一期超過 200 筆的提醒、「顯示 N／共 M」、「另有 N 筆未列出」，兩種語言都要有。
- **錯誤與空結果**：`skipped`、日期錯誤照舊，不經過文字表。每個空清單各有一句中英文。
- **檔名**：不含固定的中文字，不變。

## 怎麼跑

先 `pnpm build`（只有後兩個需要），在 repo 根目錄執行。

| 指令 | 證明什麼 | 結果 |
| --- | --- | --- |
| `node docs/experiments/w2-report-language/run-model.mjs [份數] [seed]` | 隨機報告的兩種語言都符合真值；JSON 不變；搜尋留下同一批證據；拿掉來源編號只影響結尾 | 5,000 份，0 不符 |
| `node docs/experiments/w2-report-language/run-mutants.mjs` | 16 個錯版都變紅 | 0 個漏抓 |
| `node docs/experiments/w2-report-language/run-product.mjs [歷史數] [seed]` | 用正式 store 寫隨機歷史：中文逐位元組相同、推得的風險與證據等於產品的、英文符合真值 | 350 段歷史、1,400 次匯出，0 不符；產品今天的英文匯出 0 次符合 |
| `node docs/experiments/w2-report-language/run-cost.mjs <筆數>` | 計數 | 見下表；20,000 筆約 1.5 分鐘，時間都花在建資料 |

`truth.mjs` 不匯入原型或產品。使用者文字帶有標記，拿掉後剩下的就是程式自己的字。`worlds.mjs` 的使用者文字故意和固定文字一模一樣，例如標題就叫「期間摘要」。

## 成本

| 筆數、期間 | 讀取 | executions | rows | bytes | vmSteps |
| --- | --- | ---: | ---: | ---: | ---: |
| 1,000、週 | 報告頁 | 18 | 84 | 14,237 | 25,068 |
| 1,000、週 | 匯出 | 15 | 83 | 14,194 | 25,032 |
| 1,000、年 | 報告頁 | 18 | 1,606 | 171,701 | 231,818 |
| 1,000、年 | 匯出 | 15 | 1,605 | 171,658 | 231,782 |
| 20,000、週 | 報告頁 | 18 | 991 | 153,116 | 466,641 |
| 20,000、週 | 匯出 | 15 | 990 | 153,073 | 466,605 |
| 20,000、年 | 報告頁 | 18 | 20,606 | 780,901 | 4,193,318 |
| 20,000、年 | 匯出 | 15 | 20,605 | 780,858 | 4,193,282 |

匯出的數字兩種語言相同，換語言這一步的四項都是 0。最多列出 200 筆，所以輸出大小有上限：20,000 筆的年報，中文 87,788 bytes，英文 86,276 bytes。

## 給實作者的邊界

1. 使用者文字和固定文字完全相同時不能被翻譯，所以不可以對成品做取代，也不可以用文字反查。
2. `verification.summary` 有值時照抄，沒有值才用固定句子；`gaps` 的筆數接在後面。
3. 先篩選證據再換語言。改成搜尋換過語言的文字，兩種語言的筆數就會不同。
4. 有篩選時 `report.evidence` 可能沒有 handoff。「Handoff snapshot 未保存」要用 `snapshotsBySession` 算，不能從篩選後的證據推。
5. 匯出回應裡的 `report` 和 JSON 檔都保持原樣，只有 `content` 換語言。
6. 日期一律 `YYYY-MM-DD`，時間照原值；不用各語言的日期格式。
7. 英文要處理單複數（1 Session／2 Sessions），也不能留下全形括號、逗號、冒號。
8. MCP 的 `work_export_report` 固定 zh-TW，`tests/mcp/report-language.test.ts` 會守住。
9. `tests/storage/report-export-filter.test.ts` 的 `sourceSection` 用中文標題切英文報告。英文標題出現後，3 個案例會紅，要讓它依語言找標題；斷言不用改。
10. 來源編號的輸出集中在一個函式，兩種報告都呼叫它。

## 提交切法

1. 風險與證據改由事實加文字表產生。輸出完全不變。
2. `toMarkdown` 接語言，加入英文文字、測試、`rest-api.md`、`user-guide.md` 與 `CHANGELOG.md`。完成 #626。
3. 呈現版的 `labels` 併入同一張表，來源編號集中到一個函式。輸出完全不變。
4. （待裁定）報告頁的風險、熱點與證據文字也跟隨語言；JSON 匯出維持原樣。
5. （待裁定）「複製給 Agent」的用量文字改用 `context.language`，不再看瀏覽器的 `Accept-Language`。
