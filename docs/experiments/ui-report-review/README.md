# 段落複查（#567）與部分驗證清單（#579）：設計研究

基準：`6132d54dc06164c3b3de9e9937503ad32c00eedb`。產品檔沒有改動，改動只在兩份補丁：

| 補丁 | 套用在 | 說明 |
| --- | --- | --- |
| `567.patch` | `6132d54d` | 在 `a2f18fc8` 上用 `git apply --3way`，只有 `report-presentation-export.ts` 的 import 一處衝突，三個名稱都保留即可 |
| `579.patch` | `a2f18fc8a7b3af63e6dadf304e1672f692cf7a1a` | 清單篩選已在那個提交，補丁只加其餘的部分 |

`drive.out`、`cost.out` 各段的標題寫明量的是哪一份。

## 檔案

| 檔案 | 內容 |
| --- | --- |
| `formula.mjs` | 兩題的式子（原型） |
| `truth.mjs` | 獨立真值：只看每個情境的故事，不讀式子與產品 |
| `model.mjs`、`model.out` | 窮舉模型、狀態數、反例數、每個錯版的結果 |
| `drive.mjs`、`drive.out` | 同一份真值對真的產品跑（基準與套用補丁後） |
| `same-set.mjs`、`same-set.out` | 清單的每一種驗證篩選對報告與時間軸的數字，36 種儲存內容 |
| `cost.mjs`、`cost.out` | executions、rows、bytes、vmSteps |
| `browser.mjs` | 真的瀏覽器：儀表板點到清單、段落標記 |
| `567.patch`、`579.patch` | 產品改動與測試 |

需要 Node 26.15.1 與建置過的 repo。`<樹>` 是套用補丁並執行過 `pnpm build` 的副本：

```sh
node model.mjs > model.out
node drive.mjs --build=<樹> --part=567 --shard=0/4   # 0 到 3 可同時跑
node drive.mjs --build=<樹> --part=579
node same-set.mjs --build=<樹>
node cost.mjs --build=<樹>
node browser.mjs --build=<樹>
```

## #567：段落要複查

`N` 是既有回應 `ReportPresentation.sources`（每個沒被確認「沒有變」的來源一筆），`S_b` 是段落 b 引用的來源。

```text
known   = { n ∈ N : n.reason ≠ unknown }
標記(b) = known ∩ S_b        （依段落的順序，每個來源一次）
```

| 狀態 | 條件 | 畫面 |
| --- | --- | --- |
| 完整 | N 裡沒有 `unknown` | 標記(b) 非空就標；沒有標記的段落，它引用的來源都確認過沒有變 |
| 無法確認 | N 裡有 `unknown`（報告沒有起點） | 報告層說一次「沒有標記的段落也無法確認」；已作廢、不在、停止追蹤的來源仍標在段落上 |
| 不完整 | 清單被截斷 | 視同無法確認。現在不會發生：清單不截斷，來源超過 10,000 筆的報告整份拒絕，所以產品不寫這條 |

`unknown` 與 `changed` 不會同時出現：前者只在沒有起點時出現，後者只在有起點時出現。
儲存與讀取都拒絕「段落引用了頂層清單沒有的來源」，所以段落的標記一定查得到，不需要新欄位或新查詢。

### 文字

| 位置 | 繁體中文 | English |
| --- | --- | --- |
| 段落標記 | 來源有異動，請複查 | Review: sources changed |
| 標記後的原因 | 沿用報告層既有的五句（只計這個段落的來源） | same |
| 段落的動作 | 查看來源（只開這個段落有異動的來源；來源已不在時沒有） | existing text |
| 報告層，沒有起點時接在既有句子後 | 沒有標記的段落也無法確認。 | Blocks without a mark cannot be confirmed either. |
| Markdown 段落 | 來源有異動，請複查: 〈ID〉 — 〈原因〉 | Sources to review: 〈ID〉 — 〈reason〉 |
| Markdown 開頭，沒有起點時一次 | 這份報告沒有記下開始讀取時的狀態，沒有標記的段落也無法確認。 | This report has no record of when its sources were read, so blocks without a mark cannot be confirmed either. |

