# 回查第 1 組：匯入、匯出、備份（recheck-1 第 1 輪）

規則模型：無新規則（這是審查報告，只記發現，不定規則）
例外：無

結論：六份任務書要做的本體沒有找到錯。放寬一層後找到 6 處同類沒處理，沒有會弄丟工作內容的。最該先修的是 M1：同一條規則的專案慣例標記，在乙電腦被拿掉又由人放回去之後，甲電腦永遠收不到，預覽卻說「保留這台的設定」。
回查結論：H 0 M 1 L 5｜漏掉的同類 6

產品樹 `w-mb`，e688ef71c（只讀，結束時 `git status --short` 為 0 行）。重現腳本 `recheck1/*.mjs`，輸出在 `recheck1/out/`。全部是合成資料，走 REST 與 Agent 入口，Node 24.24.0。

## 總表

| 任務書 | 放寬後找到（搜尋行數） | 已處理 | 不適用 | 漏了 |
|---|---|---|---|---|
| ahead-put-back-screen | 刪除紀錄的讀寫點 19 | 預覽、結果、命令列、交接檔匯入、Agent 重送 | 重建用的內部讀寫 | 1（L5） |
| ahead-import-choose | 有版本的 9 張表；匯入選項的入口 3（網頁、REST、命令列） | 9 張表都能問；三個入口都擋沒選就匯入 | 只追加的歷史 | 0（L5 也違反它，不重複計） |
| english-import | 網頁直接顯示伺服器 reason 27；`error.message` 5 | 中文變英文那個方向 | 存進資料庫的句子（使用者先前的規則：照原文） | 2（L3、L4） |
| backup-bucket | 建立備份的呼叫與定義 20；種類 8 | 8 種各自成組，標籤都有 | 時間修復指令走升級備份 | 0 |
| convention-flag | 拿掉或放回標記 17；`"local"` 欄位 12 | 審查撤銷、第一次匯入、名額 | 真的只屬於這台的欄位 | 3（M1、L1、L2） |
| ahead-release-deps | 發行清單 20 個套件 | 圖示庫換成 Phosphor 後清單已跟著換 | 只在打包時用的工具 | 0 |

搜尋行數含宣告與註解，不是問題數。

## 漏掉的

### M1 慣例標記在另一台放回後，這台收不到（convention-flag）
**遇到什麼**：甲把一條規則設為專案慣例，匯到乙。乙的 Agent 封存它，匯回甲，甲的標記跟著被拿掉（預覽有說）。乙的人按「撤銷」，規則與標記都回來。再匯回甲：規則恢復使用，標記沒有。甲的人從來沒取消過，Agent 在甲開工時少了這條慣例。之後再匯幾次都一樣。

重現（`node c4.mjs`、`node c5.mjs`）：
```
乙 撤銷後          active，標記 02:07:18.045（原時間）
甲<-乙 再匯入      conventionsKeptLocal 1；甲 active，標記 NULL，撤回紀錄 {by: system, reason: archived}
```
同樣結果的還有三種：乙的 Agent 用新規則取代後撤銷；乙的人自己封存、恢復、重新設定；乙有工作回報不成立，人確認後重新設定。

- **位置**：`project-data-transfer.ts:1955` 的 `opensToMark` 只收「兩欄都是 NULL」或 `import_cap`。但 `withdrawConventionOnUpdate`（:1811）替匯入寫下的撤回也算成「這台回答過」。那不是人的回答，是上一份檔案的內容。
- **說明誤導**：預覽那句列的原因是「在其中一台取消過、標題或內文不同、已封存、需要複查，或已有 5 筆」，這裡一個都不成立。
- **先前想過嗎**：顧問試過「所有系統撤回都可收」而放棄，理由是會繞過「反駁作廢後不自動恢復」（advice-convention-flag.md:210），沒有單獨看匯入寫的那種。使用手冊:722 寫「條件是你在這台沒有設過」，字面上包含這個結果，但它和 B 段「撤銷會恢復」合起來就矛盾。card-convention-withdraw-travels 是反方向（取消要跟著走），不涵蓋。
- **為什麼測試沒抓到**：隨機測試有封存與恢復，但它的標準答案寫了同一個假設。`tests/helpers/conventions-random.ts` 的 `imported()` 要求 `!next.had`，`had` 是「這台曾經有過標記」，不是「人在這台取消過」，所以把漏掉的當成正確。修法一定會讓這個測試變紅，要先裁定，再把標準答案改成「人在這台取消過、或人在這台封存過」。
- **補得回來嗎**：可以，人在甲重新設定一次，前提是注意到。
- **要裁定的**：先確認採不變式（人沒取消就要在），還是維持「這台有過就不收」；維持的話至少把預覽那句改對。`needs_review` 那種（第四種）這樣改仍收不到，因為先前裁定不自動恢復；建議併進 withdraw-travels 卡。`import_changed` 也只有匯入會寫，照同一條理由應一起收，這個沒有測。
- **新舊**：1.7.36 的匯入完全不帶標記，所以結果以前就有；「撤銷會放回、匯入會帶過去」是這次的承諾，缺口在這次的規則裡。

