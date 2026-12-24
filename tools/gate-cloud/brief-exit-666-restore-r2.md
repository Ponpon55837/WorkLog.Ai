# 實作任務書：只刪自己剛發佈、還沒啟用過的資料庫檔；切換要寫下才算（#666 第一批修正，雲端）

輪次：exit-666-restore 第 2 輪｜產品改動：有

不變式範圍：全部（桌面 App 與命令列中，發佈、刪除、切換資料庫檔的所有位置）

共用狀態：有（操作記錄、設定檔、名稱上的資料庫檔；入口見下方對照表，模型 redesign/own-file/own-file.model.out）

本任務不屬 Phase 2–4。不加 migration、欄位、表、索引；工作量帳本與凍結的預算檔不可變。
欄位讀者：不新增資料庫欄位，沒有新的 SELECT *；核對指令 `git grep -nE "SELECT \*|SELECT [a-z]+\.\*" -- packages/storage/src`。

基準：ae004f712575585340ee7476751f85cbdd6b2e3a（分支 claude/exit-666-restore）。從它開新分支 claude/exit-666-restore-r2，只推這一條；不改寫基準的六個 commit。

## 原則與證據
S/redesign/brief-principles.md 的重點：第一性原理找根因，不疊床架屋；能用資料不變式就用，其次已知演算法，最後才寫一般程式碼；能刪就刪。四問：是不是根因、同類有沒有一起找、能不能改成公式、有沒有為了過關動測試。（S 開頭與 redesign/ 開頭的檔案在主會話的機器，你讀不到，需要的內容都在本檔。）
- 設計處置：redesign/advice-666-own-file-disposition.md（H 0 M 0）；顧問：redesign/advice-666-own-file.md；設計與入口對照：redesign/design-666-own-file-v2.md；紅隊：redesign/rt-666-restore-r1.md。
- 前例：S/redesign/research-666-own-file-prior-art.md。盤點：redesign/research-666-own-file-inventory.md。處置：盤點列若有變動，以基準的程式為準重找一次，在回報列出。
- WI：S/wi-q/s-own666-1.out、S/wi-q/s-own666-2.out、S/wi-q/s-own666-3.out、S/wi-q/c-own666-1.out、S/wi-q/c-own666-2.out。

## 要修的問題（紅隊實測重現）
- 嚴重：複製到本機後切換成功，但設定檔連續寫不進去 ⇒ 流程當成失敗去刪檔，服務開著所以沒刪掉，記錄留開 ⇒ 下次啟動依路徑刪掉使用中的資料庫。
- 中等一：寫檔失敗時依路徑刪，刪到別的程式剛建的同名檔。
- 中等二：還原到新檔時，檢查名稱在鎖外，別的程式剛建的資料庫被搬走而且沒有說。

## 定案（最高優先；衝突時以本節為準）
三個 M 主會話都對照程式確認（backend.ts:158–187、246、301–311；setup-start.ts 的 commit；settings.ts 的 commitSettings），全部採用。模型重驗：反例 0／8,624 狀態，11 個錯版全紅。

| 項 | 裁定 |
|---|---|
| M-1 停服務條件 | 採。W ＝ (override 路徑 ?? 設定路徑, portChange 連接埠 ?? 設定連接埠)；停服務 ⟺ 服務已啟動 ∧ 磁碟上的設定沒有 W。備援連接埠不在 W 裡 |
| M-2 啟動過傳不回來 | 採。startOnce 判定已啟動的那一行記下路徑，收尾問 `served(path)`。一處寫、一處讀 |
| M-3 首次設定寫兩次 | 採。只寫一次；「還沒有設定檔」併進 M-1 的條件 |
| L-1 沒有回覆 | 採。一律告知「可能留下 X」；下次啟動只在檔案存在時說 |
| L-2 通知 | 採。只加種類 `copy-kept`，檔名取自記錄的 details；`copy-removed` 留著給舊記錄 |
| L-3 記錄換新鍵名 | 採，附條件：實作者要用 v1.7.36 的 packages/desktop-core 程式實跑「新鍵的開啟記錄」，證明不刪檔。跑不出來就停下回報，不要硬做。舊鍵的開啟記錄新版仍要認得（只說、只關） |
| L-4 | 隨 M-3 消失 |
| L3（連結內容經過另一個連結） | 不做，寫限制：不是退步、要分平台、和這次的根因無關 |
| 第 1 輪處置 M-3「移除沒成功就不關記錄，交給啟動復原」 | 作廢，由「一律關閉、下次啟動不刪」取代 |
| 少一次寫入機會 | 接受：一次暫時性失敗就回報切換失敗、留下副本，不會遺失資料 |
| 停服務後 | 由各入口現有的收尾帶回原資料庫，startOnce 不加帶回 |
| commit 順序 | 照下方「commit 順序」 |

