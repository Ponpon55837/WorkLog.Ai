# 第 4 件：匯入預覽與已有資料再匯入變慢（#659）

比較疊合版 `593727d229e6da2016fd1ac782af2e084cc6eb70` 與 `c69eb4e8cd85d59cefd1b2cd6eea93ba05acb2b7`，同一台機器、交錯執行。
只量測，產品檔沒有改。資料：`read-paths.bench.mjs 5000` 的合成資料庫（兩版各自建），匯入檔是它匯出的全部專案。

## 時間

效能腳本本身（Node 24.24.0，走 HTTP 與備份 worker，每次 10 次取樣，兩輪交錯），毫秒：

| 案例 | 輪 | 中位 593727d → c69eb4e8 | p90 593727d → c69eb4e8 |
|---|---|---|---|
| 匯入預覽 | 1 | 1713 → 2211 | 1752 → 2460 |
| 匯入預覽 | 2 | 1631 → 2047 | 1725 → 2116 |
| 已有資料再匯入 | 1 | 1933 → 2366 | 1973 → 2411 |
| 已有資料再匯入 | 2 | 1759 → 2233 | 1841 → 2331 |

本機比 GitHub 慢，基準本身就超過 1500 ms；只能看比值（中位 1.22–1.29）。

直接呼叫兩個函式（Node 24.24.0、App 的堆積旗標、7 輪交錯，中位）：預覽 1397 → 1609（+212），再匯入 1514 → 1778（+264）。
這台機器不同時段的絕對值差到 ±20%，所以只比同一輪。

## 工作量

語句、VM 步、JSON 次數用 Node 26.15.1 插樁一次；配置量用 V8 取樣（再匯入）；尖峰是直接呼叫那次。

| 量 | 預覽 593727d → c69eb4e8 | 再匯入 593727d → c69eb4e8 |
|---|---|---|
| 語句 | 136 → 138 | 152 → 153 |
| VM 步 | 804995 → 895523（1.11） | 805288 → 895808（1.11） |
| 寫入列 | 0 → 0 | 1 → 1 |
| `JSON.parse` 次數 | 159547 → 191047（+31500） | 180049 → 211549（+31500） |
| `JSON.stringify` 次數 | 128744 → 162748（+34004） | 149292 → 183296（+34004） |
| 解析字元 | 2589 萬 → 2725 萬 | 3060 萬 → 3195 萬 |
| 回應字元 | 5845 → 5863 | 5882 → 5900 |

匯入檔 9247520 → 9396020 位元組（+1.6%，版本欄）。再匯入配置量 743 → 849 MiB（其中規劃 214 → 310），
尖峰約 +5 MiB。GC 停頓總和（整個程序，3 次）約多 20–40 ms。
VM 步的差全在讀 `vv` 欄：`sessions` 約每列 +1 步、`session_decisions` +45016、`session_diagrams` +40020。

## 時間花在哪（CPU profile 3 次，含子呼叫，ms）

| 函式 | 預覽 593727d → c69eb4e8 | 再匯入 593727d → c69eb4e8 |
|---|---|---|
| `makePlan`（整個規劃） | 680 → 985（+305） | 682 → 908（+226） |
| 其中 `planExistingRow` | 221 → 394 | 206 → 367 |
| 其中 `planSameContent`（新） | 0 → 139 | 0 → 121 |
| 　`joinedAlike`（新） | 0 → 53 | 0 → 35 |
| 　`settleVersion`（新） | 0 → 65 | 0 → 55 |
| 　　`countsChoice`（新） | 0 → 58 | 0 → 42 |
| `readProjectDataImportFile`（讀檔） | 768 → 861 | 770 → 801 |

`contentDigest`（107／97）看起來是新的，但兩版雜湊匯入內容的總時間相同（`hashProjectDataImportInput` 109 → 107、239 → 233），
不是多出來的工作。

## 分類

**必要**（規則要比兩份的版本）：讀 `vv` 欄與檔案裡多的版本欄；每個已存在的列比版本向量、合併向量；
相同內容的列依 `joinedAlike` 取較晚的時間（採用較新策略時會寫入）。這是差距的大部分。

**可避免**（重算，量過）：

1. `countsChoice` 對 `planSameContent` 剛判定相同的列，再比一次內容。
2. 兩邊 `vv` 字串相同時，仍解析兩個版本向量來判斷先後。
3. 合併（非較新優先）策略下，版本字串相同、內容相同的列仍複製一份並合併欄位，結果是略過、不會寫。

草稿 `drafts/ci4-alike.patch`（改在建置後的 `dist`，只供量測）。三項一起：

| 案例（7 輪中位） | c69eb4e8 | 草稿 | 省 |
|---|---|---|---|
| 匯入預覽 | 1609 | 1579 | 約 30 ms |
| 已有資料再匯入 | 1778 | 1714 | 約 60 ms |

再匯入的 `JSON.parse`／`stringify` 各少 22000 次。兩個案例的回應除 `importedAt` 外逐行相同。
第 3 項只在這份資料（合併策略、版本字串相同）走得到；`followsSession`、有引用欄、較新優先時走原路。
它沒有跑 storage 測試，也沒有驗證「之後的規劃不會讀到合併後的欄位」，採用前要在 TypeScript 原始碼上重做並跑全套。

**預期降幅**：30–60 ms，約佔多出時間的 15–25%。做完仍比疊合版多約 180–200 ms；
剩下的要靠改規劃的資料形狀才省得到（沒有量），不是小修。門檻要不要改看工作量，由派工會話決定。

## 重跑

```
sh docs/experiments/p4-core-measure/ci4/two-cases.sh <builds> <logs> <round> <sha> <sha>
WI_BENCH_CACHE=<dir>/db node packages/storage/bench/read-paths.bench.mjs 5000 "--case=previewProjectDataImport (all projects)"
node docs/experiments/p4-core-measure/ci4/count.mjs <built root> <dir>/db.5000.sqlite bundle <dir>/req.json
node docs/experiments/p4-core-measure/ci4/count.mjs <built root> <dir>/db.5000.sqlite preview <dir>/req.json count
```
