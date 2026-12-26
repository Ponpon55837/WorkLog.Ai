# 規則分岔 獨立紅隊報告

**H 1 M 2 L 5**。程式可以疊到 phase3-stack，但 H1 決定前不要發行。

設計結論：H 1 M 1

- 基準是 `0e189601`，用 Node 26.15.1（SHA256 已核對），在獨立副本測試。原工作目錄沒有改動，也沒有推任何分支。
- 式子在單機上成立，裁決不會改到任何規則列。
- 問題在兩台電腦：「都保留」記在 p 的歷程，「只留一條」只是規則列的狀態。兩種裁決從不互相比較，也不會提醒。

## 發現

### 重現方式
把下面三段貼進 `tests/storage/knowledge-forks.test.ts` 最後一個 `});` 之前。三段都寫成期望的行為，目前三段都紅（`3 failed | 23 skipped`）。

```ts
const pause = () => { const at = Date.now(); while (Date.now() < at + 3); };
it("RT H1a", () => {
  const [a, b] = [machine(), machine()];
  const p = record(a, "P"), x = record(a, "X", p), y = record(a, "Y", p);
  carry(a, b); pause();
  setStatus(b, y, "archived"); pause();
  keep(a, p, [x, y]); pause();          // 較晚的裁決
  carry(b, a);
  expect(activeRules(a)).toContainEqual([y, "active"]);
});
it("RT H1b", () => {
  const [a, b] = [machine(), machine()];
  const p = record(a, "P"), x = record(a, "X", p), y = record(a, "Y", p);
  carry(a, b); pause();
  setStatus(a, y, "archived"); setStatus(b, x, "archived");
  carry(a, b); carry(b, a);
  expect([activeRules(a).length, forkReminders(a).length]).not.toEqual([0, 0]);
});
it("RT M1", () => {
  const m = machine();
  const p = record(m, "P"), a = record(m, "A", p), b = record(m, "B", p);
  const a1 = record(m, "A1", a), a2 = record(m, "A2", a);
  keep(m, p, [a1, a2, b]);
  expect(forkReminders(m)).toEqual([]);
});
```
```sh
pnpm --filter @work-intelligence/storage exec vitest run --root ../.. \
  --config packages/storage/vitest.config.ts tests/storage/knowledge-forks.test.ts -t RT
```

### H1（設計）兩台電腦裁決相反時，匯入無聲選了一邊
- **a. 較晚的「都保留」輸給較早的封存。** B 先封存 Y，A 之後按「都保留」。用 `newer-wins` 匯入後，兩台的 Y 都是封存。結果是 `updates 1、forks 0、conflicts []、reminders 0`。「都保留」不動 Y 的 `updated_at`，所以永遠輸。
- **b. 兩台各封存對方那條。** 互相匯入後，X、Y、P 全部封存，有效規則 0 條，提醒 0 則。
- **影響：** Agent 讀不到使用者說過要保留的規則，而且沒人被告知。規則還在，可以手動恢復。
- **嚴重度的依據：** b 在 `0c1a802c` 就會發生，不是這次的退步；a 是有了「都保留」才出現。我把「衝突交由使用者裁決」解讀為也包含裁決之間的衝突。若使用者認定維持「較新狀態優先」即可，本項降為 M。
- **模型為什麼沒抓到：** `fork-model.mjs` 的 F5 用 `told` 放行「來源的封存比較新」，而模型裡的「都保留」沒有時間。
- **最小改法：** 在 `forksOpenedBy` 同一處，用匯入前後的狀態算出兩種情況並列為衝突：
  - 匯入會封存的規則，屬於本機一次「都保留」涵蓋的分支。
  - p 在匯入前有有效規則，匯入後一條都沒有。
  - 反方向（匯入檔帶來「都保留」，本機已封存）也要算。
  - 不要改規則的 `updated_at`，那會蓋掉別台的內文修改。

### M1（設計）巢狀分岔：看過全部並都保留後，還會再問其中一部分
- **結果：** P 的「都保留」送出 A1、A2、B 並被接受，之後仍留下 A 的提醒（A1 對 A2）。
- **原因：** 完全符合現行式子，但歷程只存 P 的分支 ID，丟掉了「三條都看過」這件事。
- **最小改法：** 在同一個交易裡，對 P 底下每個未裁決的分岔也各寫一筆裁決。它們的規則必然是送來清單的子集。

### M2 測試缺口：我寫的 21 種錯版有 11 種沒被抓到
每種跑四個檔：`knowledge-forks.test.ts`、`knowledge-forks-random.test.ts`（預設 4 段）、MCP 與 REST 的 `knowledge-fork.test.ts`（MCP 另加回條上限測試）。沒改的對照組全綠。