## 設計
### 根因
收尾用「路徑」代表「我建的檔」；而且檔案交出去使用之後，仍保有刪除權。

### 公式
```
刪除(f)      ⟹ 同一個行程 ∧ 收到過身分 ∧ 名稱鎖內身分相符 ∧ f 沒有啟動成功過
下次啟動     ⟹ 永遠不刪；只關閉記錄、告訴使用者留下哪個檔
發佈(f)      ⟹ 名稱鎖內：名稱是空的（含殘留副檔）
切換成功     ⟺ 服務已啟動 ∧ 磁碟上的設定指向它（丟錯但 committed = true 也算已寫下）
身分缺任一邊 ⟹ 不刪
```
和研究建議的差別：研究要在操作記錄加「開始切換」標記，好讓下次啟動分辨能不能刪。這裡直接取消「下次啟動刪檔」，不需要標記、不需要十分鐘保護，也不碰 1.6.56「不信任記錄階段文字」的決定。代價：複製到一半當機會多留一份副本（最多一個資料庫大小），畫面告訴使用者檔名，由使用者決定。

### 改動
1. `updateSettings`：`committed: true` 的錯誤 ⇒ 更新記憶體、記一行、當成已寫下。只改這一處，所有呼叫者受惠。
2. `backend.ts startOnce`：路徑和連接埠一樣放進 `persistActive` 的 mutate，刪掉 301 行先改記憶體；磁碟上的設定沒有「這次要寫下的值 W」⇒ 停服務、回失敗（和連接埠現有分支、首次設定合成一個條件；備援連接埠不算）。更新同一個資料庫時路徑沒變，不停。
3. 停服務沒確認（`exited`、`portReleased`）⇒ 回需要修復，不刪檔。連接埠分支同改。
4. 刪掉 `local-copy.ts:309`、`ipc.ts:277` 重複的設定寫入。
5. 啟動成功過（問控制器的 `served(path)`）⇒ 不刪，回報檔名。啟動失敗 ⇒ 依身分刪。
6. 寫檔明確失敗 ⇒ 不刪（只有自己的暫存資料夾，會自己清）；沒有回覆 ⇒ 不刪、告訴使用者、關閉記錄。複製比照還原分出 unknown。
7. `restoreDatabase` 加「目標必須不存在」，在名稱鎖內用和 `writeDatabaseCopy` 同一個檢查；刪掉 `restore-to-local.ts` 鎖外的 existsSync。
8. 身分在名稱鎖內、發佈前從暫存檔讀，隨回覆帶回；沒有編號就回「無」，`removeMadeDatabase` 對「無」一律回 kept，身分改成必填。
9. `orphan-copy.ts` 的刪除路徑、十分鐘保護、`recovery-startup.ts:131` 的刪除一起刪掉，只留關閉記錄與提示。
10. 小項：L1 同一路徑進行中的分類共用一個 Promise；L2 `allowSchemaMigration` 判斷收進 `startOnce`；L4 CLI 訊息改成先把備份檔複製到本機；L5 連結繞圈 ⇒ 回 null；`uniqueCopyTarget` 改用 lstat。

