# session_paths 與 path_stats 的規格：原型、真值與反例（#659 P2-4）

起始 SHA `81de43ecf52b0fd04c66fb27afb81e0b79e2898d`｜產品改動：無｜Node 26.15.1

`projection.mjs` 是照規格寫的原型，跑在真的投影框架與真的 schema 上，不進產品清單。`truth.mjs` 另外從 `sessions` 直接算，不共用推導、路徑、雜湊或 JSON 讀取的程式。

| 檔案 | 內容 |
| --- | --- |
| `projection.mjs` | 兩張表、`derive`、`onDifference`、永久刪除用的 `purgeSession`，以及錯版開關 `fault` |
| `truth.mjs` | 真值 |
| `world.mjs` | 產品 store、隨機歷史（產品寫入入口，混入直接寫 SQL 的壞資料）、比對 |
| `run-history.mjs` | 隨機歷史；每次「目前」成立時比對兩張表、略過列與 GROUP BY |
| `run-mutants.mjs` | 15 個錯版必須變紅，2 個等價寫法必須維持綠 |
| `run-cases.mjs` | 規格點名的手寫案例，以及反例 F1–F8 |
| `run-keys.mjs` | 路徑函式的向量與性質 |
| `queries.mjs`、`run-indexes.mjs` | 每個索引對應的查詢、查詢計畫、VM 步數、3 位元雜湊的答案 |
| `run-kill.mjs`、`kill-child.mjs` | 跑分片的程序被 SIGKILL，另一個程序同時寫入 |
| `run-cost.mjs` | 每列位元組、重建時間、分片時間、finalize 的語句與步數 |

## 重跑

先 `pnpm install --frozen-lockfile && pnpm build`。每支都在兩分鐘內。

```sh
cd docs/experiments/p24-session-paths
TZ=UTC              node run-history.mjs --histories 52 --seed 1000
TZ=America/New_York node run-history.mjs --histories 52 --seed 2000
TZ=UTC              node run-history.mjs --histories 52 --seed 3000 --bits 3
TZ=Asia/Kathmandu   node run-history.mjs --histories 52 --seed 4000 --bits 3
node run-mutants.mjs
node run-cases.mjs
node run-keys.mjs
node run-indexes.mjs
node run-kill.mjs
node run-cost.mjs
```

單一錯版：`node run-history.mjs --fault no-requery --histories 40`。

## 結果

- 隨機歷史 52,000 步，26,117 次比對，全部等於真值。每段歷史最後再重播一次，0 寫入。
- 60 次 SIGKILL 都停在重建途中（其中 55 次已寫入部分的列），之後都收斂到真值。
- 路徑函式：1,870,464 個路徑，冪等、目錄鍵、與真值的函式一致。
- 索引：10 個讀取都只用指定的索引，步數不隨不相關的列成長；完整度查詢會成長（F9）。
- 每列 426–533 位元組（識別碼 36 字元、路徑約 50 字元）；2 萬列重建 0.3–0.8 秒。
- finalize 交易多 0 個語句、0 步：佇列 trigger 本來就在。

## 規格的洞

| 編號 | 內容 |
| --- | --- |
| F1 | 沒寫 `verification_json` 讀不懂時怎麼辦；欄位註解的「與現行熱點同一句」若照抄成 SQL，一筆壞資料讓整個投影停住 |
| F2 | `derive_failed` 的 `project_id` 是 NULL，完整度那條規則找不到它 |
| F3 | 對統計沒有影響的改動仍把 `path_stats` 每列寫兩次 |
| F5 | 位元組上限會擋掉剛好 K 條的改名清單 |
| F7 | 存的版本較低時，永久刪除會碰到舊規則算的統計 |
| F8 | 存的版本較高時，舊版的 `db:redact` 清不掉路徑，也不報錯 |
| F9 | 完整度查詢掃整個投影的略過列 |
| F10 | 「`DELETE FROM path_stats` 只出現在框架的重設」和 `onDifference` 的「刪列」互相矛盾 |
| F11 | 一片 500 個擁有者、每個 800 列時，寫入鎖握住約 6.8 秒，超過忙碌等待的 5 秒 |

F4、F6 是確認行為的案例，不是洞。

## 猜法

規格沒決定、原型自己選的地方（`projection.mjs` 以 `GUESS n` 標示前 7 項）：

1. K 沒有給值。用 800：一次 finalize 最多 800 條，`p26-file-history` 也用 800。
2. `verification_json` 解析失敗或 `status` 不是字串：狀態當 `not_supplied`，並記 `invalid_json`。
3. 改名清單的元素：`path` 是字串、`previousPath` 是字串或不存在才算對；`previousPath: null` 算錯；不檢查 `status`。
4. 一端不成立就略過整個元素，兩條路徑都不收。
5. 只有 `status = 'renamed'` 算改名；其他狀態帶 `previousPath` 時仍產生列，但不算舊端。來源與目的相同不算改名。
6. `onDifference` 找不到該扣的統計列時丟錯，讓那一片退回。
7. 永久刪除的單一規則由誰執行。框架沒有匯出「在呼叫者交易內對一個擁有者跑規則」，`purgeSession` 是仿寫。
8. 改名清單的壞元素也記 `invalid_path`；`changed_files_json` 裡不是字串的元素同樣記 `invalid_path`。
9. `.`、`..` 是路徑，會產生列；根目錄底下的絕對路徑不去掉根。
10. `verification_json` 沒有大小上限。

## 限制

- `invalid_instant` 現在的 trigger 不讓寫入，測試時先拿掉 trigger 再放回。
- 換專案用直接寫 SQL 測；產品的匯入沒有讓同一筆 Session 換專案的路徑可走。
- 部分產品寫入入口遇到壞資料會丟錯（起點就如此），歷史把它們計為被拒，列在輸出的 `refused`。
- 刪除前的備份、專案根目錄都在暫存目錄；時間是單機數字，步數與位元組才可比較。
- 還原備份與 `db:redact` 還沒有接上投影，只驗了 `resetProjection` 本身。