### L1 同一次封存，按「撤銷」標記會回來，按「恢復使用」不會（convention-flag）
Agent 封存一條慣例後，網頁有兩個地方可以救回。審查結果的「撤銷」放回標記；知識頁的「恢復使用」只恢復規則（`node c3.mjs` 的 restore：active、標記 NULL；c4 的 overturn：標記原值）。被 Agent 取代後，封存新的、恢復舊的，也一樣（`node c1.mjs`）。
- 位置：`agent-review-service.ts:1933` 是 `putBackConvention` 唯一的呼叫；`knowledge-service.ts` 的 `updateKnowledge` 恢復時不看。
- 補救：知識頁會顯示「專案慣例已撤回」，選單可重新設定，所以是 L。
- 最小修法：先裁定「人按恢復使用」算不算撤銷那次封存。算的話，由 Agent 封存的那種走同一個 `putBackConvention`；不算的話，恢復後的通知加一句。
- 「恢復使用」不放回標記以前就有；兩個按鈕結果不同是這次才出現的（1.7.36 沒有 `putBackConvention`）。

### L2 人恢復新版規則，舊版的慣例被取消，網頁沒說（convention-flag）
舊規則是慣例，人把取代它的新版「恢復使用」。舊規則被封存、慣例被取消。伺服器回了 `warnings`（"…this change withdrew it. Tell the user…"），網頁只顯示「Knowledge 已恢復使用。」（`node c2.mjs` 最後一行）。
- 位置：`git grep -n "warnings" -- apps/web/src` 只有型別與私密標記用到；`useKnowledge.ts:239` 的 `setKnowledgeStatus` 丟掉結果。
- Agent 那一側的同類由 human-text-kept 處理；它寫明不改網頁提示文字，所以這條沒人做。
- 補救：恢復舊版再重新設定。最小修法：網頁看到這個警告時多說一句。以前就有。

### L3 匯入前備份失敗，中文畫面顯示英文（english-import）
備份資料夾不能寫時按匯入，中文與英文都得到 "The required pre-import backup could not be created; nothing was imported."（`node l1.mjs`，暫存檔與直接匯入兩個入口都是）。
- 位置：`apps/server/src/http.ts:381` 寫死英文。雙語句子早就有：`import-refusal-text.ts:36` 的 `backupFailed`，已經隨錯誤帶上來，被這裡蓋掉。網頁 `stores/project-data-transfer.ts:41` 直接顯示伺服器的句子。這是兩份規則說同一件事。
- 實作回報寫「基準就是固定英文，不改」，沒有查到中文使用者看得到。
- 最小修法：刪掉寫死的那句，用同一個函式裡已算好的 `message`。資料沒有變更，不影響內容。1.7.36 就有。

### L4 專案暫停後，網頁顯示英文原因（english-import）
另一個分頁把專案設成暫停，這頁再按「匯入舊紀錄」：中文畫面出現 "Project recording is paused. No work data was read or stored."（`node l2.mjs`）。改知識、設慣例、作廢工作的回應也一樣；這三個只看了回應，網頁會不會先擋掉沒有逐一確認。
- 位置：`packages/project-policy/src/index.ts:135、203`；網頁 `stores/handoff-import.ts:132、170`。顯示原因的寫法共 27 行、16 個檔案。
- 為什麼沒擋到：`interface-language.test.ts` 只找「寫死的中文」，寫死的英文看不見。L3、L4 是同一個根：守門只看一個方向。
- 最小修法：網頁已有「此專案目前未啟用記錄。」，skipped 時看 `cause`／`projectStatus` 用自己的句子，不改給 Agent 的原文。守門測試另加一條：會送到網頁的 `reason`，要嘛在雙語表，要嘛網頁不直接顯示。1.7.36 就有。