（編號 L3「連結內容經過另一個連結」這批不做，寫限制。）

## 入口對照表
| 入口 | 現況 | 新規則 |
|---|---|---|
| 複製到本機：寫檔失敗 | 依路徑刪（M1） | 不刪 |
| 複製到本機：沒有回覆 | 依路徑刪 | 留、告知、關記錄 |
| 複製或還原後啟動失敗 | 依身分刪 | 依身分刪，沒有編號就留 |
| 啟動成功、設定沒寫下 | 刪檔或只記一行（H1） | 停服務、留檔、告知 |
| 下次啟動遇到開啟的記錄 | 依路徑刪（H1、A9） | 不刪，告知、關記錄 |
| 還原到新檔、名稱被別人占用 | 搬走別人的檔（M2） | 拒絕，不動任何檔 |
| 首次設定選「複製到本機」後寫設定失敗 | 可能刪掉設定指向的副本 | 啟動成功過 ⇒ 不刪 |

## 不做、列為限制
- 名稱鎖外的別的程式，在比對身分與刪除之間換掉檔案（毫秒級）。
- 啟動成功到設定寫下之間寫入的資料：檔案留著，不會遺失，但 App 回到舊資料庫。
- 1.7.36 讀到新版留下的開啟記錄仍會依路徑刪：新版在留檔時一定先關閉記錄；連關閉都寫不進去時無法避免。
- `backup.ts:271、748` 只憑路徑刪備份檔：不同的檔案種類，另記一張卡。

### 3. 改動 2 的條件

**式子**

```
W        ＝ (override 的路徑 ?? 設定原路徑, portChange 的連接埠 ?? 設定原連接埠)   ← 這次要寫下的值
磁碟有 W ⟺ 這次寫入成功（含 committed）∨ (設定檔存在過 ∧ 寫入前記憶體的這兩欄 = W)
停服務   ⟺ 服務已啟動 ∧ ¬磁碟有 W
```

`fallbackPort` 不在 W 裡：備援啟動不改設定的連接埠（`backend.ts:227` 的註解）。

| 情況 | W 和設定的差別 | 寫入失敗時 |
|---|---|---|
| 重啟、還原後啟動、維護後啟動 | 沒有 | 不停，記一行（現況，正確） |
| 「先備份再更新」（override 同一路徑） | 沒有 | 不停。設計已寫，Caddy 前例 |
| `portChange` | 連接埠 | 停、回失敗；`change-port.ts` 的 `rollBack` 帶回原連接埠（現況） |
| override 換路徑 | 路徑 | 停、回失敗、檔案留著 |
| `fallbackPort`，沒有 override | 沒有 | **不停**。照設計字面會停，是 M-1 |
| `fallbackPort` 加 override 換路徑 | 路徑 | 停。`start()` 之後回的是第一次的失敗，所以「啟動過」不能靠回覆傳（M-2） |
| `portChange` 加 override、三者同時 | — | 走不到：`startOnPort` 不帶 override，`start()` 在 `change-port` 時不試備援。式子仍然適用 |
| 首次設定 | 記憶體已是 W，但設定檔不存在 | 停、回失敗（M-3）。寫入成功就是成功，`commit` 不再寫 |

**301 行刪掉後要注意**：`persistActive` 的「沒變就不寫」比較含 `desired`，路徑進了 mutate 就會寫，沒問題。mutate 只在有 override 時才動路徑，其他時候用 `current.desired`，不要拿啟動前的 `settings` 快照蓋回去（甲7）。

**停服務後停在修復頁，還是帶回原來的資料庫？** `startOnce` 只負責停與回報，不帶回。帶回是各入口現有的收尾：

