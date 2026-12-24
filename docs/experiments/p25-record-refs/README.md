# record_refs 規格的紅隊與原型（#659，P2-5）

- 起點：`81de43ecf52b0fd04c66fb27afb81e0b79e2898d`。沒有改任何產品檔；原型不在產品的投影清單裡。
- 任務書：`git show a0a0e21a1b333f6dd8b71b5c63c8cb6ad9a5ed12:tools/gate-cloud/brief-p25-spec.md`
- 環境：Node 26.15.1（內建 SQLite 3.54.1），4 核心；VM 步數用 python3 的 SQLite 3.55.0 數。
- 前置：`pnpm install --frozen-lockfile && pnpm build`。下列指令都在本資料夾執行，只寫系統暫存目錄。

## 檔案

| 檔案 | 內容 |
|---|---|
| `projection.mjs` | 原型。`literal: true` 逐字照規格；預設帶下面三處修正 |
| `truth.mjs` | 獨立真值：不用原型或產品的程式，議題號碼用逐字元掃描 |
| `world.mjs`、`history.mjs`、`bulk.mjs` | 產品寫入入口、隨機歷史、大量合成資料 |
| `cases.mjs`、`mutants.mjs` | 15 個案例、22 個錯版 |

原型預設比規格多的修正：

1. 只收 `id.isWellFormed()` 的 id，其餘當 `invalid_json`。
2. 先看未結項的狀態，再量文字大小。
3. 展開號碼時一超過 K 就停。

## 指令與結果

| 指令 | 結果 |
|---|---|
| `node run-history.mjs --part <i>/4 --seeds 104 --steps 500`（i = 1–4 同時跑，各約 90 秒） | 52,000 步、15,435 次比對，0 差異 |
| `node run-history.mjs --seeds 4 --steps 300 --literal` | 種子 1、3、4 失敗（落單代理字元） |
| `node run-cases.mjs`、`node run-cases.mjs --literal` | 15/15、14/15 |
| `node run-mutants.mjs --part <i>/4` | 對照組綠，22 個錯版全紅 |
| `node run-findings.mjs` | F1–F10 全部 SHOWN（SHOWN＝反例成立） |
| `node run-readers.mjs --part <i>/4` | 三個讀者與今天的產品逐筆比對 |
| `node run-plans.mjs` | 查詢計畫，與 1,000 / 20,000 筆不相關資料下的步數 |
| `node run-cost.mjs` | 每列位元組、一片時間、finalize 之後那一片的語句與步數 |
| `node run-kill.mjs` | 另一個行程跑片段時用 SIGKILL 殺 40 次，補完後 0 差異 |
| `node run-inventory.mjs` | 獨立清冊、產品既有反查的查詢計畫、原始碼掃描 |

## 規格沒講、原型自己猜的地方

1. 欄位是 BLOB 或其他非文字型別：當 `invalid_json`。
2. id 含落單的代理字元：規格的「位元組相等」在 JS 字串與 SQLite 不同；逐字版照收，修正版略過並記 skip。
3. 狀態與大小誰先判斷：規格的順序是大小先，修正版改成狀態先。
4. 段落沒有 `sourceSessionIds` 鍵：照規格當 `invalid_json`，產品當作沒有來源。
5. 重疊的範圍 `#1-#3-#5`：照產品的命中方式，不重疊，得 1、2、3、5。
6. 位置字串 `<表序號>:<id>` 從第一個 `:` 切；第一張表從 null 開始，不能用 `id > ''`，否則漏掉空字串 id。
7. 擁有者列已不存在時的 skip 沒有專案。
8. 「P2-4 的永久刪除入口」在起點還不存在；原型只驗佇列路徑，沒驗「同一交易」。

## 限制

- 時間是這台機器單獨跑的數字；占比取決於資料組成，所以只給每列位元組與公式。
- 重開在歷史裡是同一行程關閉再開；真正的強制終止由 `run-kill.mjs` 另外測，沒有測斷電。
- 還原備份、`db:redact` 與較高版本的行為沒有測：對應的入口在起點還沒接上投影。
