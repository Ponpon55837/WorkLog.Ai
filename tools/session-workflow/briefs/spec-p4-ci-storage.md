# 核心接上全部功能後，Node 26 storage 的 15 個非登記紅燈（#659）

提交 c69eb4e8cd85d59cefd1b2cd6eea93ba05acb2b7，10,956 過、18 紅，其中 3 個是登記（call-sites、query-contract-inventory 兩題），合併後處理。負責：匯入選擇（claude/p4-import-stack）；第 2 組和主幹對齊。

| 組 | 測試 | 錯誤 | 先看什麼 |
|---|---|---|---|
| 1 | stack-histories 5 個種子（7000、7001、7002、7003、7005）、stack-deletion-counts 1 | no such column: status_overridden（exportRows，project-data-export.ts:375） | 測試用新的匯出程式讀舊格式的庫。確認產品不會在沒升級的庫匯出；若只有測試這樣做，改測試造舊檔的方式，用舊格式自己的欄位 |
| 2 | knowledge-page-request-upgrade 2 個（bundle、stream） | 舊檔匯進已回答過的庫，changed 應為 false 卻是 true | 很可能是產品問題。另一個檢查也看到：兩台內容相同時選「較新者優先」，知識頁仍會被寫。找出讀檔前後不同的欄位；不變式＝庫裡合法的舊列匯出再讀進來內容相同，沒有新內容就不寫 |
| 3 | voided-content-answers 6 個 | 只新增時 reasons 應有一筆，得到 undefined | 判斷是「原本的衝突提示現在改成問使用者」（測試要改看問題），還是提示不見了（產品要修）。給一個最小例子的前後畫面文字 |
| 4 | stack-interface-reads 1 個 | walk_seq … vv are assigned by the database | 測試直接寫表，跟上核心的觸發器即可 |

每組寫：產品或測試、根因、最小修正。改期望值要說明規則哪裡變了。第 2 組若根因在 importedForm，由主幹修，你只給證據與紅測試。
規則模型：無新規則（不改匯入、合併、先後的判斷；第 3 組若需要改規則，停下回報）