### L5 匯入紀錄說不出哪些沒進來（put-back-screen，import-choose 同樣違反）
按下匯入當下的結果有說「哪些專案沒進來」「留本機幾筆」。之後打開「匯入紀錄」：
```
兩邊都改過、選留本機 1 筆 → 回應 taken.local 1；紀錄 keptLocal 0、衝突 0
整個專案被刪除擋下（工作 4、知識 5…）→ 回應 deletedHere 有筆數；紀錄全部 0，只寫「沒有寫入任何資料」
```
（`node h1.mjs`）檔案裡另有專案真的匯入時，紀錄只看得到那些，看不出少了一個專案。
- 位置：`project-data-transfer.ts:3546` 起寫紀錄的地方沒有 `taken`、`deletedHere`、`deletedAlone`。放回專案的回報提過「不再記被刪除擋下的資料」，但畫面沒有說明。
- 補不回來：舊紀錄補不出這些數字；資料本身沒事，同一個檔再預覽一次就看得到。
- 最小修法：紀錄的 JSON 多存這三組筆數（不用遷移），畫面有值才顯示；舊紀錄不顯示。
- 這次改出來的：被擋下的以前算在衝突裡，現在兩邊都沒有。

## 1 ahead-put-back-screen
1. **不變式**：沒進來的都說得出原因。放寬到：預覽以外的出口、其他會建立資料的入口。`git grep -n "deletion_record\|isDeletedSession\|deletionsUnderKey\|takeBlockedRows" -- packages/storage/src` → 19（扣掉遷移）。
2. **命中**：預覽與匯入共用 `takeBlockedRows`；結果畫面有 `ImportPutBackResult.vue`；命令列有；交接檔與 Agent 重送用 `key_hash`，網頁有「紀錄已刪除」的標籤。實測刪除專案後匯入不進來，`takeBack` 後 4 筆工作與慣例標記都回來（`node d1.mjs`）。漏了：匯入紀錄（L5）。
3. **誰寫誰讀**：刪除紀錄由觸發器寫，只有一份擋下的規則。讀者漏了匯入紀錄。
4. **單點理由**：不成立。「畫面」是單點，「說得出原因」還有匯入紀錄這個出口。

## 2 ahead-import-choose
1. **不變式**：分不出先後的都看得到，套用的就是選的。放寬到所有會變的表與三個入口。`VERSIONED_TABLES` 9 張（version-vector.ts:11）。
2. **命中**：9 張表都走 `ask`。沒選就匯入，REST 回 409 或 400，什麼都不寫（h1 除錯時實際遇到）；命令列有 `--differences`，沒給時明說保留本機。不適用：只追加的歷史。專案名稱與網址屬於已知卡 import-repository-url。漏了：匯入紀錄（同 L5）。
3. **誰寫誰讀**：選擇只在這次預覽；`digest` 一份規則。
4. **單點理由**：選擇這一步成立；事後查得到自己選了什麼，不成立（L5）。

## 3 english-import
1. **不變式**：伺服器的固定句子跟著這次請求的語言。放寬到反方向（中文畫面看到英文）與匯入匯出以外。`git grep -nE "error\.message" -- apps/web/src` → 5；顯示 `reason` 的寫法 → 27。
2. **命中**：匯入預覽、逐筆選擇、匯出的拒絕已雙語。`routes/projects.ts`、`system.ts` 的寫死句子帶代碼，網頁用自己的字，抽查 `errorMessage` 成立。存進資料庫的 4 句匯入事件在英文畫面仍是中文，屬先前的規則，不算漏。漏了：L3、L4。
3. **兩份規則**：備份失敗一句有兩份（L3）。
4. **單點理由**：不成立。任務書限在匯入匯出服務，但 L3 就在匯入裡，L4 的交接檔匯入也在它列的檔案範圍。

## 4 backup-bucket
1. **不變式**：只有更新的手動備份能擠掉手動備份。放寬到所有自動清掉東西的地方與所有讀種類的地方。`git grep -n "backupDatabase\|writeBackupFile(\|backupBeforeWrite(" -- packages/*/src apps/*/src` → 20；另看 `git grep -nE "DELETE FROM|prune|KEEP"`。
2. **命中**：8 種各自成組，新種類沒歸組不能編譯（backup.ts:163）。協定、命令列、桌面、網頁標籤都有 8 種。`db:redact` 屬整理；時間修復走升級備份。其他自動清除：工作摘要更新的舊值 7 天後清空（人的字由 human-text-kept 處理），Agent 讀取紀錄（畫面寫明期限與筆數）。文件的份數說法一致。漏了：0。
3. **誰寫誰讀**：檔名一份規則，名稱解析一份。
4. **單點理由**：成立。

