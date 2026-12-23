# `session_adjacency` 的獨立驗收素材

相關議題：#659。這裡只有真值、測資與比對程式，沒有產品投影，也沒有 DDL。

**受檢的不變式**：任何變更序列之後，五個讀者用任何頁大小翻完得到的清單，等於由三張事實表直接算出的有序清單。
比的是有序清單，不是集合，所以漏列、重複與順序錯都算失敗。

## 檔案

| 檔案                 | 內容                                                                              |
| -------------------- | --------------------------------------------------------------------------------- |
| `truth.mjs`          | 真值。只讀專案、Session、關聯三份清單，逐一掃過；不知道投影存在，也不匯入產品程式 |
| `check.mjs`          | 列出要問的查詢、翻完所有頁、比對、縮短失敗的序列                                  |
| `generator.mjs`      | 種子化的起始資料與變更序列                                                        |
| `run.mjs`            | 套一步、比一次；失敗時縮短並印出                                                  |
| `fact-store.mjs`     | 記憶體裡的事實與每種步驟的意義                                                    |
| `model.mjs`          | 參考模型：照設計逐列維護的投影，加上五個讀者                                      |
| `product-driver.mjs` | 現行產品：真的寫入、真的讀取，資料庫在系統暫存區                                  |
| `guard.mjs`          | 時限。逾時印出卡在哪一步、刪除暫存、以非 0 結束，主執行緒卡在同步工作裡也有效     |

## 執行

先 `pnpm build`。每支各自獨立，可以同時跑，時限都是 55 秒。

```sh
node docs/experiments/p20-adjacency/hand-cases.mjs      # 手寫答案，模型與產品各比一次
node docs/experiments/p20-adjacency/random-model.mjs    # 隨機序列對參考模型，四種頁大小
node docs/experiments/p20-adjacency/random-product.mjs  # 隨機序列對現行產品
node docs/experiments/p20-adjacency/sources.mjs         # 一次變更由多個來源觸及同一筆關聯
node docs/experiments/p20-adjacency/between-pages.mjs   # 頁與頁之間有變更
node docs/experiments/p20-adjacency/mutants.mjs         # 一行錯版，每個都要被抓到
```

`--seed N` 只重播一個種子（`hand-cases`、`mutants` 沒有）；`mutants.mjs --only <名稱片段>` 只跑符合的錯版。
`random-model` 與 `random-product` 用 `--seed` 時，仍會再跑一次固定的多關聯案例。
產品端的隨機序列每步只用一種頁大小、四種輪流，每個種子結束時再用四種各比一次。

失敗時只刪整步來縮短，最多 15 秒；先到時限會印 `limit reached`，那份序列仍會失敗，只是可能還能更短。

## 接上正式投影

寫一個 driver，介面與兩個現有 driver 相同：

```text
name                         印在失敗訊息裡
apply(steps) -> boolean[]    把這些步驟當成一次變更套用；被拒的回 false，不可留下痕跡
facts()                      { projects, sessions, links }，欄位見 truth.mjs 開頭；直接讀事實表，不可讀投影
supports(query) -> boolean   不支援的查詢會讓比對直接失敗，不會略過
page(query, cursor, size)    { items, next }；items 的寫法見 truth.mjs 開頭，next 為 undefined 表示翻完
projectId(name)              選用：序列裡的專案名稱對應到真正的 id
close()
```

1. 最省事的做法是繼承 `ProductDriver`，只把 `page` 換成讀投影；寫入與 `facts()` 沿用。
2. `reader: "table"` 直接比投影的列與鍵序，格式是 `node|relation|walk_seq|對方|是否作廢`。先讓它通過，再接五個讀者。
3. `node: null` 是圖與時間線的整條串流；`firstFailure(..., { streams: true })` 才會問。
4. `ProductDriver.apply` 是逐步各自提交。要驗「一次交易多個來源」，driver 得自己把多步包進同一個交易。
5. `addSession` 與 `move` 是直接寫表。若投影由服務層而不是觸發器維護，這兩步要另外通知投影。

## 順序：鍵序不是讀者現在的順序

設計的鍵是 `(node, relation, walk_seq)`，但連結頁、路徑、圖、時間線現在都只依 `walk_seq` 排，跨越 relation。
最小例：A 先與 B 建立「相關」，之後 C 接續 A。

- 現在的連結頁：`related B`、`continued_by C`
- 照鍵序直接讀：`continued_by C`、`related B`

所以這四個讀者要合併三段 relation 並以 `walk_seq` 當游標，或改變對外順序。真值採用現在的順序。
只有脈絡補充（先所接續的、後相關的）能逐段照鍵讀。

## 頁與頁之間有變更時

保證（`between-pages.mjs` 檢查）：

- 每一項在它那一頁被讀的當下是真的。
- 單一 Session 的連結頁、路徑、圖、時間線：一筆關聯最多出現一次，依 `walk_seq` 遞增。
- 整段翻頁期間都符合條件、文字沒變、兩端完成時間也沒變的關聯，出現次數剛好正確。

不保證（同一支腳本各有最小例）：

- 移除後在游標後面重新建立的關聯會漏掉：它取回原本的 `walk_seq`。
- 已經給出的項目可能過時。
- 補充在關聯種類改變時可能給兩次。任何以 `(relation, walk_seq)` 為游標的讀者都有這個性質。
- 時間線與圖的整條串流：Session 的完成時間跨過游標時，它的關聯可能漏掉或重複。

## 看得到與看不到的

- 自己連自己被服務、匯入與資料表的 CHECK 拒絕，所以只驗「拒絕」。
- 同一對 Session 最多同時有兩筆關聯，一個方向一筆。經由 `linkSessions` 只會留下一筆；兩筆並存的案例由匯入造成。
- 產品沒有搬移 Session 所屬專案的寫入。`move` 直接改表，驗的是讀者在那個狀態下的答案。
- 補充與路徑沒有公開的分頁，driver 呼叫私有方法取完整清單再切頁。這兩個讀者的頁大小比對對產品沒有證明力。
- 單一 Session 的圖與時間線，是把產品的整條串流依 Session 拆開得到的。圖的頁大小下限是 3，要求 1、2 時實際用 3。
- 真值與產品的規則出自同一次讀碼。兩者一致證明現行行為等於寫下的規則，不證明規則本身合乎需要。

## 裁定（12-23）

讀者的順序由三段關係範圍（`continues` 兩個方向與 `related`）依 `link_walk_seq` 做 k 路合併，成本 ≤ 3 ×（limit + 1）；投影的鍵序不改。
