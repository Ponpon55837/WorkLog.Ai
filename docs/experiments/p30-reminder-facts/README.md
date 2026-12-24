# 提醒的重新出現只看相關事實（#725、#659）

- 起始 SHA：`08266c76c53cb6ac4bc4d51221c9b667dc0d1022`。產品改動：無。只新增這個資料夾。
- 全部是合成資料，跑在系統暫存資料夾裡，結束時刪除。

## 問題

在「需要處理」隱藏一則提醒後，同專案多一筆不相干的紀錄，它就又出現。要回答五件事：現在的指紋收了什麼（A）、定案的新指紋對不對（B）、升級時怎麼換算（C）、怎麼由檔案找到相關知識頁（D）、這個指紋在哪裡被讀寫與匯出匯入（E）。

定案公式：

```
重新出現 ⟺ 指紋改變 ∨ 延後到期
```

## 重跑

先 `pnpm install --frozen-lockfile`、`pnpm build`（Node 26；D 用到 `StatementSync.stat`，Node 24 沒有）。

```
node --no-warnings docs/experiments/p30-reminder-facts/run.mjs
```

三支並行，約 30 秒；結束碼 0 表示結果與登記的相同，也就是每個錯版都變紅、待裁定的格正好是登記的那四格。[output.md](output.md) 是一次完整輸出。

| 檔案 | 用途 |
| --- | --- |
| `run-scenarios.mjs` | A、B：情境表、替代公式、錯版、換電腦、延後到期 |
| `run-conversion.mjs` | C：換算、1.7.28 的檔與匯出檔、匯入蓋過本機的列 |
| `run-pages-by-file.mjs` | D：由檔案找頁 |
| `make-released.mjs` | 選用：用已建置的 v1.7.36 寫出 22 個資料庫，路徑交給 `run.mjs` 當參數 |
| `world.mjs` | 一台機器：產品的 store、固定的時鐘與 id |
| `scenarios.mjs` | 提醒、事件與手寫的真值 |
| `legacy.mjs` | 凍結的舊公式 |
| `facts.mjs`、`rules.mjs` | 新指紋原型；待裁定的格、替代公式、錯版 |
| `convert.mjs` | 換算與三種錯的換算 |

選用的 1.7.36 部分：

```
git worktree add <資料夾> v1.7.36     # 在裡面安裝並建置 packages/storage 與它的相依套件
WI_PRODUCT_ROOT=<資料夾> node --no-warnings make-released.mjs <空資料夾>
node --no-warnings run.mjs <同一個空資料夾>
```

## 真值怎麼來

- **A、B**：`scenarios.mjs` 逐格手寫。依據是使用者隱藏時看過什麼、之後發生什麼，以及 #725 的驗收清單；不呼叫任何一條公式。
- **C**：升級前產品自己的清單說它是隱藏還是出現；升級後要一樣。
- **D**：從原始列逐頁算，不讀兩張查找表；再與產品的 `pageBasis` 比對。
- **凍結的舊公式**：每一格、事件前後都與產品的 `sourceRevision` 比對，不同就失敗。

## 最小反例

1. 一筆 Knowledge 適用 `src/hive/frame.ts`，之後有紀錄改過它，出現「可能過時」。
2. 隱藏。
3. 再存一筆只改 `docs/other.md` 的紀錄。
4. 產品：又出現。動的只有 `possiblyStale.appliesToBreadth`。

## A. 現在的指紋收了什麼

共同欄位：`[id, 原因, 筆數, 清單時間, target, 下表]`，由 `packages/storage/src/attention-service.ts` 的 `pointer()` 算 SHA-256。

| 提醒 | 另外收的欄位 | 與提醒無關卻會動的 |
| --- | --- | --- |
| Knowledge | `updatedAt`、`review`、整個 `possiblyStale` | `appliesToBreadth`（全專案的比例）、`possiblyStale.reason`（專案滿 10 筆就可能翻轉）、`sessionTitle`、`updatedAt`（只改標籤也動） |
| 知識頁 | `version`、`updatedAt`、`checkedThrough`、`reviewSections`、位置之後**所有**紀錄的（筆數、最新更新、最大 id）、同一時刻的、較晚收到的 | 位置之後任何不相干的紀錄；還沒寫過的頁也一樣 |
| 未結項、缺資料 | （筆數、最新更新、最大 id），只數自己那些列 | 情境表沒有找到 |
| 決策、報告請求、補資料請求 | 無 | 情境表沒有找到 |

