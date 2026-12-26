# 任務：Agent 連到舊版資料庫時怎麼處理、重複的檢查要不要移除、三個時間上限怎麼定（顧問，雲端，只寫報告）

輪次：old-db-and-ci-advice 第 1 輪｜產品改動：無

不變式範圍：單點（理由：三個獨立的取捨題，只給建議）

共用狀態：無（只讀與在容器內實測）；不屬 Phase 2–4

基準：cc89b54963ca9b7dbfde7ec50200a6e54b77fdeb
欄位讀者：不改資料表；引用欄位時用 `git grep -nE "SELECT \*" -- packages/storage/src` 核對。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動都已在基準裡，不影響。
前例與研究：S/redesign/research-mcp-old-database.md（重點抄在下面，你讀不到 S/）。
WI：S/wi-q/issue-census-1226.out

## 必讀清單
1. `gh api repos/Ponpon55837/WorkLog.Ai/issues/666`、677、702、703 與全部留言（分頁讀完）。
2. `git show 6d8d520f:tests/issue-census-core/upgrade-and-backup.test.ts` 的 #666、`workflows.test.ts` 的 #702。
3. 基準的 packages/storage/src/database-initialization.ts、apps/mcp/src、apps/desktop 的升級詢問、.github/workflows/ci.yml。

## 題一：Agent（MCP）連到舊版資料庫
現況（實測）：先寫一份備份，再直接升級，然後照常回答；桌面 App 則先取得使用者同意。原本的驗收寫「MCP 不自行升級，只回需要升級」。1.8.0 是每個人都要升級一次的版本。
使用者的已知事實：都是用正式發行版，主要用 Claude Desktop；不需要為沒有人在用的舊用法做相容；資料正確性最優先；1.8.0 會移除外掛，之後由 App 與 MCP 設定負責。
比較三個選項：甲、維持現狀；乙、只回「需要升級」並說明怎麼做；丙、維持自動升級，但第一次回答時明確說「剛升級、備份在哪」。每個選項實測或讀碼回答：
1. 只裝 MCP、沒裝 App 的人會怎樣；App 正開著、舊版 App 還在跑、兩個 MCP 同時啟動時會怎樣。
2. 升級要多久（M 級實測），Agent 的連線會不會先逾時；逾時後的狀態是什麼。
3. 升級失敗或被殺時資料是否安全；和備份身分設計（#676，另外進行中）會不會互相影響。
4. 使用者看不看得到發生了什麼；舊版程式之後打不開新資料庫時，訊息是否清楚。
5. 各自要改多少、風險、之後反悔的代價。
前例：notmuch 第一次執行自動升級並先備份，有使用者抱怨沒被詢問（https://notmuchmail.org/pipermail/notmuch/2014/017698.html、https://notmuchmail.org/pipermail/notmuch/2014/017557.html）；Open WebUI、Langflow 啟動時自動升級；Calista 預設要明確下指令（https://mhallum.github.io/calista/dev/adr/0004-schema-migrations）。這些只讀過搜尋摘要，能讀原文就核對，讀不到就寫明。

## 題二：`Storage, server, MCP (Node 24.24.0)` 這條檢查要不要移除
盤點說它跑的內容，Ubuntu 的主要檢查已在同一個 Node 版本全部跑過。請逐項核對測試檔清單、環境變數、平行度、資料庫設定是否真的完全涵蓋；列出移除後會漏的任何一項（沒有就寫沒有）；看最近 60 次有沒有只有它紅的紀錄；算出省下的機器時間；確認 main 與整合分支的必要檢查、合併腳本與發布流程有沒有依賴它的名稱。

## 題三：三個用時間判斷速度的上限
實測與盤點在 `git show origin/claude/exit-gate-scripts:tools/gate-cloud/rep-wallclock-gates.md`，先讀完；程式在 claude/wallclock-gates（139f664373b73352fae32c169d61e4256ea52d18）。新的工作量測試已決定採用。要你判斷的是現有上限：
1. 匯入與預覽 1,500 毫秒：維持、改成同一次執行內的比值、改用固定的合成工作當分母、或改看處理器時間。純 JavaScript 變慢目前只有時間抓得到，不能留洞。每個選項用 GitHub 上既有的檢查紀錄回算：過去會誤報幾次、會漏掉哪些錯版。
2. 專案匯出 360 毫秒：同上，並補匯出的工作量判準與至少 3 種錯版。
3. L 級升級 75 分鐘：最近最長 71.8 分。逾時只管卡住、速度改看工作量，合不合理；數字怎麼從資料算出來。
4. 匯入在慢機器上真的變慢了（約 1,340 升到 1,470–1,590）：在同一台機器量 1.7.36 與基準，說明多做了什麼、合不合理。
每個上限給一個明確建議值或式子，附算法；不要給「先觀察」。

## 四問
根因、同類、公式、有沒有為了過關動測試，逐題有根據地回答。

## 參考資料對照
每個前例寫相同點與不同點，附網址。

## 主張分級
每個主張標「實測」「讀碼」「推論」。

## 反例嘗試
每題至少三個試圖推翻自己建議的例子與結果。

## 限制
不改產品、不推送、不在 GitHub 留言、不建立工作階段；只用合成資料；GitHub 只讀 Ponpon55837/WorkLog.Ai；外部查詢不帶專案名稱。時間 100 分鐘內。
資源：可跑測試：這是獨立容器。

## 原則與證據
S/redesign/brief-principles.md；S/redesign/ruling-external-prior-art-659.md；S/redesign/ruling-p2-0-supplement.md。從根因處理、同類一起找、能用式子就用式子、不疊床架屋。

## 輸出
最後一則回覆，繁體中文，標題「# 舊版資料庫、重複檢查與時間上限 顧問意見」：三題各一段白話結論（給不懂技術細節的人看得懂）與一張選項比較表（對使用者的影響、風險、要改多少）；建議與理由；「## 四問」「## 同類」「## 參考資料對照」「## 主張分級」「## 反例嘗試」「## 前例搜尋紀錄」「## 未查」。
