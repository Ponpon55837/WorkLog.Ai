# 匯入 Session 時，改用內容時間比新舊（p3-session-version，#659）

設計研究，不是產品程式。只用合成資料。起點是 `6132d54dc06164c3b3de9e9937503ad32c00eedb`。產品改動只以補丁附上。

## 規則

```
版本(Session) = max(created_at, content_updated_at ?? updated_at, voided_at)
內容(Session) = 匯出的欄位 − { redaction_count, updated_at }
不變式：內容變了 ⇔ 版本前進
```

連結、證據、圖和用過的 Knowledge 各自是一列，各自有時間，不算 Session 的內容。

## 檔案

| 檔案 | 內容 |
| --- | --- |
| `session-version.patch` | 第一份：換欄位，加上原補丁漏掉的地方 |
| `session-version-advance.patch` | 第二份，疊在第一份上：寫入的時間一定排在手上那份之後，電腦的時鐘慢了也一樣 |
| `entries.md` | 每個寫 `sessions` 或其子表的入口 |
| `copy.mjs` | 起點加補丁，編譯到系統暫存資料夾；不碰工作目錄 |
| `model.mjs`、`wrong-versions.mjs`、`run.mjs`、`model.out` | 兩台電腦的窮舉模型、錯版、執行與輸出 |
| `scenarios.mjs`、`scenarios.out` | 舊匯出檔的每種情境；同一時間作廢 |
| `cost.mjs`、`cost-1000.out`、`cost-20000.out` | 匯入的計數成本 |

## 指令

Node 26.15.1；在儲存庫根目錄先跑 `pnpm install --frozen-lockfile` 與 `pnpm build`。

```
node docs/experiments/p3-session-version/run.mjs          # 四個行程並行，約五分鐘
node docs/experiments/p3-session-version/scenarios.mjs
node docs/experiments/p3-session-version/cost.mjs 1000
node docs/experiments/p3-session-version/cost.mjs 20000
```

## 模型怎麼判斷對錯

模型自己記每次寫入產生的版本，以及它是在看過哪些版本之後寫的。它不讀任何版本欄位，也不和產品共用程式。

- 一份看過另一份：後寫的留下。
- 兩份各自改：時鐘一致時，晚寫的留下；時鐘不一致時，兩份任一份整份留下都算對。
- 每段歷史結束時，兩台電腦各自先匯出、再讀對方的檔；接著重新匯出、再送一次。第二次不得寫入，也不得有衝突。

三種時鐘：`clean` 一致；`unstored` 是 a 電腦的列沒有內容時間，像這一欄出現之前的資料；`behind` 是 b 電腦慢一小時。

`unstored` 不讓 a 電腦做連結、證據這類寫入：沒有內容時間的列分不出這種碰觸和編輯，起點也一樣（見 `scenarios.out`）。

連結一開始就在兩邊。兩台電腦各自新建同一條連結會是兩列、兩個 id，在一邊移除不會移除另一邊的；起點相同（`scenarios.out` 最後兩行），和 Session 的版本無關。

## 相對於原補丁多了什麼

起點是 `docs/experiments/p30-whole/session-version.patch`（在 `claude/p30-rebase`）。它換了欄位，也補了內容時間為空時的規則。前兩處在起點是對的，套上原補丁後變錯（同一組探針在起點通過、在原補丁上失敗）；第三處是讀程式時發現的。

1. `updateSessionMetadata` 用手寫的條件判斷內容變了沒有，漏掉「只改檔案來源」與「把空清單設為已確認」。改成比較所有匯出的內容欄位。
2. 匯入決定集合時沒有選 `content_updated_at`，退出清單的時間在兩台電腦不同。改成向 `versionColumns` 要欄位。
3. 預覽摘要直接讀欄位。沒有內容時間的 Session 在預覽之後被連結，欄位由空變成有值，版本沒變卻要重新預覽。改成和版本用同一個 `versionTimeValue`。

## 改到的既有測試

| 測試 | 改了什麼 | 理由 |
| --- | --- | --- |
| `version-rank-writes`：link | 預期變動的表從 `sessions` 改為空 | 連結不再是 Session 的新版本；這是本次要的行為 |
| `version-rank-writes`：metadata、git metadata、apply backfill | 拿掉「重做也算前進」的例外 | 內容沒變就不再前進，斷言變嚴 |
| `version-rank`：建表的輔助函式 | 多一欄 `updated_at` | 規則會讀它；斷言不變 |
| `project-data-transfer`：只被連結過的預覽 | `sessions` 更新數由 1 改為 0 | 同上，本次要的行為；內容與內容時間的斷言不變 |
| `project-data-transfer`、`import-visibility`、`plan-digest`、`project-data-decision-sets`、`staged-import`、`cli`：直接寫 SQL 或改檔案模擬「另一台編輯過」的地方 | 同時設定 `content_updated_at` | 產品的編輯兩欄都會寫；只設 `updated_at` 現在代表「只被碰過」。斷言不變 |
| `report-source-states`：匯入把較舊的內容放回來 | 換成 A 真的改過又改回原文；原本的步驟留下，另成一個情境，預期改為「沒變」 | 原情境靠的正是這次修掉的錯誤：A 只加連結，舊內容就蓋掉 B 較晚的編輯。「內容被放回時要標成已變」的斷言不變 |
| `version-rank-scan`（第二份） | `sessions` 的語句由 `now` 改為 `advances` | 分類變嚴 |

## 提交切法

1. 「匯入用內容時間比 Session 的新舊」：`session-version.patch`，產品、測試一起。
2. 「Session 的編輯一定排在手上那份之後」：`session-version-advance.patch`。可以單獨退回。

兩個都不需要 migration，不改匯出格式。