- 複製、還原到本機：`copyAndSwitch.restorePrevious()` 已經會帶回。301 行刪掉後記憶體仍是原路徑，它才真的啟動原資料庫；現況它會啟動新資料庫。
- 變更連接埠：`rollBack` 已經會帶回。
- 資料分頁「改用這個資料庫」（`ipc.ts:265`）：和這個入口其他的切換失敗一樣，顯示錯誤，使用者按重新啟動就回到原資料庫。不另外加帶回。
- 停服務沒確認時不帶回：`restorePrevious` 看到服務還在就不動，不會有兩個服務。

錯誤碼建議用一個專屬的（例如設定沒寫下），不要沿用 `REPAIR_REQUIRED`，頁面才能說「切換沒有生效，新檔留在 X」。

### 4. 改動 1：committed 當成功

`updateSettings` 的呼叫者全部走過一遍（`git grep -nE "updateSettings\(|commitSettings\(|writeDesktopSettingsAtomic\("`）：

| 呼叫者 | 現況遇到 committed 錯誤 | 改後 |
|---|---|---|
| `backend.ts:116` `persistActive` | 回 false、記憶體沒更新；換連接埠時停服務並回失敗，但設定檔已是新連接埠 | 正確 |
| `backup-directory.ts:66` `setFolder` | 丟錯；記憶體是舊資料夾，設定檔是新的，下次啟動才換 | 正確。`restartOn` 的「放回原資料夾」也一樣 |
| `login-item.ts:65、80` | 回失敗且不套用到系統，但設定檔已寫成開啟 | 正確 |
| `ipc.ts:277`、`local-copy.ts:309` | 丟錯 → H1 | 兩行刪掉 |
| `settings.ts:54` `commitSettings` | **不經 `updateSettings`**，丟錯 → 停服務、回失敗 | 採 M-3 後不再寫入 |

沒有呼叫者因此變錯。兩點說明：

- `committed` 的意思是「已改名、資料夾落盤失敗」。這時斷電，設定檔可能回到舊內容。因為成功後不刪任何檔，最壞是回到原資料庫、新檔還在，和設計列的限制同一類。
- `ShellState` 沒有記錄函式，「記一行」要給它一個（例如可指定的欄位）。不建議改成在 `writeDesktopSettingsAtomic` 裡吞掉錯誤：`settings.test.ts` 對這個錯誤有測試，而且操作記錄等其他寫入者共用 `AtomicFileError`。

**刪掉 277、309 的代價**：它們其實是第二次寫入的機會。刪掉後，一次暫時性的寫入失敗就會讓切換失敗並留下副本。可以接受，比較單純。

### 5. 期望值會改的既有測試

| 測試 | 改成 | 原因 |
|---|---|---|
| `startup-recovery.test.ts` 274–300「the copy to the local disk (L-10)」三個 | 關記錄；檔案在就通知 `copy-kept`，不在就不通知 | 舊行為錯（依路徑刪，H1、A9） |
| 同檔 305–428「settleOrphanCopy containment」五個 | 連同 `orphan-copy.ts` 的刪除一起刪。「設定指著它就不動」改成「設定指著它就不通知」 | 舊行為錯；十分鐘保護擋不住 A9 |
| `restore-to-local.test.ts:302`「leaves the record open, and the next start removes the file by it」 | 沒有回覆：檔案留著、記錄關閉、訊息帶檔名 | 舊行為錯。這是第 1 輪 M-3 的定案，這一輪取代它，處置檔要寫明 |
| `local-copy.test.ts:149`「is removed when %s」三個 | 沒有回覆：留、告知；明確失敗：不呼叫刪除；ok 但沒有身分：留、告知 | 舊行為錯（M1） |
| `local-copy.test.ts:168`「keeps its record for the next start」 | 記錄一律關閉 | 舊行為錯（H1 的後半） |
| `local-copy.test.ts:114、128` | 114 的鍵名若採 L-3 要改；128 的重試若採 L-3 可刪 | 設計連帶 |
| `database-copy.test.ts:244`「removes an orphan copy's leftovers without an identity」 | 沒有身分回 kept；身分改必填 | 舊行為錯（M1、甲3） |
| `backend-copy-facts.test.ts:79、92` | 參數型別跟著身分必填 | 介面連帶 |
| `shell-setup-start.test.ts:123、129`（寫設定丟錯就停服務） | 移到控制器的測試：首次設定寫入失敗由 `startOnce` 停 | **設計漏了**（M-3） |
| `backend-controller-port.test.ts:142` | 期望不變，另加「停服務沒確認」 | — |
| `copy-to-local.test.ts:122`「takes the copy back」 | 不變。照 M-2 的做法，判斷放在 `local-copy.ts` 的 `removeCopy` 裡，`runCopyToLocal` 不用改 | — |