109 格裡產品有 34 格與真值不同：33 格是不該出現卻出現；1 格相反，較舊的反駁後來才匯入時「需要複查」沒有重新出現。

## B. 新指紋

定案的公式 109 格有 4 格與真值不同，都登記在 `rules.mjs` 的 `DISPUTED`，要裁定：

| 格 | 原因 | 關掉它的改法 |
| --- | --- | --- |
| 較舊、相關的紀錄後來才匯入／Knowledge 可能過時 | 只收最新一筆命中，較舊的那筆改變不了它 | 收命中紀錄（完成時間、id）的集合 |
| 改標題／Knowledge 需要複查 | 公式沒有收內容版本；#725 驗收第 3 條要求重新出現 | 需要複查也收內容版本 |
| 改適用範圍／Knowledge 需要複查 | 同上 | 同上 |
| Agent 讀完不相干的新紀錄並標記／知識頁 來源要核對 | 「位置」前進，但提醒的內容沒有變 | 不收位置 |

三個改法各自只關掉自己的格；合用是 0 格不同。「位置」另有一個問題：換一台電腦匯入後位置不同，同一份事實得到不同的指紋，所以它也不符合「可攜」。不收位置時，全部提醒換電腦後指紋相同。

14 個錯版都變紅（`output.md`）。其中：收全專案的比例 6 格、收請求時間 78 格、收本機序號 26 格、把無法判定的當成相關 8 格、內容版本漏標題或漏適用範圍各 1 格、知識頁不收筆數 1 格。

「n 筆無法判定」在原型裡是現在的總數；情境表比的是隱藏之後增加了幾筆。畫面要顯示哪一個，公式沒有定。

## C. 換算

規則：沒有前綴、狀態不是顯示中的列，用凍結的舊公式**按鍵**對現況算一次，相等才改寫。

| 做法 | 43 格裡的紅格 |
| --- | --- |
| 定案 | 0 |
| 全部改寫 | 8（已因資料改變而出現的又被藏起來） |
| 全部作廢 | 24（隱藏的全部又出現） |
| 只換清單上有的（`currentRevisions`） | 2（暫停中的專案；清單第 200 筆之後的決策） |

- 1.7.28 寫的檔（`tests/fixtures/time-hashes`，schema 46）：升級後換算 4/4 列仍隱藏。第 57 號搬移的 `stored-time-hashes.ts` 若改讀新公式，只剩 2/4 列。
- 1.7.36 寫的 22 個檔：0 個與真值不同。報告請求有登記的例外：升級本身把未完成的請求改成失敗並請使用者重新提煉（`legacy_open_request`），那是使用者沒看過的新事實，所以應該出現。
- 1.7.28 的匯出檔匯入空資料庫：4 列都是顯示中，不需要換算。

匯入（較新者勝）蓋過本機已隱藏的列時，狀態留本機的、指紋換成檔案的（`LOCAL_DERIVED_FIELDS` 沒有 `source_revision`）：

| 匯入前後 | 真值 | 產品現在 | 升級後，匯入不換算 | 升級後，匯入再換算 | 匯入保留本機的指紋 |
| --- | --- | --- | --- | --- | --- |
| 另一台帶來相關的新紀錄，並在那個狀態隱藏 | 出現 | 隱藏 ✗ | 出現 | 隱藏 ✗ | 出現 |
| 兩台資料相同，各自隱藏 | 隱藏 | 隱藏 | 出現 ✗ | 隱藏 | 隱藏 |

「匯入走同一支換算」因此不夠：它會把使用者在這台沒看過的狀態藏起來。讓指紋與狀態一起留本機，兩列都對，匯入也不需要換算。

## D. 由檔案找相關知識頁

```
相關(F)     = 頁 : 引用 s 或引用與 s 相連的紀錄，s ∈ session_paths(專案, F)
無法判定(F) = page_gaps(專案) − 相關(F)
```

`session_paths(project, path, session)` 只收檔案清單已確認且未作廢的紀錄；`page_sources(session, page)` 由段落來源展開；`page_gaps` 是來源不足以排除任何檔案的頁：沒有段落、某段沒有任何有效的檔案來源，或有來源的檔案清單不明。

