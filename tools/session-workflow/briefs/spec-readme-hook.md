# README 首頁：讓讀者跟著接手的 Agent 一起發現答案（#729）
基底：`claude/readme-final` 最新（10145cd0c38f7d87cfe5e49ae7652f8054f6fac6）。只改兩份 README 與它們的圖。來自外部審閱，已逐句對過程式與實跑紀錄；下面文字可以為了通順微調，事實不可變。中英文同步。

## 1 開頭先留懸念
開頭不說出「日光節約切換日」，留到示範才揭曉。
> **換了新對話，還查得到上次為什麼這樣改、哪裡沒測嗎？**
>
> 昨天，你請 AI 把報表日期改用 UTC。跑過的測試都通過了，但有一個情境，你決定留到下次再驗。
>
> 今天開一個全新的對話。你還記得改過 UTC，卻想不起當時漏了哪個測試。
>
> WorkLog.Ai 讓 Codex 和 Claude Code 把工作存成一筆筆本機紀錄，記下改了什麼、為什麼這樣改、驗證了什麼、還剩什麼。你可以在 Dashboard 核對內容，也能請下一個 Agent 查回來源。
>
> 每筆工作由 Agent 明確保存，通常是因為你開口要求。WorkLog.Ai 不會自動收錄整段對話。

> **Can a fresh chat tell you why you made a change and what you left untested?**
>
> Yesterday, you asked your coding agent to switch report dates to UTC. The tests you ran passed, but you left one case for later.
>
> Today, you open a new conversation. You remember the switch to UTC. Which test did you leave out?
>
> With WorkLog.Ai, Codex and Claude Code can save a local record of what changed, why, what you verified, and what’s still open. You can check the record in the dashboard or ask the next agent to look it up and cite the source.

英文最後一段不可寫成「只在你要求時才保存」：Agent 也可能依設定自己保存。寫成和中文同義：每筆由 Agent 明確保存，通常是因為你要求；不會自動收錄整段對話。
接著是「下載桌面 App · 快速開始」。專案名稱與安裝後名稱 Work Intelligence 的對照，移到下載區第一句。

## 2 實跑示範：結果先講
順序：環境（合成專案、兩個獨立的 Claude Code 對話、第二個沒有沿用第一個）→ 真正問的那句 → **三次都找到同一個沒驗證的情境：日光節約切換日，提問裡沒有提到它** → 節錄第 2 次的回答與來源 → 完整紀錄連結。
- 三次的說法先逐次對 handoff.md 核對；第 1 次另外還列了一個情境，用詞不可讓人以為三次的回答完全一樣。
- 節錄用原文，刪節要標明；英文版寫明譯自繁體中文。
- 保留「驗證缺口」與「未結項」的區別，保留「從 Codex 換到 Claude Code 還沒實跑」。

## 3 回答旁放一張真正的畫面
- 用第 2 次實跑真正保存的內容：從 handoff.json 取當時的保存輸入，原樣放進新的合成資料庫，不另外編寫；圖說寫明資料來自第 2 次實跑、畫面是哪個版本。
- 畫面是「歷程」裡那筆工作，要看得到：來源標題、決策原因與「使用者要求」、「還沒驗的」裡的日光節約切換日。放得下再帶驗證結果與未結項。
- GitHub 內文寬度（約 830 像素）縮小後仍看得清楚；中英文各一張，附淺色與深色，選一種放。
- 最後版本要再拍一次，拍法寫成可重跑的指令，放在既有的截圖腳本裡。
- 跨 Agent 示意圖移到「快速開始」換 Agent 的那一步旁。

## 4 提早回答「已經有 Git 和 AGENTS.md，還需要嗎？」
放在示範結果之後，一小段，接續同一個案例：
> **已經有 Git 和 AGENTS.md，還需要嗎？**
>
> 如果提交說明已經寫清楚修改原因和測試結果，從 Git 就能查回來。固定規則也可以繼續放在 `AGENTS.md` 或 `CLAUDE.md`。
>
> WorkLog.Ai 適合補上這種細節：改用 UTC 是誰的決定？當天哪些測試通過？哪個情境刻意留到下次？後來有人補驗了嗎？你可以從同一筆工作查到當時的紀錄，再沿著未結項追到後續處理。

最後一句先在實際介面走一遍：從未結項能看到狀態、結案依據、還是能連到補驗的那筆工作？看得到多少寫多少，中英文同義。「適不適合你」的 Git 那列縮短，不重複。

## 5 不變的
由 Agent 明確保存、本機儲存、遠端模型可能讀到內容、支援的 Agent、跨裝置限制、不適合的情況、18 個專案的比較、升級時間、容量與量測連結，都保留。Session、Knowledge、知識頁等名詞留到案例之後才介紹。

## 驗收
- 每句事實對到檔案或實跑紀錄；連結與錨點都有效；兩份 README 段落對得上。
- 交回：完整 40 碼、兩張圖的路徑、逐句依據表、仍待正式版補上的項目。
規則模型：無新規則（只改說明文件）
