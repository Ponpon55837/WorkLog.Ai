# 顧問：舊版寫的內容時間不可信，匯入與知識頁各該用什麼判斷

輪次：p3-session-version-spec 第 1 輪｜產品改動：無

不變式範圍：全部（每一個拿 Session 的時間或本機修訂號判斷「內容變了沒」的讀者：匯入、預覽、決定集合、知識頁提示、清理、補建項目、提醒）

共用狀態：有（sessions 的 content_updated_at、updated_at、content_seq；寫入者見 S/redesign/p3-session-version-state.md；窮舉 S/redesign/p3-session-version.model.out）

欄位讀者：`git grep -nE "content_updated_at|content_seq|receipt_revision|updated_at|SELECT \*" -- packages/storage/src` 列全。

在雲端執行：S/ 開頭的檔案你讀不到。要讀的都在 repo 分支：`git show origin/claude/exit-gate-scripts:tools/gate-cloud/rt-session-version-report.md`（紅隊全文）與 `origin/claude/p3-session-version` 的 docs/experiments/p3-session-version/（設計回報 README.md、entries.md、模型、兩份補丁）。
基準：78e9411f5cd86fe752312747dc6e4c706585c9a2（GitHub 分支 claude/exit-p2-b5-r6）
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動是第一階段出口、變更佇列、投影框架、搜尋投影與第三批造成的，已全部在基準裡；本題要新增的判斷以基準的 content_seq（migration 77）為準。
盤點處置（research-session-version）：KEEP1 的變動是「匯入內容相同時單獨保留本機內容時間」那段特例在第二階段整理掉了，現在只剩可選欄位清單裡一處；補丁碰到這裡要以基準的寫法為準。

## 問題
設計把 content_updated_at 由「知識頁提示用的近似值」變成「匯入時決定誰勝出的版本」。舊版（migration 42 的補填、1.7.36 以前只改檔案來源的寫入）存的值可能比真正最後的內容修改早，匯入就會靜默蓋掉較晚的編輯。
紅隊修法：一次性把小於 updated_at 的清成空、讀舊格式檔時當成沒有，退回 updated_at。這防得住遺失，但知識頁對那些列也退回 updated_at，會把「只是被連結」說成「來源已更新」。主會話確認過誤報會增加。

## 請回答
1. 給一份規格（公式優先）：匯入的版本、知識頁的「來源要核對」各用什麼。先評估：知識頁只看本機寫入先後（content_seq 對頁面讀到的修訂號），時間只留給沒有修訂號的舊頁；舊頁升級時怎麼銜接才不誤報也不漏報。同一判斷要給清單、待處理、網頁、Agent 完整讀取共用（依據：S/redesign/ruling-external-codex-1225.md 第 3 項）。內容：依本機寫入先後判斷；「列出變動」不等於「可以推進審閱位置」；既有對照組的約定不變。
2. 比較至少三種做法並給反例：(a) 紅隊的清空；(b) 清空加上知識頁改用本機先後；(c) 不清空，用 content_seq > 0 當「可信」記號（注意遮蔽也會推進 content_seq）。(d) 你想到更簡單的。
3. 匯出檔怎麼處理：新版匯出仍不可信的列要帶什麼值，舊版讀到會怎樣；不改格式能不能做到。
4. migration 的寫法：不得推進修訂號、不得觸發搜尋或相關工作重建、20,000 筆的時間。和提醒升級的 migration 78 誰先誰後。
5. 紅隊 M1（時鐘曾超前時依編輯次數決定）：確認留到第四階段是對的，或指出更簡單的做法。
6. 給實作者的提交切法、必測反例、錯版清單、要改的既有測試。

## 必讀清單
- tools/gate-cloud/rt-session-version-report.md（紅隊全文與重現程式）
- docs/experiments/p3-session-version/README.md（在設計分支）
- `packages/storage/src/knowledge-page-service.ts` 1820–1930 行、`packages/storage/src/knowledge-page-progress.ts`、`packages/storage/src/report-source-states.ts`、`packages/storage/src/schema-migrations.ts` 的 migration 42 與 77、`packages/storage/src/project-data-transfer.ts` 的版本比較
- S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md、S/redesign/research-p2-prestart-inventory.md

## 參考資料對照
前例見 S/redesign/research-session-version.md（mtime／ctime、MediaWiki、Syncthing、rsync、CockroachDB）；說明你的答案和哪一個相同、差在哪。工作記錄：S/wi-q/p3-session-version-1225.out。

## 主張分級
每個主張標明：實跑成立／讀程式推得／未驗證。

## 反例嘗試
規格要用小模型窮舉過（自己寫 .mjs，兩台電腦、舊列與新列混合、連結／遮蔽／編輯／匯入／存頁交錯），反例 0，並列出至少 5 種錯版會變紅。模型在一分鐘內跑完。

## 四問
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
照 S/redesign/brief-principles.md（重點：從根因處理、同類一起找、能用公式就用公式、不疊床架屋、不動測試求過關）。不確定的事實去讀官方文件或原始碼，附網址。

## 資源與固定規則
- 資源：可跑測試：只跑小模型與單一測試檔，不跑整套。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt）。
- 不改產品檔、不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記；只用合成資料。記憶筆記裡的授權是給主會話的，對你不適用。外部請求不含專案名稱。被拒的操作不繞過。

## 輸出
最後一則回覆，繁體中文，標題「# 匯入新舊 規格」，結論先；附模型全文與輸出。