| 沒抓到的錯版 | 該補的斷言 |
| --- | --- |
| 暫停的專案也列提醒 | 暫停時提醒為 0 |
| `total` 不含上層分岔 | 巢狀案例驗 `total`（隨機歷史第 11、13 段抓得到，平常不跑） |
| `sourceId` 給最遠的分岔 | 巢狀案例驗 `sourceId` |
| 提醒時間取最舊的規則 | 驗 `updatedAt` |
| 分岔提醒排到最後 | 驗排序 |
| GET fork 只給前 2 條全文 | 用 3 條以上的規則 |
| 跨專案的取代也算 | 放一筆跨專案的關係 |
| context 省略清單丟掉標示 | 預算不足時驗 `forked` |
| context 降級時丟掉有標示的那筆 | 同上 |
| 裁決的歷程沒有 `before` | 驗歷程列 |
| 裁決改到規則的 `updated_at` | 裁決前後整列相等 |

最後一項最要緊：它守的是「裁決不改規則」。

抓到的 10 種：
- 標示不往上走
- SQL 要三條以上才讀
- 專案慣例、已存的相似項目、檔案歷史、圖路徑、MCP 回條、精簡清單沒有標示（6 種）
- 只有一條有效規則也接受
- `count` 封頂為 3

### L
1. **REST 上限比儲存層小。**
   - `ruleIds` 最多 1,000 筆，1,001 筆被 schema 拒絕。
   - ID 最長 200 字元，但匯入接受到 300；250 字元的匯入成功，`keep` 和 `PATCH` 都拒絕，所以這種提醒從 REST 無法結案。
   - 25 條規則時只回 20 條全文，卻接受 25 條的裁決。
   - 改法：ID 改用 `storedRecordIdSchema`，回應標明全文未列完。
2. **巢狀分岔的清單成本是平方。** `openForks` 在 4,000 層時 4.3 秒，行程 RSS 632 MB。每個分岔都展開全部後代；提醒只需要 3 個名字，但版本比對用到全部 ID，改法要一起處理。
3. **一列壞掉的裁決歷程會讓讀取整個失敗。** `after_json` 不是合法 JSON 時，讀單筆丟出 `malformed JSON`。我是直接改資料庫造成的。改法：`KEPT_SQL` 加 `json_valid`，壞的當作沒有裁決。
4. **疊合時會退回一個修正。** 見「疊到 phase3-stack」。
5. **都保留之後直接改內文，不會再問。** X 改成與 Y 相反也沒有提醒。文件只寫了「改版不再問」，沒有寫直接編輯，應補一句。

## 成本
毫秒是 1 到 5 次的中位數，列數是 SQL 回傳的列。

| 情境 | 一頁標示 | 全部分岔 | 寫入後的待處理清單 |
| --- | --- | --- | --- |
| 20,000 筆，0 組 | 0.7 ms／60 列 | 13.8 ms／4,000 列 | 17.3 ms |
| 1 組 | 0.4 ms／60 列 | 13.2 ms／4,003 列 | 16.0 ms |
| 10 組 | 0.6 ms／60 列 | 11.9 ms／4,030 列 | 16.0 ms |
| 1,000 組 | 0.4 ms／60 列 | 16.3 ms／7,000 列 | 23.9 ms |
| 一條被取代 1,000 次 | 3.9 ms／1,001 列 | 4.9 ms／2,003 列 | 5.1 ms |
| 取代鏈 10,000 層 | 66.1 ms／10,002 列 | 28.2 ms／10,006 列 | 42.6 ms |

跟總數成長的地方：
- **匯入規劃：** 讀整個專案。只寫一列時，1,000 筆是 12.9 ms，20,000 筆是 109.4 ms。
- **分岔清單：** 跟「被取代兩次以上的項目數」成長，已裁決或已封存的也算。
- **標示：** 跟家族大小與裁決次數成長。1,001 個分支加 300 次裁決是 42.9 ms。

## 出口
我用 `git grep` 重列所有讀 `knowledge` 的 SQL，沒有找到第三類漏標的出口。

| 出口 | 處理 |
| --- | --- |
| 清單、recall、context、Session 詳情、寫入回應 | 都經過 `withKnowledgeTrustMany` 或它的單筆版本，有標示 |
| 只列標題的讀取 | 各自呼叫 `forkMarks`，有標示 |
| 恢復被拒的錯誤、409 | 只給 ID |
| 報告 | 只有 `knowledge_id`，沒有標題 |
| 匯入預覽的衝突 | 只有 ID 和原因 |
| 時間軸、歷程快照 | 沒標，測試已列為「當時的樣子」，我同意 |
| 匯出檔 | 原始資料列，取代關係與裁決都在裡面 |

