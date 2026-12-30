# README 與使用手冊第五輪（#730）：外部複審，兩條分支共用這一份

README：claude/readme-final 從 9c784e4247245f070d2d4b656228040a11a1138a。手冊：claude/docs18-text 從 845e11043ecba89ff84c028cd2ef7f30e3aed7dc。篇幅與章節不變。標【共用】的句子兩份文件逐字相同，英文版用同段的英文。派工會話已核對：restore.ts:141–153 的比較結果與 currentUnchecked 是兩件事；備份是服務啟動時與每小時檢查、本機日曆日最多一份；實測順序是先加專案再接 Agent。按鈕名稱以 locale 為準，和下面不同時照 locale 並回報。

## 1 還原（手冊「備份與還原」「換電腦與還原」、troubleshooting、README 還原列）
「列得出哪些差異」和「確認後還查不查得到變動」分開寫，兩件事各自成立：
- 會取代目前整份資料庫。App 能完成比較時列三項差異；三項都是 0，正文、知識與其他資料仍可能不同；「明細無法確認」表示這次列不出差異。
- 畫面顯示「確認後的變動不會被檢查」時，先停下所有可能寫入目前資料庫的工作，再重新選備份；這種情況下，比較之後才寫入的資料仍可能被取代。
- 沒有那句提示時，App 發現目前資料或備份檔變動就停止還原，重新選備份、看新的結果再確認。
手冊前面說比較三個數字的那段，補上「能比較時」。「比較之後有變動時 App 不還原」不能寫成一定攔得住。
README 只留「整份取代」與「原資料怎麼保留」的短版，連到手冊「4. 中斷，或原資料庫讀不出來」那一節（手冊會話確認錨點，README 用同一個）。

## 2 第一次設定（README 安裝後設定、快速開始；手冊第一次使用）
- README 順序改成：開啟 App → 加入專案並開始記錄 → 連接 Agent。和手冊、實測一致；readme-evidence.md 記「順序不同」那句跟著改。
- 【共用】「測試連線」成功代表 Work Intelligence 的工具伺服器能啟動並回應。卡片會先顯示「已設定，待確認」。重新開啟 Agent，在剛才的專案請它使用一次 Work Intelligence 工具，卡片就會變成「已連線」。
  EN: “Connection works” means the Work Intelligence tool server started and responded. The card stays at **Set up, not confirmed yet** until the Agent uses a Work Intelligence tool. Restart the Agent, open the project you just added, and ask it to check whether Work Intelligence is recording the project. The card should then show **Connected**.
- 快速開始第 1 步的成功判準只用「歷程」出現剛保存的工作，不用卡片。
- 英文不寫 set Recording to Recording，改：Open the project you just added, select **Recording**, then choose **Start tracking**.

## 3 快速開始的三句（README 與手冊）
- 【共用】保存：請把這次工作存到 Work Intelligence，記下改了什麼、為什麼這樣改、測過什麼，以及還沒驗證或還沒做完的事。
  EN: Please save this work in Work Intelligence. Include what changed, why, what you tested, and anything left unverified or unfinished.
- 【共用】查回：請查 Work Intelligence，找出上一筆工作的決策和驗證結果，附上來源紀錄。若有沒驗證的地方，請列出來。紀錄沒寫的部分，請明說。
  EN: Look up the last work record in Work Intelligence. Cite the source, summarize the decisions and test results, and list any verification gaps. If the record leaves something out, say so.
- 【共用】成功判準：到「歷程」打開來源，核對回答是否符合當時保存的內容。若紀錄沒有寫原因，Agent 應該說明查不到；若有列出未驗證項目，回答應該能指出是哪一項。英文照譯。
- 示範段的原始提問是實跑原文，不改。
- 保留「完成當時還沒驗的」與「現在還沒結案」的區別；README 示範用一句帶到。

## 4 讀取範圍（手冊開頭第 3、42、44–46 行；README「只記錄你選的專案」同義）
手冊整併成一次說明：
> 只有你能把專案設為「記錄中」。Work Intelligence 只會為記錄中的專案讀取允許範圍內的專案檔案與 Git 資訊，並保存工作。
> 開啟「管理 → 用量」時，App 會另外讀取本機 Claude Code 與 Codex 的紀錄檔，統計工具呼叫與 Token 用量。它會快取部分統計資料，不保存對話文字。讀取範圍與快取內容見「用量」。
用量節的快取檔位置、「複製給 Agent」帶出的欄位都保留。README 那句補「會快取部分統計資料」。

## 5 小處
- README 示範回答前加：第二個對話先查到上一筆工作，再對照目前的程式碼和測試。下面節錄它從工作紀錄找回的決策與驗證缺口。
  EN: The new conversation retrieved the earlier Session, then checked the current code and tests. The excerpt below shows the decision and verification gap it found in the saved record.
- 【共用】備份：本機服務執行時，每天最多自動備份一次，預設保留最近 3 份。需要立刻備份時，請按「立即備份」。
  EN: While the local service is running, it makes at most one automatic backup per day and keeps the latest three by default. To create one now, select **Back up now**.

## 驗收
- [ ] 讀者分得出三件事：測試連線成功、Agent 用過工具、這筆工作已保存。
- [ ] 第一筆工作沒有決策或沒有缺口時，仍能照來源核對成不成功。
- [ ] 看到「確認後的變動不會被檢查」，同一節就知道怎麼做，後文沒有承諾一定攔得住。
- [ ] 【共用】句子用程式比對兩份文件逐字相同，貼輸出。
- [ ] 錨點全通；README 對 845e1104 之後的手冊檢查。
只補驗這輪改到的說法，不重跑實測。交回：分支、完整 40 碼、修改段落。