### 邊界

- 只在頂層清單的來源：只有報告層提示。
- 標題與總結沒有引用清單，不標；隱藏的群組只有報告層提示。
- 使用者改過的段落仍標：標記說的是來源，不是文字。
- 沒有引用任何來源的段落不標，也不代表確認過。
- 改了又改回來、作廢後還原都算異動；只新增關聯或證據不算（既有語意，不改）。
- 沒有「已看過」：要清掉標記就重新整理，新版本有自己的起點，舊版本保留。

## #579：數字背後的清單

```text
P(v)  = v.status = 'passed' 且 v.gaps 至少一項
數字  = |{ s : 專案追蹤中、未作廢、完成時間在期間內、（指定專案時）屬於該專案、P(s.verification) }|
清單  = 同一個集合，網址 /sessions?verification=partial&from&to[&project]，從第 1 頁開始
```

### 與 `a2f18fc8` 的清單篩選比對（`same-set.out`）

「部分驗證」是同一組：三種範圍（全部、兩個專案）、三組內容都是 0 筆不同。其他地方有兩處不同，都該改報告與時間軸，不改清單：

| 差在哪 | 清單 | 另一邊 | 改哪一邊 |
| --- | --- | --- | --- |
| 狀態是這一版不認得的字 | `not_supplied` | 報告哪一格都不算，各狀態加起來少於總數；同一份報告的風險又把它列為未回報 | 報告的統計 |
| 驗證內容不是 JSON | `not_supplied` | 時間軸整個讀取失敗（`malformed JSON`） | 時間軸 |

另有一處是名稱相同、意思不同：報告的 `passed` 包含部分驗證，清單的 `passed` 不包含。之後要讓「通過」的數字可點，清單條件不能只寫 `passed`。

`579.patch` 把 `SESSION_VERIFICATION_SQL` 原封不動移到 `query/verification.ts`，報告與時間軸改用它，刪掉各自的寫法。

代價（10,000 筆，讀取次數與列數不變）：報告 vmSteps 1,948,768 → 2,209,576，時間軸 463,909 → 736,935、約多 5 毫秒；清單不變。`test:work` 因此在 `getReport`、`getTimeline`、`report Agent context budget` 共 8 項超出帳本，同一個提交要更新 `work-baseline.json`。

| 位置 | 繁體中文 | English |
| --- | --- | --- |
| 連結的可見文字（既有） | {count} 部分驗證 | existing text |
| 連結的無障礙名稱 | 查看 {count} 筆部分驗證的工作記錄 | View the {count} partially verified Session(s) |
| 篩選與標籤（六種狀態沿用既有的字） | 驗證：部分驗證 | Verification: Partially verified |
| 篩選的「全部」 | 不限驗證狀態 | Any verification |

| 狀態 | 條件 | 畫面 |
| --- | --- | --- |
| 完整 | 報告已載入，數字大於 0 | 數字是連結，清單總筆數等於數字 |
| 零筆 | 數字是 0 | 維持原本的文字，沒有連結 |
| 無法確認 | 報告沒載入或載入失敗 | 維持原本的載入與錯誤畫面，不畫數字，也沒有連結 |

邊界：數字是載入當下的，點擊前又有新記錄時，清單以當下為準；時間軸的每日數字不支援這個篩選，所以篩選時不顯示；MCP 清單不加。

## 給實作者

提交切法：

1. #567 core 函式與 Markdown，加 `report-block-sources`、`report-block-review` 測試；同一個提交更新 `body-differences.json` 的 `exportReportPresentation`。
2. #567 網頁標記與文字。
3. #579 報告與時間軸改用清單的 `SESSION_VERIFICATION_SQL`，加 `partially-verified-sessions` 測試。
4. （清單篩選本身已在 `a2f18fc8`。）
5. #579 網頁：網址參數、篩選、標籤、數字的連結，加 `session-list-links` 測試。

新介面需要的資訊與動作（版面不在這裡決定）：段落的異動來源依原因分組與筆數、只開這些來源的動作、報告層「沒有標記也無法確認」一句；部分驗證數字可點、清單的篩選可清除並寫進網址。