不用改的：`settings.test.ts`（寫入函式仍然丟錯）、`login-item-controller.test.ts`、`backup-directory-controller.test.ts`。`docs/releases/1.8.0-notes.md` 有兩處提到清除孤兒副本，要跟著改；`docs/releases/1.6.51.md` 是歷史紀錄，不動。

### 6. 可以不做、會更單純的

| 項 | 建議 | 理由 |
|---|---|---|
| L3 連結內容經過另一個連結 | **這批不做，列限制或另開卡** | 舊算法也錯，不是退步；要分平台，Windows 與 macOS 沒有實機；罕見又複雜。和「只刪自己的檔」無關 |
| 改動 3 的獨立分支 | 縮成一行 | 啟動過的檔本來就不刪，停沒停只影響狀態顯示：沒確認就不要把 `state.backend` 設成 `stopped`，回同一個失敗。`first-run.ts:333` 那個停止採 M-3 後就不存在 |
| `orphan-copy.ts` 整檔、`CopySettlement`、十分鐘保護、`isOwnCopyPath`、`leftBehind` | 全刪 | 沒有破壞性動作，就不需要圍欄 |
| `FINISH_ATTEMPTS` 重試 | 採 L-3 就刪 | 它只為了不讓舊規則把活的副本當孤兒 |
| `restore-to-local.ts:87` 的預覽 | 刪 | 還原的回覆帶回身分後不需要。回覆要帶完整身分（含還原重寫後的 `database_id`），啟動時的 `expectedIdentity` 要用 |
| `commitSettings` 的寫入 | 刪（M-3） | — |
| L1 | 留，單獨一個 commit | 啟動改成先等探測，和 1.6.51「偵測與啟動平行」的決定不同；修法只是共用進行中的那一次 |
| L2、L4、L5、`uniqueCopyTarget` 改 lstat | 留，各自小 commit | 都是一兩行，互不相干。L2 不是毫秒級視窗 |
| 甲4 加建立時間 | 不做 | 產品流程 0/20 |

### 7. 給實作者：commit 順序、必寫測試、允許改動的檔

順序的原則：先讓收尾不再刪啟動過的檔，再動 `startOnce`。反過來的話，中間那個 commit 會在設定寫不進去時真的把檔刪掉（現況因為服務還開著，刪除回 kept）。

1. **設定寫入**：`updateSettings` 把 committed 當已寫下。
2. **收尾只認身分與「沒啟動過」**：`removeMadeDatabase` 身分必填、沒有編號回 kept；控制器記下啟動過的路徑；收尾依表處理（明確失敗不刪、沒有回覆留與告知、啟動過留與告知）；記錄一律關閉。
3. **切換要寫下才算**：路徑進 `persistActive`、刪 301 行、W 的條件、停止結果、首次設定只寫一次；刪 `ipc.ts:277`、`local-copy.ts:309`。
4. **發佈**：`restoreDatabase` 的「目標必須不存在」；身分在名稱鎖內從暫存檔讀，隨複製與還原的回覆帶回；刪 `restore-to-local.ts` 的 `existsSync` 與預覽。
5. **下次啟動**：刪掉刪除路徑；通知 `copy-kept`；（採 L-3 的話）新鍵名。
6. **小項**：L1、L2、L4、L5、lstat，各一個 commit。
7. **文件**：1.8.0 的說明、疑難排解若有提到。