REST 掃描測試只掃 GET 和 finalize；其他寫入回應我只讀了程式，沒有實測。

## 疊到 phase3-stack
基準 `0c1a802c` 不在該分支上，所以我用它當合併基底模擬搬移：

`git merge-tree --write-tree --name-only --merge-base=0c1a802c origin/claude/phase3-stack 0e189601`

**衝突檔 8 個：**
- `CHANGELOG.md`
- `docs/mcp-tools.md`
- `docs/rest-api.md`
- `docs/releases/1.8.0-notes.md`
- `packages/storage/src/agent-review-service.ts`
- `packages/storage/src/knowledge-service.ts`
- `packages/storage/src/project-data-transfer.ts`
- `tests/mcp/item-receipt-bound.test.ts`

直接用一般 merge 會有更多衝突檔，因為兩邊各有一份改寫過的前置提交。

**語意衝突：**
- **衝突 ID 的截斷（L4）：** 該分支改用 `sliceWholeCharacters`，這裡把同一段搬進 `conflictReport` 仍用 `.slice`。照搬會退回切半個字元的行為，要手動改。
- **匯入收尾：** 該分支用 `doubtedConventions` 取代 `reversedConfirmations`。兩份結果要並存，舊的那份要拿掉。
- **同一個提醒：** 沒有衝突，`attention-service.ts` 自動合併。
- **同一個快取：** 沒有衝突，該分支只多了參數與 `currentRevision()`。
- **該分支新增的 context 標題出口：** 會經過 `staleFlags`，自動帶標示。

解完程式與測試的衝突後，儲存層型別檢查通過。四個儲存層測試檔 98 個、MCP 15 個、REST 4 個全綠。文件衝突沒有解。

## 四問
1. **是不是從根因處理？** 單機是，全部由取代關係與歷程算出，沒有另存狀態。兩台電腦不是：兩種裁決存在不同地方（H1）。
2. **同類有沒有一起找過？** 有，出口與找圈都找過，見「同類」。
3. **能不能改成公式？** 分岔判斷已經是。邊界：
   - 空：全部封存時 0 則。
   - 單一：恢復一條時 0 則，也拒絕裁決。
   - 全部：兩條都恢復時 1 則。
   - 極大：見成本。
   - 缺的是「裁決互相矛盾」這條式子。
4. **有沒有為了過關動測試？** 沒有看到。改掉的期望值有兩類：回條上限 965→979、946→960，差 14 字元，正好是多出的 `"forked":true,`；快取數 6→7，並補了一列案例。

## 同類
```sh
git grep -nE "(FROM|JOIN) knowledge\b|sqlite_autoindex_knowledge_[12]|\"idx_knowledge_|knowledgeColumns\(" -- 'packages/*/src/*' 'apps/*/src/*'
git grep -nE "forkMarks|forkMarksOf|withForks|withForkMarks" -- 'packages/storage/src/*'
git grep -n "onCircle" -- 'packages/storage/src/*'
```
- **讀取點：** 逐一對過會輸出標題或內文的，結果在「出口」。其餘是計數、刪除、索引或只取 ID。
- **找圈：** 只剩 `onCircle` 一份，匯入封存與分岔共用，重複的那套確實刪了。`orderKnowledgeRows` 另有一段沿鏈往上走，但算的是深度，不是重複。

## 規則層級

| 規則 | 層級 | 為什麼不能再往上 |
| --- | --- | --- |
| 有效取代、分支、分岔 | 數學式 | 已在最上層 |
| 接受「都保留」 | 數學式（集合相等） | 已在最上層 |
| 提醒是否再出現 | 數學式（子集合） | 已在最上層 |
| 匯入預覽的筆數 | 數學式（前後差集） | 已在最上層 |
| 找圈 | 演算法（單一後繼走訪，O(n)） | 要走過關係才知道 |
| 後代的有效規則 | 演算法（前序走訪加區間，O(n log n)） | 式子的計算方法 |
| 標示最多 3 個、全文 20 條 | 程式常數 | 顯示上限，沒有可推導的來源 |
| 兩台裁決相反 | **沒有規則** | H1 |

## 主張分級
- **實測：** H1、M1、M2、L1、L2、L3、L5、成本、試併結果、裁決前後規則列完全相同。
- **讀程式：** 出口表中的寫入回應與匯出檔、L4、找圈只剩一份、模型的 F5 放行。
- **推論：** H1 的嚴重度。