規模取 `synthetic-scale.mjs` 各級最大的專案（1,000、4,000、20,000 筆，每筆 20 個檔），並把整級的頁數（100、400、2,000）都放進同一個資料庫。單位是 VM 步數：

| 規模 | 檔案 | 檔案先 | 其中只找相關頁 | 逐頁 |
| --- | --- | --- | --- | --- |
| S | 一般的檔（12 筆改過） | 1,352 | 796 | 56,242 |
| M | 一般的檔（6 筆） | 2,567 | 457 | 229,219 |
| L | 一般的檔（13 筆） | 12,282 | 779 | 1,155,184 |
| L | 沒人改過的檔 | 10,730 | 70 | 1,157,540 |
| L | 三分之一的紀錄都改過的檔（5,701 筆） | 379,316 | 361,582 | 508,283 |

- 只找相關頁的成本隨「改過這個檔的紀錄數」成長，不隨專案大小成長。其餘是列出無法判定的頁，隨那些頁的數量成長。
- 三分之一的紀錄都改過的檔，檔案先只比逐頁少四分之一：命中本來就占大半。
- 與逐頁的真值、產品的 `pageBasis` 比對 1,218 次，全部相同。五個錯版都變紅：漏掉相連的頁 260 次、漏掉依據不足的頁 1,218 次、不分專案 682 次、收未確認的清單 46 次、收作廢的紀錄 9 次（後兩個只在 S 跑）。
- 空間：L 的 `session_paths` 346,019 列、17.2 MB，是實驗裡 `sessions` 表（9.1 MB，幾乎都是檔案清單 JSON）的 1.9 倍；`page_sources` 0.45 MB。收下一筆 20 個檔的紀錄，三級都是 413 步。

## E. 讀寫與匯出匯入的位置

指令：`git grep -nE "source_revision|sourceRevision|currentRevisions|attention_preferences" -- packages apps`

| 位置 | 做什麼 |
| --- | --- |
| `packages/storage/src/attention-service.ts` | 計算（`pointer`、`knowledgePointer`、`readKind`、`readRows`）、套用（列表）、寫入（`updatePreference`）、`currentRevisions` |
| `packages/storage/src/stored-time-hashes.ts` | 第 57 號搬移與匯入改寫時間後，把仍相符的列換成新值 |
| `packages/storage/src/project-data-export.ts`、`packages/core/src/project-data-columns.ts` | 匯出整列，含狀態與指紋 |
| `packages/storage/src/project-data-transfer.ts` | 匯入：新列一律改成顯示中（856）；更新時狀態留本機、指紋換成檔案的（195）；自然鍵（156）；頁與決策的來源（583、590、642、2878）；`carryTimeHashesOverRespelling`（3584） |
| `packages/schema/src/attention.ts`、`packages/schema/src/index.ts`（2810–2815） | 驗證：兩處都要求 `^[a-f0-9]{64}$`，新前綴會被拒 |
| `packages/storage/src/schema-migrations.ts`（1464–1494）、`database-schema.ts` | 表、唯一鍵、刪除來源時一起刪的 trigger |
| `packages/storage/src/version-rank.ts` | 較新者勝只看 `updated_at` |
| `project-data-decision-sets.ts`、`project-deletion-service.ts`、`knowledge-page-deletion-service.ts` | 決策合併與刪除時處理偏好列 |
| `packages/core/src/attention.ts`、`apps/server/src/routes/attention.ts`、`apps/web`（`AttentionBox.vue`、`stores/attention.ts`） | 傳遞；不解讀內容 |

同類的「存下來再比對的雜湊」還有兩個：未結項清理的 `source_fingerprint`、Agent 審查的 `fingerprint`。後者收 `possiblyStale.sessionCount`，只數相關的紀錄，讀碼沒有看到全專案的比例。

## 理由

- 比例、清單寬度、本機序號、請求時間都不是提醒的事實，收進指紋就會因無關的寫入改變。所以修法是改「收什麼」，不是替個別欄位加例外。
- 換算按鍵而不按清單：清單會漏掉暫停的專案與第 200 筆之後的列，漏掉的列升級後就會又出現。
- 換算只在「舊公式對現況仍相等」時改寫。這正是「升級前仍隱藏」的定義，所以不需要另外記錄是哪個版本寫的。