必寫測試（每個都要在沒修時變紅，交回時附植入錯版的輸出）：

| # | 測試 | 沒修時 |
|---|---|---|
| T1 | 資料夾落盤丟錯：`updateSettings` 不丟錯，記憶體是新值 | 丟錯 |
| T2 | 換資料庫、寫入失敗：服務被停、回失敗、記憶體路徑沒變、`served(新檔)` 為真 | 回成功 |
| T3 | override 同一路徑、寫入失敗：不停、回成功 | 植入「有 override 就停」時紅 |
| T4 | 備援連接埠啟動：寫入成功與失敗都不停；備援加換路徑、寫入失敗：`start()` 回失敗且 `served` 為真 | 植入「比這次跑的連接埠」時紅 |
| T5 | 停止回報 `exited: false`：狀態不是 stopped，回失敗 | 現況設成 stopped |
| T6 | 紅隊 A1 改成回歸測試（真的資料庫、切換後寫入）：檔案還在、資料還在、記錄已關、訊息有檔名；模擬下次啟動後檔案仍在 | 檔案被刪 |
| T7 | 紅隊 A2、A3：寫檔失敗時別人的檔還在，沒有呼叫刪除 | 被刪 |
| T8 | 沒有回覆：不刪、告知、記錄關閉；之後檔案才出現也不被任何流程刪 | 被刪或記錄留開 |
| T9 | 沒有檔案編號：回 kept（研究 I2） | 回 removed |
| T10 | 紅隊 A4：還原到新檔途中別人建了資料庫 → `target-exists`，對方的檔與副檔不動，`backups/` 沒有多東西；只有殘留副檔時也拒絕 | 被搬走 |
| T11 | 發佈後、回覆前檔案被換掉：帶回的身分是自己發佈的那個，之後刪除回 kept | 刪到換上來的檔 |
| T12 | 下次啟動：記錄開著、檔案在、設定沒指它 → 檔案在、記錄關、有 `copy-kept` 與檔名；檔案不在 → 關、沒有通知；紅隊 A9 | 被刪 |
| T13 | 首次設定：設定檔只寫一次；寫入失敗 → 停、回失敗、沒有設定檔；走「複製到本機」時副本留著 | 寫兩次 |
| T14 | 新版寫的記錄沒有舊鍵；舊格式的開啟記錄由新版讀到時不刪（採 L-3 時） | — |
| T15 | 驗收時重跑 `S/adv-666-own/own-file.model2.mjs`：設計反例 0、錯版全紅（不進產品測試） | — |

允許改動的檔：

- `apps/desktop/src/main/`：`state.ts`、`backend.ts`、`local-copy.ts`、`restore-to-local.ts`、`ipc.ts`、`first-run.ts`、`settings.ts`、`recovery-startup.ts`、`repair-info.ts`、`index.ts`（只為接線）；L2 另含 `approve-migration.ts`、L5 含 `restore.ts`、L1 含 `storage-risk.ts`。
- `packages/desktop-core/src/`：`operations/orphan-copy.ts`（刪）、`operations/startup-recovery.ts`、`operations/journal-record.ts`（只加通知種類）、`shell/setup-start.ts`、`shell/copy-to-local.ts`（預期不用改）、`shell/i18n.ts`、`shell/setup-i18n.ts`、`backend/backend-supervisor.ts`（回覆的型別）、`index.ts` 的匯出。
- `apps/server/src/`：`database-copy.ts`、`restore-to-local.ts`、`backup-restore.ts`、處理子程序訊息的那個檔；L4 含 CLI 訊息檔。
- `packages/storage/src/backup.ts`（`restoreDatabase`、`writeDatabaseCopy` 的回傳）、`packages/schema` 的桌面訊息格式、`apps/desktop/src/renderer/repair/` 顯示通知的地方。
- 對應測試與 `docs/releases/1.8.0-notes.md`。
- 不可動：`packages/shared/src/database-path.ts`（L3 不做時）、`backup.ts:271、748`（另一張卡）、操作記錄的版本號。

