# 召回的路徑比對要不要段尾表（#659 P2-8 8.3）

基準 `fa06c42e`。結論：現況會隨歷史變慢（路徑條數 × 全部歷史），要改；但不做段尾表，把 `search_paths` 的索引換成以 `path` 開頭就夠。產品程式沒有改。

| 檔案 | 內容 |
| --- | --- |
| `data.mjs`、`prepare.mjs` | 合成資料，投影由產品自己建 |
| `variants.mjs` | 只換掉 `SearchRepository.scorePaths` 的各種做法與錯版 |
| `equivalence.mjs`、`run-all.sh` | 與現行答案逐筆比，差異分類；錯版要變紅 |
| `measure.mjs`、`measure-all.sh` | 步數、毫秒、佔整個召回的比例、索引大小 |
| `spellings.mjs` | 同一個寫法在兩份投影裡各成為什麼 |
| `out-*` | 本次的實際輸出 |

```sh
pnpm build
for n in 1000 20000 100000; do for k in general same-name; do
  node docs/experiments/p28-tails-need/prepare.mjs <暫存>/db $n $k; done; done   # 100,000 筆約 4 分鐘
sh docs/experiments/p28-tails-need/run-all.sh <暫存>/eq            # 約 2 分鐘
sh docs/experiments/p28-tails-need/measure-all.sh <暫存>/db <暫存>/measured   # 約 7 分鐘
```

## 做法

- `a` 現行：每條查詢路徑整張 `search_paths` 掃一次。
- `b` Session 那一半讀 `session_paths`；`bIndex` 是只用現有索引能表達的規則。
- `c` 段尾表。
- `d` 檔名規則走現有的 basename 索引，資料夾規則全部查詢共用一次掃描。
- `e` 索引改成 `(path, doc_type)`，走過每條不同的路徑，再讀符合的列。

## 判斷式

N 是 `search_paths` 的列數，D 是不同路徑數，P 是查詢條數，M 是符合的列數。

    步數  a ≈ 18·P·N    e ≈ 36·D + O(M)    c ≈ O(M)
    要改        ⟺ a 隨 P·N 成長（成立）
    段尾表才值得 ⟺ e 的 κ·D > 可接受的毫秒 B，κ 量到約 7 到 9 µs

## 限制

- D 在資料裡由產生器固定在約 2 萬（路徑池 22,000 條），不隨 Session 數成長；這是假設，不是量到的事實。
- 量測時兩條平行執行。`runs` 為 1 的列是帶探針的單次時間。
- 沒有超過 4,096 位元組的路徑；`e` 沒有保留現行的這個上限。
- `extra-prefix` 是等價錯版：計分前的 `pathMatchStrength` 會濾掉多撈的列。
