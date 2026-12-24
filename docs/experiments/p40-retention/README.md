# 永久刪除後保留多久、立即清除能做到多乾淨

起始 SHA：`08266c76c53cb6ac4bc4d51221c9b667dc0d1022`。素材，沒有產品改動；只用合成資料。

## 結論

- **現在沒有真的清掉。**永久刪除一筆 Session 之後，主檔、WAL、搜尋索引與刪除前自動備份都還找得到原文；刪除後才做的備份也有（32 處）。
- **清得乾淨，但只有兩種做法站得住。**一種是依序做 FTS `optimize` → `VACUUM` → checkpoint；另一種是先整檔重寫一次，此後每個寫入連線都開 `secure_delete`，清除時只做 `optimize` → checkpoint。L 級（2.3 GiB）分別約 16 秒與 0.5 秒。
- **獨立檔案可行。**由主檔的一張帳本決定每一筆在哪裡，六個中斷點強制結束後都能復原，也都能重做。八個錯版全部變紅。
- **檔案很小。**每筆約 6 KiB；每天刪 10 筆，30 天約 1.8 MiB、90 天約 5.5 MiB。現在每刪一筆就留一份整庫備份，最多 3 份。
- **備份看得出來。**用備份自己的列判斷，每份讀約 0.4 MiB、7 ms，和備份大小無關；不看檔名。

## 重跑

```sh
pnpm install --frozen-lockfile && pnpm build
node docs/experiments/p40-retention/run.mjs        # S 級，全部，約 35 秒（第一次另需產生資料庫）
node docs/experiments/p40-retention/run.mjs --all  # 再加 M、L，估計需 16 GB 磁碟空間
```

每支腳本也能單獨跑；結束碼非 0 表示有一項和預期不同。

| 腳本 | 題目 |
| --- | --- |
| `residue.mjs` | B：每種清除做法之後，各處還剩多少 |
| `crash-files.mjs` | B：備份寫到一半被強制結束、`VACUUM` 的暫存檔（只在 Linux） |
| `cost.mjs --tier=S\|M\|L` | B：每一步的成本 |
| `trash.mjs`、`trash-check.mjs` | C：獨立檔案的原型與檢查 |
| `trash-sync.mjs` | C：用系統呼叫看兩個檔案落盤的次序（只在 Linux，需要 `strace`） |
| `size.mjs` | D：獨立檔案的大小 |
| `backups.mjs --tier=S\|M\|L` | E：判斷備份是否還有某筆內容 |

## 真值怎麼來

| 題目 | 真值 | 為什麼和規則不同形 |
| --- | --- | --- |
| B、E | 在檔案的位元組裡找特殊字串 | 不認識資料表、頁或索引 |
| C | 刪除前後把每張正式紀錄表全部倒出來比對 | 原型用變更紀錄還原，倒出的程式不知道有變更紀錄 |
| C 中斷 | 另一個程序在該點對自己送 `SIGKILL` | 不是模擬例外 |
| C 落盤 | `strace` 記下的寫入、落盤與刪檔次序 | 不看設定值 |
| D | 實際檔案大小；另由各表文字長度加總當下限 | 估算公式只用 1% 的樣本 |

特殊字串把同一組 12 個字母重複四次。FTS5 會省略相鄰詞的共同字首，直接找整個字串只找到 3 處；找重複單位有 45 處。

## A. 前例

每一則都讀了原始文件或原始碼。「未提」只表示讀過的那幾份沒有寫。

| 系統 | 保留期 | 可調整 | 立即清除的範圍 | 備份 | 使用者看到的字 |
| --- | --- | --- | --- | --- | --- |
| Joplin（筆記） | 90 天 | 1–300 天，可關閉自動清除 | 清空垃圾桶內的筆記 | 未提 | 「Keep notes in the trash for」 |
| Trilium（筆記） | 7 天 | 可 | 所有已刪筆記；程式只有 SQL `DELETE` | 未提 | 「Erase deleted notes now」 |
| Git（版本控制） | 90 天；已不可達的 30 天 | 可，`now` 或 `never` | `reflog expire` 之後再 `gc --prune=now` | 不適用；別人的複本見 GitHub | 指令與設定 |
| Nextcloud（雲端硬碟） | 至少 30 天，空間不足才清 | 最短、最長、停用 | 垃圾桶內的檔案 | 未提 | 「Deleted files」「Delete permanently」 |
| GitLab（專案） | 30 天 | 自架可調 | 該專案 | 未提 | 「Pending deletion」「Restore」 |
| Synapse（有 GDPR 刪除需求） | 撤回的原文 7 天 | 可，`null` 為不清 | 停用帳號時 `erase: true` | 未提；磁碟空間要另外 `VACUUM` | 管理介面 |
| SQLite（資料庫） | 無 | 無 | 見原句 | 不處理其他檔案 | 無 |