## 給實作者的邊界清單

- W 用「要寫下的值」。備援連接埠不在 W 裡。
- 「設定檔存在過」用 `state.needsSetup` 判斷；首次設定失敗後 `failSetup` 把記憶體清掉，重試要重新走一次。
- 「啟動過」在 `startOnce` 判定已啟動的那一行記下，先於寫設定；鍵用呼叫 `start` 時的路徑字串，收尾用同一個字串問。集合只在這次 App 執行期間有效，這正是公式的「同一個行程」。
- 沒有回覆：告知要無條件，文字用「可能留下」。下次啟動：先 lstat，檔案在才通知。
- 檔案系統沒有檔案編號（FAT、exFAT）時，啟動失敗的副本每次都會留下並告知。列限制。
- `copy-removed` 留在通知種類與翻譯裡。操作記錄版本號不動。
- 還原的回覆要帶完整身分（路徑、檔案編號、`database_id`），不是只有檔案編號。
- 時間無法保存時的原樣複製（`restore-to-local.ts:78-83`）會對同一個目標先還原再複製：還原被拒時不可留下任何東西在名稱上，否則「目標必須不存在」會擋住接下來的複製。要有測試。
- 「目標必須不存在」用和 `writeDatabaseCopy` 相同的檢查（含殘留副檔），在名稱鎖內。
- 停服務會讓進行中的預覽子程序一起被取消（`previewGeneration`）；收尾的刪除要在停止回報之後才送。
- mutate 只在有 override 時改路徑，其餘用 `current.desired`。
- 限制照設計列的四條，再加：斷電時 committed 的設定可能回到舊內容；檔案留著。

## 測試規則
- 上表 T1–T14 每一個都要在沒修的程式上變紅，交回時附紅燈輸出；T15 由主會話跑。
- 只有「期望值會改的既有測試」表列的可以改；其他測試變紅就停下回報。
- Electron 畫面跑不起來就寫進未查。Windows、macOS 的行為以注入的平台參數測，寫明沒有實機。
- 測試的暫存目錄用 `realpathSync.native`；路徑比較用 tests/helpers/monorepo.ts 的 sameFolder。

## 停止條件
要加欄位、表、migration；任何預算數字要放寬；設計與程式不合而要自己選方向；要動到位置規則以外的產品行為；同一處修兩次不過 ⇒ 停下，寫清楚選項與最小反例，不要繞過。

## 固定規則
- Node 26.15.1（nodejs.org 下載，核對 SHASUMS256.txt），`pnpm install --frozen-lockfile`、`pnpm build`；改到 packages 的執行碼後先重建 dist 再跑 server、mcp 測試。
- 單一指令兩分鐘內，長的丟背景。不跑完整套件（主會話另派驗收）；跑相關的 tests/{desktop-core,server,storage,mcp}、`pnpm typecheck`、eslint、prettier、`node scripts/check-unused-exports.mjs`、`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`。每個 commit 單獨都要能過型別與這些測試。
- commit 用英文，寫式子、演算法名稱與成本、改前改後的數字、錯版，不寫模型名稱；結尾兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。
- 只推自己的分支；不開 PR、不留言、不寫 Work Intelligence、不改記憶筆記、不建其他工作階段或排程。記憶筆記裡的授權是給主會話的，對你不適用。只用合成資料，外部請求不含專案名稱或使用者資訊。

## 完成條件
最後一則回覆（繁體中文）標題「# 雲端實作結果 666-restore-r2」：每個 commit 的 40 位 SHA 與內容；測試與每個錯版的紅燈輸出；改到的既有測試逐條理由；v1.7.36 讀新記錄的實跑輸出；刪掉了哪些檔與函式、產品程式淨行數；給 CHANGELOG 的文字；根因、公式與成本；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用也要寫）；## 未查。如果之後又被要求補一則短回覆，請把整份報告重貼一次。
