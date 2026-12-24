# p40-whole：第四階段匯入與版本的規則全部接在同一個資料庫上

目的：第四階段（#659）的規則各自用素材驗過，沒有一起跑過。這裡把它們接到產品自己的匯出與匯入上，用不看版本的真值找「單獨成立、合起來矛盾」的地方。

- 基準：`44a4c76b6e56c7cff0b4747dd83d446219821fb8`；任務書：`c9b6665d0da6e5927b053dc977b1358b541a912a:tools/gate-cloud/brief-p4-whole.md`。
- 素材來自 `claude/p40-version-vector`、`p40-version-trigger`、`p40-import-rule`、`p40-import-flag`、`p40-import-answer`、`p40-reconfirm`、`p40-deletion-rows`（3e28089e）、`p40-request-rows`、`p40-retention`。
- 沒有改產品檔。`lab.mjs` 在載入時改字，每一處寫明的字必須剛好出現一次，產品變了就停下來。全部是合成資料。

## 準備

```
node --version            # v26.15.1
pnpm install --frozen-lockfile && pnpm build
cd docs/experiments/p40-whole
```

第一次執行會用基準提交加 `request-rows.patch` 在系統暫存資料夾建一份產品（約 15 秒）。`WHOLE_PRODUCT=<資料夾>` 可以指定建好的一份。

## 指令

| 指令 | 做什麼 | 時間（4 核心） |
| --- | --- | --- |
| `node fields.mjs print` | 欄位表：每張匯出表每一欄的種類，其他規則都從它產生 | 立刻 |
| `node run-pairs.mjs ["4b"]` | 20 對，每對一段歷史；各跑現在的產品、裁定的字面、採用的式子 | 50 秒 |
| `node run-random.mjs <台數> <步數> <每段長度> <起始種子>` | 隨機歷史，最後互匯到不動再比較 | 4,000 步約 65 秒 |
| `node run-small.mjs <answers\|deletions> <深度> [第幾份 共幾份]` | 小範圍窮舉 | 深度 3 約 60 秒；深度 4 分 24 份，每份約 45 秒 |
| `node run-limits.mjs` | 已接受的限制有沒有變糟 | 10 秒 |
| `node run-variants.mjs wrong\|off [第幾批 共幾批]` | 改壞一條式子、刪掉一條規則，看會不會紅 | 分 4 批，每批約 1 到 2 分鐘 |
| `node run-scenes.mjs` | 隨機歷史抓不到的錯版，用直接情境抓 | 25 秒 |
| `node run-cost.mjs M <today\|whole> <import\|writes>` | 兩萬筆 Session 的大小、時間、步數；要設 `WHOLE_COST_DIR` | 一段 35 到 95 秒 |

結束代碼 1 是有違反。環境變數：`WHOLE_JOBS`、`EXAMPLES`、`WHOLE_AS_RULED`／`WHOLE_OFF`／`WHOLE_WRONG`（用 `;` 分隔的名稱）、`WHOLE_TODAY=1`（現在的產品）。

`run-pairs.mjs` 目前會以 1 結束：10c 是還在的限制，不是腳本失敗。

列的 ID 是真的隨機值，所以同一個種子的操作相同、ID 的大小順序不同；少數結果只在部分執行出現。

## 檔案

- `fields.mjs` 欄位表；`rules.mjs` 規則；`held.mjs`、`answer.mjs`、`confirm.mjs` 取自素材；`lab.mjs` 接到產品。
- `truth.mjs`、`world.mjs` 真值：每台的編輯歷史（一張有向圖），節點由寫入前後的列比較得到，不讀版本、作者與刪除紀錄。
- `operations.mjs`、`histories.mjs` 操作與歷史。

## 和裁定不同的地方

| 裁定 | 這裡採用的 | 證據 |
| --- | --- | --- |
| 取回時把專案與取回的列一起移出刪除紀錄 | 刪除紀錄多一欄 `with_project`；取回只刪專案那一筆。`擋(x) ⟺ ((表, id) ∈ 紀錄 ∧ (with_project 是空的 ∨ 那個專案 ∈ 紀錄)) ∨ 擋(檔案裡的上層)`。同一列再被刪一次要蓋掉舊的 `with_project` | `4a`、`4b`、`4c` |
| 引用的紀錄壽命跟著列 | 人改寫那一列的內容而引用是空的，就刪掉紀錄 | `1` |
| 報告是取代紀錄的上層 | 不是；取代紀錄自己被刪時記自己 | `5` |
| `seen_json` 寫入後不改 | 兩份取聯集 | `6` |
| 內容用邏輯值比 | 建立時就定的引用，一邊是空的不算不同，補上有值的 | `7` |
| 請求引用併入同一條公式 | 照做，舊的兩套要刪 | `8` |
| 游標等於讀到的位置才放回 | 不等就刪掉紀錄，並排在頁的游標結算之後 | `16` |

## 限制

- 選定、取回、還原後換作者由腳本呼叫，產品還沒有畫面與 API。
- 版本隨檔案另外傳，沒有放進匯出格式；沒有真的 migration；1.7 舊檔是從新檔拿掉欄位做出來的。
- 串流匯入、立即清除（secure_delete 與 WAL）、Knowledge 候選、補登與清理請求沒有進隨機歷史。
- 成本用產品自己的 M 級合成資料，工作事件刪到總數十七萬列：產品一份檔案最多二十萬列。原型用 JavaScript 讀兩邊的整列，匯入時間與記憶體是上限，不是定稿的數字。