## 反例嘗試
打不中的：
- 全部封存、恢復一條、再恢復第二條：0、0、1 則，正確。
- 恢復 P 之後再恢復 X：P 自動封存。
- 裁決後再匯入舊檔：不再問。歷程亂序：不再問。歷程缺漏：會再問，方向安全。
- 手改成圈（P 和 X 互相取代）：匯入列為依賴衝突，一筆都不寫。
- `merge` 策略的 H1a：A 保留兩條，衝突也有列出，但 B 仍是封存，兩台不一致。
- 兩個連線：用舊清單裁決被拒，並回傳目前清單；兩邊先後裁決，第二次是 `duplicate: true`。
- 匯入的標題含假金鑰：提醒顯示 `[REDACTED:github_token]`。
- 直接寫進資料庫、未遮蔽的舊標題會原樣出現在提醒裡，但既有的歷程讀取也一樣，不算這次的問題。
- 作廢或刪除來源 Session：讀過實作者的測試並重跑通過，沒有另外攻擊。

## 與前例的差異
- **[CouchDB](https://docs.couchdb.org/en/latest/replication/conflicts.html)：** 衝突是版本樹上的多個葉節點，解決方式是刪掉其他分支，與這裡的分支概念相近。它會挑一個勝出版本，一般讀取看不出衝突；這裡兩條都有效且都標示，更符合使用者裁決。
- **[多值暫存器](https://arxiv.org/pdf/1806.10254)：** 並行寫入的值都保留，之後看過全部的寫入才蓋掉它們。這裡的規則列做到了，裁決沒有，這就是 H1。
- **[並行新增與移除](https://pl.cs.uni-kl.de/homepage/teaching/ss19/progdist/slides/08_crdt.pdf)：** 選項是新增優先、移除優先，或交給使用者。H1 目前等於「封存優先」，但沒有寫明。
- **法規的後法優先：** 直接選較新的一條，正是使用者否決的做法。

## 前例搜尋紀錄
- 查詢：CRDT multi-value register concurrent writes keep both values remove-wins vs add-wins semantics conflict surfaced to application｜領域：分散式資料型別
- 查詢：CouchDB conflicting revisions leaf revisions deleted branch resolve conflict _conflicts winning revision documentation｜領域：文件資料庫複寫
- 查詢：legal ontology norm superseded by two amendments conflicting versions consolidation lex posterior temporal version tree｜領域：法規資訊學（沒有找到兩個修正案互相衝突的直接案例）

我只看了搜尋結果的摘要，沒有逐篇讀原文。

## 未查
- 沒有跑整套測試；沒重跑實作者的 36 種錯版、模型與 160 段隨機歷史。
- 我的錯版只跑上述四個分岔測試檔，其他測試是否抓得到沒有驗證。
- 併發只測了同一行程內兩個連線先後操作，沒有測兩個行程真正同時寫入。
- 三台電腦只重跑了隨機測試，沒有另寫三台的攻擊。
- 沒看網頁畫面，也沒測 Windows、macOS 和 Node 24。
- 沒有測舊版程式讀取含裁決的匯出檔。

```inv
基準：0e18960147132f535b0a3206cdffdaee3b69dab4
git diff --stat 0c1a802cfbc95d834b0de2952a8afa8bc3e7316d..0e18960147132f535b0a3206cdffdaee3b69dab4
git grep -nE "(FROM|JOIN) knowledge\b|sqlite_autoindex_knowledge_[12]|\"idx_knowledge_|knowledgeColumns\(" 0e18960147132f535b0a3206cdffdaee3b69dab4 -- 'packages/*/src/*' 'apps/*/src/*'
git grep -nE "forkMarks|forkMarksOf|withForks|withForkMarks" 0e18960147132f535b0a3206cdffdaee3b69dab4 -- 'packages/storage/src/*'
git grep -n "onCircle" 0e18960147132f535b0a3206cdffdaee3b69dab4 -- 'packages/storage/src/*'
git grep -n "told" 0e18960147132f535b0a3206cdffdaee3b69dab4 -- docs/experiments/knowledge-forks/fork-model.mjs
git merge-tree --write-tree --name-only --merge-base=0c1a802cfbc95d834b0de2952a8afa8bc3e7316d 952eee9640766666e64f823497546cbed65083ec 0e18960147132f535b0a3206cdffdaee3b69dab4
```

需要使用者決定：兩台電腦對同一組規則裁決相反時，匯入要列為衝突再問，還是維持較新的狀態優先？