原句與出處：

- [Joplin 設定](https://github.com/laurent22/joplin/blob/dev/packages/lib/models/settings/builtInMetadata.ts)：「Automatically delete notes in the trash after a number of days」；[說明](https://github.com/laurent22/joplin/blob/dev/readme/apps/trash.md)：「When a note is deleted it is moved to the trash.」
- [Trilium 預設值](https://github.com/TriliumNext/Trilium/blob/main/packages/trilium-core/src/services/options_init.ts)（`eraseEntitiesAfterTimeInSeconds` 為 604800）；介面文字：「Deleted notes are first only marked as deleted and can be recovered from Recent Notes. After a period of time, they are permanently erased.」
- [Git gc 設定](https://github.com/git/git/blob/master/Documentation/config/gc.adoc)：「The value "now" expires all entries immediately, and "never" suppresses expiration altogether.」；[git-gc](https://github.com/git/git/blob/master/Documentation/git-gc.adoc) 說 `--prune=now`「increases the risk of corruption if another process is writing to the repository concurrently」。
- [Nextcloud](https://github.com/nextcloud/documentation/blob/master/admin_manual/configuration_files/trashbin_configuration.rst)：「items are retained for at least 30 days」。
- [GitLab](https://gitlab.com/gitlab-org/gitlab/-/blob/master/doc/user/project/working_with_projects.md)：「If you do not want to wait for the configured retention period to delete a project, you can delete the project immediately.」
- [Synapse 設定](https://github.com/element-hq/synapse/blob/develop/docs/usage/configuration/config_documentation.md)：「How long to keep redacted events in unredacted form in the database.」；[管理 API](https://github.com/element-hq/synapse/blob/develop/docs/admin_api/user_admin_api.md)：「mark the user as GDPR-erased」。
- [SQLite pragma](https://www.sqlite.org/pragma.html#pragma_secure_delete)：「Applications that wish to avoid leaving forensic traces after content is deleted or updated should enable the secure_delete pragma prior to performing the delete or update, or else run VACUUM after the delete or update.」也說 FTS3 與 FTS5「might leave forensic traces in their shadow tables even if the secure_delete pragma is enabled」。
- [SQLite FTS5](https://www.sqlite.org/fts5.html)：舊詞留在檔案裡「until they are eventually removed by merge operations」；它自己的 `secure-delete` 選項「may not be set on contentless-delete tables」，本產品的 `search_fts` 正是這一種。

兩則不是保留期、但結論相同的前例：

- [GitHub 移除敏感資料](https://github.com/github/docs/blob/main/content/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository.md)：「You cannot remove sensitive data from other users' clones of your repository」。已經離開的複本清不到，只能告訴使用者。
- [Cassandra tombstone](https://github.com/apache/cassandra/blob/trunk/doc/modules/cassandra/pages/managing/operating/compaction/tombstones.adoc)：離線太久的節點會讓刪掉的資料「reappear in the cluster」。還原舊備份是同一件事。

歸納：7 到 90 天都有人用，30 天最常見（Git、Nextcloud、GitLab）；除了 GitLab.com 的 30 天，保留期都能調整；讀過的文件沒有一份說會替使用者自動刪備份。

## B. 清得乾淨嗎

### 現在留在哪裡，哪一步解決哪一格

S 級，5,000 筆、90 MiB。主檔單位是頁，其他是處；0 表示找不到。

| 做法 | 空閒頁 | 搜尋區段 | 其他表 | WAL | 刪除前備份 |
| --- | --- | --- | --- | --- | --- |
| 現在的產品 | 0 | 3 | 13 | 88 | 140 |
| checkpoint | 3 | 3 | 9 | 0 | 140 |
| `optimize`＋checkpoint | 2 | 0 | 9 | 0 | 140 |
| `VACUUM`＋checkpoint | 0 | 3 | 0 | 0 | 140 |
| `secure_delete`＋checkpoint | 0 | 3 | 0 | 0 | 140 |
| 再加 FTS 自己的 `secure-delete` | 0 | 3 | 0 | 0 | 140 |
| `secure_delete`＋`optimize`，不做 checkpoint | 0 | 3 | 13 | 0 | 140 |
| `secure_delete`＋`optimize`＋checkpoint | 0 | 0 | 0 | 0 | 140 |
| **同上，但先前改過內容、合併過索引** | **2** | 0 | 0 | 0 | 160 |
| 同一段歷史，`secure_delete` 從頭開著 | 0 | 0 | 0 | 0 | 160 |
| 同一段歷史，`optimize`＋`VACUUM`＋checkpoint | 0 | 0 | 0 | 0 | 160 |
| 錯版：刪完才開 `secure_delete` | 0 | 0 | 9 | 0 | 140 |
| 錯版：先 `VACUUM` 再 `optimize` | 2 | 0 | 0 | 0 | 140 |
| 錯版：checkpoint 時有人在讀（`busy=1`） | 0 | 3 | 13 | 0 | 140 |
| `db:maintain`，S 級 | 0 | 0 | 0 | 0 | 140 |
| `db:maintain`，幾乎空的資料庫 | 0 | 3 | 0 | 0 | 140 |

- 「其他表」不是查得到的列，而是使用中的頁裡沒有覆寫的空位。刪除後任何一張表都查不到那筆 Session 的字。
- 每一步只解決一格：`secure_delete` 或 `VACUUM` 管表格的頁，`optimize` 管搜尋區段，checkpoint 管 WAL。`VACUUM` 會把搜尋區段原樣搬過去。
- `db:maintain` 先 `VACUUM` 再重建索引，次序相反；S 級乾淨只是舊頁剛好被蓋掉。它自己做的備份還有 32 處。
- 從那筆 Session 整理出來的 Knowledge 會留下，內文也在。這是現有設計，清除不會動它。

### 最小反例

刪除當下才開 `secure_delete`，再做 `optimize` 與 checkpoint，看起來乾淨。只要那筆 Session 以前改過一次摘要、索引合併過一次，舊字就已經在空閒頁裡，那時 `secure_delete` 還沒開；清完仍有 2 頁。

### 其他檔案

| 檔案 | 處 |
| --- | --- |
| 刪除前的手動備份／刪除前自動備份 | 132／140 |
| 刪除前匯出的 SQLite／JSON | 132／52 |
| **刪除後才做**的備份／匯出的 SQLite | 32／32 |
| 刪除後匯出的 JSON | 0 |
| 備份寫到一半被強制結束留下的暫存副本 | 136 |
| `VACUUM` 的暫存檔：刪除前／刪除後／先做 `optimize` | 140／32／0 |

中斷留下的暫存副本在重新開啟資料庫時不會清掉，下一次備份才會。

### 成本

寫入 MiB／時間 ms。Node 26.15.1，4 核 Xeon 2.10 GHz。時間只供參考。

| 步驟 | S（5,000 筆，90 MiB） | M（20,000 筆，378 MiB） | L（100,000 筆，2,345 MiB） |
| --- | --- | --- | --- |
| 永久刪除一筆（現在，含整庫備份） | 87／398 | 361／1,221 | 2,229／7,172 |
| checkpoint | 0.9／4 | 0.5／2 | 0.6／35 |
| `optimize`（刪一筆之後） | 2.8／23 | 19／101 | 70／467 |
| `optimize`（沒有新變更） | 0／0 | 0／0 | 0／0 |
| `VACUUM` | 256／442 | 1,079／1,804 | 6,691／15,771 |
| 寫入 100 筆，`secure_delete` 關 → 開 | 39→41／708→809 | 38→40／740→696 | 39→40／861→751 |

- VM 步數在這裡沒有意義：`optimize` 11 步、`VACUUM` 4 步、checkpoint 6 步，不隨大小改變，因為實際工作不在 VM 裡。所以以寫入位元組為準。
- `secure_delete` 開著多寫約 5%。
- SQLite 文件說 `VACUUM` 需要「as much as twice the size of the original database file」的可用空間。L 級約 4.6 GiB。

## C. 獨立檔案

### 規則

主檔多一張帳本，每次刪除一列，狀態是 `kept`、`restored` 或 `purged`；獨立檔案只放內容。

```
可還原(d)   ⟺ 帳本(d) = kept ∧ d 在獨立檔案裡
殘留(d)     ⟺ d 在獨立檔案裡 ∧ 帳本(d) ≠ kept          → 移除
未清完(d)   ⟺ 帳本(d) = kept ∧ d 不在獨立檔案裡        → 再清一次
```

| 動作 | 次序 |
| --- | --- |
| 刪除 | 獨立檔案存好內容 → 主檔一個交易：刪除＋帳本 `kept` |
| 反悔 | 主檔一個交易：寫回＋帳本 `restored` → 移除獨立檔案那份 |
| 清除、到期 | 移除獨立檔案那份 → 清主檔（B 的做法，checkpoint 要確認 `busy=0`）→ 帳本 `purged` |

不能把兩個檔案放在同一個交易：SQLite 的 [ATTACH 說明](https://www.sqlite.org/lang_attach.html)寫明，WAL 模式下若主機在提交途中當機，可能只有部分檔案有變更。

要存哪些內容不用手寫表單：用 SQLite 的 session 變更紀錄錄下產品自己的 `deleteSession`，再反過來。測試的那筆一共動了 15 張表、16 列。

### 情境

| 情境 | 結果 |
| --- | --- |
| 刪除後反悔 | 每張表和刪除前一樣（新的排序戳記除外） |
| 刪主檔前中斷 | 主檔還有這筆，殘留移除，可再刪 |
| 刪主檔後中斷 | 主檔沒有，可還原 |
| 寫回主檔前／後中斷 | 還在獨立檔案／已回主檔，殘留移除 |
| 清掉獨立檔案後、清完主檔後中斷 | 復原時再清一次，記為 `purged` |
| 滿 30 天前 1 毫秒／滿 30 天／再跑一次 | 清 0／1／0 筆 |
| 清除時有人在讀 | 拒絕說「已清除」；讀的人離開後再做一次就乾淨 |
| 刪除進行中，另一個程序啟動復原 | 讓開，不動資料 |
| 還原後中斷、又刪一次 | 只有最後那份可還原 |
| 專案已刪、同一識別鍵又寫入、資料庫已升級 | 拒絕，主檔不變，那份還在 |
| 刪除後有人改過同一個欄位 | 不蓋掉，回報略過 |
| 還原到「還沒有那筆 Session」的舊備份 | 那份還在，仍可反悔；另一端不存在的列不寫回並回報 |
| 兩筆互相關聯都刪：後刪的先反悔 | 完全復原 |
| 同上，先刪的先反悔 | 兩筆都回來，關聯與知識頁審閱依據不回來，有回報 |

### 錯版（全部變紅）

| 錯版 | 壞在哪裡 |
| --- | --- |
| 先刪主檔、再寫獨立檔案 | 原文遺失 |
| 反悔時先移除獨立檔案那份 | 原文遺失 |
| 先記「已清除」再清 | 說已清除，檔案裡還有字 |
| 復原時不拿主檔寫入鎖 | 把進行中的刪除當殘留，原文遺失 |
| 用「主檔沒有這筆」判斷能不能還原 | 同一筆有兩份可還原 |
| 獨立檔案不開 `secure_delete` | 清除後還有 68 處 |
| 還原舊備份後，把帳本沒有的那份當殘留 | 原文遺失 |
| 主檔用 `synchronous=NORMAL` | 移除獨立檔案那份時，主檔還有 164 次寫入沒有落盤 |

最後一項是隱藏的前提：產品沒有明寫 `synchronous`，靠的是預設值 FULL。

## D. 大小

S 級，用產品自己的刪除，次序由固定種子決定。

| 刪除 | 筆數 | 獨立檔案 | 每筆 | 占主檔 |
| --- | --- | --- | --- | --- |
| 1% | 50 | 0.31 MiB | 6.4 KiB | 0.3% |
| 10% | 500 | 3.04 MiB | 6.2 KiB | 3.4% |
| 50% | 2,500 | 15 MiB | 6.3 KiB | 17% |

每筆中位 5.7 KiB、95 百分位 6.7 KiB、最大 24.7 KiB。公式：**大小 ≈ 每天刪除筆數 × 保留天數 × 每筆大小**。

| 合成速率 | 30 天（公式／模擬最高） | 90 天（公式／模擬最高） |
| --- | --- | --- |
| 每週 1 筆 | 0.03／0.08 MiB | 0.08／0.14 MiB |
| 每天 1 筆 | 0.18／0.28 MiB | 0.55／0.67 MiB |
| 每天 10 筆 | 1.84／2.18 MiB | 5.51／5.88 MiB |
| 每天 100 筆 | 18／19 MiB | 55／56 MiB |

- 錯版：用「主檔大小 ÷ 筆數」推 50% 得 45 MiB，實際 15 MiB。主檔大半是索引，不會跟著進獨立檔案。
- 合成資料的文字比真實資料短。一筆 Session 的 `handoffContent` 上限是 20 萬字，全放滿時單筆約 200 KiB（英文）到 600 KiB（中文）。
- 內容清掉後檔案不會自己縮小；要另外 `VACUUM`，清空後 12 KiB。

## E. 備份

### 判斷

唯讀打開備份，依序看：

1. `sessions` 有這個 ID → **內容還在**。
2. 沒有，但 `session_deletion_audit` 有它，且帳本不是 `purged` → **可能有殘字**（刪除後、清除前做的）。
3. 都沒有，或帳本是 `purged` → **沒有**。
4. 打不開、不是本產品的資料庫、旁邊有未合併的 WAL → **看不出來**，不能說沒有。

十種備份和位元組搜尋比對，沒有一份把還有字的說成沒有。schema 31 到 46 共 16 種舊結構不必升級就能看。

- 錯版「看檔名或檔案時間」漏掉改過名的那一份。
- 錯版「只看 `sessions`」漏掉刪除後、清除前做的那一份（32 處）。

| 每份成本 | S | M | L |
| --- | --- | --- | --- |
| 這條規則：讀／時間 | 0.4 MiB／7 ms | 0.4 MiB／7 ms | 0.4 MiB／7 ms |
| 列出全部 Session ID | 0.5 MiB／9 ms | 0.7 MiB／35 ms | 2.2 MiB／245 ms |
| 產品的完整檢查 | 154 MiB／114 ms | 660 MiB／477 ms | 沒有量 |
| 逐位元組搜尋 | 90 MiB／72 ms | 378 MiB／263 ms | 2,345 MiB／1,954 ms |

### 刪掉一份會失去什麼

- 那個時間點的還原機會。
- **只在那一份裡**的 Session：備份的 ID 減去主檔的，再減去其他備份的。每刪一份都要重算：測試裡刪掉備份 1 之後，備份 2 才變成某一筆的唯一一份。

產品只知道自己備份資料夾裡的檔案。使用者匯出或複製到別處的檔案，列不出來也清不到，只能提醒。

## F. 給使用者的三題

### 1. 永久刪除之後，要讓你反悔多久？

- **30 天（建議）**：30 天內可以一鍵放回來。每天刪 10 筆也只占約 2 MB。日後可以在設定裡改天數。
- **90 天**：反悔的時間更長，同樣的用量約占 6 MB；內容也在你的電腦上多留兩個月。
- **不自動清除**：一直留到你自己清掉。忘了清，刪掉的內容就一直在。

建議 30 天：空間不是問題，差別只在內容多留多久；同類軟體也以 30 天最常見。

### 2. 按「立即清除」，要清到什麼程度？

- **只從清單移除**：馬上完成，但資料庫檔案裡還找得到原本的文字，懂技術的人撈得出來。
- **連檔案裡的痕跡一起清掉（建議）**：從此不能反悔。每次不到 1 秒（10 萬筆工作紀錄時約 0.5 秒）。升級後要先整理一次資料庫，10 萬筆約 16 秒，期間不能寫入，並需要約兩倍大小的可用空間。
- **每次都重寫整個資料庫**：一樣乾淨，不必事先整理；但每次清除都要等，10 萬筆約 16 秒。

三種都不會動到你的備份、匯出的檔案，以及從那筆紀錄整理出來的知識。

### 3. 舊備份裡還有那份內容，怎麼辦？

- **列出來，由你逐份決定，預設不刪（建議）**：每份會寫明「內容還在」「可能有殘字」或「看不出來」，以及刪掉它會失去哪一天的還原機會、哪些只剩這一份的紀錄。
- **清除時一起刪掉那些備份**：最乾淨，但可能一次失去全部的還原點，資料庫壞掉時就救不回來。
- **只提醒，不列出來**：最簡單，但你不會知道內容還在哪裡。

建議逐份決定：刪備份無法復原，而看一份只要 7 毫秒。

## 給實作者的清單

### 要改的地方

| 位置 | 要做的事 |
| --- | --- |
| `packages/storage/src/session-deletion-service.ts` `SessionDeletionService.deleteSession` | 用獨立檔案取代刪除前的整庫備份，這是 `pre-session-delete` 的根因：每次清除都會被它自己留下的備份打敗 |
| `packages/storage/src/database-open.ts` `connect` | 開 `secure_delete`；明寫 `synchronous=FULL` |
| `packages/storage/src/schema-migrations.ts` | 新增帳本表；編號由主會話分配。既有資料庫要先 `optimize` → `VACUUM` 一次，不能放在 migration 的交易裡 |
| `packages/storage/src/database-maintenance.ts` `maintainDatabase` | 重建索引與 `optimize` 移到 `VACUUM` 之前 |
| `packages/storage/src/search-repository.ts` | 新增 `optimize` 的入口；`rebuildIndex` 留意舊區段 |
| `packages/storage/src/backup.ts` | 三值判斷；`restoreDatabase` 之後讓獨立檔案接手（換了 `database_id`）；啟動時清理中斷留下的暫存副本 |
| `packages/storage/src/project-data-transfer.ts` | 決定帳本要不要匯出（建議不要）；獨立檔案的列格式可以沿用它對舊 schema 的處理，解掉「升級後不能反悔」 |
| `packages/storage/src/store.ts`、`packages/schema/src/index.ts`、`packages/core/src/index.ts`、`packages/core/src/time-columns.ts` | 反悔、清除、清單的方法與型別；`backupFileName` 欄位的去留 |
| `apps/server/src/routes/sessions.ts`、`apps/web/src/composables/useRecordVoid.ts`、`stores/sessions.ts`、`utils/format.ts`、`utils/labels.ts`、`i18n/locales/{zh-TW,en-US}.json` | 新動作與文字；現在寫的是「刪除前備份：…」 |
| `docs/architecture.md`、`docs/rest-api.md`、`docs/user-guide.md` | 刪除的說明 |

### 會踩到的測試與登記檔

- `tests/storage/session-deletion*.test.ts`、`pre-write-backup-lock`、`backup-schema-version`：假設刪除會做備份。
- `tests/storage/project-data-coverage`、`text-column-coverage`、`schema-migrations`、`tests/fixtures/upgrade`：每張新表都要登記或產生。
- `tests/storage/agent-review-reversal`、`request-settlement`、`cleanup-request-cursor`、`knowledge-page-review-basis`：反悔會讓請求回到未完成。
- `tests/web/api/domains`、`tests/e2e/session-panel-sequence`、`tests/e2e/work-intelligence`：畫面文字與回應欄位。

### 必測

1. C 的六個中斷點，用真的強制結束。
2. 清除後的位元組搜尋，含「先前改過內容、合併過索引」那段歷史。
3. checkpoint 回報 `busy` 時不能說已清除。
4. 兩個程序：一個在刪除、一個啟動並復原。
5. 還原舊備份之後，獨立檔案裡的那份不能被當成殘留。
6. 滿 30 天的邊界，以及系統時間往回調。
7. 備份判斷的四種答案，含改名、舊結構、截斷。
8. 每張正式紀錄表都要有主鍵，也不能出現 BLOB（變更紀錄與獨立檔案格式的前提）。

## 未證明的範圍

- **斷電**：只看了寫入與落盤的次序，沒有真的斷電；硬碟謊報落盤不在內。
- **檔案系統與硬體**：SSD 的磨損平均、快照、雲端同步資料夾、作業系統的備份都可能留有舊頁，本實驗看不到。`VACUUM` 的暫存檔刪掉之後，磁碟上的位元組也沒有檢查。
- **平台**：只在 Linux 跑過；Windows 的檔案鎖與改名沒有測。
- **其他刪除**：只做了 Session。永久刪除專案（同樣先做備份）與知識頁（沒有備份，直接刪）會留下同樣的殘字，沒有做原型，也沒有量大小。
- **編輯留下的舊字**：改摘要也會留下舊字。備份的三值判斷只回答「刪掉的 Session」，不回答「改掉的句子」。
- **資料庫升級後反悔**：原型直接拒絕，沒有做轉換。
- **原型的到期清除逐筆清主檔**：正式做法應該整批清一次。沒有量多筆到期的成本。
- **刪除成本**：原型仍呼叫產品的 `deleteSession`，所以仍含整庫備份；拿掉之後的成本沒有量。
- **從備份裡單獨拿掉一筆**：沒有做；以成本表推估，至少要複製並重寫整份備份。
- **已清除的內容可能因還原舊備份而回來**：沒有做攔截。
- **真實使用者的刪除頻率**：不知道；表裡都是合成速率。