## 給實作者的清單

要改的檔案與函式：

1. `attention-service.ts`：`pointer()` 改收事實；`knowledgePointer`、`readKind` 的知識頁分支換成新事實；另外回傳無法判定的筆數。
2. 把現在的公式凍結成一個只給換算用的函式，按鍵計算，不經過清單，也不受專案暫停影響。`stored-time-hashes.ts` 第 57 號搬移改讀它，不可讀新公式。
3. 新搬移：在公式需要的最後一個欄位存在之後才換算；跑兩次結果相同。
4. `packages/schema/src/attention.ts` 與 `index.ts` 的指紋格式：同時接受舊的 64 個十六進位字元（1.7 的匯出檔）與帶前綴的新值。
5. `project-data-transfer.ts` 的 `LOCAL_DERIVED_FIELDS.attention_preferences` 加上 `source_revision`。
6. 匯入的 `carryTimeHashesOverRespelling` 只處理非顯示中的列，而匯入新增的列都是顯示中；改完後確認它對偏好列還有沒有用途，沒有就刪。
7. 知識頁的內容版本用內容本身，不用 `version` 數字：匯入可能重新編號（`localRenumbers`）。
8. 命中清單取自與過時判斷同一個函式，不要另寫一份比對。
9. D 的兩張查找表都由原始列導出：收下、改檔案清單、作廢、刪除與匯入紀錄，以及改連結來源的頁時都要維護；`page_gaps` 在被引用的紀錄改變時要重算引用它的頁。

會踩到的既有測試與登記檔：

- `tests/storage/`：`attention`、`knowledge-page-attention-fingerprint`、`upgrade-fingerprints`、`stored-times`、`import-respelled-times`、`import-carry-walk`、`project-data-coverage`、`text-column-coverage`、`version-rank-scan`、`version-rank-writes`、`project-data-decision-sets`、`session-deletion-two-databases`、`schema-migrations`、`knowledge-page-deletion`
- `tests/schema/project-data-transfer.test.ts`、`tests/server/attention.test.ts`、`tests/web/`（`stores/attention`、`utils/attention`、`components/attention-item-row`）
- `packages/storage/bench/work-baseline.json`、`tests/fixtures/upgrade/manifest.json`；新增表時還有 `project-data-columns.ts` 與 `database-schema.ts` 的索引登記
- `knowledge-page-attention-fingerprint` 與 `upgrade-fingerprints` 守的是舊公式的行為，語意要改寫成新規則，不是刪掉

必測案例：不相干的新紀錄（1 筆與跨過 10 筆）、相關的新紀錄、無法判定的紀錄與它補上檔案之後、較舊的相關紀錄與反駁後來才匯入、只改標籤、改標題、改適用範圍、換電腦匯入、延後到期、暫停的專案升級後恢復、第 200 筆之後的列、1.7 的檔升級、較新者勝的匯入蓋過已隱藏的列（上面兩列）。

## 未證明的範圍

- 只有上面列出的情境；沒有做隨機序列，也沒有量新指紋在大資料庫的成本。原型逐筆讀位置或基準之後的紀錄，只用來看對錯，不是可用的查詢寫法。
- 知識頁相關待讀只收（筆數、最新一筆）。作廢一筆又匯入一筆較舊的，兩個值可能都不變；沒有造這個情境。
- 作廢一筆命中的紀錄也會改變指紋，未結項做完一筆也會讓「未結項」又出現。這些是「證據變少」，公式沒有區分，也沒有列進情境表。
- Knowledge 的比對有工作量上限；超過時該筆當下沒有提醒可算，換算會略過它。沒有造這個情境。
- 真實的 1.7.36 只驗升級，沒有驗它的匯出檔；匯出檔用的是 1.7.28 的。
- 「已請求更新」的頁由 Agent 整頁重讀，標記不會前進，所以「讀完並標記」那一列沒有它。
- D 的檔案路徑只比完全相同的字串，沒有處理改名；資料是均勻分布加一個熱門檔，實際專案的分布沒有量。
- 頁的內容版本不用 `version` 數字這一點只有讀碼，沒有實跑。