## 5 convention-flag
1. **不變式**：人標過而沒取消的標記都在。放寬到所有拿掉標記的動作各自的反動作，以及兩者跨電腦的組合。搜尋 `withdrawConvention(`、`withdrawImportedConvention(`、`putBackConvention(`、`bringConventions(` → 17。
2. **命中**：

| 拿掉標記的 | 反動作 | 標記 |
|---|---|---|
| Agent 審查封存、取代 | 撤銷 | 回來 |
| 同上 | 人按恢復使用 | 不回來（L1） |
| 人封存 | 人按恢復使用 | 不回來，知識頁有說（和 L1 一起裁定） |
| 人恢復新版而取代舊版 | 恢復舊版 | 不回來，當下也沒說（L2） |
| 回報不成立 | 更正或作廢 | 不回來，屬先前裁定，回條已在處理（human-text-kept） |
| 匯入的名額 | 再匯入 | 回來 |
| 匯入帶來的封存 | 匯入帶來的恢復 | 不回來（M1） |

3. **兩份規則**：能不能當慣例只有 `conventionRefusal` 一份；「這台回答過沒有」把匯入寫的當成人的回答，是 M1 的根。
4. **單點理由**：任務書沒寫單點。它列了「撤銷」與「匯入」兩個入口，沒列兩者相接。
- 其他 `"local"` 欄位：名稱與網址已有卡或預覽說明，不重報。

## 6 ahead-release-deps
1. **不變式**：發出去的第三方程式都附授權，清單不落後。放寬到之後才加的套件、圖片、抄用的程式。`git grep -niE "adapted from|copied from|ported from|SPDX" -- apps packages scripts tools` 沒有抄用外部程式的命中。
2. **命中**：清單 20 個套件；之後換上的 `@phosphor-icons/vue` 2.2.1 已在，lucide 已拿掉。CI 與發行流程都有 `check:licenses`。圖片只有自家圖示。漏了：0。
3. **兩份規則**：注入碼的對照是手列，遇到不認得的會停下，不會漏。
4. **單點理由**：成立。

## 四問
- **根因**：M1 是把匯入寫下的撤回當成人的回答；L3、L4 是守門只看一個方向；L5 是結果與紀錄各寫各的欄位。
- **同類**：每節附搜尋指令，並追到呼叫者。
- **公式**：可收(k) ⟺ 這台沒有人回答過。現在的式子把「沒有人回答」寫成「兩欄 NULL 或名額」，少了匯入寫的那一種。
- **測試**：沒有改測試。M1 要改隨機測試的標準答案（見 M1），理由是舊答案和不變式不符；改後要用現在的程式證明會紅。

## 主張分級
- **讀碼**：網頁怎麼顯示 L2 到 L5（沒有開瀏覽器）；備份分組；`by = system ∧ reason = archived` 只有匯入會寫；發行清單；L2 到 L4 在 1.7.36 就有。
- **推論**：M1 的 `import_changed` 有同樣缺口。

## 反例嘗試
- 想推翻 M1：再匯入一次、換成取代、換成人自己重設，都一樣收不到。
- 想推翻 M1 的修法：人在這台取消過、人在這台封存再恢復，舊檔都沒有把標記帶回來。剩一種沒測：匯入帶來封存後，人在這台恢復但沒重設，舊檔會把標記帶回來；人沒取消過，照不變式是對的。
- 想在放回專案找第二份規則：沒有，都經過 `takeBlockedRows`。
- 想讓沒選的差異悄悄套用：REST 不給選擇、給空的選擇，都被擋。
- 想找共用名額的備份：8 種都沒有。

## 未查
- 沒有開瀏覽器，也沒有跑產品測試、規則模型、`check:licenses`（它要重建網頁）與 `pnpm audit`。
- 桌面 App 與 Windows 實機。
- L4 的 27 行沒有逐一確認哪些真的按得到；`knowledge-page-service.ts` 等處另有英文原因，只列出沒有逐句追到畫面。
- 大檔連續勾選放回的等待時間（已在 card-put-back-followup）。
- 兩台以上在 M1 的組合。
