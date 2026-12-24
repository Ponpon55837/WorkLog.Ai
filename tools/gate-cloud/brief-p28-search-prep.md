# 任務：搜尋索引的前置整理（#659，P2-8.1a，雲端）

輪次：p28-search-prep 第 1 輪｜產品改動：有

不變式範圍：單點（不改 schema、不改索引內容與寫入時機；只把「一份文件該有哪些列」抽成純函式，並固定同分的先後）

共用狀態：無（同一條連線、同一個交易裡的重新安排）
欄位讀者：回應形狀不變；用 `git grep -nE "search_(chunks|paths|fts|dirty)|loadSession|loadKnowledge|SELECT \*" -- packages apps tests` 列出 search_* 的讀寫者。

基準：0fb1f0a5a959cb54a300283532cd54bef753fe05
分支：claude/p28-search-prep（從 origin/claude/exit-read-gate-r2 的上述提交開）。
**同時進行中**：檔案歷史（file-history-service.ts、query-contract.ts、context 的提示）與熱點（hotspot-repository.ts、報告的熱點、網頁熱點）由別人在同一個基準上改。不要動那些檔案。

盤點處置：C2 的變動是同時進行的檔案歷史實作造成的，本任務不碰那些檔；W1、W2、W6、W8、W9、N1 的變動是第一階段出口與變更佇列造成的寫入點增減；本任務不改寫入點，不影響。

## 背景與根因
之後搜尋索引會變成投影框架上的一份普通投影：框架呼叫 `derive(文件) → 該有的列`，自己比對、寫入、重建。今天 search-repository.ts 把「讀事實、切塊、算權重、寫入」混在一起，又沒有任何東西守住「哪些文字欄有被索引」，所以 #527 那種漏欄位只能靠人發現；另外同分的結果靠插入順序決定，重建一次先後就可能變。

## 規格（三個提交，每個自己能建置、過型別、相關測試全綠）
1. **純函式**：`loadSession`、`loadKnowledge` 改成只讀事實、只回傳列（區塊列與路徑列）的函式，不寫入、不碰索引表；現行的寫入路徑改呼叫它們。索引的內容、寫入順序、寫入次數一個都不能變。
2. **欄位完整與切詞指紋**
```
文字欄(descriptor 的 sessions、work_events、raw_snapshots、knowledge、knowledge_pages) = 已索引 ⊎ 不索引（各附一句原因）
```
   一份常數列出已索引的欄（同時是切塊順序與權重的來源，不要另寫一份）與不索引的欄；測試由 descriptor 算出全部文字欄，斷言等式。`verification_json` 的 `gaps` 現在沒有索引：先列在「不索引」並註明 #527 之後加，不在本批加。再加一個指紋測試：對一組固定字串（中、日、英、路徑、版本號、錯誤訊息）的切詞輸出、欄位清單、權重取雜湊，和釘住的值比；註解寫明改了這些就要升投影版本。
3. **同分的先後**：最後兩個排序鍵改成 `(doc_type, doc_id)`，位元組序，答案變成事實的函式，與重建次數無關。所有取前 N 的地方都要一致（SQL 與 JS）。`matchedPaths` 同樣強時舉的例子也固定：路徑的位元組序。只有同分同日期的先後會變。

不做：投影、migration、刪舊觸發器、#527 的欄位、段尾表、三字元索引、任何新的長度上限。

### 必測（每項後面是抓它的錯版）
- 改前改後索引完全相同：隨機資料（含作廢、壞 JSON、超長文字、只差大小寫的路徑）走產品寫入入口，比 search_chunks、search_paths 全部列與 fts5vocab ← 漏欄位；切塊順序變了。
- 欄位等式 ← descriptor 加一個文字欄沒登記；清單多列一個不存在的欄。
- 指紋 ← 改一個權重；改切詞規則。
- 同分：同樣內容以不同順序寫入、重建一次、重建兩次，答案的順序都相同 ← 只排到日期。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs` 通過；新測試；search、recall、context、knowledge-search、redaction、deletion、backup 相關 storage 測試；apps/mcp、apps/server 測試各一次；`pnpm test:retrieval-quality` 的 hit@5 與 MRR 不低於基準（附兩邊數字）。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work` 與 `node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M` 各一次，**不改帳本與登記檔**：數字列「案例、欄位、舊 → 新」（基準本身就紅，先在基準跑一次區分），等價差異逐筆確認只有同分的先後。
- 每個錯版實際改壞一次（不提交），用 `timeout 120` 包起來、單獨跑（`-t`），附變紅的斷言；結束後確認沒有留下測試行程。
- 提交訊息說明式子與成本，寫 `#659`，不寫模型名稱。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。之後的投影長什麼樣可看原型：`git show origin/claude/p28-search:docs/experiments/p28-search/README.md`。
設計紅隊：S/redesign/rt-p28-design-disposition.md。
依據：S/redesign/ruling-p28-search.md、S/redesign/advice-p28-search.md、S/redesign/advice-p2-design-v2.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；前例 S/redesign/research-p2-path-ranking.md；盤點 S/redesign/research-p2-prestart-inventory.md；工作記錄查詢 S/wi-q/s-p28.out。
第二階段對照：
- 路徑排名的完整先後：已覆蓋（path cases 等價測試）
- 索引欄位完整、同分先後與重建無關：缺（本批）

## 資源與固定規則
- 資源：可跑測試。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 不改 `work-baseline.json`、`expected-differences.json` 等凍結檔，不改 migration。只推 `claude/p28-search-prep`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。任務書與程式現況衝突時停下回報。

## 輸出
最後一則回覆，繁體中文，標題「# 搜尋前置整理 回報」：起訖 SHA；做了什麼；公開介面全文；不索引的欄與原因全表；等價差異與帳本「舊 → 新」；實際輸出；每個錯版的變紅證據；要主會話裁定的；根因；## 四問；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用就寫沿用）；## 未查。
