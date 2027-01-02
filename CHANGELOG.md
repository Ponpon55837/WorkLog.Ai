# Changelog

All notable changes to Work Intelligence are documented here. The project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Removed

- The numbers beside History and Knowledge in the navigation, and the tooltip of Knowledge that repeated one (#747; Web, desktop App window). The open items are counted on the Open items tab of History and what waits for you on the To confirm tab of Knowledge, and only those two pages ask the server for them. The mark on Manage when something is wrong stays.
  導覽上「歷程」與「知識」旁的數字，以及「知識」滑過去時重複筆數的提示（#747；Web、桌面 App 視窗）。未結項的筆數在「歷程」的「未結項」分頁，等你處理的筆數在「知識」的「待確認」分頁，也只有這兩頁會向伺服器問。「管理」出問題時的標記不變。
- A report copied or downloaded as Markdown no longer lists the ids of its source Sessions and events, which the person it is given to cannot open. It says how many work records it is based on, once. This holds for the basic report, both layouts of an Agent-written report, and `work_export_report` with `format: "markdown"`; the JSON export keeps the ids. `GET /api/reports/summaries/:id/presentation/export` no longer takes `sources`.
  複製或下載成 Markdown 的報告不再列出來源工作與事件的編號（收到的人打不開），只寫一次根據幾筆工作記錄。基本報告、Agent 整理版的兩種版面，以及 `work_export_report` 的 `format: "markdown"` 都一樣；JSON 匯出仍保留編號。`GET /api/reports/summaries/:id/presentation/export` 不再收 `sources`。
- `work_export_report` (MCP) no longer takes `evidencePage` and `evidencePageSize`; sending one is now an unknown-argument error. An export always held all the evidence, so they never changed which evidence it had. The REST export is unchanged.
  `work_export_report`（MCP）不再收 `evidencePage`、`evidencePageSize`，送了會回未知參數的錯誤。匯出一直都含全部 evidence，這兩個從來不影響匯出哪些 evidence。REST 的匯出不變。
- The Claude Code and Codex plugin, its marketplaces, the Claude Desktop `.mcpb` extension and `pnpm plugin:link` / `pnpm build:plugin`. Releases no longer attach the plugin zip or the `.mcpb`, and nothing detects them any more. Set Agents up on the App's "Agent" tab; see the 1.8.0 notes for how to remove an old install. (#728)
- 不再提供 Claude Code、Codex 的 plugin 與其 marketplace、Claude Desktop 的 `.mcpb` 擴充功能，以及 `pnpm plugin:link`、`pnpm build:plugin`。發行版本不再附 plugin zip 與 `.mcpb`，也不再偵測它們。請在 App 的「Agent」分頁設定 Agent；舊安裝的移除方式見 1.8.0 更新說明。（#728）
- The light theme and “Follow system”: the web app and the desktop App window are always dark, whatever the operating system asks for. The header button, the two command palette entries and the Appearance setting are gone. A light choice saved by an earlier version is no longer read, and a port change from an earlier App that still sends one carries the other preferences over.
- `GET /api/dashboard` no longer returns `recordedEvents`. No screen showed it, and counting every event took nine tenths of the work of the request. / `GET /api/dashboard` 不再回傳 `recordedEvents`：沒有畫面顯示它，而逐筆數全部事件占了這個請求九成的工作。

### Added

- The decisions the user made have a list in the web app (#747; Web). On the Open items tab of History, **Show** switches from open items to user decisions: Not done yet, Can't tell, Done, No action needed and Rule, each with its count, and a filter by the date of the work. A Session and its copied Markdown say what became of each decision too.
  網頁可以列出使用者決定（#747；Web）。在「歷程」的「未結項」分頁，用「顯示」從未結項換成「使用者決定」：還沒做完、分不出來、做完、不需要動手、準則，各有筆數，也能依來源工作日期篩選。工作詳情與複製的 Markdown 也會寫出每一項決定的狀態。
- An organized report is written by work (#734; Web, MCP, REST): one paragraph for each work, grouped by project, under a table of what was done and where it stands. State, open items, what came after the report and the work records no paragraph cites come from the records, not from the Agent. Reports organized before 1.8.0 keep their sections until they are organized again. Reconnect the Agent after updating.
  整理報告改成按工作寫（#734；Web、MCP、REST）：一件工作一段，依專案排列，最上面的表格寫出做了什麼、停在哪。狀態、未結項、報告之後才發生的事，以及沒被任何一段引用的工作記錄，都由紀錄算出，不是 Agent 寫的。1.8.0 以前的整理維持原來的章節，重新整理後才改。更新後 Agent 要重新連線。
- The links of a Session, the changes of a Knowledge and the adjustments of a report say how many there are (#659; REST, MCP): the first page has `total`, as other lists do. `sessions` and `otherTools` of `POST /api/usage/scan` are now `{ total, items }`; `items` are the first 20.
  Session 的關聯、Knowledge 的變更歷史與報告的調整歷程會說出總共幾筆（#659；REST、MCP）：和其他清單一樣，第一頁帶 `total`。`POST /api/usage/scan` 的 `sessions` 與 `otherTools` 改成 `{ total, items }`，`items` 是前 20 名。
- A finished Agent review says how many Knowledge pages it touched (#659; `work_submit_agent_review_verdicts`: `completion.total`, REST: `knowledgePagesTotal`). It lists the first 12 and used to say nothing of the rest; now such an answer is `partial`, with the window `agentReview.completionPages`. The total is stored with the list when the review finishes. A review finished by an earlier version stored the list alone, so its total is `null`: not known.
  完成的 Agent 審查會說受影響的知識頁共幾頁（#659；`work_submit_agent_review_verdicts` 的 `completion.total`、REST 的 `knowledgePagesTotal`）。清單只列前 12 頁，以前沒說還有其他頁；現在會標成 `partial`，窗口是 `agentReview.completionPages`。總數在審查完成時與清單一起存下。舊版完成的審查只存了清單，總數是 `null`，表示不知道。
- `GET /api/insights/hotspots` gives `total`, every file or folder of the same filters (#659; REST). It listed the first 20, at most 100, and called that complete; a list that is cut is now `partial`, with the window `insights.hotspots`.
  `GET /api/insights/hotspots` 會回 `total`，也就是同一組篩選下全部的檔案或目錄數（#659；REST）。以前只列前 20 個（最多 100），卻說是完整的；現在沒有列完時是 `partial`，視窗為 `insights.hotspots`。
- `GET /api/reports/summaries` is read by cursor (#659; REST): it stopped at 20 versions, 100 at most, without saying so. `completeness.nextCursor` goes on, and the first page of `currentOnly=false` gives `total`, the number of versions all pages hold.
  `GET /api/reports/summaries` 可以用游標續讀（#659；REST）：以前列到 20 個版本就停（最多 100），沒有說還有。現在用 `completeness.nextCursor` 讀下去，`currentOnly=false` 的第一頁會回 `total`，也就是全部頁面合計的版本數。
- A report's `notes` are `{ total, items }`, like its `decisions` (#659; `work_get_report`, `work_get_report_context`, `work_export_report`, REST): `items` are the newest 8 and `total` counts every closing and note of the period. Markdown and JSON exports list all of them. For a list with a total, `projection.budgetOmitted` now counts what is missing from that total, not from the part a report lists.
  報告的 `notes` 改成 `{ total, items }`，和 `decisions` 同形（#659；`work_get_report`、`work_get_report_context`、`work_export_report`、REST）：`items` 是最新 8 筆，`total` 是期間內全部的結語與備註。Markdown 與 JSON 匯出列出全部。有總數的清單，`projection.budgetOmitted` 改成從總數算還缺幾筆，不是從報告列出的那幾筆算。
- A metadata backfill request says how many gaps it did not take (#659; REST, MCP: `notCollected`). One request holds at most 500 Sessions, and it used to end with “completed, 0 remaining” while others still lacked data. The number is counted anew when a request is created, sent again or completed.
  補資料請求會說出有幾筆沒收進來（#659；REST、MCP：`notCollected`）。一筆請求最多收 500 個 Session，以前做完會說「完成、剩 0 筆」，即使還有其他工作缺資料。建立、重送與完成時都重新計算。
- Knowledge says when the Session it came from is voided or failed its verification (#659; Web, REST, MCP: `sourceState`). Knowledge of a voided source that nothing else confirms waits in the review list. The dialog that voids a Session says how many Knowledge items came from it, and the one that deletes it names them. Confirming a rule settles only the reports against it that were shown; one that came in meanwhile keeps it waiting. An Agent that uses a rule no longer ends such a report by using it. When the one waiting replaced a rule that is still archived, the review names that rule (`review.replaced`); nothing makes it active again by itself. The Knowledge nodes of the graph and of a graph path carry the state too, in `metadata`.
  Knowledge 的來源工作已作廢或驗證沒有通過時，會直接標出來（#659；Web、REST、MCP：`sourceState`）。來源已作廢、又沒有其他確認的，會列入待確認清單。作廢工作前的視窗會說有幾筆 Knowledge 出自它，刪除前的視窗會列出標題。確認一條規則時，只結清你看到的那幾則「不成立」回報；期間新來的回報會讓它繼續待確認。Agent 只是用到規則，不會再讓這種回報消失。待確認的那條當初取代了別條、而別條還封存著時，會寫出是哪一條（`review.replaced`），不會自動恢復。圖與圖路徑的 Knowledge 節點也帶這個狀態，放在 `metadata`。
- A Knowledge candidate waits only while the Session it came from is not voided (#659; Web, REST, MCP). Until that Session is restored it is not listed, not counted, and not put in an Agent review request; a request already open answers `skipped_stale` for it and leaves it as it was. One whose source was permanently deleted is still listed.
  Knowledge 候選只在來源工作沒有作廢時等你處理（#659；Web、REST、MCP）。作廢期間不列出、不計入筆數，也不放進 Agent 審查請求；已經開著的請求對它回 `skipped_stale`，候選不動，取消作廢後回來。來源已永久刪除的照列。
- Outstanding items can be searched by words (#747): `q` on `work_list_outstanding_items`, `GET /api/outstanding-items` and `GET /api/outstanding-items/ids` keeps the items with every word in their text or in their source Session's title, split as in the Sessions list. The total counts the matches, and a cursor belongs to its words. On the web, the open items of Work history have a search box, and the search stays in the address.
  未結項可以用文字搜尋（#747）：`work_list_outstanding_items`、`GET /api/outstanding-items`、`GET /api/outstanding-items/ids` 加上 `q`，只留下每個字詞都出現在項目文字或來源工作標題的項目，拆詞方式與工作記錄清單相同。總數是符合的筆數，游標綁定字詞。網頁的「工作歷程」未結項有搜尋框，搜尋的字詞會留在網址裡。
- The first page of `work_list_sessions`, `work_search_knowledge`, `work_list_outstanding_cleanup_requests`, `work_list_report_synthesis_requests`, `work_preview_metadata_backfill` and `work_list_metadata_backfill_requests` gives `total`, the exact number of items all pages hold (#659; MCP). A page read by cursor has none. For Knowledge it counts `items` only, not `relaxedMatches`.
  `work_list_sessions`、`work_search_knowledge`、`work_list_outstanding_cleanup_requests`、`work_list_report_synthesis_requests`、`work_preview_metadata_backfill`、`work_list_metadata_backfill_requests` 的第一頁會回 `total`，也就是全部頁面合計的確切筆數（#659；MCP）；用游標讀的頁沒有。Knowledge 只計 `items`，不計 `relaxedMatches`。
- The process record of a Session shows what a correction replaced: under an event that corrected an evidence summary, the title, a start or completion time or the Git facts, "Show the original and the correction" opens both versions, with the reason an earlier evidence entry was voided. Before, the web app only said that the earlier value was kept.
  工作記錄的過程紀錄會列出更正前後的內容：證據摘要、標題、開始或完成時間、Git 資訊被更正時，那一則底下可以展開「看原本與更正後的內容」，看到兩個版本與原本那筆證據的作廢原因。以前網頁只說原本的值保留著。
- After a project is permanently deleted, the notice also names what a restore left behind (Web, REST). A restore that could not read the current database keeps it beside the new one, in files named with `.replaced-`; those may still hold the project. The notice says how many there are and in which folder, and says nothing when there are none. `DELETE /api/projects/:id` returns them as `keptByRestore: { folder, count }`.
  永久刪除專案後，提醒會一併說出還原時留下的檔案（Web、REST）。還原時若讀不出目前的資料庫，會把它留在新資料庫旁邊，檔名含 `.replaced-`，裡面可能仍有這個專案。提醒會寫出有幾組、在哪個資料夾，沒有就不顯示。`DELETE /api/projects/:id` 以 `keptByRestore: { folder, count }` 回傳。
- Decisions can be listed on their own: the new MCP operation `work_list_decisions` (56 operations) and new filters of `GET /api/session-decisions`: origin, dates, project, review status and words of the decision, with cursor pages. The first page gives `total` and `unspecifiedOriginCount`, the decisions whose origin nobody recorded. Each decision carries the open items of its Session; none left does not mean the decision was carried out. Reconnect the Agent after updating.
  決策可以單獨列出：新增 MCP 操作 `work_list_decisions`（共 56 個操作），`GET /api/session-decisions` 新增來源、日期、專案、審查狀態與決策文字的篩選，並以游標分頁。第一頁會回 `total` 與 `unspecifiedOriginCount`（沒有記下來源的決策數）。每筆決策附上來源工作的未結項數；沒有未結項不代表這個決策已經做完。更新後 Agent 要重新連線。
- A decision of the user says whether it was carried out (#747; REST, MCP: `followUp`): open, unknown, done, not needed, or a rule. It is worked out at each read from what became of the open items the decision left when it was saved, and is never stored. `followUp` filters `work_list_decisions` and `GET /api/session-decisions`, and `followUpCounts` counts every state, with the ones that only the Agent calls done, and no later work confirms, counted apart. Decisions from before are unknown, not guessed. An export carries what each decision left, and a file from an earlier version keeps what is recorded here. The answer is as good as what the Agent said when it saved: in our tests small models called a half-done decision fine about one time in five. An item a cleanup review closed is done only while every Session it was closed on is kept and not voided; an export carries how many those were (#659). One that rests on a Session whose verification failed keeps its state and says so (`sourceState: "verification_failed"`).
  使用者的決定會說做了沒（#747；REST、MCP：`followUp`）：還沒做完、分不出來、做完、不需要做，或是以後都要照做的規則。每次讀取時，由決定存檔時留下的未結項現在的樣子算出來，不儲存。`work_list_decisions` 與 `GET /api/session-decisions` 可以用 `followUp` 篩選，`followUpCounts` 是每種狀態的筆數，只有 Agent 說做完、沒有後來的工作佐證的另外計。以前的決定一律是分不出來，不猜。匯出會帶著每個決定留下了什麼；匯入較舊版本的檔案時保留這台電腦記下的。答案取決於 Agent 存檔時怎麼說：實測裡小型模型大約每五次有一次把做一半的決定說成沒事。整理審查結掉的項目，要當時依據的每一筆工作都還在、都沒作廢才算做完；匯出會帶著原本有幾筆（#659）。依據的工作驗證沒有通過時狀態不變，另外標出來（`sourceState: "verification_failed"`）。
- The receipt of `work_update_session_work_summary` says `outstandingItems.notNeeded` in place of `closed` (#747; MCP): an item taken off `nextSteps` is stored as not needed, not as completed. The contract now says so, and to close a finished one with `work_resolve_outstanding_items` before taking it off. Nothing stored changes; REST keeps `closed`. Reconnect the Agent after updating.
  `work_update_session_work_summary` 的回條用 `outstandingItems.notNeeded` 取代 `closed`（#747；MCP）：從 `nextSteps` 拿掉的項目記成「不再需要」，不是做完。契約也寫明這一點，以及已經做完的要先用 `work_resolve_outstanding_items` 結案再拿掉。存下的內容不變，REST 仍是 `closed`。更新後 Agent 要重新連線。
- What an Agent is told of an open item is the state the item has (#747; MCP). The code `not_pending` is now `already_completed` or `already_not_needed`. An item the user opened again answers `reopened`: the Session that closed it no longer closes it again nor counts it in `alreadyApplied`, which now means that the item still has the state this Session gave it. Items taken off `nextSteps` that stay open are counted: `counts.held` in the finalize receipt, `outstandingItems.held` after an update. Reconnect the Agent after updating.
  Agent 聽到的未結項狀態，就是項目現在的狀態（#747；MCP）。代碼 `not_pending` 分成 `already_completed` 與 `already_not_needed`。使用者重新開啟的項目回 `reopened`：結過它的 Session 不再自動結一次，也不計入 `alreadyApplied`；`alreadyApplied` 現在代表項目仍是這個 Session 給它的狀態。從 `nextSteps` 拿掉但仍待處理的項目會計數：finalize 回條的 `counts.held`，更新後的 `outstandingItems.held`。更新後請重新連線 Agent。
- Who closed an open item is told alike everywhere, also after an import (#747). An import keeps the item as one computer has it, with the closings of both, and `closedBy` could name the closing of the other computer, a Session sending its closing again could be told that it is applied where someone else had closed the item since, and an item the user had opened again could be closed by it. When two computers closed one item in the same instant, whether a decision was done depended on a random id: now the less certain answer is given, and `closedBy` is left out where the two do not agree.
  未結項是誰結掉的，現在每一處說法一致，匯入之後也一樣（#747）。匯入只留一台電腦的項目狀態，但兩台的結案事件都在；以前 `closedBy` 可能說成另一台的那次，之後被別人結掉的項目重送時仍說已套用，使用者重新開啟的項目也可能被再結一次。兩台電腦在同一時刻結掉同一項時，決定做完了沒以前看隨機編號；現在取較不確定的那個，兩邊說法不同時不給 `closedBy`。
- A closed open item says which work closed it, and what that work verified as it stands now (#745; REST: `closedBySession`, `closingDoubt`; MCP: `closedBySessionId`, `closingDoubt`, `nextStepStatuses`). An item its own Session said it finished is `self_reported`, no longer `later_session`; one whose closer cannot be told is `unknown`, which can be filtered by. `nextStepStatuses` of a Session's detail are objects with the same fields, and `superseded` is gone. An Agent reads them too, with `workSummary.nextSteps` in every view of `work_get_session`, each named by its first 40 characters (`step`), and a page of closed items in `work_list_outstanding_items` names the closing Sessions in `sessions`; both contracts say that closed does not mean tested. In the web app a closed item in the list, its reading panel, the next steps of a Session and the copied Markdown all name who closed it, with a link to that work and a mark when it failed verification or was voided. Reconnect the Agent after updating.
  已結案的未結項說得出由哪筆工作結案，以及那筆工作現在的驗證結果（#745；REST：`closedBySession`、`closingDoubt`；MCP：`closedBySessionId`、`closingDoubt`、`nextStepStatuses`）。來源工作自己說做完的是 `self_reported`，不再算 `later_session`；指不出是誰結的是 `unknown`，也能篩選。Session 詳情的 `nextStepStatuses` 改成帶同樣欄位的物件，不再有 `superseded`。Agent 也讀得到：`work_get_session` 的每一種讀法只要含 `workSummary.nextSteps` 就帶，每一項附上原文開頭（`step`，最多 40 字），`work_list_outstanding_items` 的已結案頁把結案的 Session 列在 `sessions`；兩份契約都寫明結案不等於測過。網頁的已結案清單、閱讀面板、工作詳情的「下一步」與複製的 Markdown 都寫出由誰結案，可以直接打開那筆工作；它驗證失敗或已作廢時會標出來。更新後 Agent 要重新連線。
- Text a person wrote in a Session is no longer lost when an Agent or an import replaces it (#747). When an Agent completes a start record or updates the title, summary, work summary or verification, the replaced text is kept in the Session's history, and the receipt names the fields (`replaced`) and says what to do (`notes`). An import that replaces a summary or a work summary keeps the earlier text the same way. A next step the user added or opened again stays pending when an Agent leaves it off its list (`held`); the Agent can close one the user added as no longer needed with `work_resolve_outstanding_items`, also from the Session it belongs to, and leaves one the user opened again to the user. A decision that may be the user's stays in the database when an Agent's list leaves it out, marked as no longer in the list. A decision put back in the list is therefore the same one, and what is left of it reads as if it had never left; before, it started again with nothing said. Each item of a list is judged by itself, and a title, a summary or a verification as a whole: only what this computer knows an Agent put there, and nobody after it, counts as the Agent's own. Anything else, such as a text an import brought or one from before this version, is kept and named when it is first replaced. A call sent again is told the same as the first time, unless something else was written in between.
  人在 Session 裡寫的字，被 Agent 或匯入換掉時不再消失（#747）。Agent 完成開工記錄，或更新標題、摘要、工作摘要、驗證時，被換掉的文字留在 Session 的歷史，回條列出欄位（`replaced`），並說該怎麼做（`notes`）。匯入換掉摘要或工作摘要時，同樣留下原本的文字。使用者加的或重新開啟的下一步，Agent 的清單沒列時仍維持待處理（`held`）；使用者加的項目確定不再需要時，Agent 可以用 `work_resolve_outstanding_items` 結案，項目屬於同一筆 Session 也可以；使用者重新開啟的則留給使用者決定。可能是使用者寫的決定，Agent 的清單沒列時資料仍留著，標成不在清單上。所以決定離開清單又放回來，還是原來那一則，剩下的待辦也和沒離開過一樣；以前會重新開始，變成沒說過。清單逐項判斷，標題、摘要與驗證各算一項：只有這台電腦確知是 Agent 寫入、之後沒有別人再寫的，才算 Agent 自己的；其他的，例如匯入帶來的，或這個版本之前寫的，第一次被換掉時都會留一份並列出。同一個呼叫重送時，說的和第一次相同，除非中間有別的寫入。
- An Agent is told when its write takes the place of text a person wrote outside a Session (#747; MCP). `work_update_knowledge` names the fields (`replaced`), whose earlier text stays in the item's history, which now also says who wrote each change (`after.writer`). `work_save_report_summary`, and `work_save_knowledge_page` without a `reviewToken`, say that the version before may hold words of the user which the new one has not (`earlier_version_text`).
  Agent 的寫入換掉人在 Session 以外寫的字時，現在會說（#747；MCP）。`work_update_knowledge` 列出欄位（`replaced`），原本的內容留在該筆的歷史，歷史也開始記下每次變更是誰寫的（`after.writer`）。`work_save_report_summary` 與沒帶 `reviewToken` 的 `work_save_knowledge_page` 會說前一個版本可能有使用者寫的字、新的版本沒有（`earlier_version_text`）。
- An Agent that asks for an update of a Knowledge page that exists no longer changes its title or question (#747; MCP). The receipt lists what it sent with another value (`notChanged`) and asks it to have the user change it in the Web UI. A page it creates takes them as before.
  Agent 要求更新已有的知識頁時，不再改動頁面的標題與提問（#747；MCP）。它帶了不同的值時，回條以 `notChanged` 列出，並請它轉告使用者在網頁改。建立新頁時照舊採用。
- An Agent is told when its write takes a project convention away (#747). Reporting Knowledge as contradicted, moving a completion time or restoring a Session withdrew the mark the user had set, and the finalize, metadata and void receipts said nothing. They now carry the note `convention_withdrawn` with the Knowledge ids. Taking the report back does not bring the mark back, and the receipt says so (`convention_stays_withdrawn`); only the user can set it again, in the Web UI.
  Agent 的寫入讓專案慣例被取消時，現在會說（#747）。回報某條知識不成立、改動完成時間或還原 Session，都會取消使用者設的標記，而完成存檔、更新資料與作廢的回條原本什麼都沒說。現在回條附 `convention_withdrawn` 與知識的 id。收回那則回報不會讓標記回來，回條也會說（`convention_stays_withdrawn`）；只有使用者能在網頁重新設定。
- The preview before a Session is voided says how many pending Knowledge candidates leave the lists with it (#747; Web, `candidates` of `GET /api/sessions/:id/void-impact`), and nothing of them where there are none. Its list of Knowledge names the rule each one replaced while that rule stays archived (`replaced`).
  作廢 Session 前的預覽會說有幾筆待處理的 Knowledge 候選會跟著從清單消失（#747；Web、`GET /api/sessions/:id/void-impact` 的 `candidates`），沒有的話不提。清單中的 Knowledge 會寫出它取代了哪一條規則（`replaced`，那條仍封存時）。
- Voiding a Session says what happens to its pending items, and a write to a voided Session says that it is voided (#747). `GET /api/sessions/:id/void-impact` and the result of a void give `outstandingItems`: its own items still to do (`pending`), and the items of other Sessions that are closed on its word (`closed`), which voiding it does not open again: those it closed, and those a cleanup review closed on evidence it is part of. The title, the work summary and the web editor refused a voided Session while the summary, the metadata and finalize took it; now all of them store the write, and the MCP receipt adds the note `voided`. Evidence, diagrams, Knowledge and closing items still need the Session restored first.
  作廢 Session 時會說未結項怎麼了，寫入已作廢的 Session 時也會說它已作廢（#747）。`GET /api/sessions/:id/void-impact` 與作廢的結果附 `outstandingItems`：它自己待處理的（`pending`），以及靠它結案、現在仍結案的其他工作項目（`closed`；由它結案的，加上整理審查以它為證據結案的），作廢不會重新開啟後者。原本標題、工作摘要與網頁編輯會拒絕已作廢的 Session，摘要、metadata 與 finalize 卻照收；現在都會保存，MCP 回條附 `voided`。證據、圖表、Knowledge 與未結項結案仍要先還原。
- Saving a session asks what is left of each decision of the user (#747; MCP, REST): a `user_requested` decision takes `places`, every place it covers with the next step still to do there, and `rule` when it also governs later work. When something is left unsaid the save goes through, and the receipt says so (`decisions_unsaid`; an update gives the positions in `decisionsUnsaid`). The receipt also asks two questions in words: whether the user asked for a decision sent as plain text (`originUnsaid`), and whether there are other places where every place named is a file the work changed (`placesAllChanged`). Reconnect the Agent after updating.
  存檔時會問使用者的每個決定還剩什麼（#747；MCP、REST）：`user_requested` 的決定可帶 `places`，列出它管到的每一處與那裡還沒做的下一步；以後的工作也要照做時加上 `rule`。有沒交代的部分仍會存檔，回條會提醒（`decisions_unsaid`；更新時在 `decisionsUnsaid` 給出位置）。回條還會直接問兩件事：用純文字送來的決定是不是使用者要求的（`originUnsaid`），以及列出的地方全是這次改過的檔案時，還有沒有別的地方（`placesAllChanged`）。更新後 Agent 要重新連線。
- `pnpm check` and System status say when Node.js runs on a SQLite older than 3.54, where the order of search results slowly drifts as records are updated, and how to fix it (#673). Nothing is refused; only a Node.js linked to a system SQLite can show it. `GET /api/system/status` adds `sqlite.searchRankingDrifts` then.
  Node.js 使用的 SQLite 低於 3.54 時，搜尋排序會隨記錄更新慢慢偏移；`pnpm check` 與系統狀態現在會說明影響與解法（#673）。不會擋下任何操作，只有連到系統 SQLite 的 Node.js 會遇到。這時 `GET /api/system/status` 會多回 `sqlite.searchRankingDrifts`。
- The start of work tells an Agent where it stands, and every Session listed to an Agent says where it was made (#706). `work_get_context` with a `projectRoot` returns `position`: `main`, `linked:<worktree>` or `none`, with the checkout's folder, branch and HEAD as they are at that request, decided as the finalize receipt decides it; when which checkout the Agent works in cannot be told it says `unconfirmed` and why, never `main`. Each Session row carries `checkout`: `main`, `linked:<worktree>`, or `unknown` where the key used to be left out. The candidates of a finalize whose key names no one record say the kind too. The room comes from fields the answers said twice (`project` keeps `id`, `name` and `rootPath`; hits of a one-type list drop `type`; `updatedAt` equal to `completedAt`; a page Session's `reasons` when it is only new; an outstanding item's `updatedAt` equal to its `createdAt`; the `projectId` beside a backfill item's `projectRoot`; the `origin` and `reviewStatus` of a report's pending autonomous decisions); no answer limit was raised, and the Session budgets of a page read leave the `checkout` of each row out. REST, imports and exports are unchanged.
  開工回應會告訴 Agent 這次在哪個檢出，列給 Agent 的每筆工作記錄也會說它在哪裡完成（#706）。帶 `projectRoot` 的 `work_get_context` 回傳 `position`：`main`、`linked:<worktree>` 或 `none`，附那次請求當下的檢出資料夾、分支與 HEAD，判定方式與結案回條相同；無法確認在哪一個檢出時寫 `unconfirmed` 與原因，不會寫成 `main`。每筆工作記錄帶 `checkout`：`main`、`linked:<worktree>`，或 `unknown`（以前是省略這個鍵）。結案的鍵指不出是哪一筆時，列出的候選也會說是哪一種檢出。空間來自原本重複的欄位（例如未結項與 `createdAt` 相同的 `updatedAt`、補登項目裡和 `projectRoot` 重複的 `projectId`、報告待審自主決策每列相同的 `origin` 與 `reviewStatus`），沒有調高任何回答上限；讀知識頁時，Session 的字元預算不計每筆的 `checkout`。REST、匯入與匯出不變。
- A project export can hold any choice of projects in one file (#742; Web, REST, CLI). `POST /api/export` takes `{ "projectIds": [...] }` in place of `scope` and `projectId`, and `pnpm db:export --project` can be repeated. An empty list is refused and never means every project. A project that no longer exists stops the export, and the message names every missing one. On the backup page you tick the projects; before the export it shows how much they hold, which linked projects are left out, and whether reports changed by hand would be lost. A refused export names the kinds of record that do not match and how many of each. The choice stays in this browser.
  專案匯出可以把選的幾個專案放進同一個檔案（#742；Web、REST、CLI）。`POST /api/export` 改收 `{ "projectIds": [...] }`，取代 `scope` 與 `projectId`；`pnpm db:export --project` 可以重複。空清單會被拒絕，不會變成全部專案。選的專案已經不存在時停止匯出，並列出每一個找不到的專案。在備份頁直接勾選專案；匯出前會列出共有多少資料、哪些有關聯的專案沒有帶到，以及手動改過的報告不會包含在內。匯出被拒時，會說明是哪一種資料對不上、各有幾筆。勾選會記在這個瀏覽器。
- REST numbers before an export: `GET /api/export/projects` counts each project's Sessions, Knowledge and Knowledge pages; `POST /api/export/preview` adds the links that would be left out, by the project they lead to, and how many reports with hand-written changes would stay behind.
  匯出前的數字（REST）：`GET /api/export/projects` 列出每個專案的工作記錄、知識與知識頁筆數；`POST /api/export/preview` 另回會少掉的工作關聯（依連到的專案）與不會帶走的手動改寫報告份數。
- The start-of-work context now counts the Knowledge pages its text had no room for in `omitted` (`knowledgePages`), naming them as the other left-out lists do. It used to stop listing them without saying so. / 開工脈絡放不下的知識頁現在會計入 `omitted`（`knowledgePages`）並列出代號；以前停下來後完全沒說。
- The start-of-work context says how many matching Sessions and Knowledge it left out, how many of those are strong matches and how to read them, names the best one of each when there is room, and no longer drops either kind to zero. `work_recall` takes `types` (`["session"]` or `["knowledge"]`), and `work_recall` and `work_search` (REST `/api/search` too) return `omitted` when the limit cuts matches off. / 開工脈絡說明省略了幾筆相關的工作記錄與知識、其中幾筆比中很多、怎麼讀，空間夠時各附排名最前一筆的標題，兩類都不會掉到 0 筆。`work_recall` 新增 `types`；`work_recall`、`work_search`（含 REST `/api/search`）被上限切掉時回 `omitted`。
- When two Knowledge items replace the same one, for example after two computers each replaced it and exchanged exports, both stay in effect and everyone is told (#722). Every read that hands one of them to an Agent names the other (`forkedWith`), and the pending list shows one reminder per replaced item until you decide: keep all of them, archive one, or write a new item in their place. Nothing is archived because it is older. An import says beforehand how many such items it will leave you to decide, and carries "keep all" decisions along. When the two computers decided opposite things about one group of rules (one kept all while the other, without having seen that, archived one; or each archived the other's rule and none would be left), the import leaves that whole group alone on this computer and lists it as a conflict; nothing is picked by time. Archive or restore one of the rules on either computer, then import again. "Keep all" is REST only (`GET /api/knowledge/:id/fork`, `POST /api/knowledge/:id/fork/keep`).
- The web app shows that decision (#722): the pending reminder, and the replaced item on the Knowledge tab, list every rule in effect with its full text, source work and update time, with "Keep all" and "Archive this one". A decision on rules that changed since they were shown writes nothing: the screen reads them again and asks once more. A rule with others beside it says so in the Knowledge list and links to that screen.
- 兩條 Knowledge 取代同一筆時（例如兩台電腦各自取代後互相匯入），兩條都保留有效，而且看得到（#722）。Agent 讀到其中一條會知道還有另一條（`forkedWith`）；待處理清單對每筆被取代的項目列一則提醒，直到你決定：都保留、封存其中一條，或寫一條新的取代它們。不會因為比較舊就被封存。匯入預覽會先說有幾筆要你決定，「都保留」的決定也會跟著檔案帶過去。兩台電腦對同一組規則的決定相反時（一台都保留、另一台沒看過就封存了其中一條；或兩台各封存對方那一條、匯入後一條都不剩），匯入時整組維持本機並列為衝突，不依時間選任何一邊；在任一台封存或恢復其中一條後再匯入即可。「都保留」只有 REST 能做（`GET /api/knowledge/:id/fork`、`POST /api/knowledge/:id/fork/keep`）。
- 網頁可以做這個決定了（#722）：待處理提醒與知識分頁裡被取代的那一筆，都會列出全部仍有效的規則（完整內文、來源工作、更新時間），可以「都保留」或「封存這條」。畫面顯示之後規則又變了，就不寫入：重新讀取並請你再決定一次。旁邊有並存規則的 Knowledge，清單會標示，並附上前往決定的連結。
- “Often changed files” (Connections) finds a file by name, splits each file's verification into passed, passed with gaps, failed and no verification, and shows the last change (A/M/D/R). A thread's “still owed” list names each thing the latest Session left unverified, and a pass with gaps reads as partial on graph nodes. REST: hotspots take `q` (with `from`) and add `passedCount`, `partialCount` and per-Session `change`; a Session's `verificationStatus` there is now one of six values; thread `owed` gains `kind: "gap"`. The timeline no longer fails on a period holding an unreadable verification. Must not be released on its own.
- The report overview shows two Knowledge numbers: kept (created in the period) and revised (superseded or contradicted in the period, each item once).
- 「常改的檔案」（關聯）可以找檔名，把每個檔案的驗證分成通過、部分驗證、驗證失敗、沒有驗證四類，並顯示最近一次的變更字母（A／M／D／R）。脈絡的「還欠的事」逐件寫出最新一筆沒驗的事；關聯圖節點把有缺口的通過顯示為部分驗證。REST：熱點多 `q`（要帶 `from`）、`passedCount`、`partialCount` 與每筆的 `change`，Session 的 `verificationStatus` 改為六種值；脈絡 `owed` 多 `kind: "gap"`。期間內有一筆讀不出來的驗證資料時，時間軸不再整個失敗。不單獨發布。
- 工作報告總覽多兩個知識數字：「留下的知識」（期間內建立）與「修正的知識」（期間內被取代或被推翻，同一條只算一次）。
- The command menu (`Ctrl+K`) finds text written inside Knowledge pages, not only Sessions and Knowledge (#582): a Knowledge pages group lists the page and section, with the project and an excerpt, and choosing one opens the page at that section. Only the current version of pages in tracked projects is searched. It matches whole words (Latin words of four or more letters also by their start), so a fragment from the middle of a word is not found, and with very many pages the menu says that not all of them were checked. A link to a Knowledge page that is not in the list now says so instead of doing nothing. Also over REST: `GET /api/knowledge-pages/search`.
- The command menu says how much of its Knowledge page results it leaves out (#582). It lists up to five pages and two rows a page, then the exact number of further pages and sections that match; a page whose sources need checking says so. When there are too many pages to read them all, it still says only that. REST: `GET /api/knowledge-pages/search` adds `morePages`, and `moreSections` and `needsReview` per page.
- 命令選單會說明知識頁結果少列了多少（#582）。最多列 5 頁、每頁 2 列，其餘寫出真正還有幾頁、幾段符合；來源要核對的頁會標示。知識頁太多而沒有查完時，仍只說沒有查完。REST：`GET /api/knowledge-pages/search` 多 `morePages`，每頁多 `moreSections` 與 `needsReview`。
- The Sessions list can hold only the Sessions with a next step still open (REST `GET /api/sessions?openItems=only` and its previous/next, MCP `work_list_sessions` with `openItems: "only"`). It works with every other filter, page numbers, the total and cursors. On the web it is “Next step still open” in the result menu.
  工作記錄清單可以只列還有下一步沒做完的記錄（REST `GET /api/sessions?openItems=only` 與上一筆／下一筆、MCP `work_list_sessions` 的 `openItems: "only"`）；可以和其他篩選、頁碼、總數與游標一起用。網頁在結果選單選「還有下一步」。
- REST `GET /api/attention`: `undetermined` of a hidden or snoozed Knowledge reminder is now how many records nobody can tell are about it, as it already was for Knowledge pages. It was always 1 while the file index was behind, also when none waited. While the index is being built the value is `"pending"`. The web says that number under “Related records”, and no number while it is pending.
  REST `GET /api/attention`：隱藏或延後中的 Knowledge 提醒，`undetermined` 改為真正的筆數，和知識頁一樣；之前檔案索引落後時一律是 1，沒有任何一筆時也是。索引重建期間的值是 `"pending"`。網頁在「相關紀錄」寫出這個筆數；還算不出來時不寫數字。
- The REST Sessions list and its previous/next filter by the verification shown (`verification`), and the Knowledge list filters to Knowledge that needs attention (`possiblyStale`) or has no usage report (`unreported`). The Knowledge screen uses these last two.
- REST reads for work threads: the Sessions joined by "continues" links, as a list, as one timeline of at most 23 rows, and page by page for what a thread still owes and for its folded parts. / 新增脈絡的 REST 讀取：用「接續」串起的記錄，可取清單、最多 23 列的單條時間線，並分頁讀取還欠的事與收起的段。
- Before a restore is confirmed, the desktop app now says how many work records only the current database has (not kept), how many only the backup has, and how many would change verification or void state (#568). The comparison can be cancelled. If the data or the backup file changes after it, nothing is restored; if the two cannot be compared, the reason is shown and you can still restore.
- The report page shows the applied evidence filters on every tab, and the export menu and the report preview say when the source evidence is filtered and how many items are listed, with a button to clear the filters and prepare the preview again (#631). A filtered Markdown export states it under its source evidence, and the JSON carries `evidenceFilter`.
- The Verification history of a Session shows which unverified gaps each update added and which it removed from the record, and tells "not declared" from "none" (#587).
- Opening a page asks the server each question once. The overview asked for its reminders twice and three pages asked for the system status twice, which delayed the overview on a large history.
- A Knowledge page version, current or older, downloads as Markdown from its panel (#586): version details, the sections in order and each section's source Session ids, with the titles visible at export time. The file contains Session identifiers.
- The data backup page lists the last 10 imports on this computer under "Recent imports" (#575): time, strategy and the added, updated, kept-local, skipped and conflicting counts, broken down by record type, also over `GET /api/import/history`. What an older import did not record reads "Not recorded". The history is not part of a JSON export. Must not be released on its own.
- The dialog that voids a Session first says which Knowledge pages need a check and which reports will mark a voided source, with links to them (#571). A report link opens that very report, and says so when it can no longer be opened. It only informs: the void does not wait for it.
- Each project row in the web app opens a Git source dialog (#706): choose the Git checkout that contains a project folder, see where the project sits inside it, clear that choice, or follow the repository's other worktrees. The row says which of these is in effect, and a Session says where its commit and branch were observed only when a checkout recorded them.

- When two computers each finish the same start record and one imports the other's file, the title, start and completion time, commit and branch the import replaces are kept as notes of the Session, in the same transaction (#659). Values corrected here were already in the history, and importing the same file again adds nothing. A private block the new title no longer shows is hidden in the whole title history of the Session, the corrections made on either computer included, so a tagged text that was only worded anew becomes a marker there too the next time an import touches the Session; an event this computer's Agent sent, replaced here when the start record was completed, is kept as history once it comes back through another computer, and a hand-made file can avoid the rule by another spelling. Completing the start record later keeps these notes; a branch name masked as a secret there cannot be recovered. Replaced summaries, changed files, decisions, link relations, diagrams and review results are still only in the backup taken before the import. / 兩台各自完成同一筆開始紀錄、再匯入另一台的檔案時，被換掉的標題、起訖時間、commit 與 branch 會留在這筆記錄的事件裡，和匯入同一個交易（#659）。在這台更正過的值本來就在歷史裡，同一份檔案重匯也不會多寫。新標題已看不到的私密區塊，在這筆記錄的整份標題歷史裡都會隱藏，包括在任一台更正標題留下的；所以只改寫、沒有隱藏的標籤文字，下次被匯入碰到時也會變成標記。這台 Agent 送的事件被就地完成換掉、又繞另一台一圈回來後，會被當成歷史保留；自製的檔案可以用別的寫法避開。之後就地完成開始紀錄也會保留這些事件；其中被當成憑證遮蔽的 branch 名稱無法復原。摘要、變更檔案、決策、連結關係、圖表與審查結果的原值，仍只在匯入前的備份裡。
- REST answers update requests of a Knowledge page without a new version: `POST /api/knowledge-pages/:id/request-answers` with `checked` (the page still holds) or `cancelled`, and the ids that were shown. / REST 可以不寫新版本就回答知識頁的更新請求：`POST /api/knowledge-pages/:id/request-answers`，帶 `checked`（頁面仍然正確）或 `cancelled`（取消請求）與看到的請求 id。

### Changed

- The history event that keeps a replaced text calls the one who replaced it `details.replacedBy` (#659; REST, MCP). It was `source`, which Agents read as who wrote the old text. What is stored and exported keeps its name.
  保留舊文字的歷史事件，把換掉它的一方改叫 `details.replacedBy`（#659；REST、MCP）。以前叫 `source`，Agent 會讀成「舊文字是誰寫的」。資料庫與匯出檔裡的名稱不變。
- The Web page says “source work” (來源工作) everywhere instead of “source Session”; the Source Session ID field keeps its name (#747; Web).
  網頁一律寫「來源工作」，不再混用「來源 Session」；「來源 Session ID」欄位名稱不變（#747；Web）。
- Other Chinese texts shown to people use the words of the Web page too: what cannot be read is 「讀不出來」, and the source of a report, a decision or an item is 「來源工作」 (desktop App, MCP prompts, report Markdown, reasons of a refusal). Reason codes, field names, the English texts and what is already stored stay as they are.
  其他給人看的中文字串也改用和網頁相同的說法：讀不了的內容一律寫「讀不出來」，報告、決策與項目的來源一律寫「來源工作」（桌面 App、MCP 提示詞、報告 Markdown、拒絕的原因）。原因碼、欄位名稱、英文與已存的文字不變。
- The long lists in the web app no longer turn numbered pages: work history, open items, Knowledge, Agent reads and the raw records of a report show the first 50 and bring 50 more with "Load more", up to 500; past that the list says to narrow it down. The title says how many there are in all, in place of a number per page. The rows already read stay in place, the keyboard moves to the first new row, and the address remembers how far the list was opened, so a reload or going back shows as much of it. Open items can be selected across everything loaded, and stepping past the last loaded record brings the next ones.
  網頁的長清單不再翻頁：工作歷程、未結項、知識條目、Agent 讀取紀錄與報告的原始紀錄都先列 50 筆，按「載入更多」再加 50 筆，最多 500 筆；再多就請你縮小範圍。每頁筆數的選單拿掉了，標題旁直接寫共幾筆。已經讀到的列留在原位，鍵盤會移到新載入的第一筆，網址也記得展開到哪裡，重新整理或返回時一樣長。未結項可以跨批次勾選已載入的全部項目；在右側看到最後一筆時按下一筆，會接著載入後面的。
- An outstanding item settled by later work now says "Closed by later work" instead of "Closed by a later Session", as the rest of the screens say work.
  被後來的工作了結的未結項，標示從「由後續 Session 結案」改成「由後來的工作結案」，與其他畫面一樣用「工作」。
- The last question before an import says what choosing the file leaves only in the backup (Web). For a Session taken from the file, this computer's title, times, test result and Git information are noted with the record, but its work description and list of changed files are not; the dialog now says so when any record is taken from the file, and the user guide says which of them the history shows.
  匯入前的確認視窗會說明選「檔案」之後哪些內容只留在備份（Web）。換成檔案的工作記錄，這台原本的標題、時間、測試結果與 Git 資訊會隨那一筆留下，工作說明與變更檔案清單不會；有紀錄換成檔案時，視窗現在會寫出來，使用手冊也說明哪些在歷程看得到。
- A report's `decisions` are the decisions of the period (`work_get_report`, `work_get_report_context`, `work_export_report`, REST exports): `{ total, items }`, the newest 20 with their source Session, origin and review status, and `total` for all of them, the same number as the web page's two decision lists. What was there before, the newest 8 closings and notes, is now `notes`, without the notes the server writes itself. Markdown exports have a section for each. The REST report page gives `notes` in place of `decisions`; its decisions are the lists `pendingDecisions` and `decidedDecisions`, as before.
  報告的 `decisions` 現在是期間內真正的決策（`work_get_report`、`work_get_report_context`、`work_export_report`、REST 匯出）：`{ total, items }`，列最新 20 筆並附來源工作、是誰提的與審查狀態，`total` 是全部筆數，和網頁兩張決策清單的合計相同。原本放在那裡的最新 8 則結語與備註改名為 `notes`，不再含伺服器自己寫的註記。Markdown 匯出兩段分開。REST 的報告頁以 `notes` 取代 `decisions`；決策照舊讀 `pendingDecisions` 與 `decidedDecisions` 兩張清單。
- The finalize receipt names each unusual time by its code in `timestampWarnings` (`completed_long_ago`, `started_after_completed`, `long_segment`), in a list like `unresolved`; it only gave their number in `counts` before. The receipt keeps its limit of 2,000 characters, and what does not fit is counted in `omitted`. Over REST the result adds `timestampWarningCodes`.
  finalize 回條的 `timestampWarnings` 逐筆列出有疑問的時間是哪一種（`completed_long_ago`、`started_after_completed`、`long_segment`），形式和 `unresolved` 相同；以前只在 `counts` 給筆數。回條上限仍是 2,000 字元，放不下的筆數寫在 `omitted`。REST 的結果多 `timestampWarningCodes`。
- A Knowledge page with update requests waiting now tells the Agent how many (`updateRequestsWaiting`) in its reads and in the receipt of a save or a mark, so the number goes down round by round. It takes the place of `updateRequestedAt` there and of `moreUpdateRequests`, also over REST.
  知識頁還有更新請求時，Agent 讀取頁面、儲存或標記的回條會給真正的筆數（`updateRequestsWaiting`），每處理一輪就看得到變少。它取代那裡的 `updateRequestedAt`，以及 `moreUpdateRequests`（REST 也是）。
- Finalize answers faster when next steps and outstanding items name very many issue numbers: the numbers are compared in one pass instead of every pair. / 下一步與未結項寫了大量 issue 編號時，finalize 回覆更快：編號改成一次掃過，不再逐對比較。
- Reading the branch and the commit where work starts and where it is finalized starts one Git process instead of two (#706). The answer is the same and is read each time; when HEAD moves during the read, it is read again as before.
  開工與完成時讀取分支與 commit，只啟動一個 Git 行程，不再是兩個（#706）。答案不變，每次都即時讀取；讀的當下 HEAD 剛好移動時，照原本的方式重讀。
- How to page an answer is now stated once, in the operation index, and says that the same query is sent again with the cursor; 13 operation contracts repeated it without saying so.
- `work_get_file_history` leads to the earlier records of a renamed file (#572): `renamedFrom` with one certain source also carries a `cursor`; sent with that previous path, it returns the Sessions before the rename first, however often the old name was used for another file since. Two sources, or renames chained in one Session, get none, and nothing is guessed where no rename was recorded. An answer about several very long paths now shortens the path labels (`pathTruncated`, `resolvedTruncated`) and counts Knowledge in `knowledgeOmitted` rather than pass its size limit.
- `work_get_file_history` takes every path a record can hold (#592): up to 1,000 characters (was 500), and names such as `~tmp/a.ts`, `x:notes/a.ts` or one with a tab or a leading space. An empty path, a leading separator, a `..` segment and U+0000 are still refused. `path` and `resolved` of a long path full of escaped characters are cut and marked (`pathTruncated`, `resolvedTruncated`), so an answer stays in its 4,000 characters plus 3,000 per extra path.
- `work_get_file_history` and `work_get_report` (view agent), like `work_get_report_context`, mark a record id over 200 characters (`idOmitted`, `sessionIdOmitted`, `sourceSessionIdsOmittedCount`; only an import can bring one) instead of giving one no operation takes. The `cursor` of `work_get_graph` has the same bound as every other cursor.
- An MCP argument error that names the key to use instead no longer lists every key the operation accepts, so it stays within 300 characters; the list appears only when one of the keys sent has no suggestion. A `sessionId` sent where no Session id is taken is no longer answered with `projectRoot` (#553).
- `work_get_report` says how to read its details for the same period: `projection.readWith` carries, beside `source` and `details`, the arguments `details` takes (`period` with the first day as `date`, or `from`/`to`; `projectId` and the evidence filters when the query had them). Before, following it read the current week whatever period was asked for. A `work_finalize_session` conflict that names a `suggestedTool` also says `suggestedToolNeeds: "idempotencyKey"`, without which that tool refuses the call.
- When an import brings a newer active version of a Knowledge item, the earlier one is still shown as archived, but nobody is said to have archived it: its version, its history and what an export says of it stay as they were, and it is active again when the newer version is archived. A replacement written on this computer archives the earlier one for good, as before. Schema 95 records which of the two it is (#659). / 匯入帶來較新的有效版本時，較早的那筆 Knowledge 仍顯示為已封存，但不再算成有人封存它：版本、變更紀錄與匯出的內容都不變，較新的那筆封存後它就恢復有效。在這台電腦上寫的取代照舊真的封存較早的那筆。Schema 95 記錄是哪一種（#659）。
- Each computer counts how many times it changed a Session, evidence, link, Knowledge item, decision, page, diagram, candidate or outstanding item, and an export carries the counts, so that an import can prove which copy was made knowing the other. Schema 96 adds the counts; the first count of an existing row comes from what the row says and when it was last changed (a Session with the diagrams it was finalized with and who made each of its decisions), so two computers that had exchanged a row before they upgrade start from one version, and an older export file counts as its computer would after the upgrade. A row that may have been changed back to an earlier text in 1.7 is listed rather than passed over, and a row whose text was hidden, by a person or by `db:redact`, no longer carries a code made from the text it had; importing an older file that still has that text lists the row again (#659). / 每台電腦都會記下自己把工作紀錄、證據、關聯、Knowledge、決策、知識頁、圖表、候選與未結項各改過幾次，匯出檔也帶著這些次數，匯入時才能證明哪一份是看過另一份之後改的。Schema 96 加入這些次數；既有的每一列由內容與最後修改時間算出第一個次數（工作紀錄包含收尾時附的圖表與每個決策的出處），所以升級前互相匯入過的兩台從同一個版本開始，舊版匯出檔也和它的電腦升級後相同。可能在 1.7 改了又改回原樣的內容會列出，不會無聲略過；你隱藏過文字、或被 `db:redact` 遮蔽過的列不再帶著由原文算出的碼；之後再匯入一份仍含原文的舊檔，會再列出一次（#659）。
- An import decides which copy of a row is newer by the counted changes, not by time. A copy made knowing the other replaces it under “Newer wins”; where both computers changed the same Session, evidence, link between Sessions, Knowledge item, decision, page title, diagram, candidate or outstanding item, or the two copies already differed before the upgrade, the row is listed in the import preview and you choose which side to keep, one by one or for many at once. The side you choose reaches the other computer without being asked again; a row you do not choose keeps this computer's copy and is listed next time. `pnpm db:import` keeps this computer's copy, says how many there are, and takes `--differences newer|local|file`; `POST /api/import` answers 409 `import_choices_required` until the choices are sent. Before, the later clock won and the other change was lost without a word. Which Knowledge a decision or a candidate became counts as its content, so pointing it at another item reaches the other computer. The first exchange after the upgrade lists every row that differs between the two computers (#659). / 匯入改用記下的修改次數判斷哪一份較新，不看時間。看過另一份之後才改的，在「較新者優先」時取代它；兩台各自改過同一筆工作紀錄、證據、關聯、Knowledge、決策、知識頁標題、圖表、候選或未結項，或兩份在升級前就不同時，匯入預覽會列出該筆，由你逐筆或整批選要留哪一邊。選了的一邊傳到另一台時不會再問；沒選的保留這台的內容，下次再列出。`pnpm db:import` 沒有指定時保留這台的內容並顯示筆數，可用 `--differences newer|local|file` 指定；`POST /api/import` 沒有帶選擇時回 409 `import_choices_required`。之前是時鐘較晚的勝出，另一邊的修改無聲消失。決策或候選成為哪一筆 Knowledge 也算內容，改指到另一筆會傳到另一台。升級後第一次互相匯入會列出兩台內容不同的每一筆（#659）。
- An import no longer brings back what was permanently deleted on this computer: a project, a Session, a Knowledge page and everything under them stay out. The import preview counts them apart from the conflicts: per deleted project, and what was deleted by itself (#659). To put a deleted project back, tick it in the import preview, or use `--take-back <name or id>` or `takeBack` over REST; Sessions and pages deleted by themselves still stay out. Schema 91 records deletions by id, on this computer only, and fills in the projects, Sessions and pages deleted before the upgrade. / 匯入不再把這台電腦永久刪除過的資料加回來：專案、Session、知識頁與它們底下的資料都不會回來。匯入預覽把它們和衝突分開計算：每個刪除過的專案各幾筆，以及單獨刪除的幾筆（#659）。要放回刪除過的專案，在匯入預覽勾選它，或使用 `--take-back <名稱或 id>`、REST 的 `takeBack`；單獨刪除過的 Session 與知識頁仍不會回來。Schema 91 以編號記下刪除，只留在這台電腦，並補上升級前刪除的專案、Session 與知識頁。
- A row whose reference names something this computer does not have, such as Knowledge from a deleted Session, is now imported with that reference left empty; the value is kept, goes out with exports, and returns to its place when the target is imported (#659). / 引用的對象不在這台電腦的列（例如來源工作已刪除的 Knowledge）現在會匯入，引用先留空；原本的值會保留並隨匯出帶出，對象匯入後自動補回（#659）。
- A project export no longer carries reports (their requests, hand-written changes and layout included), metadata backfill requests or hidden and snoozed reminders. A full backup keeps them. An import of a file from 1.7 leaves these out and says how many of each there were, and the dialog that deletes a project says that its reports are not in a project export.
  專案匯出不再帶工作報告（含請求、手動改寫與版面）、metadata 回補請求，以及隱藏或延後的提醒；整份備份會保留。匯入 1.7 的檔案時略過這些資料，並列出各有幾筆；刪除專案的確認視窗也說明報告不在專案匯出檔裡。
- A project export checks every record against the one it belongs to before it writes anything. If one does not match, nothing is written and the message says how many (REST `409 export_incomplete`, with the ids). An export also stops at a value longer than an import accepts (2,000,000 characters).
  專案匯出在寫檔前，會核對每筆資料和它所屬的紀錄。有對不上的就不寫檔，並說明有幾筆（REST 回 `409 export_incomplete`，附 id）。有一個值超過匯入上限（2,000,000 字元）時也會停止。
- Reports, the start-of-work context and the reminder of related pending items read only the rows their answer needs, however large the rest of the history is (#659): the period's own waiting decisions, the Sessions of the day after it, the Sessions changed after they were finished, the confirmed conventions and the void history of a Session no longer cost a pass over everything else. The answers are the same. / 報告、開工脈絡與相關待辦的提醒只讀答案需要的資料，不再隨其他歷史變慢，回答不變。
- The breadth of an `appliesTo` says what it is taken over: `appliesToBreadth.windowLimit` (200) is in the result of a write and in `possiblyStale`, and replaces `truncated`. The share is, by definition, of the project's newest 200 Sessions with 1-20 changed files, so a larger project does not make it a cut answer. / `appliesTo` 的寬度會寫明計算範圍：寫入結果與 `possiblyStale` 都帶 `appliesToBreadth.windowLimit`（200），取代 `truncated`。比例依定義只看專案最新 200 個有 1–20 個變更檔的 Session，專案更大也不代表結果被截斷。
- `existingKnowledgeOmitted` in the Knowledge candidate and Agent review contexts is now an object of counts by status (`{ "active": 5, "archived": 4 }`) instead of one number, and the tool descriptions name the tool that lists the rest. / Knowledge 候選與 Agent 審查 context 的 `existingKnowledgeOmitted` 改成各狀態分開計數的物件（`{ "active": 5, "archived": 4 }`），不再是一個總數；工具說明也寫出用哪個工具列出其餘標題。
- `work_get_knowledge_page_context` says what a read left out: `completeness` replaces `truncated`, and `notListed` counts the new and late Sessions (`waiting`), changed sources (`changedSources`) and, for a rewrite, older Sessions (`older`) it had no room for, with how to read on. When more than 60 late Sessions wait, new ones are listed only after them; before, some were listed twice (#659). / `work_get_knowledge_page_context` 會說清楚沒列出什麼：`completeness` 取代 `truncated`，`notListed` 有放不下的新紀錄與晚到紀錄（`waiting`）、有變動的來源（`changedSources`）與整頁改寫時較早的紀錄（`older`）的確切筆數和接著讀的方法。晚到紀錄超過 60 筆時，先列完它們才列新的；以前有些會重複列出（#659）。
- In an Agent review request that is still open when you update, the Knowledge that is there because later work changed what it covers is marked as changed and takes no verdict. The rest of the request can be reviewed and finished as before, and the next request includes that Knowledge again (#659). / 更新時還開著的 Agent 複查請求，因後續工作而排進來的 Knowledge 會標成已變更，不再收判定。其他項目照常複查與結束；結束後重新開一次請求，就會再收進這些 Knowledge。
- The finalize receipt lists the links and the Knowledge it did not record in `unresolved`, next to the outstanding items (#659): each with the argument it came in (`list`, such as `parentSessionId`), its place or id and the reason as it is now. What can be saved now is `not_saved` and names the call that does it (`tool`, and `relation` for a parent); the tool description says what to do for the other reasons. They were only counted before (`counts.linkWarnings` and `counts.knowledgeWarnings` are gone). When the same request is sent again, what has been done since is no longer listed, and nothing is listed while the Session is voided. Over REST, `referenceWarnings` (`{ id, list, code }`) replaces the sentences of `linkWarnings` and `knowledgeWarnings` in the finalize answer, `outstandingItemWarnings.reasons` names its lists by the argument too, and the metadata update keeps `knowledgeWarningItems` without the sentences. / 結案回條的 `unresolved` 除了未結項，也逐筆列出沒建立的關聯與沒記錄的 Knowledge，附請求裡的參數名、位置或 id，以及現在的原因；以前只有筆數。現在就能補的是 `not_saved`，並寫出補它的工具（`tool`，`parentSessionId` 另帶 `relation`）。同一個請求重送時，已經做掉的不再列，記錄作廢期間一項都不列。REST 以 `referenceWarnings` 取代 `linkWarnings` 與 `knowledgeWarnings` 的句子。
- The Needs attention list is now paged by the rows you see: decisions, Knowledge and Knowledge pages of one project that wait for the same reason are one row from the first page on, with their actual count, at the place of the newest. Before, 200 new decisions of one project filled the first 50 and hid every other kind until you pressed "Load more", and the row had no count until the whole list was read. `GET /api/attention` returns such a row as `{ id, kind, reason, projectId, count, updatedAt, preview }` with its first 3 reminders, except when both `projectId` and `kind` are given or `view=suppressed`; `limit` counts rows, and a cursor from before a write is refused with `data_changed`, after which the screen reads the list again (#659). / 「需要處理」改以畫面上的列分頁：同一個專案、因同一種原因等你處理的決策、工作知識或知識頁，從第一頁起就是一列，寫出實際筆數，排在最新一筆的位置。以前某個專案一次多出 200 筆決策，前 50 筆全是它，要一直按「載入更多」才看得到其他種類，整份讀完之前也不寫筆數。`GET /api/attention` 把這樣的一列回成 `{ id, kind, reason, projectId, count, updatedAt, preview }`，附前 3 則提醒；同時指定 `projectId` 與 `kind`、或 `view=suppressed` 時逐則列出。`limit` 算的是列數；寫入之前取得的游標會以 `data_changed` 拒絕，畫面隨即重讀清單（#659）。
- The Needs attention list no longer stops at the newest 200 of a kind: it lists everything that waits, 50 at a time with "Load more", and its counts are exact. The number in the list, the sidebar and the overview now leaves out what you snoozed or hid; that number is on the view button ("0 items waiting for you, n put away" when nothing else is left). Snoozed and hidden reminders are listed with the most recently put away first, and a Knowledge page you asked to be updated comes before the ones that only need a check. `GET /api/attention` takes `limit` and `cursor` instead of `page` and `pageSize`, and returns `total` and `suppressedCount` on the first page; `minimumTotal` and `pageInfo` are gone, and so are the page and page size in the overview's URL. / 「需要處理」不再只看每類最新 200 筆：所有等你處理的都列得出來，一次 50 筆，按「載入更多」繼續，數量都是實際數字。清單、側欄與總覽的數字不再包含延後或隱藏的提醒，那個數字改放在切換按鈕上；全部收起時寫「0 項等你處理，已收起 n 項」。已收起的提醒依收起時間由新到舊排列，你要求更新的知識頁排在只需要核對的前面。`GET /api/attention` 改用 `limit` 與 `cursor`，第一頁回傳 `total` 與 `suppressedCount`；`page`、`pageSize`、`minimumTotal` 與 `pageInfo` 已移除，總覽網址裡的頁碼與每頁筆數也一併移除。
- `GET /api/attention` takes `rows` (1 to 10,000): the first so many rows of the list in one answer, all of one snapshot, with the actual total and whether there are more. A request that names no `rows`, `limit` or `cursor` lists 50 rows instead of 20. The list is also read faster while many Knowledge reminders are put away (#659). / `GET /api/attention` 新增 `rows`（1 到 10,000）：一次讀回清單的前幾列，全部出自同一份快照，並附實際總數與還有沒有更多。`rows`、`limit`、`cursor` 都不給時改為列 50 列，原本是 20 列。收起很多工作知識提醒時，清單也讀得比較快（#659）。
- The Needs attention list keeps your place when it is updated: it reads back as many rows as were shown and swaps them in at once, and a save reads it once, because the server announces a write as soon as it is answered instead of at its next 2-second check. A kind that could not be read stays named after “Load more”, the sidebar entry says when its count may still be short, and a hidden reminder comes back when the same thing happens again (reopened, overturned, voided, or an update requested again), even within the same millisecond or after the clock moved back (#659). / 「需要處理」清單更新時留在原來的位置：讀回原本顯示的列數後一次換上；一次儲存只讀一次，因為伺服器在寫入回應後立刻通知，不等下一次 2 秒的檢查。讀不到的類別在「載入更多」之後仍會標出，數量可能還不完整時側欄項目會說明；藏起來的提醒在同一件事再發生一次時（重新開啟、推翻、作廢、再次要求更新）會再出現，即使發生在同一毫秒或時鐘倒退之後（#659）。
- The Sessions list reads only the Sessions its project, Agent, voided and completion-date filters allow, so other projects' history no longer slows it. A verification filter, or a search the text index cannot answer, read by cursor (`work_list_sessions`, `GET /api/sessions` with `limit` or `cursor`) examines at most 2,000 Sessions a page: a page can hold fewer than asked, even none, and still have a `nextCursor`; keep reading. Deep page numbers of the all-projects list are slower (98,000 Sessions, page 500: 31 → 51 ms) (#659). A page number with a verification filter counts from the index alone (98,000 matches: 267 → 19 ms). / 工作清單只讀專案、Agent、作廢與完成日期條件允許的紀錄，別的專案歷史再多也不會拖慢。游標讀取帶驗證篩選、或文字索引答不了的搜尋時，一頁最多檢查 2,000 筆：可能少於要求、甚至是空的，只要有 `nextCursor` 就繼續讀。全部專案清單的深頁碼變慢（98,000 筆、第 500 頁 31 → 51 毫秒）。帶驗證篩選的頁碼清單只用索引計數（98,000 筆符合時 267 → 19 毫秒）。
- The pending items suggested at the start of work and after saving a Session are now picked from every pending item, not only the newest 2,000, and `total` counts all that match (#659). A list is marked incomplete only when a source Session's list of changed files was too long to compare. / 開工與存檔後提示的相關待辦，改從全部待辦裡挑，不再只看最新 2,000 筆，`total` 是真正相符的筆數。只有來源記錄的變更檔案清單太長、沒有比對時，才標示不完整。
- Whether later work changed what a Knowledge record covers is now stored as Sessions and Knowledge are written, instead of being compared at each read, so no record is left "not checked" on a large history and a filter for Knowledge that needs attention counts exactly. Lists, start-of-work context, recall and Agent review show the newest later change (they showed the earliest) without counts; opening one record tells how many Sessions, how many of them on the exact paths, and how many broad changes. While the stored state is being built or catching up, an answer says it is not ready and shows no flag. `stalenessUnchecked` is gone from every answer. After the upgrade this is built once in the background, and an open Agent review request that holds a flagged record asks for a new request once (schema 84, #659). Any change to that later work after the request was opened (an earlier Session added, voided, restored or edited) makes the verdict `skipped_stale`, not only a new latest one. An answer that waits for more than one index now names the others in `completeness.alsoPending`, the Knowledge page says that marks are missing rather than records, and a file name whose accents are stored decomposed is matched as its composed form. / 知識涵蓋的範圍後來有沒有被改過，改在寫入工作記錄與知識時就記好，不再每次讀取時比對：歷史再大也不會有「還沒檢查」的知識，「需要留意」的篩選給的是確切總數。清單、開工脈絡、回想與 Agent 審查顯示最新一次變更（原本是最早一次），不附次數；打開單一筆才說明有幾筆工作記錄、其中幾筆改到同一路徑、以及幾次大範圍變更。資料還在建立或追趕時，回應會說明還沒就緒，不給標示。所有回應都不再有 `stalenessUnchecked`。升級後會在背景建立一次；還開著、而且含有被標示知識的 Agent 審查請求，需要重新建立一次。請求建立之後，只要那些之後的工作有變（補登、作廢、還原或修改較早的一筆），判決就是 `skipped_stale`，不再只看最新一筆。同時在等不只一個索引時，其他的寫在 `completeness.alsoPending`；知識頁會說明缺的是標示、不是知識；檔名的重音符號分開存放時，也和合併的寫法視為同一個。
- With many Knowledge pages, opening the overview, starting work and saving a Session are faster. / 知識頁很多時，開總覽、開工與存檔更快。
- Saving a Session no longer reads the project's Knowledge pages one by one to say that one needs an update: it asks the list the start-of-work context gives (`pendingRequests.knowledgePages`), so the reminder comes exactly when that list is not empty. The reminder names no page (#659). / 存檔時不再逐頁讀知識頁來決定要不要提醒：直接看開工脈絡的待更新清單，清單不是空的就提醒，兩邊說法一致。提醒不再列頁名（開工脈絡會列）（#659）。
- `work_submit_agent_review_verdicts` names its refusal while later changes are still being indexed `index_behind` with `completeness`, instead of `other`: nothing was written, and the same verdicts and key can be sent again (#659). / 索引還沒追上時，`work_submit_agent_review_verdicts` 回 `index_behind` 與 `completeness`，不再回 `other`：什麼都沒寫入，同一批判定與同一個 key 可以重送（#659）。
- `work_get_file_history` no longer answers a folder, or a pattern such as `src/*.ts`, with 0 Sessions: it returns `outcome: "not_a_file"` naming those paths. A file whose name really holds `*` or `?` is found as before, and `[` does not make a path a pattern (`app/[id]/page.tsx`) (#659). / `work_get_file_history` 不再把資料夾或 `src/*.ts` 這類樣式回答成「0 筆」，改回 `outcome: "not_a_file"` 並列出那些路徑；檔名本身含 `*`、`?` 的檔案照常查得到，`[` 不算樣式（`app/[id]/page.tsx`）（#659）。
- The start-of-work context lists the first 10 Knowledge pages that need an update, with how many more there are (`pendingRequests.morePagesWaiting`), instead of all of them: requested pages first, then those with a source to check, then those with new records, each longest unsaved first. While the state of the pages is being prepared, the context and the page list of a finished Agent review say so (`knowledgePagesCompleteness`, `completion.completeness`) and give no numbers (#659). / 開工脈絡只列前 10 張需要更新的知識頁，另給清單之外還有幾頁；順序是先請求更新的，再來源要核對的，最後有新資料的，同類中最久沒存的在前。頁面狀態還在整理時，開工脈絡與 Agent 審查完成後的頁面清單會說明，並且不給數字（#659）。
- A page that has never been written can be read past its newest Sessions: `work_get_knowledge_page_context` takes `cursor`, the `reviewToken` of the last read, and returns the next older ones with the number still left. A Session that finished, changed or moved to another completion time between two reads is listed first in the next one, so what was shown and what is left are always all of them. Saving with the last token counts every read (#659). / 從沒寫過的知識頁可以接著往前讀：`work_get_knowledge_page_context` 帶 `cursor`（上一次讀取的 `reviewToken`），會列出更早的下一段與還剩的實際筆數；兩次讀取之間完成、更動或改了完成時間的 Session 會先列在下一次，所以已列出的加上還剩的一定是全部；用最後一次的 token 儲存，前面讀到的都算讀過（#659）。
- A read of a Knowledge page is of one moment: a save that lands while it runs is not in it, and saving with its token then answers `version_conflict` (read again) instead of writing over what the read had half seen. How many Sessions wait for the page comes from a stored count, and is the full number where it used to stop at the 200 a read lists (#659). / 讀取一張知識頁時，內容、筆數與 token 都是同一刻的：讀到一半才存進來的更動不會混進來，拿這次的 token 儲存會回 `version_conflict`，請重新讀取。等這一頁看的 Session 筆數改讀記好的數，也不再停在一次列出的 200 筆，而是實際的筆數（#659）。
- The start-of-work context reads the Knowledge pages it shows one by one and stops when their text is full, and reads the whole record of a searched page only when the page matches. The source ids listed with the pages go to the pages shown; pages left out no longer take some of them (#659). / 開工脈絡逐頁讀要顯示的知識頁，字數滿了就停；搜尋頁面時，只有比中的頁才讀完整資料。隨頁列出的來源記錄 id 只分給有顯示的頁，沒顯示的頁不再佔用名額（#659）。
- `GET /api/knowledge-pages` with `limit` or `cursor` returns the pages by their last save, 20 at a time, without their text, with the totals of the whole scope; a request or a new title does not move a page. Without them it answers as before (#659). / `GET /api/knowledge-pages` 帶 `limit` 或 `cursor` 時，依最後儲存時間分頁列出知識頁（預設每次 20 頁，不含內文），並附整個範圍的總數；請求更新或改標題不會移動頁面。不帶時與以前相同（#659）。
- A hidden or snoozed reminder comes back only for something about it that has not been seen: unrelated Sessions, edits of record text, voids and deletions leave it put away, while a new related record, a repeated update request or a Session finishing further work brings it back (#725). So does an item reopened, or a page source changed or voided again after it was checked. After the upgrade, the reminders you hid earlier show once more; hide them again once. Exports no longer carry what was seen.
- 藏起來或延後的提醒，只有出現和它有關、而且沒看過的事才會再出現：無關的 Session、紀錄改文字、作廢和刪除不會讓它出現；新的相關紀錄、再次請求更新、Session 接續做完一次會讓它出現（#725）。項目重新打開、知識頁來源在核對過後又改或又作廢，也會讓它出現。升級後，之前藏起來的提醒會再出現一次，再藏一次即可。匯出的檔案不再帶「看過哪些」。

- The backup before a permanent deletion of a project or Session, or before an import, is copied and checked before the write lock is taken, so other processes keep saving meanwhile; it is copied again when one of them changed data. What an Agent read in those last seconds may be missing from its reading records in the backup. / 永久刪除專案、Session 或匯入前的備份，改在取得寫入鎖之前複製並檢查，其他程序這段時間可以繼續儲存；期間有人改了資料就重新複製。備份可能少最後幾秒的 Agent 讀取紀錄。
- A permanent deletion of a project removes what the search, path and text indexes hold of it in bulk instead of one Session at a time, so other processes wait for it a shorter time. / 永久刪除專案時，搜尋、路徑與文字索引裡屬於它的資料改成整批刪除，不再逐筆 Session 處理，其他程序等待的時間因此縮短。
- Deleting a project or Session permanently no longer reads whole tables again for every record it removes, so a deletion in a large history holds other processes up for much less time. The first start after the upgrade builds the indexes this needs. / 永久刪除專案或 Session 時，不再每刪一筆就重讀整張資料表，資料量大時其他程序等待的時間大幅縮短；升級後第一次啟動會建立所需的索引。
- A read that fails because another process upgraded the database now asks for a restart, in the web app, the REST API and MCP, instead of answering with an internal error. / 另一個程序升級資料庫之後，讀取失敗時，網頁、REST API 與 MCP 都會請你重新啟動，不再只回內部錯誤。
- A save no longer fails after 5 seconds while another process permanently deletes a project, imports data, upgrades or rewrites the database: it waits until that ends, for at most 45 seconds, and then says what is running and that the same key can be sent again. Reads and other requests are answered while it waits. When nobody announces such work, it still gives up after 5 seconds, and reads and other requests are now answered during those seconds too (#659). / 別的程序在永久刪除專案、匯入、升級或整理資料庫檔案時，存檔不再 5 秒後失敗：會等到對方做完，最多 45 秒，到了才說明原因，並說可以用同一個鍵重送；等待期間讀取與其他請求照常回答。沒有這類工作時，仍是 5 秒後放棄，但這 5 秒內讀取與其他請求現在也照常回答。
- Deleting a project, Session or Knowledge page permanently runs in a background process, so the web app and the API keep answering however large the database is, and the desktop App no longer restarts the service in the middle of a long deletion (#659). A small deletion takes a fraction of a second longer. / 永久刪除專案、Session 或知識頁改在背景程序執行：資料庫再大，網頁與 API 都照常回答，桌面 App 也不會在刪到一半時重新啟動服務；很小的刪除會多花不到一秒。
- A permanent deletion that ended before the database file was rewritten is remembered, and the API finishes the rewrite in the background right after the deletion, at its next start or at its hourly check (#659). / 永久刪除做到一半、檔案還沒重寫就結束時，會留下記錄，API 在刪除結束後立刻、下次啟動或每小時檢查時在背景補做。
- A process that opens a database while another one (1.8.0 or later) is upgrading it waits for that upgrade for up to 10 minutes instead of 30 seconds, and says so if it gives up. An MCP server answers its start at once and no longer upgrades the database there: the first tool call does, or waits for the upgrade for up to 45 seconds. / 另一個程序（1.8.0 以上）正在升級資料庫時，後開啟的程序最多等 10 分鐘（原本 30 秒），放棄時會說明原因。MCP 啟動立刻回覆、不在啟動時升級資料庫；第一次工具呼叫才升級，或等別人升級最多 45 秒。
- A permanent deletion of a project, Session or Knowledge page rewrites the database file afterwards and answers `fileRewritten`; the web app says so when it could not. The time it takes now grows with the size of the database. The search indexes are cleaned in short steps between which other processes write, before the file is rewritten; a deletion that is interrupted there is finished in the background, and a backup made meanwhile holds none of the deleted text (#659).
- The management pages (web app and desktop App window) open with their conclusion. System status says “All normal” only when nothing is wrong, unreadable or waiting for someone, and Usage says when its number may be low. “Data backup” is now “Backup and restore”, the metadata backfill “Fill in missing data” and the handoff import “Import past records”; less frequent content is collapsed. Must not be released on its own.
- Work history (web app and desktop App window) is a list beside a reader, each scrolling on its own. From 768px the first record opens beside the list without entering the address; `Enter` reads a row, `F` widens the record to the whole page and `Esc` returns to the row. The list filters by verification (`?verification=`), agent stays in view, and date and voided filters are behind “More filters”. Previous and next now follow the filters the list shows at that moment. A list with “load more” keeps what was loaded when its data is read again. A record shows project, times, verification, changed files (A, M, D, R) and linked Sessions in a column beside its text (after it where there is no room); “Void” moved into the three-dot menu and “open in editor” is an icon. Must not be released on its own.
- Open items (the second tab of work history) use the same list-and-reader layout. From 768px the list shows one line per item and the reader shows the whole text, where it came from, “Mark done”, “Not needed” or “Reopen”, and previous and next (`J`, `K`); the row buttons, batch selection and the tidy-up request stay (tidy-up is an icon button). A docked Session panel now keeps the remembered width when the row around it is still settling, and follows the window when it is resized. Must not be released on its own.
- The work graph page is now “Connections”, and its three tabs are each a list with the chosen item beside it: “Threads” replaces the “Related” graph (a thread as one line from its start to now, what is still owed, folded parts opened on demand, a link to copy), and Timeline and often changed files use the same layout, with full-page reading. The timeline is now one chart with a stacked bar per day (passed, partially verified, failed, no verification) in place of the lanes per project; the single-Session bars, the relation arcs and the weekend shading are removed, and a chosen day’s work is listed under the chart. A file no longer shows its risk label, failure percentage, last-modified line or colour key. A pass with unverified items reads as partially verified on this page. The graph canvas, the node type filter, the limit on drawn nodes, the inferred-relation switch and the node and relation counts are removed; finding how two records connect stays, in the three-dot menu of the reader’s bar. Each thread row shows the verification of its latest record (`latestVerificationStatus` on the thread summary, no extra query). No stored data changes; the address gains `thread` and `member`. / 工作圖譜頁改名「關聯」，三個分頁都是「清單加詳情」：「脈絡」取代原本的關聯圖（脈絡從起點到現在的一條線、還欠什麼、收起的段按需展開、可複製連結），時間軸與常改的檔案改為同樣版面，並可整頁閱讀。時間軸改成一張圖、每天一根堆疊長條（通過、部分驗證、失敗、沒有驗證），取代依專案分列的圖；單筆工作長條、關聯弧線與週末底色拿掉，選中那天的工作列在圖下。常改的檔案拿掉風險標籤、失敗比例、最後修改與顏色說明。通過但還有沒驗的項目，在這一頁顯示為部分驗證。拿掉圖形畫布、依類型篩選、圖上最多畫幾個、顯示推測的關係與節點／關係數量；「找兩筆怎麼連起來」改在閱讀區工具列的直三點選單。脈絡清單每列顯示最新一筆的驗證狀態（脈絡摘要多 `latestVerificationStatus`，不多查詢）。資料沒有改變；網址多了 `thread` 與 `member`。
- The first page of the web app and the desktop App window is now “Today” (same address, `/dashboard`): a week strip, what needs attention and what was finished today in one column, and the selected reminder, with its actions, beside it. `J`/`K` move between reminders and `Esc` closes the one being read. Confirm and reject, snooze, hide and restore are in the reading column instead of on each row; the number cards, the week's insights, the year of activity and the project statuses open beside the list from its foot. The partially verified number links to the work history with that filter. / 網頁與桌面 App 視窗的第一頁改為「今天」（網址不變，`/dashboard`）：週列、待處理與今天完成在同一欄，選中的提醒和它的操作在右邊。`J`／`K` 換筆，`Esc` 關閉正在看的那一筆。確認、拒絕、延後、隱藏、復原從每一列移到右欄；數字卡、本週統計、一年活動與專案狀態從清單底部打開。部分驗證的數字連到工作歷程的同名篩選；Must not be released on its own.
- The reading column on “Today” now says what a reminder points at before you act on it: for a decision, the work it was made in and what is still unverified; for Knowledge and Knowledge pages, their text and why they need another look; for open items, the items and their total; for reports, backfill requests and missing data, what is waiting. A decision is turned down with 推翻 in Traditional Chinese (English stays “Reject”), and 「需要處理」 is now 「待處理」.
- “Today” follows the settled layout: the search box and key hints of the shared frame, a toolbar across the reading column with what settles the reminder (confirm or turn down a decision; 仍然成立／更新內容 for Knowledge; mark done for a project's only open item), a full-page button, filters folded behind their icon, dates as today, yesterday or the date instead of “hours ago”, and a position among the reminders, with previous and next reading on into today's finished work. In Chinese a rejected decision is now labelled 已推翻, and a decision from work whose verification failed says so in a sentence. / 「今天」照定案版面：共用外框的搜尋框與快捷鍵提示、橫跨閱讀區的工具列（決策可確認或推翻；知識有「仍然成立」「更新內容」；專案只剩一件未結項時可直接標記完成）、整頁按鈕、篩選收在圖示後面、時間寫今天／昨天／日期而不寫幾小時前，位置數的是提醒，上一筆下一筆可走到今天完成的工作。否定過的決策現在標成「已推翻」；決策來自驗證沒有通過的工作時，會用一句話寫明。
- On “Today”, a project’s open items are titled with the one thing left (or how many are left) and say how long ago it was left; doubted Knowledge is shown as “what it says” beside “what later work did”, with the work it came from and the paths it applies to, and its list line says in words why it is doubted. “All tracked projects” reads “All projects” (「全部專案」), and dates written with words in Traditional Chinese put a space between numbers and words (「12 月 25 日」) on every page. / 今天頁：專案的未結項直接寫還沒做的那件事（或還剩幾件）與已經幾天；存疑的知識以「這條知識寫的」對照「後來的工作做了」，附來源工作與適用路徑。「所有記錄中專案」改為「全部專案」，全站的中文日期在數字與年月日之間留空格。
- Work history (web app and desktop App window) is a list beside a reader, each scrolling on its own. From 768px the first record opens beside the list without entering the address; `Enter` reads a row, `F` widens the record to the whole page and `Esc` returns to the row. The list filters by verification (`?verification=`), agent stays in view, and date and voided filters are behind “More filters”. Previous and next now follow the filters the list shows at that moment. A list with “load more” keeps what was loaded when its data is read again. Must not be released on its own.
- The Knowledge screen (Web, desktop App window) shows its lists beside what is open: entries beside the record, Knowledge pages beside the page being read, with filters for “may be stale” and “no usage report”, and page-wide actions in a toolbar above the list. “Decisions” and “Candidates” are one tab, “To confirm” (`/knowledge/decisions` and `/knowledge/candidates` both open it), which also lists Knowledge that may be stale and what the Agent already processed, with the two ways to ask an Agent. A decision is answered with Confirm or Overturn and a candidate with Accept or Reject. A record shows its project, kind and dates beside its text (under the title where there is no room), names its source by the work’s title, and a decision to confirm shows the work it came from and what that work had not verified. An unsaved Knowledge page draft asks before it is dropped. Must not be released on its own.
- 知識畫面（Web、桌面 App 視窗）改為左清單、右閱讀：條目清單旁是記錄，知識頁清單旁是正在讀的那一頁，多了「可能過時」「沒有回報」篩選，整頁操作固定在清單上方。「決策」與「候選」合成一個「待確認」分頁（`/knowledge/decisions` 與 `/knowledge/candidates` 都開它），同時列出可能過時的知識、Agent 處理過的項目與兩個請 Agent 的入口。決策用「確認／推翻」，候選用「接受／拒絕」。記錄的專案、種類與時間排在內文右邊（放不下時在標題下方），來源直接寫工作標題；等你確認的決策會顯示它來自哪次工作、那次還沒驗的事。知識頁有未儲存的草稿時，丟掉前會先問。知識頁的「匯出 Markdown」收進三個點；狀態是最新時不放標籤。待確認的決策和可能過時的知識多一個鈴鐺，可把今天頁的提醒延後七天（沿用既有的 `PATCH /api/attention/preferences`，紀錄仍列在待確認）。條目的搜尋框收在放大鏡圖示後。資料欄的日期改用「1 月 10 日 00:00」的共用格式，清單列寫短的時間。不得單獨發行。
- The paths of a recall or `work_get_context` are now looked up project by project: searching one project costs the same however many paths other projects hold. Answers are unchanged. A search that reads only Knowledge (`work_search_knowledge`) is read as before (#659).
- The text search of the Session list reads an index instead of every Session's text, so for words of three or more characters its time follows the number of matches, not the amount of text. A word of one or two characters is looked up there unless it stands more than twice in the average Session; such a word is read from the texts at the former speed. Answers, order and totals are unchanged. The index is built in the background after the upgrade; until then a search works at its former speed (#659).
- Related work considers every Session that shares a file, where it looked at the newest 1,000 of each file before, and no longer waits for another process that is writing (#659). The REST answer has no `coverage.postingLimit` any more; `coverage.partial` now means that the index is still taking in changes.
- `work_get_context` given a task without paths weighs every reference to the files it infers, so Knowledge that only an older reference names is no longer missed; the completeness windows `search.weightedReferences` and `search.weightedPaths` are gone (#659).
- `work_get_file_history` takes paths of up to 1,000 characters, as long as a Session can record; it refused anything above 500, so the history of a recorded longer path could not be read (#592). / `work_get_file_history` 的路徑上限改為 1,000 字元，與 Session 能記錄的長度相同；以前超過 500 就拒絕，已記錄的較長路徑查不到歷史。
- `work_get_file_history` with `match: "exact"` also lists, in `spellings`, the other recorded spellings of the same path (letter case or Unicode composition) that the answer does not count (#592). Before, an exact answer gave no sign that other records spell the path another way.
- The report page is a list of chapters beside the reading, with the report's actions fixed at the top. The work chapter lists all of the period's work instead of the latest ten. It adds previous and next period, J and K between chapters, the last eight periods stacked by verification and the year of activity under Trend, bars that open their period, daily bars stacked by verification, one line per project, a mark on synthesis blocks that cite a source changed since the report was written (#567, not in copied or exported Markdown), and a link from the partially verified number to those Sessions (#579). The overview reads as one article and every chapter shares one heading and list style; copied and exported content is unchanged. / 報告頁改成章節清單加閱讀區，整頁操作固定在上方；新增前一期／後一期、J／K 換章、「趨勢」章的最近八期驗證堆疊與一年活動圖、總覽每天的工作量改為依驗證結果堆疊、各專案一列一條線、點長條打開那一期、引用異動來源的整理段落標記（#567，複製與匯出不加）、部分驗證數字連到記錄（#579）。總覽排成一篇文章，各章標題與清單樣式一致；複製與匯出內容不變。
- The web app and the desktop App window have a new frame: ink-blue dark colours, Phosphor bold icons (MIT, `@phosphor-icons/vue`, replacing Lucide), a 13px smallest text, list filters as native drop-down fields, and one navigation (a 72px rail from 1280px, a row on top from 768px, a bottom bar below) in place of the top bar and the sidebar. Search, refresh, the language, the version and the schema keep a place (see the 1.8.0 notes); the navigation shows icons and names, no counts. Must not be released on its own.
- Projects, backup and import, usage and system status share one list on the left. The Projects tabs are gone, system status is split into four sections (`?section=`), `J`/`K`/`Escape` work in the list, and the reminder that deleted text may still be in the database file stays until it is closed. Addresses, requests and data are unchanged.
- The desktop App window has a new layout: tabs with icons on the left, a toolbar fixed at the top of each page, and a three-dot menu for the less frequent actions. A long list no longer moves a page’s buttons, the language is chosen from a select, and the icons are the Phosphor bold set of the web UI. Every action is still there; choosing a database, opening the database, backup and log folders, testing the Agent connection, undo and removing the Agent setup are now in the three-dot menu.
- The usage scan reports the older parent conversations it reads to remove replayed fork history (`cache.parentProbes`, and `parentProbeBytes` in the script's JSON); the usage page shows their number (#580).
- A conflict in Agent setup now holds back only the item it concerns: each of the three skill files, and each Agent's MCP registration together with its hooks. The other items are written or removed, and the App and `pnpm setup:agents` say how many were written and why the rest stayed; the command ends with 1 when anything stayed. A file changed after the preview still refuses the whole run, and so does a conflict that concerns the run as a whole, such as an unreadable install record (#682).
- An entry the App took over keeps your own fields when the App moves: only the command that points at the App is updated (#726). A save reminder that already runs from another place is recognised when its command names the launcher and the reminder action, or the reminder script, so no second one is added (wrappers that are not recognised are listed in `docs/agent-setup.md`), and it no longer stops the removal of what setup wrote. A matcher you changed is kept and named in the preview; `WORK_INTELLIGENCE_DB` in a taken-over Claude Code server follows the same rule as in Codex.
- Importing and exporting read in the language picked on screen (#724): why a file, an option or an export is refused, and why each row stays out of an import, on the backup page, over REST and at the command line. The same staged file can be read in one language and then the other; codes, categories and `planDigest` do not change with it. The one reason that said the same in both languages at once now says it in the one asked for.
  匯入與匯出依畫面選的語言顯示（#724）：檔案、選項或匯出被拒絕的原因，以及每筆資料為什麼沒有匯入，備份頁、REST 與命令列都是。同一份暫存檔可以先後用兩種語言查看；代碼、分類與 `planDigest` 不隨語言改變。原本唯一一句中英文並列的原因，現在只以所選的語言顯示。
- The period summary of a report counts “file changes” instead of “file change metadata records”. The sentence is the same in the App, the exports and the answers to an Agent.
  工作報告的期間摘要改寫成「…與 N 筆檔案變更。」，不再寫「檔案變更 metadata」。App、匯出檔與給 Agent 的回應是同一句。
- The period summary of a report and the reminders of the Claude Code and Codex hooks follow the language picked on screen (繁體中文 or English) (#724). The App and the web page record it in `display-language.json` in the config directory; a request can name its own with `?locale=`; with nothing recorded, the system's language decides (a system locale starting with `zh` reads 繁體中文, any other English). The output-language directives and screen labels in the MCP tool contracts, the MCP prompts, the MCP process messages and the unsupported Node.js refusal follow it too, as do the command line, diagnosis, Agent setup and desktop runtime messages; the `usage` report follows the display language as well, instead of looking only at `LANG`; MCP tool answers and stored text stay 繁體中文 for now. Limits: errors produced by the storage layer (redaction, import, database maintenance) are still 繁體中文; on macOS and Linux the launcher script keeps the language it was written in until the App next prepares the runtime; an open Agent setup preview is dropped when the language changes, so preview again; after the upgrade, someone who has not yet opened the web page or the App and whose system language is not detected as Chinese sees English first, until opening one once; an English user on a Chinese system sees Chinese first, until opening one once; with `LC_ALL=""` the system language may not be detected; several tabs or servers that share a config directory follow the last request; a web page pointed by `VITE_API_URL` at an older server has its requests blocked by the new header.
- `work_get_context` no longer sends the request's `task` and `paths` back in `relevant` (also over REST): twenty long paths could push the answer past its 10,000 characters and drop useful rows. The descriptions of `work_get_session`, `work_get_knowledge_page_context`, `work_get_graph` and `work_export_report` now say that the whole answer has no upper bound.
- `work_record_knowledge` sent again with its `idempotencyKey` but other content, and `work_attach_evidence` sent again for the same `kind` and `reference` with another summary, now answer `idempotency_conflict` and write nothing (also over REST). Earlier versions answered `duplicate: true` and dropped the new content.
- An MCP `work_search_knowledge` across projects returns `projectCount` instead of `projects`, the full record of every tracked project. Each item still names its project, and the REST answer is unchanged. With about 100 tracked projects the list left almost no room for the Knowledge text, and from 106 on an answer could pass its 24,000-character limit (#659).
- Every MCP list now cuts a row that is too wide for one answer by the same rule: all its texts share the widest limit that fits, so the longest are shortened first, and the row is marked (`textTruncated`, or the field's own mark in an Agent review). This also covers values only an import file can bring at such a length (an idempotency key, a review note, a project folder, an unknown verification field) and the lists that had no rule: Sessions, compact Knowledge, and cleanup, metadata backfill and report requests. Rows that fit are unchanged (#659).
- What comes before the rows of an MCP list or context (the project, the query, the request, `relaxedMatches`) is now held to the same limit: it reserves at most half of an answer, and when it does not fit beside the rows its longest texts are shortened and the answer is marked `textTruncated`. Before, a project name or folder of any length from an import file, and `relaxedMatches` with several 1,000-character paths, could pass the 24,000-character limit. Ordinary answers are unchanged (#659).
- `work_get_agent_review_context` gives the start of a source Session's summary when the Session stores no outcome and no decision, instead of a blank excerpt, and no longer cuts a Session title in the middle of an emoji (#659).
- `work_get_report_context` now has one form, at most 24,000 characters: it refuses `view` and `maxHandoffCharacters`, and `maxCharacters` is at most 24,000 (was 60,000; `view: full` could pass 1,000,000). Read a Session's full text and handoff with `work_get_session`. Paging, custom periods and the REST route are unchanged (#659).
- `work_get_knowledge_candidate_context` now fits one answer of about 24,000 characters; ten full Sessions could take 300,000. Each source Session gives how many items it stores (`sections`), as much of its decisions, outcomes and next steps as its share holds, or the start of its summary when all three are empty, and `hasHandoff` in place of the handoff text. `truncated` means something is cut or left out: read that Session with `work_get_session` before proposing from it. The request gives `sourceSessionCount` in place of the ids, and sources not shown are counted in `unlistedSessionCount` and `unavailableSessionCount` (#659).
- Importing no longer takes the further of two computers' Knowledge page positions. An exported file stops a page's position before the first record still pending; an import passes only what the other computer vouches for, and reports how many unrelated or unjudged records it passed without listing them. A file from an earlier version has no such stop: it does not move a page with the same content, and a page taking its content passes only what the file carries or what is unrelated here. What its computer still had pending cannot be told from such a file and counts as read there; export again after upgrading that computer to avoid this (#659).
- An import no longer empties a written Knowledge page when the file's copy of that page was never written but had its update asked for later (`newer-wins`). Earlier versions could; the content stays in the page's version history there (#659).
- A report now says which of its sources changed after the report was started to be read, judged by the order in which this database wrote them, not by any clock: a change that arrived by import or was made while the clock was behind is no longer missed. A source changed back to what it was, restored after a void or masked by `db:redact` is listed too. A report read on another computer, or before this upgrade, says it cannot tell unless a later content time proves a change.
- The report presentation read, update and export no longer answer 404 because a cited source is voided, deleted or in a project that is not tracked: they answer 200 with the reason of each such source. Only a report that is itself missing or malformed answers 404. Voiding a record does not hide the reports that cite it.
- An Agent reading a Knowledge page is now told that a cited source changed by the order in which this database wrote it, so an edit made earlier on another computer and imported after the page was saved is no longer missed. One case reports an already seen change once more: a save after a read whose list of late records was cut. The web page and "needs attention" still compare times.
- The database upgrade records which outstanding items are in their Session's current `nextSteps` list (schema 73). Items the summary holds and the item table lacks are added as pending, recorded as coming from the upgrade; items no longer in the summary keep their status (#718).
- Adding back an outstanding item that was closed because a summary dropped it makes the same item pending again. A status you or an Agent chose is not changed (#718).
- After an import, an item that the summary kept by the import still lists is no longer closed because the other computer had removed it from its list (#718).
- In the import preview, "updates" counts items whose status or times change; an item that only moves within its list is not counted, and local items that leave their list are counted in the notice about local entries (#718).
- Confirming an import from the web app, or through REST with `expectedPlanDigest`, is now refused, writing nothing, when the file holds a Session's outstanding items without the Session and that Session's list changed after the preview (#718).
- `db:redact --private-blocks --field outstanding_items.text` (or `session_decisions.text`) no longer processes private blocks in current items and reports how many it left; name `sessions.work_summary_json` as well to process them (#718).
- Reordering or rewording outstanding items no longer updates their modification time (#718).
- Knowledge pages list an older Session again when a cited source later gains files or links that relate to it, or is permanently deleted; Sessions that cannot be judged (no list of changed files, or a section with no source that has one) are listed too, and unrelated ones are only counted (`notListed`). A Session whose confirmed set of changed files changes is received again on that computer. A mark or save whose read no longer describes the page's progress stores the content but does not move the check position, and says so (schema 72, #659).
- A Knowledge page now stores its check position and no longer derives it from the checked Session, so changing that Session's completion time does not move the page; Sessions already missed this way cannot be recovered. Schema 72 fills in the position of every written page and adds columns that later steps of this change use. An older app that imports a newer file may report a content conflict for a page that differs only in its position; no data is lost (#659).
- The first read of a new Knowledge page says how many older Sessions it leaves out (`notListed.unreadHistory`, and once in the save receipt); they stay unread history. `page.readFrom` records where that read started, and pages written before this show `unknown` (#659).
- Marking a Knowledge page checked needs the `reviewToken` of the read that returned the Session, and cannot pass the last Session that read returned (a section update with `checkedThroughSessionId` follows the same rule). Tokens issued before this version must be read again. After the page content or its question changes, read again before marking; your own section update returns no `reviewToken`, so read again after it too.
- A Knowledge page no longer drops Sessions nobody checked. A section update that names no cursor keeps an older Session listed until it is marked, also when one read could not list them all. On a page with an update requested, a cursor can no longer pass new Sessions that the read left out (it lists the newest 60): `invalid_cursor` says how to reach them. Both happened in 1.7.36 too (#659).
- A finalize sent again under the same `idempotencyKey` is a repeat only when it sends the same content as the request that was stored, compared after masking (schema 71 adds `sessions.request_fingerprint`, local to this computer). With other content, an `in_progress` record is rewritten with the whole request, its diagrams included, and a finished record answers `idempotency_conflict` (`content_differs`) and writes nothing; before, only a different summary did. A finished record that keeps no request to compare (completed by an earlier version, or imported) is never taken as a repeat: it answers `idempotency_conflict` (`unconfirmed`) and writes nothing, so the content sent is not reported as stored (#706).
- A finalize sent again as it was now repeats what the first call wrote and left out: outstanding items it could not close, links and Knowledge ids it could not record, times it did not apply, masked values, open `<private>` tags and, while the record still has no commit, why no Git facts were stored. The pending items of the work the request names as continued or related are listed again, as they stand now. Before, a resend answered most of these as if nothing had been left out, or from the state of the database at that moment. What the first call did is kept as codes, counts and positions beside the request's print on this computer, never as text, and a resend still writes nothing.
- Completing a start record that names again an outstanding item the record itself superseded no longer answers both that it was superseded and that it was not pending.
- Every way of completing an `in_progress` record now does the same: the receipt revision moves, so Knowledge pages list the record, the Git value is what was observed at completion or unknown (a completion from the Web UI or the verification API stores unknown and keeps the earlier value in an event on the Session), and the start identity is dropped. This includes an import that completes a local record.
- A handoff that changed since it was imported is listed as `changed_since_import` instead of `already_imported`; it is still not imported again. A handoff that records no date keeps the file's modified time without counting it as content.
- An MCP finalize that is only a repeat no longer ends the remembered start of the work in progress; a metadata backfill ends it under the same condition as a single update (`completedAtNow`).
- A `skipped` answer caused by project settings that changed while the request ran says `cause: project_changed`.
- A request made with the `projectRoot` of a followed worktree is answered with that folder as `project.rootPath` (and as the project node's root in a graph), not the registered root. Matching and storage still use the registered root.

- Maintaining the database in the desktop App no longer upgrades it: when an update or repair is pending it stops without writing or backing up, the button is disabled while the database needs an update, and `pnpm db:maintain` still upgrades (#659).
- Finalize and the other writes now read Git in the folder the request names, and say where it was observed (#706). When the registered folder has other worktrees and nothing says which one the Agent works in, its HEAD is no longer stored: the receipt says `gitOmitted: multiple_worktrees`, and a request that names a linked worktree directly is recorded as that worktree. A commit or branch corrected afterwards through `work_update_session_metadata` becomes the Agent's claim (the observed value stays in an event); the same value sent again changes nothing. A start record keeps where the work began (`startSource`) when it is completed. The receipt gains `position`, `gitOmitted`, `session.checkout` (a kind only: `main`, `linked`, `unknown`) and `session.elsewhere`, and `session.commitSha` is shown only for a checkout that observed it. The `work_finalize_session` contract text grew by 308 characters for the new lines, so its two reading budgets rise to 14,300 and 36,700. A SHA-256 repository reached through a linked worktree is now told apart from a SHA-1 one.
- The MCP responses of `work_update_session_metadata`, `_summary`, `_title` and `_work_summary` are receipts with a proven upper bound: 2,289, 1,724, 2,190 and 2,445 characters in either channel (measured up to 484,490, 120,013, 3,851 and 395,205 before). They carry codes, counts and places in the lists you sent, not stored or sent content: `session.changedFilesDiffer` replaces `changedFiles`; `masked` (`true`, or places by section) replaces the masked `summary` and `workSummary`; `timestampWarnings`, `knowledgeWarnings` and `nextStepsWarnings` are codes or places; `changedFileChangesFollowUp` has a code and a count; `session.voidedAt` replaces `session.voided`; `mode` is gone. Titles are shown up to 200 characters, marked when cut. Refusals name a `cause` or `code` and no longer repeat the id, the key or a sentence. Read content with `work_get_session`.
- The MCP responses of `work_void_session` and `work_link_sessions` are receipts with a proven upper bound (1,109 and 265 characters in either channel; an imported record could make the first 985,698 before). The first returns a fixed `session` (with `voidedAt` while it is void) and the counts of masked values, the second only how many links the Session has in all and no `session`; neither returns the record, the reason, the links or the id sent. `invalid_link` names its cause in `code`. The reason and the links are read with `work_get_session`.
- The answers of Session writes carry a code beside each sentence that names a cause, in the REST API as well: `code` with `invalid_link`; `cause` (`content_differs`, `unconfirmed`) with the three Session update idempotency conflicts; `timestampWarningCodes` and `knowledgeWarningItems` (`{ id, code }`) with a metadata update; and `cause: "session_voided"` when a text of a voided Session is refused. The sentences and the existing fields are unchanged.
- The MCP responses that write evidence, diagrams, Knowledge items and Knowledge pages are receipts with a proven upper bound: at most 1,369 characters, and 11,121 for `work_save_knowledge_page` (a whole-page save could answer with 537,958 before). They give the id, state and times of the item or the page's state, not its text, and every refusal has its own short form. `warnings` and refusal reasons are codes. `sectionChanges`, `droppedSources` (before `droppedSourceSessionIds`), `invalid_sources`, `section_not_found` and `version_conflict` name sections and sources by their position in the request, from 0; `splitSuggestion.headings` is a count. No save returns a `reviewToken`: read the page again before another write or mark. The rest is read with `work_get_session`, `work_get_knowledge_history` and `work_get_knowledge_page_context`. The Web app is unchanged; the REST answers of a Knowledge write gain `warningCodes` beside `warnings` (#659).
- The MCP response of `work_apply_metadata_backfill` is a receipt of at most 5,261 characters (measured before: 12,126,734): `requested`, `updated`, code → 0-based places in `updates` for failures, skips and what an updated Session needs a look at, and the request with the number of gaps left (read them with `work_get_metadata_backfill_context`). It no longer returns Session records or the remaining items. REST keeps every field and adds `failures[].code`, `skipped[].cause` and `notices` (#659).
- The MCP response of `work_import_handoffs` is a receipt of at most 17,966 characters (measured before: 1,053,844): `selected`, `imported`, the ids of the first 100 new Sessions and how many more there are, and code → 0-based places in `sourcePaths` for skipped and failed files. It no longer returns Session records, preview items or the sent paths. REST keeps every field and adds `positions`; a file named by several paths is one entry there (#659).
- `work_get_outstanding_cleanup_context` marks an imported id longer than 200 characters, which no write accepts, as `…Omitted: "too_wide"` instead of sending it; one such id could take the answer past its limit. REST is unchanged (#659).
- The MCP responses of the four writes that take a list are receipts with a proven upper bound: `work_resolve_outstanding_items` (2,665 characters), `work_submit_outstanding_cleanup_proposals` (7,778), `work_submit_agent_review_verdicts` (7,851) and `work_submit_knowledge_candidates` (21,885); the largest measured before were 1,442,422, 700,112, 63,951 and 1,405,923. They carry counts and, for what needs a look, code → 0-based positions in the list you sent; ids you sent, record text and titles are not repeated, and only ids the server created are returned (`knowledgeIds`, candidate ids, `cleanupRequestIds`). **Agents that read `outstandingItemWarnings`, `alreadyAppliedIds`, `proposalIds`, `itemIds`, the `results` list or the `candidates` list must read the new fields.** `invalid_candidates` now names every candidate with a wrong source, not only the first, and a `skipped` close of a void or unfinished Session says so in `code`. The Web app and the REST API are unchanged.
- The MCP responses of the nine request operations are receipts with a proven upper bound for every stored value: `work_request_report_synthesis`, `work_retry_report_synthesis`, `work_cancel_report_synthesis`, `work_request_metadata_backfill`, `work_cancel_metadata_backfill`, `work_request_outstanding_cleanup`, `work_request_agent_review` and `work_request_knowledge_candidates` take at most 1,307 characters (a report request over 1,000 Sessions took 41,258 and grew with the history), and `work_save_report_summary` at most 5,081 (1,338,542 before). A `request` counts its sources (`sourceSessionCount`) and leaves out their ids, `projectId`, `idempotencyKey`, `timeZone` and `calendarKey`: the request lists and contexts read them. A saved report is answered with `summary.id`, its source count and the counts of masked values, not its text, which the Reports page shows. `report_summary_sources_incomplete` names the blocks by position (`incompleteBlocks`, by section, and `missingSessionCounts` in the same order); the Agent finds the missing ids in its own request. A refused save, retry or cancel gives the request's `status` as the reason. The storage result, the Web app and the REST API are unchanged.
- The `work_finalize_session` MCP response is now a receipt with a proven upper bound: the text block and `structuredContent` are each at most 2,000 characters for every value the tool can return. It carries codes, counts and ids only (`next`, `counts`, and the lists `unresolved`, `timestampWarnings`, `continued`, `related`, `knowledgeToReview`, `unreportedKnowledge`, `nextStepsFlags`), never text echoed from the request or the record. Each code maps to one tool call in a table in the tool description. Ids longer than 64 characters are not shown (`idOmitted: "too_wide"`), and `commitSha` is shown only when it is a full object id. The storage result is unchanged. The tool description grows by about 3,900 characters because of that table.

- A commit id sent in `git.commitSha` (finalize, and `work_update_session_metadata`) is now resolved when it is stored: a prefix of 7 to 64 hexadecimal digits becomes the complete lower-case object id that Git lists for it, and a value that names no commit is refused with `commit_not_found`, `commit_ambiguous` or `commit_unresolvable` instead of being stored as sent. A complete id is stored as a claim without starting Git. A branch name that Git would not accept is no longer stored, and an import turns a `commit_sha` or `git_branch` it cannot use into an empty value instead of keeping the text and stores a commit prefix in lower case, so the `commitSha` filter finds it.

- Schema 68 adds `sessions.checkout`, where a Session's commit and branch were observed: `main`, `linked:<name>`, or NULL for a value that is only what an Agent claimed or an older version stored. Every existing Session keeps NULL; nothing writes another value yet, and a read leaves the `checkout` key out for NULL (no key means nothing was observed; the export still carries the column), in the Session record and digest, in the selected `session.git` of `work_get_session` and on the evidence card of an outstanding-items cleanup review. It is exported and imported (an import keeps it only as `main` or `linked:<name>` beside a complete commit id, and otherwise stores NULL). It also adds `projects.follow_worktrees` (0 or 1, default 0), a setting of this machine that is never exported and never written by an import; a trigger sets it to 0 whenever the project's folder changes. Session records and `work_list_sessions` rows carry `checkout` only when it has a value, and a row's `updatedAt` is left out when it equals `completedAt`, which keeps the list within its size budget and raises its page limit from 131 to 167. A cleanup request's source check also covers `checkout`, for a Session that has one.

- Two behaviours change on purpose (#706, ruling-a3-rt.md section 1; the user chose this over keeping the old reading). A folder that is no Git checkout of its own (a monorepo subfolder: no `.git`, or one that is not a repository) no longer reads its parent repository's changed files or baseline fingerprint, so the server supplies no change status there; what the Agent sends is unaffected. And a main checkout with other worktrees beside it (or whose worktree list cannot be read) no longer supplies change status either, because nothing says which checkout the Agent works in. The monorepo case comes back by the user's own choice, with the setting of schema 70 below.
- Git is now read only in the checkout the folder was found to be, and only its own git dir is believed: every observation first asks one Git process which git dir, work tree and common directory it used and where it stands in that tree (four lines of `rev-parse --absolute-git-dir --show-toplevel --git-common-dir --show-prefix`) and drops the whole observation when they are not the ones the folder was found to be (so `core.worktree` pointing elsewhere, a bare repository and an invalid `.git` inside another repository are refused). Every other Git process of the same observation is pinned to the git dir and work tree that first process reported (`--git-dir`, `--work-tree`) and does not look for a repository again, so a `.git` swapped between two processes cannot make one observation read two repositories; the pinned processes start only after the first has passed (a pinned process is not stopped by Git's owner check and runs the repository's configured filters), which adds about 2 ms to a read. `GIT_CEILING_DIRECTORIES` keeps the first process from looking above the folder. What is pinned is the path of the git dir: a git dir that is moved away and replaced by another repository at the same path after the first process is read as that other repository, and Git does not check its owner again; nothing detects that. A main checkout is the only one when its `worktrees` list is read as empty from files; a list that cannot be read is `unknown`, and the receipt says `gitOmitted: unreadable` (a new code) when a Confirmed checkout's HEAD could not be read. A `.git` that is a symbolic link, and a relative `gitdir:` pointer through one, are followed as Git does.
- Schema 69 adds `work_events.origin`, which marks the notes the server itself wrote (`server`); it is local, never exported and never written by an import. A Session's start source, segment base and baseline fingerprint are read only from such a note, so an event an Agent or an import carries with the same field is never taken for one. A note written before this release, or by an import, is marked `unverified`: it is kept when a Session is completed in place (a record is not thrown away because nobody can vouch for it) but is never read as a fact, so a Session started before this release and still in progress is observed again at its completion.
- A Session's `checkout` (where this computer saw its commit and branch: `main` or `linked:<name>`) is no longer exported. It is a fact about this computer's folders, which a file from another computer cannot give, so an import never writes it, and an import that updates a Session clears it when the file replaces the commit or the branch (it stays when both are unchanged). Files exported by an earlier 1.8 build that carry the column are still imported; the value is ignored. No schema change.
- A Session's HEAD, branch and commit are now always read by Git (two processes: the first is the witness, the second is pinned to the git dir it reported), never from the files in `.git`: the loose reader that took `.git/HEAD` and a loose ref at their word is gone, because a `.git` folder Git does not accept (no `objects/`, inside another repository) made it store a commit Git does not have. The commit is resolved from the branch's full ref, so a branch and its commit are one pair, and a tag named like the branch cannot stand for it. Two behaviours follow: a repository with no commit yet stores its checkout and no branch name (the name of an unborn branch is printed by no witnessed process), and Git 2.13 or later is needed (`rev-parse --absolute-git-dir`); an older Git reads as `unreadable`, and `git.commitSha` can be sent instead.
- A Session's commit, branch and checkout are replaced as a whole: a correction that differs from what the record holds becomes the pair that was sent (a commit alone leaves no branch, a branch alone no commit), and `work_update_session_metadata` says to send `git.commitSha` and `git.branch` together. Completing a start record through `work_update_session_metadata` with `completedAtNow` now takes the checkout's HEAD the way finalize does, and the result carries the same `gitOmitted`. The audit note's `observed` key is now `previous`.
- The receipt's `gitOmitted` lines in the `work_finalize_session` description are generated from one table (the tool and the parameter to call, one cause for each code); its two reading budgets are unchanged at 14,300 and 36,700 (the contract text grew by 5 characters).

- Schema 70 adds `projects.git_checkout_root`: the Git checkout a user allows to be read for a project that is a folder inside it, such as one project of a monorepo (#706 A4). It is set and ended only by the user, through `PATCH /api/projects/:projectId/git-source`, and shown only as `gitSource` in REST project answers; no MCP tool takes or returns it. It is stored only after Git, started in the project's folder, says it stands in that checkout at that place. Triggers end it, and the setting to follow worktrees, when the project's folder changes; it is local, so it is never exported and an import never writes it. An upgrade grants nothing.
- With that setting, a project in a folder of a repository gets its commit, branch and change statuses from Git again: Git runs in the project's own folder, so paths stay relative to the project, a file moved in from another folder is an addition and one moved out is a deletion, and an answer that names a path outside the folder is dropped whole. Several projects in one checkout hold the same HEAD, each in its own records. A checkout with linked worktrees still gives nothing (`gitOmitted: multiple_worktrees`), and a project registered through a Windows junction is not observed.
- A project that follows worktrees (`followWorktrees`, set by the user) now takes the requests that name a linked worktree of its repository: the records go to that project with that worktree's commit, branch and change statuses, the finalize receipt says `session.projectId`, and a later completion through `work_update_session_metadata` reads the folder the record was made in. A request that is refused for such a folder says why in `cause`: `worktree_not_followed`, or `ambiguous_checkout` when two projects of the repository follow. Nothing is written once the setting is turned off, also for a request that was already running. A project with a Git source never follows, and a repository with more than 256 worktrees or a list that cannot be read is not followed. The reminder hook counts a followed worktree as a tracked folder. The `work_finalize_session` contract text grew by 109 characters and the fixed reading by 136 (the follow-worktree lines), so the two reading budgets rise to 14,400 and 36,900.
- What Git showed is stored only if the project's folder, status and Git settings are, inside the write transaction, what they were when Git was read; otherwise the write completes without it. A commit sent as a prefix cannot be kept without that answer, so the call is then answered `commit_unresolvable` and writes nothing. The identity that lends a start's commit and baseline fingerprint to its completion now holds the project and its place in the checkout, so two projects of one repository never lend to each other, and a record started before this version completes without the start's commit and fingerprint.
- Finalize, `work_update_session_metadata` and `work_apply_metadata_backfill` read Git before their write transaction opens, and starting Git inside a write transaction is now an error in the server, so no other writer waits while Git runs. A metadata correction computes what it stores from the record as it is inside the transaction, so a field the call does not send is not written over what another writer stored meanwhile. A backfill reads Git for the whole batch first: an item whose project was changed between that read and the write is answered as a single correction would be.
- A folder follows a repository only when the repository itself names it: its main checkout or a path listed under `worktrees`. A folder whose `.git` is a link to the `.git` of a worktree or of the main checkout, which Git reads as a checkout, is answered as not registered (so is an unregistered main checkout whose git dir is kept elsewhere). A write for a followed worktree takes the policy decision again inside its transaction and stores nothing when the folder was registered itself, a second project started following, or following was turned off while the request ran.
- A project paused, ignored, moved or deleted while `work_finalize_session`, `work_update_session_metadata` or `work_apply_metadata_backfill` was reading Git now takes no write: the call answers `skipped`. A repeated finalize call is answered the same way.
- A worktree name can be used again, so it no longer identifies the worktree a record was started in. Completing a record by its Session id now reads HEAD only in the checkout the record was started in, proven by the identity the start left, and while the project still receives that folder. Otherwise the record is completed with the commit and branch sent with that call, or with none and `gitOmitted`; this includes records left in progress across the upgrade or imported in progress, records started where the server observed no HEAD (no commit yet, Git failed, or the registered folder has other worktrees), and a project moved to another clone. The start time remembered for a folder is still reset by completing a record of the registered folder, as before; in a linked worktree only with that proof, so changing the completion time of an already completed linked record does not reset it. A start record that is the first call of a connection now takes the HEAD seen at that call as the start of its changed files, so a file committed right after starting is no longer missed.
- The identity of a checkout, which the server keeps to tell that a later read is of the same checkout, is now stored only while its record is in progress. Leaving in progress through MCP or the Web UI removes it, and no answer that shows a record's events carries it. A HEAD remembered from an earlier read of a connection counts only in the checkout it was read in, so a worktree removed and added again at the same path starts from its own HEAD. When following is turned off or the folder is registered as a project of its own, a correction of that record still takes its paths relative to the record's own folder, resolves a commit prefix in the registered folder, and writes nothing if the folder is registered while Git runs. Records completed before the upgrade, and files exported by an older version, can still hold the old value; a linked record completed and reopened in the Web UI is completed without HEAD afterwards.

### Fixed

- A stored value that cannot be read is no longer taken for an empty one (Web, REST, MCP, import, upgrade). A write of a part of it (one section of the five-part summary or of a Knowledge page, files to merge) is refused with `stored_value_unreadable` and writes nothing; a write of the whole goes in, and the text it replaced stays in the history of the Session; a Knowledge page keeps its saved versions instead. Beside a five-part summary that cannot be read, open items stay open and decisions stay recorded: the answer counts those the new lists leave out in `keptUnlisted`, and an import or an upgrade takes none of them off. A Session, alone or in a list, and the content of a Knowledge page name what cannot be read in `unreadable`; such a page also asks for a check (`needsReview`), and a finished Agent review lists it under `sections_unreadable`. A list or a count filtered by such a value says how many it could not place (`unreadableSessions` of `GET /api/sessions` and of threads, `unreadable` of a day in `GET /api/insights/activity`). A Knowledge page keeps asking for a check while its own sections, its review progress or the changed files of a Session it cites cannot be read, and lists every Session that may matter to it, never fewer. The Web app says so on the record and in its editor.
  存著的內容讀不出來時，不再當成空的（Web、REST、MCP、匯入、升級）。只寫其中一部分（五段摘要或知識頁的一段、合併檔案清單）會回 `stored_value_unreadable`，什麼都不寫；送完整內容照常寫入，被換掉的原文留在那筆 Session 的歷史；知識頁留的是已保存的版本。五段摘要讀不出來時，未結項仍待處理，決策也留著：新清單沒列到的筆數在 `keptUnlisted`，匯入與升級不會因此移走任何一筆。讀到的 Session（單筆或清單）與知識頁內容會用 `unreadable` 說哪一欄讀不出來，這樣的知識頁也會提醒要核對（`needsReview`），完成的 Agent 審查也會把它列在 `sections_unreadable`。依這種值篩選的清單與計數會說有幾筆無法判斷（`GET /api/sessions` 與脈絡的 `unreadableSessions`、`GET /api/insights/activity` 每天的 `unreadable`）。知識頁自己的章節、核對進度，或它引用的 Session 的變更檔案讀不出來時，會一直提醒要核對，並列出每一筆可能有關的 Session，不會少列；Web 的內容頁與編輯畫面也會說明。
- More places say what they leave out because a stored value cannot be read (Web, REST, MCP, import). A search of Sessions and a filter by verification say how many more Sessions could not be checked; a report says how many file lists its number of changed files lacks; the questions before a void or a project's deletion say how many pages and reports could not be judged. An import takes a damaged value as it is, marks it, and never lets it replace one that can be read; an export says how many its file holds. A write sent again whose first answer cannot be read is refused with `idempotency_conflict` and `cause: "unconfirmed"` instead of being taken for a repeat.
  更多地方會說出因為存著的內容讀不出來而少算了什麼（Web、REST、MCP、匯入）。搜尋工作與依驗證篩選時，會寫另有幾個 Session 無法判斷；報告會寫變更檔案數少算了幾份檔案清單；作廢工作或刪除專案前的確認，會寫有幾頁、幾份報告無法判斷。匯入會照原文帶入損壞的內容並標示，不會讓它蓋掉讀得出來的那一份；匯出會說檔案裡有幾處。重送寫入、但第一次的紀錄讀不出來時，回 `idempotency_conflict` 與 `cause: "unconfirmed"`，不再當成重複。
- A file on another drive or network share than the project folder is not in the project; a save that lists it is refused.
  和專案資料夾不在同一個磁碟機或網路共用資料夾的檔案不算在專案裡，存檔時列出它會被拒絕。
- `POST /api/work/finalize` and `PATCH /api/sessions/:id/metadata` answer 400 `invalid_input` with the reason when a listed file is blank, outside the project or the project folder itself (REST). They answered 500 without one; MCP already gave the reason.
  `POST /api/work/finalize` 與 `PATCH /api/sessions/:id/metadata` 列出的檔案是空白、在專案外或就是專案資料夾時，回 400 `invalid_input` 並寫出原因（REST）。以前回 500，沒有原因；MCP 原本就會說原因。
- The handoff preview and import answer 400 `invalid_input` with the reason when the handoff folder or an excluded path is outside the project or the project folder itself, or the handoff folder is a file (REST). They answered 500 without one. MCP no longer shows a system error with the full path for such a folder.
  handoff 的預覽與匯入，遇到 handoff 資料夾或排除路徑在專案外、就是專案資料夾，或 handoff 資料夾其實是檔案時，回 400 `invalid_input` 並寫出原因（REST）。以前回 500，沒有原因。MCP 也不再對這種資料夾顯示帶完整路徑的系統錯誤。
- Metadata for a backfill request that is not there is answered `not_found`, as the other operations on a request are (REST, `work_apply_metadata_backfill`). REST answered 500 and MCP an error. Nothing is written, as before.
  回補資料時找不到指定的請求，改回 `not_found`，和對請求的其他操作相同（REST、`work_apply_metadata_backfill`）。以前 REST 回 500，MCP 回錯誤。和以前一樣，什麼都不寫入。
- Saving a decision as Knowledge is one request (Web, REST). Before, a review made in between could leave Knowledge that no decision points to; now a refusal leaves neither.
  把決策存成知識改為一次請求（Web、REST）。以前中間有別的審核時，可能留下沒有決策指向的 Knowledge；現在被拒絕時兩邊都不會寫入。
- In the command menu (`Ctrl+K`), Enter opens the section you chose even when its page changes while the menu is open (#582; Web). A section added above it, or two that traded places, used to leave another one selected, and Enter opened that without a word. When the chosen row is no longer there, none is selected and Enter does nothing until you choose again.
  搜尋選單（`Ctrl+K`）開著時頁面有變動，按 Enter 開的仍是你選的那一節（#582；Web）。以前上面多了一節，或兩節對調，選取會落到別節，按 Enter 就開錯，也沒有說明。選過的那一列不在了，就不選任何一列，重新選之前按 Enter 不會有動作。
- The date button of a report no longer moves when its period takes two lines (#659; Web). A period with two years in it, as in the days around New Year or in a year gone by, pushed everything below it down by 7 pixels in a narrow window.
  報告的期間文字排成兩行時，下面的日期鈕不再跟著移動（#659；Web）。期間寫出年份時（跨年那幾天，或看往年的月、季、年），視窗較窄就會折成兩行，把下面整塊往下推 7 像素。
- A double click on a button that asks a question no longer answers it (#659, #747; Web). The second click landed beside the question and closed it, or on its confirm button. Both now need a click of their own.
  在會先問一句的按鈕上連按兩下，不再順手回答那個問題（#659、#747；Web）。以前第二下會點到視窗外面把它關掉，或剛好按到確認鈕；現在兩者都要另外再按一次。
- Tags typed with full-width commas become separate tags (#659; Web). "，" and "、" used to stay inside one long tag; references and paths are still split only at "," and line breaks, as a file name may hold either.
  用全形逗號或頓號分開的標籤，會存成各自的標籤（#659；Web）。以前「，」「、」會留在同一個長標籤裡；參考與適用路徑仍只在半形逗號與換行處分開，因為檔名裡可能有這些字。
- A notice whose words and buttons do not fit side by side gives the buttons a line of their own (#747; Web). On a phone in English, the notice of a voided Session was one letter wide.
  提示的文字與按鈕並排放不下時，按鈕自己換到下一行（#747；Web）。以前在手機上用英文看已作廢的 Session，提示會擠成一行一個字母。
- The search menu takes 200 characters, which is what all three of its searches take (#747; Web). It took 500, and the search of Knowledge pages failed on anything over 200.
  搜尋選單最多輸入 200 字，也就是三種搜尋都收的長度（#747；Web）。以前可以輸入 500 字，超過 200 字時知識頁的搜尋會失敗。
- Deleting a voided Session and removing a report version show that they are under way (#659, #747; Web). Their buttons turn while the deletion runs, take no second press and keep the focus.
  永久刪除已作廢的 Session、移除報告版本時，看得出正在進行（#659、#747；Web）。按鈕在刪除期間轉圈，再按不會多送一次，鍵盤焦點也留在原處。
- A text too long to be stored is no longer cut without a word (#659, #747; Web). A paste over the limit lost its end as it went in. Every field now keeps all of it, writes the length and the limit beside itself and is not saved until it is shortened; project names and folders, which had no limit in the form, have the server's. A list (an outcome, a gap, a tag, a reference, a path, a section's sources) says which field it is, how many entries it takes and how long each may be. An older record that is already over a limit still lets its other fields be saved. Spaces and line breaks at the ends no longer count; search boxes stop at 500 characters.
  太長、存不進去的文字，不再一聲不響被截斷（#659、#747；Web）。以前貼上超過上限的內容，尾巴當場就不見。現在每一欄都完整保留，在欄位旁寫出目前幾字、上限幾字，刪短之前不會送出；表單原本沒有上限的專案名稱與資料夾，也補上和伺服器相同的上限。一欄多項的（成果、未驗證範圍、標籤、參考、適用路徑、段落的來源），會說是哪一欄、最多幾項、每項最多幾字。原本就超過上限的舊紀錄，其他欄位仍然存得進去。頭尾的空白與換行不再計入；搜尋框最多 500 字。
- Text typed in an editor no longer goes without a question (#659, #747; Web). A reload dropped it in every editor, another language or page in most, and the void reason, a requested knowledge page, the repository URL, the Git folder and a new project closed at once on Esc, the close button and the backdrop. All ten now ask first, and only while something was typed and not saved. A language the App changes to waits until the text is saved or given up.
  在編輯框裡輸入的文字，不再沒問就消失（#659、#747；Web）。以前重新整理會丟掉任何一個編輯框的內容，多數在切換語言或換頁時也一樣；作廢原因、要求知識頁、儲存庫網址、Git 來源資料夾與加入專案，按 Esc、右上角關閉鈕或點背景就直接關掉。現在這十個都先問，而且只在有輸入、還沒存的時候問。App 那邊換了語言，會等文字存好或放棄後才套用。
- The search shortcut, and every dialog and side panel, no longer wait for a moment when the browser is idle before they can open (#659; Web). On a busy computer that moment could be many seconds away after a reload, and until then Ctrl+K did nothing. They are now there within a second.
  搜尋快捷鍵與所有視窗、側面板，不再等瀏覽器閒下來才能打開（#659；Web）。電腦忙的時候，重新整理後可能好幾秒都等不到那一刻，這段時間按 Ctrl+K 沒有反應。現在最多一秒就能用。
- The number on a day or a week is the one opening it shows (#659, #747; Web, REST): the year of activity, the eight weeks and the Today page's week no longer count work still in progress, as the reports they open do not, and "Completed today" no longer lists it. The year in a report and the week in History follow the project chosen there; when History has other filters on, each day says its number leaves them out. `GET /api/insights/activity` also answers `inProgress` for days that have any.
  一天或一週的筆數，和點進去看到的相同（#659、#747；Web、REST）：一年活動、近八週與今天頁的週列不再把進行中的工作算成完成，和它們打開的報告一致，「今天完成」也不再列出進行中的工作。報告裡的一年活動與歷程頁的週列改為跟著該頁選的專案；歷程頁另有其他篩選時，每天的說明會寫明筆數沒有套用那些篩選。`GET /api/insights/activity` 在有進行中工作的日期另回 `inProgress`。
- A project's page says how many works it has whatever its status (#659, #747; Web, REST). Paused, ignored and not recorded read "0 pieces of work", also in the sentence about deleting it, though a deletion took them all. The number in the settings is the one of its list in History; the one of the deletion counts the voided works too, and says how many they are. Where a project is not being recorded, a line says why History does not show its work instead of a button that led to an empty list. When the numbers cannot be read, the page says they are not confirmed yet instead of a wrong 0; typing the project's name still deletes it. `GET /api/export/projects` has `voidedSessions` for each project.
  專案頁不論狀態都說得出有幾筆工作（#659、#747；Web、REST）：暫停、忽略與不記錄的專案以前寫「0 筆工作」，永久刪除的說明也是，實際上會全部刪掉。設定裡的筆數和歷程頁的清單相同；刪除說明的筆數含已作廢的，並寫出其中幾筆。沒有在記錄的專案，原本會開到空清單的按鈕改成一行說明。讀不到筆數時，寫明筆數尚未確認，不再誤報 0；仍可輸入專案名稱後刪除。`GET /api/export/projects` 每個專案多回 `voidedSessions`。
- "Snooze for seven days" on the To confirm tab no longer fails when something is written at the same moment (#659; Web, REST). It read the reminders page by page until it met the one, and a write between two pages ended the walk. `GET /api/attention` now takes `sourceId` with `projectId` and `kind`, and answers that one reminder.
  在「待確認」分頁按「延後七天」時，別處剛好寫入也不會再失敗（#659；Web、REST）。以前要逐頁讀提醒直到找到那一則，兩頁之間有寫入就中斷。`GET /api/attention` 現在可以用 `sourceId`（加上 `projectId`、`kind`）直接取那一則。
- A link or a search result that opens a Knowledge page no longer freezes the page for up to 5 seconds when the list is refreshed at that moment, and no longer waits without end while an Agent keeps writing (#747; Web). It judges the page on the first list read since; when none has ended after 20 seconds it says so.
  從連結或搜尋開啟知識頁時，如果清單剛好在重新整理，畫面不再停住最多 5 秒；Agent 一直寫入時也不再一直等下去（#747；Web）。現在用開啟後讀完的第一份清單判斷；20 秒還沒有一份讀完，就會說明。
- A path that leaves the project is refused where a rule is stored or a context is asked for (#747; Web, REST, MCP): an `appliesTo` entry, or a path of `work_get_context`, that starts with a slash, has a `..` segment or holds U+0000. Such an entry was stored and then never matched a file. The message names the entry and says how to write it. Entries stored earlier or imported stay as they are, and `work_recall` still takes an absolute path.
  指到專案外的路徑，在存規則或查上下文時就會被拒絕（#747；Web、REST、MCP）：`appliesTo` 的項目或 `work_get_context` 的 `paths`，開頭是斜線、含 `..` 這一層或 U+0000 的都不收。以前會存下來，卻永遠對不到檔案。訊息會說是哪一項、該怎麼寫。以前存下或匯入的照原樣保留，`work_recall` 仍然可以用絕對路徑。
- An open item that a person chose to keep closed in an import says that a person closed it (#745; Web, REST, MCP, import). It kept saying that its Session had dropped it, so the filter for items closed by you hid it. The choice now leaves one event of yours; the same file again adds none, and two computers that make the same choice have the same one. Where nothing is chosen, where both copies were closed, and for choices made before this version, it says what it said.
  匯入時由人選了保留已結案的未結項，會說是人結案的（#745；Web、REST、MCP、匯入）：以前仍寫成來源工作拿掉的，用「你自己」篩選結案的人也找不到。現在這個選擇會留下一則人的事件；再匯入同一份不會多一則，兩台做同樣的選擇是同一則。沒有選的、兩份都已結案的，以及這個版本之前選的，照原樣顯示。
- Finishing a Session says how many Knowledge items it put in doubt, not only the first three (#659; MCP, REST): the search stopped at three that name a changed file, so `omitted` in `knowledgeToReview` was missing where more were waiting. It now counts them all, and REST has `knowledgeToReviewTotal`. With `partial` (`knowledgeToReviewTruncated`) the search did not finish, and the number is a lower bound.
  收尾時會說出這次讓幾筆 Knowledge 可能過時，不只列前三筆（#659；MCP、REST）：以前找到三筆直接點名變更檔案的就停，還有其他筆時 `knowledgeToReview` 也不帶 `omitted`。現在全部數完，REST 另有 `knowledgeToReviewTotal`。帶 `partial`（`knowledgeToReviewTruncated`）時沒有查完，數字是「至少」。
- A folder that is not registered but matches more than five registered projects says how many it matches (#659; MCP): `matchingProjectsOmitted` counted only what the answer had no room for, so five of eight projects read as all of them. It now counts every matching project that is not listed, and the number in the receipt of a write is the total instead of five at most.
  未登錄的資料夾對到超過五個已登錄專案時，會說出總共對到幾個（#659；MCP）：以前 `matchingProjectsOmitted` 只算回應放不下的，對到八個只列五個，看起來就像全部。現在沒列出的都算在內；寫入操作回條裡的數字也改成總數，不再最多是五。
- A decision stays the user's when a list says it fewer times than before (#659; MCP, REST, import): of two rows with the same words the first one stayed with its own maker, so a decision the user made could be left as one nobody is known to have made and drop out of `origin: "user_requested"`. The row that stays now takes the maker that says the most of its own and of the rows that leave with it (`user_requested`, then `agent_autonomous`, then `unspecified`). So does one that comes back after rows of its words left together. A maker sent with the save always counts, and between two copies of a record an import still follows the newer version.
  清單裡同一句決定的筆數變少時，使用者的決定仍是使用者的（#659；MCP、REST、匯入）：以前同字的兩筆只留第一筆和它自己的來源，使用者的決定可能變成「沒有記下來源」，也就不在 `origin: "user_requested"` 的清單裡。現在留下的那筆會取自己與一起離開的幾筆裡說得最多的來源（`user_requested`＞`agent_autonomous`＞`unspecified`）；同字的幾筆一起離開、之後只回來一筆時也一樣。存檔時明說的來源一定算數；匯入時同一筆記錄的兩份仍照版本先後。
- Import and hand-over file import say why something was not imported in the language of the page, not in the one the API wrote (#747; Web, REST). Restoring a version that replaces a project convention now says that the replaced one is no longer a convention.
  匯入與交接檔匯入沒有寫入時，用畫面的語言說原因，不再照列 API 寫的那一種（#747；Web、REST）。恢復的版本會取代一筆專案慣例時，畫面會說舊版不再是專案慣例。
- The import history says how the records that differed were settled and how many were left out because they were permanently deleted here (#747; Web, `GET /api/import/history`: `taken`, `deletedHere`, `deletedAlone`). An import made before this has `null`, and the page says nothing of it.
  匯入紀錄會說內容不同的紀錄各取了哪一份，以及因為在這台永久刪除過而沒有匯入的筆數（#747；Web、`GET /api/import/history` 的 `taken`、`deletedHere`、`deletedAlone`）。更早的匯入沒有記，是 `null`，畫面不說。
- One damaged change no longer makes the whole history of a Knowledge record unreadable (#747; Web, REST, `work_get_knowledge_history`). It keeps its place and its count and is marked `unreadable`; when only the content before the change is damaged, the page says so.
  知識的變更歷史有一筆受損時，不再整份都讀不到（#747；Web、REST、`work_get_knowledge_history`）。那一筆照列、照算，標示 `unreadable`；只有變更前的內容受損時，畫面會說明。
- Every number beside the heading of a list in the web app is how many there are, not how many are listed (#659). The most changed files, the closings and notes of a report, usage by conversation and by other tool, and the work that lacks metadata say the total and, when only a part is listed, how many that is. Linked work, the changes and the confirmations and contradictions of a Knowledge record (`feedback.total`, withdrawn ones included), the adjustments and the older versions of a report, the versions of a Knowledge page (`GET /api/knowledge-pages/:id/versions` gives `total` with its first page) and what the Agent reviewed say the total and load more with the one button all lists have. A total that is not known is left out. The rows of a report's closings and notes no longer touch their frame.
  網頁清單標題旁的數字都是全部幾筆，不是列出幾筆（#659）。常改的檔案、報告的結語與備註、用量的依對話與其他工具、缺資料的工作會寫出總數；只列一部分時同一處說列了幾筆、共幾筆。關聯的工作、知識的變更歷史與確認與矛盾（`feedback.total`，含已撤回的）、報告的調整歷程與舊版本、知識頁的版本（`GET /api/knowledge-pages/:id/versions` 第一頁帶 `total`）、Agent 已審的清單寫出總數，並用各清單共用的「載入更多」續讀。總數還不知道就不寫數字。報告的工作結語與備註，每一列的字不再貼著框線。
- A piece of a text pasted into a search finds that text (#659; Web, REST, MCP). Upper and lower case of any script are the same in every text search: work records, decisions, open items, Knowledge, threads, report evidence, the export's project filter and the command palette, and the web app marks the same words. Before, only A to Z were compared so in the lists: a Russian word with a capital letter was not found by its own spelling, and a piece of a Greek word cut right after a capital sigma was missed. A quote mark that has no partner, or stands inside a word, no longer hides a match. Searches of threads and of report evidence now read each word by itself, as the lists do; put a phrase in quotes to keep it whole. In Knowledge an older version imported, two things are no longer found: a number or other value that is not a text in a list of tags, references or paths, and a broken character (half of an emoji) in such a list when you search for `�`.
  從原文複製一段去搜尋，一定找得到那筆（#659；Web、REST、MCP）。工作記錄、決策、未結項、Knowledge、脈絡、報告證據、匯出的專案篩選與指令面板的搜尋，任何文字都不分大小寫，網頁標示的字也一致。以前清單只有英文字母不分大小寫：含大寫的俄文字用原本的寫法找不到，希臘文字剛好剪在大寫 Σ 後面也找不到。沒有成對、或在字詞中間的引號，不會再讓結果消失。脈絡與報告證據的搜尋改成和清單一樣逐個字詞比對，要找整個片語就加雙引號。舊版匯入的 Knowledge 有兩種內容不再搜得到：標籤、參考或適用路徑清單裡不是文字的值（例如數字），以及用 `�` 去找這些清單裡壞掉的字元（半個表情符號）。
- Every text search now takes full-width and half-width letters, digits, punctuation and spaces as the same (#659; Web, REST, MCP). `閘門2號` finds `閘門２號`, `(二)` finds `（二）`, and the other way round: in work records, decisions, open items, Knowledge, threads, report evidence, often changed files, the export's project filter and the command palette. The web app marks the word as it is written, and the excerpt of a `work_search` hit now shows it. What is stored does not change. A full-width quote mark `＂` works as `"` does: alone it is no word, and a pair keeps a phrase whole. A cursor of the decisions or open items from before the update is refused when its query had full-width characters; read from the first page again. Known limits: in the lists, half-width katakana (`ｶﾞ`), characters such as `①` and `㎡`, and an accented letter written as two characters are still different from their usual forms.
  文字搜尋不再分全形和半形的字母、數字、標點與空白（#659；Web、REST、MCP）。`閘門2號` 找得到 `閘門２號`，`(二)` 找得到 `（二）`，反過來也是：工作記錄、決策、未結項、Knowledge、脈絡、報告證據、常改檔案、匯出的專案篩選與指令面板都一樣。網頁照原文標示命中的字，`work_search` 的片段也會顯示它。存的內容不變。全形引號 `＂` 和 `"` 一樣：單獨一個等於沒有字詞，成對就是一個片語。查詢含全形字時，更新前拿到的決策與未結項游標會被退回，從第一頁重讀即可。已知限制：在清單裡，半形片假名（`ｶﾞ`）、`①`、`㎡` 這類字，以及拆成兩個字元寫的重音字母，和平常的寫法仍是不同的字。
- Saving or confirming from an old screen no longer overwrites, or stands behind, words the person had not seen (#747; Web, REST). Editing, confirming, archiving, restoring and marking a Knowledge record as a convention send the content the screen showed, and it is compared in the transaction of the write. When another tab or an Agent changed it first, nothing is written: the editor stays open with the draft, shows the latest version beside it, and saves once each difference was decided. Keeping a fork, reviewing a decision and saving a project's repository URL are checked the same way. An edit sends only the fields that were changed, so two tabs that change different fields are both kept. Open items carry a `version`; completing, dismissing, reopening or undoing one whose text or status was changed meanwhile leaves it alone, and the page names which ones. A decision that became Knowledge takes no other verdict while that Knowledge is in force; the answer says how to take it back. A confirmation sent twice because its answer was lost counts once (`operationId`). REST callers that send none of the new fields (`basedOn`, `operationId`, `seenRules`, `expectedStatus`, `versions`, `expectedRepositoryUrl`) are answered as before.
  從舊畫面儲存或確認，不會再蓋掉、也不會替沒看過的內容背書（#747；Web、REST）。編輯、確認、封存、恢復 Knowledge 與設為專案慣例時，會一起送出畫面顯示的內容，在寫入的交易裡核對。另一個分頁或 Agent 先改過時不寫入：編輯視窗留著，草稿還在，旁邊列出最新版本，逐項決定後才能儲存。都保留並存規則、審核決策、儲存專案的 repository 網址也一樣核對。編輯只送出改過的欄位，兩個分頁各改不同欄位時都會留下。未結項帶有 `version`：文字或狀態在這期間被改過的，完成、標為不再需要、重新開啟與復原都不會動它，畫面會列出是哪幾筆。已升級成 Knowledge 的決策，在那筆 Knowledge 仍有效時不能改成別的裁決，回應會說明怎麼撤回。確認因為沒收到回答而重送時，只算一次（`operationId`）。REST 沒有帶新欄位（`basedOn`、`operationId`、`seenRules`、`expectedStatus`、`versions`、`expectedRepositoryUrl`）時，回答和以前相同。
- A record whose stored version cannot be read (`vv`, #659) can be changed again: every change of it was refused before with `malformed JSON`, or left the version unreadable. The database takes a new author code and counts the record from one under it, also when a change of the drawings or decisions, a masking or an import goes on from such a version, so an older file asks before it replaces what was written since. An export gives such a record a version of its own that no other computer knows and leaves the database as it is; before, the other computer refused the whole file. Migration 98 only builds the triggers again; no record is changed by the upgrade.
  版本（`vv`，#659）讀不到的記錄可以再改了：以前每次修改都會被 `malformed JSON` 擋下，或改完版本仍讀不到。資料庫會換一個新的作者碼，從那一碼的一次重新數起；只改圖表或決策、遮蔽、匯入接在這種版本之後時也一樣，所以舊檔案要蓋掉之後寫的內容前會先詢問。匯出時這種記錄帶一個別台都不認得的版本，資料庫不變；以前另一台會拒絕整份檔案。schema 98 只重建觸發器，升級不改任何記錄。
- On Today, the place in the reader counts reminders the list has not loaded yet and every one of a merged row, from the same total as the foot of the list; it used to count only the loaded rows and the work finished today. "Next" loads the rest before it goes on to that work, which shows no place: only its newest six are listed.
  「今天」閱讀區的「第幾筆，共幾筆」改用清單底部的同一個總數，還沒載入的提醒與合併列裡的每一筆都算進去；以前只算已載入的，還加上今天完成的工作。「下一筆」會先載入其餘的提醒，再接到今天完成的工作；那裡只列最近 6 筆，所以不寫第幾筆。
- The import preview tells records of one name apart before a side is chosen (#614; Web, REST). A link that differs on both sides says which work continues which; every row carries the time of its record, and a short ID where name and time read the same too. A `session_links` row of the differences gains `link`, every other row gains `mark`, and the `title` field of a link is now `direction`.
  匯入預覽在選邊之前就分得出同名的資料（#614；Web、REST）：兩邊內容不同的工作關聯會寫出誰接續誰；每一列都附那筆資料的時間，名稱與時間都一樣才再加短 ID。差異清單的 `session_links` 列多了 `link`，其他列多了 `mark`，關聯原本的 `title` 欄位改為 `direction`。
- The two copies of a record that differs are easier to tell apart (#614; Web): only the words that differ are marked, with a background and an underline, and the copy the import takes is framed and says so. A link between work records is shown as two cards side by side, without opening it, and what differs on them is marked.
  兩邊內容不同的紀錄比較容易看出差在哪（#614；Web）：只有不同的字加底色與底線，匯入會用的那一份有外框並寫明。工作關聯不用展開，直接並排兩張卡片，卡片上不同的地方會標出來。
- A confirmation that named a record only by its title, or not at all, now gives its time: removing a link, voiding, restoring and permanently deleting a record, rejecting a candidate, deleting a Knowledge page and removing a report version (#614).
  只寫標題、或完全沒寫是哪一筆的確認視窗，現在會附上時間：移除關聯、作廢、還原與永久刪除記錄、拒絕知識候選、刪除知識頁、移除報告版本（#614）。
- Projects of one name are told apart wherever one is chosen, by the end of their folder and, where that reads the same, a short ID (#614; Web, REST): the import scope and difference filter, export, permanent deletion and the other project pickers. The header of a staged import gives each project's `rootPath`.
  同名的專案在每個要挑選的地方都分得出來，用資料夾路徑的最後幾層，仍一樣才加短 ID（#614；Web、REST）：匯入範圍與差異篩選、匯出、永久刪除，以及其他挑專案的地方。暫存匯入的 header 多了每個專案的 `rootPath`。
- A Knowledge page lists every new Session that finished at the very instant the page is reviewed through (#659). Handoffs that give only a date all count as noon of that day, so after a page was updated, some of that day's files imported later were left out as unrelated, a different number each time. Importing the page from another computer no longer passes over such a Session either. After the update the state of the pages is worked out again once.
  完成時間和知識頁檢查到的時間完全相同的新工作，現在全部列為新工作（#659）。只寫日期的交接檔一律算當天中午；頁面更新後再匯入同一天的檔案時，以前會有幾筆被當成無關而沒列出，每次筆數還不同。從另一台電腦匯入同一頁時，也不會再略過這種還沒看過的工作。更新後會重新整理一次知識頁的狀態。
- The dates under the usage chart no longer overlap on a phone.
  手機上，用量圖底下的日期不再疊在一起。
- The chosen result in Work history is labelled "Result", not "Verification", which "Next step still open" is not.
  工作歷程選了結果後，篩選標籤寫「結果：…」，不再寫「驗證：…」。
- Buttons kept back while a page first loads are let go after 5 seconds when an answer never comes. They stayed hidden for as long as the request hung, on Today (phone), To confirm, Reports, Backup, System status, Usage and an open Session or Knowledge entry; the groups under To confirm that had answered stayed hidden as well. The actions on an open Knowledge entry also come back when the project list cannot be read.
  頁面第一次載入時先藏住的按鈕，若一直等不到回應，5 秒後就會出現。原本請求卡住多久就藏多久：今天（手機）、待確認、報告、備份、系統狀態、用量，以及打開的工作與知識條目都會；待確認裡已經讀到的其他群組也跟著不出現。專案清單讀不到時，打開的知識條目也會照樣出現操作按鈕。
- "Load more" shows the whole of the first new row. In Knowledge entries only its title came into view, and the frame around it was cut off. The note under the longest Knowledge list no longer tells you to narrow it by date, for it has no dates.
  「載入更多」之後，第一筆新的會整筆露出來。知識條目原本只露出標題那一行，外框也被切掉。知識條目列到最長時的說明不再叫人用日期縮小範圍，因為那裡沒有日期可篩。
- An opened work record lists all its decisions, results and next steps in the page. With more than four they were in a low box that scrolled inside the page and cut a line in half on a phone.
  打開的工作詳情把決策、成果與後續步驟整段列在頁面裡。以前超過四個時會縮成一個矮框，要在頁面裡再捲一層，手機上還會截到半行。
- "Load more" under Needs attention reads the list again from the top, one page longer, and so does a change that arrives while the page is open. An item settled meanwhile no longer leaves a gap or shows another one twice, and what was already listed stays when the longer read fails.
  「需要處理」的「載入更多」改成從頭重讀、多一頁，開著頁面時有變動也用同樣長度重讀。中途有項目處理掉時，不再漏一筆或重複一筆；重讀失敗時，已經列出的仍留著。
- Buttons, links and folds on every main page keep their place while the page first loads: the navigation no longer moves up when the page appears, and what stands under an unread sentence, list or summary is drawn once that has answered or failed. A Session opened by its address takes its place in the page at once instead of standing over the loading screen first.
  各主要頁首次載入時，按鈕、連結與折疊列的位置不再移動：主導覽不會在頁面出現時上移；上方的句子、清單或摘要還沒讀到時，下方的按鈕等讀到或失敗後才出現。用網址直接打開的工作會直接出現在頁面裡，不再先浮在載入畫面上。
- Pages keep loading and updating while work is being recorded quickly: a change no longer cancels what is being read, it is read once more afterwards. A change made while a page was still opening shows too (#659).
  工作記錄連續寫入時，畫面照常載入與更新：有變更不再取消讀到一半的內容，而是讀完再補讀一次；頁面還在開啟時發生的變更也不會漏掉（#659）。
- Buttons in the "To confirm" list of Work Knowledge no longer move away under the pointer while the page loads. Each group used to appear on its own as it answered, above the two requests to the Agent; now a group appears once those above it have, and the requests come last.
  載入工作知識的「待確認」清單時，按鈕不再從游標下移開。原本各組各自出現，把下面兩個請 Agent 幫忙的按鈕往下推；現在上面的組都有結果了，下一組才出現，那兩個按鈕最後出現。
- The Chinese basic report no longer says 「metadata」 for changed files: it says 「變更的檔案」 and 「沒有記錄變更的檔案」. The user guide says that with 「只新增」 the link kept between two pieces of work depends on which file is imported first.
  中文的基本報告提到變更檔案時不再夾「metadata」，改寫成「變更的檔案」與「沒有記錄變更的檔案」。使用說明補上：用「只新增」匯入時，兩筆工作之間留下哪一個關聯，看先匯入哪一個檔案。
- A web address with a date that is not one, such as `from=abc` or `from=2026-02-31`, no longer breaks the date menu in Work history, Open items and Reports: it reads as no date.
  網址帶著不存在的日期（例如 `from=abc`、`from=2026-02-31`）時，工作歷程、未完成事項與報告的日期選單不再出錯，視為沒有設日期。
- Close, Esc or a click outside, pressed while the Git source, repository URL or custom Knowledge page dialog is still saving, is no longer ignored: the dialog closes once it is saved, and stays open with the reason when the save fails. A change to a project shows as saved as soon as it is, without waiting for the list to be read again.
  在 Git 來源、repository URL 或自訂知識頁視窗儲存途中按關閉、按 Esc 或點視窗外，不再被忽略：存好就關上；存不成就留著並顯示原因。專案的變更一存好就顯示為已儲存，不等清單重新讀取。
- In English the three default Knowledge pages (Architecture and conventions, Work in progress and open items, Common gotchas) have English titles and questions wherever the web shows them, a downloaded page included. What is stored does not change, and a page you renamed keeps your title.
  介面用英文時，三個預設知識頁的標題與問題在網頁各處（含下載的頁）都顯示英文。存著的資料不變，你自己改過的標題照你寫的顯示。
- The Knowledge page counts every project convention, and the open Agent reviews are all listed; past 100 conventions or 20 open reviews the rest were left out without a word, and a decision that waits for the Agent did not say so.
  知識頁會數到每一條專案慣例，進行中的 Agent 審查也全部列出。以前超過 100 條慣例或 20 筆進行中的審查時，其餘的不會出現也沒有提示，等 Agent 處理的決定也不會標示。
- A Knowledge page shows its newest version after an import, also when a computer's clock runs behind or two computers saved in the same millisecond. A version is now stored later than every version the page has, whatever the clock says. Where 1.7 left a page that shows another text than the latest version of its history, nothing tells which text is newer: the import used to put back a text that had been saved over, and now lists the page, changes neither its text nor its history, and names the computer to save it on (#659). Two versions of one millisecond used to be a conflict at every import that nothing could settle, and neither computer got the other's text; now the version ID decides and both stay in the history. / 匯入後，知識頁顯示最新的一版，電腦時鐘較慢、或兩台在同一毫秒存檔時也一樣。新版本記下的時間一定晚於這一頁所有的版本。1.7 留下的頁面如果顯示的不是自己歷史中最晚的一版，就分不出哪一份正文較新：以前匯入可能把已經被蓋掉的正文放回來，現在會列出這一頁、正文與歷史都不動，並指出要在哪一台再存一次（#659）。以前同一毫秒的兩版每次匯入都列為衝突、無法解決，兩台也拿不到對方的內容；現在由版本 id 決定先後，兩份都留在歷史。
- An Agent's save of some sections of a Knowledge page, sent again with the same key, is again known as the same save after an import gave the page's versions new numbers; it was refused as an `idempotency_conflict` (#659). / Agent 更新知識頁的某幾節之後，匯入替版本重新編號，再用同一把鍵送出同一個請求時，仍會認得是同一次儲存；以前會被當成 `idempotency_conflict` 拒絕（#659）。
- Importing one file twice no longer writes the second time when it brought an older text of a Knowledge page that both computers show alike: how far the page was reviewed now moves at the first import. / 檔案帶來知識頁較舊的一版、而兩台目前是同一版時，檢查進度在第一次匯入就會推進；以前要匯入第二次才會。
- Deleting a Knowledge page or a project now also says how many update requests of Knowledge pages went with it (`knowledgePageUpdateRequests` in `deletedCounts`; the deletion records on the Projects page show it). / 刪除知識頁或專案時，現在也會說一起刪掉幾筆知識頁更新請求（`deletedCounts` 的 `knowledgePageUpdateRequests`；專案頁的刪除記錄也會顯示）。
- A search on the Sessions page no longer freezes the browser when a record holds the searched word hundreds of thousands of times, as an imported or hand-edited one can. The page marks the first 200 matches of a text and shows the rest unmarked.
  工作歷程搜尋：一筆記錄若把搜尋字重複了幾十萬次（匯入或手工改過的檔案才會有），畫面不再卡住。每段文字標出前 200 處，其餘照樣顯示、只是不標。
- One folder is one project by every name it has: a directory link, or a Windows short name such as `RUNNER~1` (#706). When an Agent named the folder of a project by another name than the one it was added with, or worked in a linked worktree of such a project, starting work said that the folder is not tracked, and finalize was skipped. A folder that was added twice, by two names, is refused with `ambiguous_checkout` when it is asked by a third one. Adding such a folder again (the web app, `POST /api/projects`, `pnpm track`) gives the project it already has instead of a second one, and `pnpm usage:report` finds it by any of its names; folders already added twice stay as they are. The web app then says that the project is already added and what its status is, where it said that it was added and is still unregistered.
  同一個資料夾不論用哪個名稱都是同一個專案（#706），包括目錄連結與 `RUNNER~1` 這類 Windows 短檔名。以前 Agent 用的名稱和加入專案時不同，或在這種專案的連結 worktree 裡工作，開工會說資料夾沒有追蹤，結案則被略過。同一個資料夾若以兩個名稱各加入過一次，再用第三個名稱呼叫時會以 `ambiguous_checkout` 拒絕。用另一個名稱再加入一次（Web、`POST /api/projects`、`pnpm track`）會得到原本的專案，不再多出第二個；`pnpm usage:report` 用哪個名稱都找得到。已經重複加入的專案保持原樣。這時 Web 會說專案已經加入、目前是什麼狀態，不再說「專案已加入、仍是未註冊狀態」。
- When the text search of `work_list_sessions` skips a record for its size, the warning and the completeness resource now send the Agent to `work_search`, which finds it. They said that nothing could be done. For a stored path too long to compare, the resource now names `work_recall` with `q`, which finds the record by the words of the path.
  `work_list_sessions` 的文字搜尋因紀錄太長而略過時，警告與完整性說明會請 Agent 改用 `work_search`，它找得到那筆；以前說沒有辦法可以補查。存著的路徑太長而沒有比對時，完整性說明也改成用 `work_recall` 的 `q` 查路徑裡的詞。
- Finalizing earlier work with its own `completedAt` no longer closes an outstanding item that a later Session, or one of the same time, left: the item stays pending and the receipt says `not_earlier`, as a repeat and `work_resolve_outstanding_items` already did.
  補記過去的工作時，存檔不再把同時或之後的 Session 留下的未結項結掉：項目維持待處理，回條寫 `not_earlier`，和重送、`work_resolve_outstanding_items` 一致。
- An Agent review request no longer closes on `complete: true` when that submission has a verdict the Agent can send again (`not_read`, `knowledge_rejected`). It used to close at once, so the verdict the answer asked for could not be sent. What the submission applied stays applied.
  Agent 審查帶 `complete: true` 送出時，只要那次有可以重送的裁決（`not_read`、`knowledge_rejected`），請求就不會關閉。以前會直接關掉，回應要求重送的裁決就送不進去。同一次已套用的裁決照樣保留。
- An imported project name longer than any this app accepts (120 characters) no longer pushes the start-of-work context, recall, search, file history or the review context past their size limit: it is cut and marked (`nameTruncated`, `projectNameTruncated`). Every other name is answered whole, as before.
  匯入的專案名稱比可以填寫的上限（120 個字）更長時，開工脈絡、回想、搜尋、檔案歷程與審查內容不再超過大小上限：名稱會被截短並標示（`nameTruncated`、`projectNameTruncated`）。其他名稱照舊完整。
- Knowledge recorded directly (`work_record_knowledge`, `POST /api/knowledge`) with a voided Session as its source is refused with `cause: "session_voided"` and nothing is written, as accepting a candidate already was. Knowledge recorded before the void, and Knowledge that names no Session, are unchanged.
  直接記錄 Knowledge（`work_record_knowledge`、`POST /api/knowledge`）時，來源工作已作廢就回 `cause: "session_voided"`、不寫入，和採納候選一致。作廢前已記錄的，以及沒有指名 Session 的，都不變。
- An Agent no longer reads a Session that passed with parts left unverified as a full pass: wherever an answer lists only the status, that Session is now marked `partiallyVerified: true`. Answers about Sessions without such gaps are unchanged.
  通過但列有未驗證範圍的 Session，Agent 不再讀成完整通過：只列狀態的回覆現在都會標上 `partiallyVerified: true`。沒有缺口的 Session，回覆不變。
- The report page now reads a whole period, however many Sessions it has (#659). With more than 200, its decisions, evidence, unverified work and spanning lists used to look only at the newest 200 (or stop at 20), and its bars by verification were left out. Every number now counts the whole period, each list says how many it has and reads on to the last one with “Load more”, and a list whose data changed meanwhile is read again. The partial-list notices are gone. `GET /api/reports/lists/:list` is new; `GET /api/reports` no longer has `completeness` cuts, `sessionTruncation`, `evidence`, `evidencePageInfo`, `completedWork` or `sourceSessionIds`, and its `risks` carry a `code` and counts. An exported report lists every Session of the period, and the `decisions` an Agent reads are the newest of the whole period too. A spanning list that an Agent gets cut at 20 now comes with its number in `spanning.total`. / 報告頁現在讀得到整個期間，不論有多少 Session（#659）。以前超過 200 筆時，決策、來源證據、未完整驗證的工作只看最新 200 筆，跨期與進行中的清單停在 20 筆，依驗證分段的長條也不畫。現在每個數字都對整期計算，每張清單都寫出總數，可以按「載入更多」讀到最後一筆；中間資料變了會重讀。「只列出部分」的提示已移除。新增 `GET /api/reports/lists/:list`；`GET /api/reports` 不再有截斷標記、`sessionTruncation`、`evidence`、`evidencePageInfo`、`completedWork` 與 `sourceSessionIds`，`risks` 改帶 `code` 與數量。匯出的報告列出期間的每一個 Session，Agent 讀到的 `decisions` 也是整個期間最新的幾則；跨期清單只列 20 筆時，`spanning.total` 會寫出總數。
- The diagrams a Session was finalized with count as part of what it says: changing them counts as a change of the Session, and an import takes them as a set with the Session that wins. A diagram drawn again by the same finalize, or taken out by it, therefore reaches the other computer, and does not come back from an earlier file; an import kept the older drawing without a word. Voiding or restoring one of them is such a change too: where one computer drew a diagram again or took it out while another voided or restored it, both list the Session and keep their own (#659). / 收尾時附的圖表算作工作紀錄內容的一部分：換了圖就是改了這筆紀錄，匯入時整組跟著勝出的那一份。所以同一次收尾重畫或拿掉的圖會傳到另一台，也不會被較早的檔案帶回來；以前匯入會無聲留下舊的圖。作廢或還原其中一張也算改了這筆紀錄：一台重畫或拿掉、另一台作廢或還原時，兩台都會列出這筆工作紀錄並保留各自的圖（#659）。
- When two computers archived opposite versions of one Knowledge item that both had replaced, an import now sees it in either order and leaves the whole family alone until you decide (#659). An item that only a newer version hid used to count as someone's decision against the other computer. / 兩台電腦各自封存了同一筆知識的不同取代版本時，現在不論誰先匯入都看得出來，整組先不動，等你決定（#659）。以前，只是被較新版本蓋住的項目，也會被當成有人反對另一台的決定。
- Saving a Knowledge item in the app sends its status only when it was changed there (#659). Editing the text of an item that a newer version hides no longer archives it for good. / 在 App 儲存知識時，只有改過狀態才會送出狀態（#659）：修改被較新版本蓋住的項目，不會再把它真的封存。
- A project export looks its Sessions up once instead of once per table and check, so a large export takes about a third less time than the last development build (#680). The file is the same.
  匯出專案時只查一次這批工作記錄，不再每張表、每項檢查各查一次；大量資料的匯出比前一個開發版少約三分之一時間（#680）。檔案內容不變。
- Small repairs on several web screens (#659). The import preview says how many Knowledge items will have several replacements, and a hidden or snoozed reminder says when some records may or may not be about it. Notices no longer cover the buttons of a small dialog on a phone, or the bar of a side panel on a low screen. Choosing another project no longer says that the Agent submitted Knowledge candidates. A jump the browser animates over a long list, such as Home in Safari, no longer stops halfway. On a phone the report page no longer slides sideways, and two English sentences no longer run into each other. Snoozing or hiding a reminder no longer takes away another one opened before the answer came.
  修好幾個網頁畫面的小問題（#659）。匯入預覽會寫出有幾筆知識將被不只一條規則取代；隱藏或延後的提醒，有紀錄無法判斷是否相關時會寫出來。手機上通知不再蓋住小對話框的按鈕，矮畫面上也不再蓋住側面板的工具列。切換專案不再誤說 Agent 已提交知識候選。長清單由瀏覽器動畫捲動的跳躍（例如 Safari 按 Home）不再停在半路。手機上的報告頁不再能左右滑動，英文的兩句話之間也不再少空格。延後或隱藏提醒後，若在存好之前已改看另一筆，畫面不再被換走。
- Two computers that used one `idempotencyKey` for different work both keep their record after an import, whichever file comes first (#659). A finalize whose key does not say which record it means is asked about with a list of candidates and writes nothing; the same call sent again is still answered with its record, and work deleted for good does not come back through a resend. A key that begins with `record:` cannot be chosen for new work.
  兩台電腦各自用同一把 `idempotencyKey` 記了不同的工作，匯入後兩筆都在，不論哪個檔案先到（#659）。存檔用的鍵指不出是哪一筆時，會回候選清單、不寫入；同一個呼叫重送仍回原本那一筆，永久刪除的工作不會因為重送而回來。新工作不能取 `record:` 開頭的鍵。
- The first page of an Agent's keyword search in `work_list_sessions` and `work_search_knowledge` now says how many records of the whole list were too long to search, beside its `total` (#659). Before, it named only those met on that page, so `total: 0` could read as nothing there while one record had not been searched. Later pages still name their own, and say that the first page already counted them. For Knowledge, `completeness` now names them too (window `knowledge.searchRowBytes`).
  Agent 用關鍵字查 `work_list_sessions`、`work_search_knowledge` 時，第一頁會在 `total` 旁說明整份清單有幾筆太長而沒有搜尋（#659）。以前只說這一頁碰到的，所以可能回 `total: 0`，看起來像查無，其實還有一筆沒查。續頁仍說自己那一頁的，並寫明第一頁已經算過。知識清單的 `completeness` 現在也會列出來（視窗 `knowledge.searchRowBytes`）。
- Every total on screen is now the real count (#659). The place in the timeline and in the thread list used to count the rows loaded so far and say “at least”; a very long thread, a void preview and a Session search could too. They now show the count of everything that matches, read together with the rows, also when a later page finds more. The number on the Waiting tab of Knowledge now includes Knowledge that may be out of date and leaves out what you put away; the tab still lists those, marked Snoozed or Hidden, and says beside each list how many they are. Searching Sessions or Knowledge on screen reads every record, however large; Agent answers are unchanged. REST: `GET /api/knowledge/waiting` is new and has those numbers; `GET /api/knowledge` no longer sends `searchSkippedRecords`; the timeline sends `totals` and the thread list sends `total` with every page; `atLeast` of threads, `reports.completeness` of the void preview and `searchSkippedRecords` of the Sessions list and its previous/next are gone.
  畫面上的總數現在都是真的數字（#659）。時間軸與脈絡清單的位置，以前拿已載入的筆數寫「至少」；很長的脈絡、作廢前的預覽與工作歷程搜尋也可能這樣寫。現在一律是符合條件的全部筆數，和清單一起讀，載入更多時也跟著更新。「待確認」分頁的數字現在包含可能過期的知識，不含已收起的；分頁裡仍列出已收起的，標上「已延後」或「已隱藏」，並在清單標題寫明「其中 n 項已收起」。畫面上搜尋工作歷程與知識會讀每一筆記錄，不論多大；Agent 的回答不變。REST：新增 `GET /api/knowledge/waiting` 提供這些數字；`GET /api/knowledge` 不再帶 `searchSkippedRecords`；時間軸每一頁都帶 `totals`，脈絡清單每一頁都帶 `total`；脈絡的 `atLeast`、作廢預覽的 `reports.completeness`，以及 Session 清單與前後筆的 `searchSkippedRecords` 已移除。
- A request to update a Knowledge page is no longer lost or brought back (#609). Each request is kept on its own: saving the page, marking it checked or withdrawing a request answers the requests that were shown to whoever answered, and one made in the meantime stays. Before, any save cleared it, and importing another computer's file could drop a waiting request or bring back an answered one. After two computers import each other's file, both show the same requests. Agents see them in `updateRequests`; a save without `reviewToken` answers none.
  知識頁的更新請求不再遺失，也不會回答後又出現（#609）。每筆請求分開保存：儲存頁面、標記已檢查或取消請求時，只回答當時看得到的請求，期間新提出的會留著。以前任何儲存都會清掉請求，匯入另一台電腦的檔案也可能弄丟待處理的請求，或把回答過的帶回來。兩台電腦互相匯入後，看到的請求相同。Agent 在 `updateRequests` 看到這些請求；沒帶 `reviewToken` 的儲存不回答任何請求。
- Rewriting a next step to name another pull request or issue no longer keeps the old item's ID, so a late “done” for the old number cannot close the new one; the old item becomes not needed and a new item is added (#607). / 把未結項改成另一個 PR 或 Issue 編號時，不再沿用舊項目的 ID，晚到的舊編號結案不會關掉新項目；舊項目標為「不再需要」，另建新項目（#607）。
- Importing the projects of one file one after another now gives the same result as importing them together, in any order: links between two projects come with the later one. Before, some were lost depending on the order. A link removed here stays removed, unless one of its projects was deleted here in between.
  同一個檔案的專案分次匯入，現在和一次匯入的結果相同，順序不影響：兩個專案之間的關聯會隨後匯入的那個補上。以前會依順序少掉一些。在這台移除過的關聯不會恢復，除非其中一個專案在這之間被刪除過。
- The risks of a report count every Session of its period, and so does the number of sources beside each risk and project; with more than 200 Sessions they counted only the 200 listed ones (#659). A risk has `sourceSessionCount`, the exact number, beside `sourceSessionIds`, the listed Sessions among them. Work that started before the period is found among all of its Sessions too. `sessionTruncation.previousPeriod` and its notice are gone: the previous period is only counted, never listed, so nothing of it was left out. / 報告的風險改以整個期間的每個 Session 計算，風險與各專案旁的來源數也一樣；期間超過 200 個 Session 時，以前只算列出的 200 個。風險多一個 `sourceSessionCount`（精確數量），`sourceSessionIds` 是其中有列出的 Session。更早開始、在本期完成的工作也改從全部 Session 找。`sessionTruncation.previousPeriod` 與它的提示已移除：上一期只算數量，不列明細，本來就沒有資料被略過。
- A Knowledge candidate, and a decision in an Agent review, is compared with every Knowledge and candidate of its project, where only the newest 1,000 of each were compared before and an older duplicate went unseen (#659). Only past a work budget, which more than 10,000 records of the greatest size fit in, does the answer say that some were not compared (`work_budget`). A page of an Agent review reads the records once, not once per batch of its items. / 送出的 Knowledge 候選，以及 Agent 複查裡的決策，現在會和專案裡的每一筆 Knowledge 與候選比對；以前只比最新的各 1,000 筆，更舊的重複看不到。只有超過工作量上限（1 萬筆寫入上限大小的記錄碰不到）才會說有記錄沒有比對。Agent 複查的一頁只把記錄讀一次。
- A context asked with a task no longer says a Knowledge page it matched but had no room for is not relevant; it gives the budget as the reason (#659). / 帶任務讀開工脈絡時，命中但放不下的知識頁不再說「本次不相關」，改成預算限制。
- While the state of the Knowledge pages is being rebuilt, a finished review no longer counts a page as checked: it is shown as being prepared, and an empty list is not said to mean that no page was affected (#659). / 知識頁狀態重建中時，已完成的審查不再把頁面算成已檢查，改顯示「整理中」；清單是空的也不會說這次審查沒有影響任何知識頁。
- A Session named both as the parent and among the related Sessions of one finalize is now linked once, as the parent; before, the plain link overwrote it. The upgrade changes no link already stored as `related`, since a mistake cannot be told apart from a choice (#659). / 同一次存檔把同一個工作列為父工作又列在相關工作時，現在只連一次、算父工作；之前會被一般關聯蓋掉。升級不會改動已經存成 `related` 的舊關聯，因為分不出是錯誤還是使用者的意思。
- When an earlier finalize linked two Sessions as `related` by itself and a later one names the same Session as its parent, the link now becomes `continues`, in the same row; before, it stayed `related`. Of two links that finalizes made on two computers, an import keeps `continues` whichever was made first. A link that a person made, changed or removed is never changed by a finalize (#613). / 較早的存檔自動把兩個工作連成「相關」，之後的存檔把同一個工作列為父工作時，這筆關聯現在會改成「接續」，沿用原本那一筆；之前會停在「相關」。兩台電腦的存檔各自建立關聯時，匯入一律留下「接續」，不看誰先建立。使用者建立、改過或移除的關聯，存檔不會更動（#613）。
- When one request cannot reach the API while the others can, the page asks only that one again. It used to ask everything again each time another request answered, without end, so a search could wait for as long as the failure lasted (#659). / 只有一個請求連不上、其他都正常時，網頁只重問那一個。以前每當其他請求有回應就全部重問，停不下來，搜尋會一直等到那個請求恢復為止（#659）。
- Long lists no longer move by themselves. The first row in view stays where it is when rows turn out higher or lower than estimated, when scrolling up into rows not drawn before, and when the list is read again with rows added, removed or moved; before, a re-read went back to the top and a click could land on another row. A list that is at its top stays there, so a new first row shows. Another filter, page or record still starts at the top. / 長清單不再自己跳動：列高與估計不同、往上捲到還沒畫過的列、清單重讀後有增減或換順序時，正在看的第一列都停在原來的位置；沒往下捲時留在最上面，新加的第一列看得到。以前重讀會跳回最上面，點擊也可能落到別列。換篩選、換頁或換一筆記錄仍從最上面開始。
- `pnpm db:restore --remap-root` stores a moved project folder the way every other way of adding a project does. Before, a new place written with a doubled separator, a `..` or, on Windows, forward slashes was stored as typed, and Agents could not save work in that project. Several mappings still apply in order, and two projects that would end in the same folder now stop the restore with both paths named and nothing changed. A project already restored that way is repaired when the database is next opened, after a backup; a folder of another platform, or one another project already has, stays as it is (#659). / `pnpm db:restore --remap-root` 搬移後的專案路徑，現在和其他加入專案的方式存成同一種寫法。以前新位置寫成連續兩個分隔符、帶「..」，或在 Windows 用正斜線時會照原樣存下，Agent 就無法在那個專案存檔。多組對應仍依序套用；兩個專案會變成同一個資料夾時，還原會停止並列出兩個路徑，不變更任何資料。先前這樣還原過的專案，下次開啟資料庫時會先備份再修好；其他平台的路徑，或已有別的專案使用的路徑，維持原樣。
- Linking two Sessions again with `work_link_sessions` and no `relation` keeps the link they have, also when it is asked from the other side; before, a "continues" link silently became a plain one. Only a pair with no link becomes `related`. The receipt now says which relation is stored, seen from `sessionId` (#659). / 用 `work_link_sessions` 再連一次、但沒帶 `relation` 時，保留兩筆原有的關聯，從哪一邊呼叫都一樣；以前「接續」會被默默改成一般關聯。沒有關聯時才建立 `related`。回條會說現在存成哪一種關聯（從 `sessionId` 看）（#659）。
- An import whose newer list holds an item this computer stored before a masking rule now recognises it as the same item. Before, where the file had no row for it, the item was closed here and a new pending one took its place, also when it was already completed (#659). / 匯入較新的清單時，本機在遮蔽規則出現前存下的同一項待辦，現在認得出是同一項。以前檔案裡沒有那一項的資料列時，會把本機那一項關掉、另外新增一筆未完成的，即使它早已完成（#659）。
- When an import keeps this computer's own Session summary, its decisions that the list has no place for, such as a repeated sentence, are now kept as no longer listed instead of being deleted. A decision here is deleted in such an import only when the file's row of the same words takes its place (#659). / 匯入沿用本機的 Session 摘要時，本機清單放不下的決策（例如重複的同一句）現在會保留並標成不在清單上，不再刪除。這種匯入只在檔案裡同一句的資料列取代它的位置時，才刪除本機的決策（#659）。
- An Agent that reads a report synthesis or metadata backfill request page by page for more than 30 minutes is no longer marked as stalled: the timeout now counts from its last read or write, not from the first read, and a failed one no longer hands out context that could not be saved (#659). / Agent 分頁讀報告提煉或 metadata 回補超過 30 分鐘不再被標成失敗：逾時改從最後一次讀取或回寫起算，已失敗的請求不再交出做完也存不進去的內容。
- A path with `.` segments inside it, such as `src/./auth/login.ts`, now names the same file as `src/auth/login.ts`; before, asking for it answered with no history and said the answer was complete. `..` is left as written. / 路徑中間的「.」段（例如 `src/./auth/login.ts`）現在和 `src/auth/login.ts` 是同一個檔案；以前用它查會回沒有歷史、而且說資料完整。`..` 照原樣保留。
- Commit ids of SHA-256 repositories (64 characters, the default for new repositories from Git 3.0) are now recognised where only up to 40 were: a Knowledge reference written as `file@commit` is found by the file’s path, and the Session’s commit links to the repository website. / SHA-256 倉庫的提交編號（64 字元，Git 3.0 起新倉庫的預設）原本有兩處只認到 40 字元，現在都認得：寫成「檔案@提交編號」的 Knowledge 參考可以用檔案路徑找到，Session 的提交編號會連到倉庫網站。
- Every reader now decides the same way whether two spellings name one file (#659). An accented name in another Unicode form (macOS and Linux tools write them differently), a doubled slash, a repeated `./`, or a project whose name or folder has an accent could match in the file history and not in the rules that apply, the warnings that a rule may be outdated, the search or related work. The search and path indexes are rebuilt once in the background after the update. / 判斷「兩個寫法是不是同一個檔案」現在只有一種算法（#659）：檔名含重音字而編碼形式不同（macOS 與 Linux 的工具寫法不同）、多一個斜線、重複的 `./`，或專案名稱、資料夾含重音字時，檔案歷史對得上，適用的規則、規則可能過時的提醒、搜尋與相關工作卻可能對不上。更新後搜尋與路徑索引會在背景重建一次。
- When nothing waits for an Agent review, the answer also says that items you overturned are not sent again and are yours to decide in Needs attention (#659). / 沒有項目可送審時，回覆會說明你推翻過的項目不再送審，要到「需要處理」自己決定（#659）。
- A report counts a hotspot from the period's finished Sessions, as its totals do; Sessions still in progress no longer raise it. The Hotspots page still counts every Session (#659). / 報告的熱點只計這段期間已完成的 Session，和同一份報告的總數一致；進行中的不再算進去。熱點頁仍計全部（#659）。
- The list of Knowledge that later work put in doubt no longer names a record without saying why when another connection confirms it while the list is read (#659). / 列出可能過時的 Knowledge 時，別的連線剛好在這時確認其中一筆，也不會再列出卻沒有標記（#659）。
- Importing this computer's own export, or the same file again, no longer deletes, retires or moves the decisions of a Session whose summary lists other decisions than its rows, as after the import of a file in which only the summary was edited (#659). / 匯入這台自己的匯出檔，或同一份檔再匯入一次，不再刪除、退役或移動決策：以前工作摘要和決策列對不上時（例如檔案裡只改了摘要），第二次匯入會讓它們消失。
- Every write of the MCP server and the REST API decides under the lock it writes with whether the project is still recorded and the request still open, and answers from that same transaction (#659). A project paused, or a request cancelled, by another process a moment before now refuses these too: reading the context of a review, candidate, report or backfill request; applying a backfill (`skipped`, and the request stays as it was); and, in the web app, changing a verification, reviewing a decision, deleting a report summary or a Knowledge page, and cancelling a review or candidate request. Once something is stored the answer says so: a read that fails afterwards no longer turns it into “nothing was stored”. / MCP 與 REST 的每一個寫入，都在寫入用的同一把鎖內判斷專案是否仍在記錄、請求是否仍開著，並從同一筆交易回答（#659）。別的程序前一刻剛暫停專案或取消請求時，下列動作現在也會被拒絕：讀取審查、候選、報告、回補請求的內容；套用回補（回 `skipped`，請求維持原狀）；以及網頁上的修改驗證、審查決策、刪除報告摘要或知識頁、取消審查或候選請求。資料一旦存進去，回答就會說已存：之後的讀取失敗，不再變成「沒有保存」。
- Every write stored under its key — a Session, its summary or evidence, a diagram, Knowledge and Knowledge pages, reports, backfill, cleanup and candidate requests — is now answered with what it stored when it is sent again while the database is busy, read-only or on a full disk, as review verdicts already were. The project is checked first, so one paused or ignored since still refuses it, and nothing is written; a key used with other content is still a conflict, and one never stored still gets the original error (#659). / 用鍵存過的每一種寫入（Session、摘要與證據、圖表、Knowledge 與知識頁、報告、回補、清理與候選請求），在資料庫忙碌、唯讀或磁碟滿時再送一次，現在都會回當時存下的答案，和審查判定一樣。會先確認專案，所以之後暫停或忽略的專案仍會拒絕，而且什麼都不寫；同一個鍵帶別的內容仍是衝突，從沒存過的仍回原來的錯誤（#659）。
- Verdicts or an Agent review request sent again after they were stored are answered with `duplicate: true` also while the database is busy, read-only or on a full disk, and at the end of the 45 seconds a save waits for another process's long write; since the writes moved under one lock, such a repeat was told that nothing was saved. On a full disk, verdicts that still need the index brought up to date now say so at once instead of trying for 5 seconds and answering `index_behind` (#659). / 已經存好的審查判定或審查請求再送一次時，資料庫忙碌、唯讀或磁碟滿，或等別的程序的長時間寫入等滿 45 秒時，也會回 `duplicate: true`；寫入改到同一個鎖裡之後，這種重送曾被回成沒有保存。磁碟滿而補不了索引時，判定會直接說出原因，不再試 5 秒後回 `index_behind`（#659）。
- Removing a report version that another window has already removed updates the list as well (#659). / 移除已被別的視窗移除的報告版本時，清單也會更新（#659）。
- `work_submit_agent_review_verdicts` no longer answers `index_behind` only because another process saved a Session at that moment: it brings the index up to date and tries again, the last time begun within 5 seconds, without holding the database lock in between (#659). / 別的程序剛好存進 Session 時，`work_submit_agent_review_verdicts` 不再直接回 `index_behind`：它會補上索引再試，最後一次在 5 秒內開始，中間不占用資料庫鎖（#659）。
- An Agent's write no longer holds one database lock around the whole tool call. After another process saves many files, review verdicts and a review request sent through MCP now first bring the index of changed files up to date, as the same calls outside MCP already did; before, every attempt was refused with `index_behind` or answered `agent_review_unchecked` until something else had read. / Agent 的寫入不再用一個資料庫鎖包住整個工具呼叫。別的程序存進大量檔案後，經 MCP 送出的審查判定與審查請求會先把檔案索引補上，和不經 MCP 的呼叫一樣；以前會一直被 `index_behind` 拒絕或回 `agent_review_unchecked`，直到有別的讀取補上為止。
- A write that names a project (Session details, reports, backfill and review requests) checks that the project is still tracked under the same lock it writes with. A project paused, moved or deleted a moment earlier by another process refuses the write instead of storing it. / 寫入專案資料時（Session 細節、報告、回補與審查請求），會在同一把寫入鎖內確認專案仍在追蹤。別的程序剛暫停、移動或刪除專案時，寫入會被拒絕，不會存進去。
- **The general Knowledge tools no longer step around what you confirmed (#698).** For a project convention, a Knowledge record you confirmed, or one you accepted or promoted, an Agent must now send the state it read and a reason (`review: { seen, reason }`) to archive, replace or confirm it, and cannot change its title or body in place; tags, references, paths and kind change as before. A write that would also archive an earlier version you confirmed is refused, as is one on Knowledge where you overturned the Agent. Each such write, and every confirmation by an Agent, is listed with the Agent's verdicts, where you can overturn it. A `review` that is sent is compared whatever the Knowledge: when its `seen` is no longer the current one, nothing is written (`read_again`). A refused call says what to send next. / **一般的 Knowledge 工具不能再繞過你確認過的內容（#698）。** 專案慣例、你確認過、採納或提升的 Knowledge，Agent 要封存、取代或確認它，必須帶上讀到的狀態與理由（`review: { seen, reason }`），而且不能就地改標題或內文；標籤、參照、路徑、種類照舊可改。會連帶封存你確認過的更早版本的寫入、以及你推翻過 Agent 裁決的 Knowledge，一律拒絕。這類寫入與 Agent 的每一次確認都列在 Agent 裁決清單，可以推翻。只要帶了 `review` 就一定比對 `seen`，不論那筆 Knowledge 有沒有人確認過；已經不是現在的值就什麼都不寫（`read_again`）。被拒絕的回應會說下一步怎麼做。
- **An Agent review verdict can be given only on what the Agent was sent (#698).** Decisions, candidates and Knowledge are now sent whole instead of cut at 2,000 characters, and each open item carries `seen`, which its verdict must bring back. A verdict whose `seen` is not the current one is answered `not_read` and the item stays open; an item too long for one page is sent cut, has no `seen` and is left to you. An item you already overturned is no longer offered to the Agent, and submitting a decided item again keeps the verdict it has, so it stays in the list you can overturn. A verdict sent without `seen` is an input error that says where to copy it from. / **Agent 只能裁決它真的讀到的內容（#698）。** 決策、候選與 Knowledge 現在送全文（以前截到 2,000 字），每個待裁決項目附 `seen`，裁決要帶回它。`seen` 和現在不符時回 `not_read`，項目維持待裁決；長到一頁放不下的項目會截短、不附 `seen`，留給你處理。你推翻過的項目不再交給 Agent；已有結果的項目換 key 再送也不會改寫，仍留在可推翻的清單。沒帶 `seen` 的裁決回輸入錯誤，並說明從哪裡複製。
- **Overturning an Agent's archive or replacement also gives the project convention back.** The verdict withdrew the mark and the overturn brought only the Knowledge back, without saying so. The mark now returns with the time you gave it. While the project has five conventions, the Knowledge needs review or its text changed since, only the Knowledge is restored, and the message says why (`reviewedKnowledge.convention` over REST). / **撤銷 Agent 的封存或取代時，專案慣例也會一起恢復。** 以前那次處理會拿掉標記，撤銷只恢復 Knowledge，也沒有說明。現在標記會連同你當初設定的時間一起恢復；專案慣例已有 5 筆、那筆需要複查，或內容之後改過時，只恢復 Knowledge，畫面會說明原因（REST 為 `reviewedKnowledge.convention`）。
- **Restoring a rule also gives back the project convention an Agent's archive took (#659; REST, Web).** Until now only overturning the review did. The mark returns with the time you gave it; while the project has five conventions, the rule needs review or its text changed since, only the rule is restored and the message says why (`convention` of `PATCH /api/knowledge/:id`). What you unmarked or archived yourself, and what was contradicted, does not return by itself, also when that came after the mark was already gone. / **恢復使用時，Agent 封存拿掉的專案慣例也會一起恢復（#659；REST、Web）。** 以前只有撤銷審查會恢復標記。標記會連同你當初設定的時間一起回來；專案慣例已有 5 筆、那筆需要複查，或內容之後改過時，只恢復 Knowledge，訊息會說明原因（`PATCH /api/knowledge/:id` 的 `convention`）。你自己取消或封存過的、被指出矛盾的不會自己回來，即使那發生在標記已經拿掉之後。
- **Project conventions travel with an import.** Two computers that each made a rule a convention and exchanged exports used to keep only their own, without a word. A mark in the file is now taken in where the rule has none here and you did not unmark, archive or replace it on this computer and no contradiction took its mark (an Agent's archive, an import or the limit of five does not count), the title and text are the same, the rule is in use and out of review, and the project has a place left (oldest mark first; the marks here never give way). A mark on both computers also stays when you edited the text on one of them. The preview, the result and `pnpm db:import` say how many come in (`conventionsBrought`) and how many differ and stay as they are here (`conventionsKeptLocal`). Removing a mark does not travel. **The first import after the upgrade may bring in marks you set on the other computer long ago.** / **專案慣例會跟著匯入。** 以前兩台電腦各自設了專案慣例再互相匯入，各自只留自己的，也沒有說明。現在檔案裡的標記，在這台沒有標記、你沒有在這台取消、封存或取代過它、標記也不是因為被指出矛盾而撤回（Agent 的封存、匯入與 5 筆上限不算），標題與內文相同、使用中且不需複查、專案還有名額時會帶入（先設定的先帶入，這台原有的不讓位）。兩台都設了、你在其中一台改過內文時，標記也會留著。預覽、結果與 `pnpm db:import` 會說帶入幾筆（`conventionsBrought`）、幾筆不同而保留這台的設定（`conventionsKeptLocal`）。取消不會跟著匯入。**升級後第一次匯入，可能會帶入你很久以前在另一台設的專案慣例。**
- **Overturning an Agent verdict takes back only what that verdict did (#608).** After the Agent archived Knowledge, a person could restore it and archive it again, and overturning the old verdict restored it once more. It now stays archived: the response says `unchanged`. The same holds when an earlier version was chosen again, when another computer's verdict or confirmation arrived by import, and for a decision or candidate whose row holds another verdict. A verdict whose audit record an import already brought is no longer given a second time (`skipped_reviewed`). Overturning a replacement, promotion or acceptance is refused, with nothing written, when the rule it created was changed, confirmed or made a convention since (`created_knowledge_kept`): archive that rule first to bring the old one back. / **推翻 Agent 的裁決只撤回那次裁決造成的狀態。** Agent 封存後，人還原又重新封存，推翻舊裁決不再把它還原（回應 `unchanged`）。人改選回前一版、匯入帶來另一台的裁決或人工確認、決策與候選列上持有的是另一筆裁決時，也只動自己造成的部分。裁決的稽核紀錄已由匯入帶來時，不會再裁決一次（`skipped_reviewed`）。推翻取代、決策提升或候選採納時，它建立的規則之後被改過、確認過或設為慣例就整筆不推翻（`created_knowledge_kept`）：要還原舊規則，請先封存新規則。
- `verification.gaps` is accepted with any verification status, and the Web editor no longer drops the gaps of a Session that is in progress or not run. / 任何驗證狀態都可以帶 `verification.gaps`，網頁編輯器不再清掉進行中或未執行 Session 的未驗證範圍。
- A write that would take a stored value past what an import accepts (2,000,000 characters, 100 levels of JSON, 32 MiB in one row) is refused and stores nothing, with a message that says the field, its size, the limit and what to do (`stored_value_too_large`, REST 413) (#735). Values already stored over a limit stay readable and editable; only making them larger is refused.
- What that message asks for works the first time: a list of changed files is replaced with `changedFiles` in the same call, a finalize is shortened and sent again, and an export names deleting the record where nothing can be edited (#735).
- A Session past the row limit can be voided, with a reason, and then deleted for good. A Session or a Knowledge item that an import took with a title or text at the limit can be renamed or corrected: the history keeps the start of the old text when all of it would not fit (#735).
- Hiding a block is refused when the marker, longer than a short block, would take another record of the Session over a limit. `pnpm db:redact --private-blocks` then stops without changing anything and lists those records, in the preview too (#735).
- A portable export that would contain such a value is refused as a whole, leaving no file, and names every one (the first 20, with the table, row position, column, size and limit) at once (#735).
- Exporting everything from a database with no project is refused with the reason, leaving no file; the same version refused to import that file (#735).
- Both import paths now use the same measure and the same message for a value, depth or row over a limit, and name the table and row position (#735).
- **寫入會讓已存內容超過匯入上限（2,000,000 字元、JSON 100 層、一列 32 MiB）時整筆拒絕、什麼都不寫**，訊息說明欄位、大小、上限與做法（`stored_value_too_large`，REST 413）（#735）。已經超限的舊資料仍可讀、可編輯，只擋變得更大。
- **照訊息做一次就會過**：檔案清單連同 `changedFiles` 一起取代；finalize 縮短後重送；沒有編輯入口的記錄，匯出訊息只寫刪除該筆記錄或改用整份備份（#735）。
- **超過整列上限的工作記錄可以帶理由作廢、再永久刪除**；匯入時標題或內容就在上限的工作記錄與 Knowledge 可以改名、更正，歷史放不下整段舊文字時只留開頭（#735）。
- **隱藏區塊時，標記若會讓同一筆工作的其他記錄超過上限，整次拒絕**；`pnpm db:redact --private-blocks` 遇到這種記錄會停下、什麼都不改，並一次列出（預覽也一樣）（#735）。
- **可攜式匯出遇到這類值時整份拒絕、不留檔**，一次列出所有超限處（前 20 筆附表、列序、欄、大小與上限，其餘計數）（#735）。
- **沒有任何專案的資料庫「匯出全部」現在直接回「目前沒有可匯出的專案」、不留檔**；以前寫出的檔案同版匯入端會拒絕（#735）。
- **兩條匯入路徑改用同一個量法與同一句訊息**，超過上限的值、層數或整列都指出資料表與第幾列（#735）。
- A backup that already held rows pointing to an item that does not exist can be restored (#665): the restore refuses only rows the upgrade adds or changes, and the restore result, the integrity check and doctor show how many there are. / 備份裡原本就有資料指向不存在的項目時可以還原：只有升級新增或換掉的才會拒絕；還原結果、完整性檢查與 doctor 會寫出筆數。

- Retrying a failed database update does not add backups or delete old ones (#676, #667): the update first writes a backup and compares it with those already there, and keeps no extra one when the data has not changed; the disk space for this is checked before and after that backup is written; nothing that was in the backup folder is removed unless the update is saved, a failed update that left the database unchanged takes back the backup it just wrote when 2 others of the same update are there, and after it is saved the backup it used always stays. / 更新資料庫失敗後重試，不會多出備份，也不會刪掉舊的：更新前先寫一份備份和現有的比對，資料沒變時沿用現有的，不會多留一份；寫備份前後都會確認磁碟空間；更新沒有存入時，備份資料夾裡原有的檔案一個都不刪；失敗後確認資料庫沒有變更、而且已有另外 2 份同一次更新的備份時，收回剛寫的那一份；存入後，這次用到的備份一定留下。

- **An Agent can ask for a report over a custom interval again (MCP).** `work_request_report_synthesis` dropped `from` and `to`, so `period=custom` was always answered as missing its dates, and dates given with a named period were ignored.
- **Agent 又能要自訂區間的報告（MCP）。** `work_request_report_synthesis` 把 `from`、`to` 丟掉了，`period=custom` 一律回說缺日期，搭配其他期間給的日期也被忽略。
- **Search finds Japanese words with a long vowel mark, and words with combining marks (storage, Web, MCP).** `サーバー` was cut into single characters, and Thai or Hindi words lost their vowel marks or were not indexed. The index is rebuilt by the 1.8 upgrade. In a database that mixes Japanese, Thai or Hindi text, the order of search results may differ slightly from before.
- **搜尋找得到含長音的日文詞和含組合記號的詞（儲存層、Web、MCP）。** 以前 `サーバー` 被切成單字，泰文、印地文的詞會掉母音記號或沒被索引。1.8 升級本來就會重建索引。資料庫混有日文、泰文、印地文時，搜尋結果的先後可能和以前略有不同。
- **File history finds paths under a folder or project whose name grows when lowercased (storage, MCP).** With a name containing `İ`, one character too many was cut and the answer was "0 records". This came from 1.8 work and is in no released version.
- **資料夾或專案名稱轉小寫會變長時，檔案歷程也找得到（儲存層、MCP）。** 名稱含 `İ` 時路徑多切掉一個字，回答「0 筆」。這是 1.8 開發中造成的，已發行的版本沒有這個問題。
- **A `**/` in an appliesTo glob now means whole folders only (storage, MCP, Web).** `src/**/index.ts` also matched `src/myindex.ts`, and `**/auth.ts` matched `oauth.ts`, so Knowledge was offered for files it was not about. To match the end of a name, write `**/*_test.ts`; to cross folders, write `src/**/a.ts`. A `**/` glued to other text, as in `src**/a.ts`, stays within one folder level.
- **appliesTo glob 的 `**/` 現在只比對完整資料夾（儲存層、MCP、Web）。** 以前 `src/**/index.ts` 也會比中 `src/myindex.ts`，`**/auth.ts` 會比中 `oauth.ts`，不相干的檔案也會看到該筆 Knowledge。要比檔名字尾寫 `**/*_test.ts`，要跨資料夾寫 `src/**/a.ts`；黏著其他文字的 `src**/a.ts` 只比同一層。
- **Unusual time zone settings no longer stop the upgrade (storage, Web, Agents).** With `TZ` set to `GMT`, `EST5EDT` or a value the system does not recognize, the 1.8 upgrade was cancelled, the server did not start, and dated pages failed. The local time zone is now always a name Work Intelligence accepts. A setting without a zone name that keeps the same whole-hour offset all year, such as `CST-8`, is read as that offset (`Etc/GMT-8`), so dates match the computer's own; any other setting it cannot name counts as UTC. This came from 1.8 work and is in no released version.
- **時區設定特殊時，升級和依日期的頁面不再失敗（儲存層、Web、Agent）。** `TZ` 設成 `GMT`、`EST5EDT` 或系統不認得的值時，1.8 的升級會取消、後端起不來，依日期的頁面也會出錯。現在本機時區一定是 Work Intelligence 接受的名稱。沒有時區名稱、但全年都是同一個整點時差的設定（例如 `CST-8`），照那個時差讀（`Etc/GMT-8`），日期和電腦本身一致；其餘叫不出名稱的設定當作 UTC。這是 1.8 開發中造成的，已發行的版本沒有這個問題。
- Sending a voided diagram again answers `diagram_voided` instead of a duplicate, and an import that leaves corrected evidence voided says so in the conflict (#615). / 已作廢的圖表再送相同內容時回 `diagram_voided`；匯入後證據仍作廢但歷程已更正時，衝突原因會說明。
- Attaching evidence or a diagram to a voided Session now writes nothing and answers `skipped` with `cause: session_voided`; a project paused while the request waits to write is honoured. / 向已作廢的 Session 附加證據或圖表現在不寫入，回 `skipped`（`cause: session_voided`）；寫入前專案被暫停也會照新狀態處理。
- Voided evidence can be corrected under its own reference: `work_attach_evidence` (and the REST attach) accept `correctsVoidedAt` together with a non-blank summary; the earlier summary and void reason stay in the Session's events (#615). / 已作廢的證據可以用同一個參照更正（`correctsVoidedAt` 加非空白的摘要），原摘要與作廢原因留在 Session 事件。
- A correction (`correctsVoidedAt`) of evidence this computer does not have now writes nothing and answers `idempotency_conflict`, instead of making a second record under the reference (#615). / 這台電腦沒有原件時，更正請求（`correctsVoidedAt`）不寫入、回 `idempotency_conflict`，不再用同一參照另建一筆。
- Attaching evidence under a reference that was marked wrong now answers `evidence_voided` and writes nothing, instead of `evidence_attached` with `duplicate: true` (#615). / 用已作廢證據的 reference 再附加時，回答 `evidence_voided`、什麼都不寫入，不再回「已附加」。
- A void or restore of evidence or a diagram always moves the item's time forward, so importing an older file no longer undoes a void made on a computer whose clock runs behind (#615). / 作廢或還原證據、圖表時，時間一定往後走；時鐘慢的電腦作廢之後，匯入舊檔不會再讓它復活。
- A portable project export that the same version could not import back is now refused while it is written, leaving no file: more than 200,000 rows in all tables together, as well as more than 256 MiB (#733; Web, REST, CLI). The message says which limit it is and what to do, and the CLI no longer writes the whole file before checking its size. / 匯出後同版本匯不回來的可攜式匯出，現在寫到一半就拒絕、不留檔案：所有資料表合計超過 200,000 筆，或超過 256 MiB（#733；Web、REST、CLI）。訊息說明是哪一項與可行的做法；CLI 不再寫完整個檔才檢查大小。
- MCP errors for an unknown argument say which object field or which session update takes it, and a work summary replaced without all five sections mentions `mode="patch"`. / MCP 對不認得的參數會指出該放進哪個物件欄位或哪個工作階段更新操作；取代工作摘要但區段沒給齊時會提到 `mode="patch"`。
- Completing a start record no longer clears the change statuses, file sources, agent model, agent client or external session id that the completion does not send; replacing a Session's file list no longer resets the sources of the files still listed. / 完成開工記錄時，沒送的變更狀態、檔案來源、Agent 模型、Agent 用戶端與外部工作階段 id 不再被清掉；取代 Session 的檔案清單時，仍列出的檔案不再失去原本的來源。
- An edit of a Session is now always ranked after the version this computer already holds. Saving what is already stored again (the same summary, the same work summary, or a record still in progress re-sent with only new events and the same completion time) is no longer counted as an edit. Known limit in 1.8.0: when two computers' clocks disagree, edits made apart may still be ordered wrongly (once a clock that ran ahead has written a version, they are ordered by how many there were, not by when).
  修改工作紀錄後，一定排在這台電腦已經有的版本之後。把已經存的內容原樣再存一次（相同的摘要、相同的工作摘要，或進行中的紀錄只多送事件、完成時間照舊）不再算修改。1.8.0 的已知限制：兩台電腦時鐘不準時，分開做的修改仍可能排錯先後（某台時鐘超前寫過一版之後，改依次數而不是時間）。
- A Session that reads the same in the file but has a later version there takes that version and counts as an update, as before. With “Newer wins” its decisions follow it, so a change of a decision's source alone reaches the other computer. With “Add only” only the version moves, so a record that 1.8.0 changed and changed back is no longer reported as a conflict; where a decision differs, or the file has no content time, the conflict is reported. An import no longer moves a Session's last-change time back.
  內容看起來相同、但檔案那份版本較晚的工作紀錄，會採用較晚的版本並計入更新筆數，和以前相同。用「較新者優先」時決策列跟著它，只改決策來源也能傳到另一台。用「只新增」時只更新版本，由 1.8.0 改了又改回的紀錄不再回報衝突；決策列不同，或檔案沒有內容時間時，仍回報衝突。匯入不會再把工作紀錄的最後變動時間改回較早。
- An import now compares two copies of a Session by when its content last changed, so a link, attached evidence or a report on one computer no longer makes its copy beat a real edit made on the other. Versions before 1.8.0 did not record that time reliably, so the upgrade clears it and an older export file is read without it. A copy whose content was written by 1.8.0 or later ranks above one without the time; two copies without it are compared by their last change of any kind, as before. Known limit: when one computer already runs 1.8.0 and another is still on 1.7, and both edit the same record before syncing, the 1.8.0 edit wins even if the other one is later; upgrade the computers together, or sync before you edit. When neither copy has been edited since the upgrade, a copy that was only linked before it can still replace an earlier edit made on another computer, as in 1.7; an edit made after the upgrade is safe. A cleanup request item is no longer marked stale because its source Session was only linked or given evidence; a change of the start time alone does not mark it either.
  匯入比較兩份工作紀錄時改看內容最後修改的時間，只在某台電腦建立連結、附加佐證或回報，不會再讓那份蓋掉另一台真正的修改。1.8.0 以前的版本沒有可靠地記錄這個時間，所以升級時全部清掉，舊版匯出檔裡的也不讀。由 1.8.0 以後的版本寫過內容的那份，排在沒有這個時間的那份之前；兩份都沒有時，和以前一樣比最後一次變動時間。已知限制：一台已經是 1.8.0、另一台還在 1.7，兩台在同步前都改了同一筆時，1.8.0 的修改會勝出，即使另一台改得比較晚；請一起升級，或先同步再修改。兩份升級後都還沒改過時，升級前只被建立連結的那份，仍可能蓋掉另一台較早的修改，和 1.7 相同；升級後才做的修改不受影響。整理請求的項目，不會再因為來源工作紀錄只是被連結或加了佐證而顯示過期；只改開始時間也不再算。
- A Knowledge page section says its source needs a check when that source's content changed on this computer after the section was written, in every list and read. It no longer compares times, so a fast or slow clock on another computer, a link or a change of a file's source alone no longer decide it. A read token from before the upgrade is refused; read the page again. A focused read says which section it left out needs a check, and a save from it does not count that section as read. An export file carries, for each section, a check time no later than the oldest source version the exporting computer still names there, so the computer that takes it names those sources too; taking such a file back changes nothing. It costs one more read of the cited records for each exported page. Sending a section back unchanged makes a new version only when that write takes a source off the ones named for it.
  知識頁某一段的來源要不要核對，改看該來源在這台電腦上是否於這段寫成之後改過內容，所有清單與讀取一致。不再比時間，另一台電腦的時鐘偏快偏慢、只建立連結或只改檔案來源都不再影響判斷。升級前拿到的讀取憑證會被拒絕，重新讀取即可。聚焦讀取會指出沒顯示的段落裡哪些要核對，用那次讀取儲存不會把它當成看過。匯出檔裡每一段的核對時間，不晚於匯出端在該段還標著的任何來源版本，所以收到的電腦同樣列出；把這種檔匯回原電腦不改任何資料。成本是每個匯出的知識頁多讀一次它引用的記錄。原樣重存一段，只有真的能拿掉某個核對提示時才會多一個版本。
- Whether a Knowledge item is confirmed or needs review is now computed from who reported it when it is read, not stored on the item (#603, #623). A report of a voided Session no longer counts anywhere, a Session that sends the opposite report replaces its earlier one (it cannot switch back), and a person's confirmation settles only the contradictions that existed when it was given. A contradiction that arrives later, from any computer, still asks for review. The project export gains `knowledge_feedback.seen_json`; `last_confirmed_at`, `last_confirmed_session_id` and `review_json` stay in the file as empty values, and older files are converted on import. Known limits: opposite corrections of one Session made on two computers withdraw both; a clock far ahead on the source computer can still hide a later contradiction; an old contradiction whose Session was permanently deleted cannot be carried over.
  知識點有沒有確認、要不要複查，改成讀取時由回報紀錄算出來，不再另存在知識點上（#603、#623）。已作廢工作紀錄的回報在任何地方都不算數；同一筆工作紀錄改報相反結果會取代前一次（不能再改回去）；本人確認只解決按下去當時已經存在的反駁，之後才到的反駁（包含從另一台電腦匯入的）仍會要求複查。匯出檔多一個 `knowledge_feedback.seen_json`；`last_confirmed_at`、`last_confirmed_session_id`、`review_json` 欄位仍在但為空，舊版匯出檔匯入時會自動轉換。已知限制：兩台電腦把同一筆工作各自改報成相反結果時，兩筆都會撤回；來源電腦時鐘快很多時，之後的反駁仍可能被蓋住；來源工作紀錄已永久刪除的舊反駁無法帶過來。
- A Knowledge page you or an Agent asked to update stays in “Needs attention” until it is handled, however many other pages were updated since (#654). Before, it disappeared once 200 newer pages existed.
  要求更新的知識頁，不管之後有多少頁更新過，都會留在「需要處理」直到處理完（#654）。以前只要有 200 張更新的頁，它就會消失。
- The command menu says when the Session or Knowledge search failed or left out records too large to search, instead of "No matching items" (#582).
- The void dialog keeps the list of what cites the Session open while a change elsewhere has it read again (#571). It used to close under the pointer. / 作廢視窗開著時若別處有變更，重新讀取期間引用清單會留著（#571）；以前清單會收起來。
- Every instruction in the tool contracts to read one Knowledge item, and the `readWith` of the project conventions, now names the current view: `work_get_knowledge_history (view current)` (#526). Without it an Agent received the item's whole change history. / 工具說明裡每一處要 Agent 讀單筆 Knowledge 的指引，以及專案慣例的 `readWith`，都寫明只讀現行內容（#526）；以前照著做會收到整份變更歷史。
- An import no longer applies a reminder's old snooze or hide to newer content (REST, Web, CLI). The row this computer already holds (same id, or same project, kind and source) is now kept whole; before, its snooze or hide was kept while the content version came from the file, so items never seen on this computer stayed hidden until the snooze ended. A reminder row this computer does not hold still arrives visible. Such a row is counted as skipped, and two computers choosing on their own is no longer reported as a conflict. Known limit: after an outstanding item is closed here, importing an older item not seen here can leave that project's postponed reminder hidden.
- An import that updates a Session now takes the file's count of masked sensitive values together with its text. Before, the local count stayed, so a Session could say none were masked while its text showed a mask.
- The basic report's Markdown (download and **Copy basic report**) follows the language on screen: headings, columns, statuses, risks and source evidence. Project names, Session titles and summaries, file paths and references stay as written; the JSON export is unchanged (#626).
- **Copy for Agent** on the usage page words its text in the interface language, not the browser's `Accept-Language`.
- `CLAUDE_CONFIG_DIR` decides where setup, the App and `pnpm check` find Claude Code's `.claude.json`, `settings.json` and skills (#728).
- An export of a report now uses the evidence search the list shows. Pressed right after typing, it could use words the list had not applied yet (#631).
- A compressed Codex rollout that cannot be read (damaged at its start, or without read permission), so its project cannot be told, is now counted in a notice on the usage page and in `usage:report`, instead of dropping out of a per-project scan without a word (#561).
- Usage from a forked Codex conversation whose parent is missing, cut off or damaged is now flagged as possibly counted twice, on the usage page, in the CLI and in the copy-for-Agent text; before, a parent older than the date range that could not be read raised no warning (#562).
- In the command palette, Enter or a click right after changing the input no longer opens a result of the previous search (#629). The palette says it is searching until the new results arrive.
- In a tab left open past midnight, the date presets (Today, Yesterday, Last 7 days, This month) now use the day of the click, and "today" on the overview, the calendar, day headings and rolling ranges follows the local date (#628). A range already applied stays as it is.
- Undoing part of an Agent setup removal keeps the Claude Code and Codex folders in the install record, so a later run for another folder is still refused (#726).
- The source-evidence search of a report finds every matching event and changed file of a Session, not only its first event and first three files (#638). Without a search term each Session still shows its first event; so does one where only its title or project name matches.
- A path between two graph nodes found with derived relations (`includeDerived`) now says `partial` when only part of the graph was read: the path is real, but a shorter one may exist. Before, it was reported as complete (#659).
- Knowledge candidates are no longer stored from, or accepted from, a voided Session. An Agent's submission keeps the other candidates and reports the ones it left out, and accepting one (by you or in an Agent review) writes nothing and leaves it pending with the reason; restore the Session to accept it. A candidate whose source Session was permanently deleted can still be accepted, as before. Rejecting still works, and Knowledge accepted before a Session was voided is not changed (#605).
- Correcting the origin of a Session decision that nobody has reviewed now also resets its review state: corrected to Agent autonomous it appears in the pending-review list, and corrected to user requested it leaves it. Decisions you or an Agent already judged keep that verdict. A decision whose Agent verdict was overturned and whose origin was then corrected keeps that state after an export and import, and an older copy no longer undoes the correction. Decisions an earlier version corrected to Agent autonomous stay confirmed and are not put in the pending-review list (#604).
- An import refuses the whole file when it holds a report request under the id of a request stored here but with another period or date range, or an Agent review item that names a Session of another project. Such a file is not one this product writes; before, a later full export of this computer could be refused by an import (#659).
- Asking how two files, or a file and its project, relate is faster in a long history: the search counted every Session of both to choose where to start, and now stops as soon as the count can no longer change what it can read (#659). / 歷史很長時，查兩個檔案（或檔案與專案）的關聯路徑變快：原本為了決定從哪一端開始，會把兩端的 Session 全部數完；現在數到不會再影響讀得到什麼就停（#659）。
- A graph path with co-change relations now searches every such relation of the Sessions it reads. Only the 300 most frequent were searched, and the answer still said `complete` (#659).
- Closing a Session's panel no longer puts back the page or filters of the list when you changed them before the list caught up (#632).
- On Windows the App's Claude Code hooks now name PowerShell as the shell that runs them (#695). A hook command is one string whose meaning depends on the shell that parses it, and the App wrote a quoted path without knowing which shell that would be: Git Bash and `cmd /c` split a path holding spaces and `(`, `)` or `@`, and PowerShell without `&` rejects it. A Claude Code launcher hook is now `{ "shell": "powershell", "command": "& \"<launcher>\" <action>; …" }`; the tail passes on the launcher's exit code, which `powershell -Command` would otherwise turn into 1. Codex, macOS, Linux and checkout installs are written as before. Entries in the old form show as needing an update and are replaced on apply; entries you changed are kept and reported, and adopted ones need "Remove Agent setup" first. Needs Claude Code 2.1.84 or later, read from the published packages; earlier versions get no reminder and are not blocked (the command exits 0 under a POSIX shell). A hand-written old-form hook for the App's launcher is reported as a conflict instead of getting a second hook beside it; a real Claude Code session on Windows has not been checked.

- Two computers that each noted the same Knowledge as applied (or contradicted) on one synced Session can import each other again. Before, the import failed as a whole and wrote nothing, in both directions (#659).
- The desktop App no longer deletes a database it copied or restored to the local disk when it then fails to switch to it, since the new file may already hold writes: the file stays and its name is shown, one more for each try. An operation that fails after its service was verified now stops that service, a failed **Use this database and retry** brings the previous one back, and a failure the service never saw no longer shows it as stopped (#666).
- Importing data no longer reopens or downgrades a request that already finished on either computer, a request whose results arrive with the file shows as completed, and a verdict or decision whose request did not come along is imported without that reference instead of being refused.
- Agent review, open items cleanup and Knowledge candidate requests that were still open on the computer that wrote the file are imported as “In progress on another computer”, with everything done in them so far. This computer lists them but cannot continue or cancel them, does not remind you of them, and can open a new request at any time. When the other computer finishes one, importing its file again brings the result in, under either strategy. Requests of two computers made under the same key no longer conflict. Open metadata backfill and report requests are not imported. Cancelling a timed-out review or Knowledge candidate request no longer keeps its timeout reason. A decision or candidate that an Agent judged in a review still open there can be put back here; a Knowledge verdict of such a review is listed once the review has ended and is imported again. / 匯出檔裡還在進行中的 Agent 審查、未結項整理與 Knowledge 整理，匯入後標成「在另一台電腦進行中」，已經做的部分一起帶入。這台列得出來，但不能接著做或取消，不會提醒，隨時可以開新的請求；那台做完後再匯入一次，兩種匯入方式都會帶進結果。兩台電腦用同一個鍵建立的請求不再互相衝突。未完成的回補與報告提煉請求不帶入。
- Upgrading leaves at most one open metadata backfill and one open Knowledge candidate request per project: the newest stays, older ones end, and an Agent still working on an ended candidate request gets `request_not_open`. A request whose results are all in is marked completed.
- A metadata backfill request of one project now writes only that project's Sessions; an item naming another project's Session is answered as not found.
- Upgrading archives Knowledge that an active item already supersedes, directly or through earlier versions.
- A saved change is no longer reported as failed because the list could not be reloaded afterwards (projects, reports, diagrams, handoff import).
- Saving a Session, a report's layout, a Knowledge page or a reminder again right after the first save no longer says that someone else changed it when nobody did. A change that another tab or an Agent did make is still refused and shown (#659).
- In Safari, pressing Tab or clicking right after the first dialog of a page opens no longer sends the cursor back to the dialog's first field (#659).
- An open dialog keeps Esc and Tab when the focused button is disabled or removed, and Esc closes only the top dialog, panel or menu.
- A click on an outstanding item's checkbox is no longer lost when the list is being read again in the background.
- Restore and maintenance in the App name why storage stopped instead of a general failure (#659).
- Maintenance says the database was not changed only when the database file and its `-wal` show it, including changes the service makes when it starts again (#659).
- A backup refused for a passing reason (another program, a read-only file, an interruption) stays selectable; one that is itself unusable does not. A busy maintenance run now says to maintain again, not to restore (#659).
- A scope (one project, or all) keeps at most one open metadata backfill request: creating again answers with the open one, and a completed, failed or cancelled one no longer blocks a new request for the same gaps. The page shows the request the create answered with (#659).
- A metadata backfill request completes only when none of its Sessions keeps a gap. One whose project was paused completed as soon as its list came back empty (#659).
- Hiding a selected block that runs across several list items (`nextSteps`, decisions) now also hides its parts in the items, cleanup requests and decision records kept from earlier lists, whatever their order and also when only some of them are left (#718). Copies that overlap are covered by one marker.
- Rewriting a decision list keeps the row in use ahead of a retired one with the same words, so an old verdict no longer takes its place (#718).
- Outstanding items with the same words keep their own identity when a list is shortened, reordered or sent again unchanged, and a reopened earlier item is no longer closed by a later summary update (#718).
- After two computers import from each other, a place in a list no longer holds two current items (#718).
- `db:redact`, export and import mask a Session's current item rows as its summary's list is masked, so the two stay consistent after a cleanup. Hiding a selected block now also reaches an earlier copy that has the same words as a current item (#718).
- Credential masking finds where a value ends more strictly, so it hides some values it used to miss; the number of markers in some texts differs from earlier versions (#718).
- An older export file no longer undoes a later change when it is imported. Overriding a review, cancelling a request, and updating a Knowledge item or an open item now always store a version later than the one they replace; correcting a Session to an earlier completion time no longer makes its record look older than the file's. Sending the same report again changes nothing.
- One chain of superseded Knowledge has at most one active item. Restoring an item while a later one of its chain is active is refused and names that item; an import archives the earlier ones. Two items that two computers each made to replace the same one both stay active.
- The import preview counts the Knowledge the import will archive and the confirmations and conventions it will withdraw, and the plan digest names them: a change to them after the preview, such as a convention added since, is refused with nothing written and asks for a new preview. Importing the same file again changes nothing. Whole-file and streamed imports agree.
- An import leaves at most one open metadata backfill, Agent review and cleanup request in a scope, judged by the state after the import; importing the same file again adds none.
- An import preview no longer fails when a Knowledge audit in the file holds the content `"null"`. A decision that waits for confirmation no longer returns `reviewedAt`.
- A call repeated with the same `idempotencyKey`, or one that names a key another project holds, is now answered as `duplicate` or `idempotency_conflict` even when Git cannot confirm the commit prefix it sends (the repository's refusal is decided last, inside the write transaction, so two such calls racing each other agree). `work_update_session_metadata` takes a commit another writer stored in the meantime as the call repeated.
- `pnpm doctor`, the database commands (`pnpm db:*`), the service commands and `pnpm eval:recall` did nothing and exited 0 when the checkout was started through a symlinked path. The check for "started from the command line" now compares real paths.
- Two machines that exchange exports keep the latest Knowledge text and one retry of a report request, a closed Knowledge candidate request takes no late submission, and a cleanup or Agent review request no longer stays open after the Sessions of its last open items are deleted.
- A Session's detail panel and its copied Markdown now say where each next step stands: pending, completed, no longer needed (with a note when a later Session replaced it), or status unknown when no open item holds the words (#627). The words stay as written. `GET /api/sessions/:id` answers the same statuses in `nextStepStatuses`; MCP answers are unchanged.
- A Session's detail panel no longer shows a "Took" label without a duration, as for an old record whose start is after its completion (#670).
- An import file with a JSON column in another shape than its readers need (a number where a list of texts belongs, a Knowledge page section without its text) is now refused before anything is written, and the import preview says so too. The message names the table, the row and the column. Before, the value was stored, and the page that shows it failed later or showed it as empty (#659). Files exported by 1.6.8 or later (schema 31 and up) are still accepted. / 匯入檔裡的 JSON 欄位格式不對（例如該是文字清單的地方是數字、知識頁章節少了內文）時，現在寫入前就整份拒絕，匯入預覽也會說，並指出是哪一張表、哪一列、哪一欄；以前會存進來，之後開到那一頁才出錯或顯示成空的（#659）。1.6.8 以後（schema 31 起）匯出的檔案仍可匯入。
- An import file of an unsupported version is now always refused as `unsupported_schema`, wherever the version stands in the file and whatever else is wrong with it; a file without a version, or with one that is not a number, is `invalid_input`. Before, the upload and the whole-bundle request could name different reasons for one file (#659). / 版本不受支援的匯入檔現在一律回 `unsupported_schema`，不管版本寫在檔案哪裡、還有沒有別的錯；沒有版本或版本不是數字時回 `invalid_input`。以前上傳檔案與整份送出可能對同一份檔案說不同的原因（#659）。
- An import now stores every JSON value as `JSON.stringify` writes it, so a key written twice reads the same to database queries and to the screen (the last one). An integer beyond 2^53 is rounded, as the screen already read it (#659). / 匯入現在把每個 JSON 值存成 `JSON.stringify` 的寫法，同一個鍵寫兩次時，資料庫查詢和畫面讀到同一個（最後一個）。超過 2^53 的整數會四捨五入，畫面本來就是這樣讀的（#659）。
- A status, source or reason an imported record holds under a name this version does not know shows as “Unknown” or “Not reported” instead of breaking the list, and a report that masking made longer than a save allows still opens (#659). / 匯入的紀錄裡有這個版本不認得的狀態、來源或原因名稱時，顯示「未知」或「未提供」，不再讓清單壞掉；遮蔽後變得比儲存上限長的報告仍打得開（#659）。
- A stored JSON `null` now means “absent” everywhere. An imported `null` could stop the page that read it, or show a Knowledge item as contradicted or its convention as withdrawn (#659). / 保存的 JSON `null` 現在到處都只代表「沒有」。以前匯入的 `null` 可能讓讀它的畫面出錯，或把知識顯示成有矛盾、慣例已撤回（#659）。
- A Knowledge page section stored without its source Sessions reads as one without sources everywhere, and importing such a page again no longer counts as a conflict (#659). / 沒有來源工作清單的知識頁章節，現在到處都讀成沒有來源；同一頁再匯入一次也不再算衝突（#659）。
- A report whose stored content cannot be read now says so (409 `report_unreadable`) instead of “not found”, and a Knowledge history with an unusual field name no longer fails to load (#659). / 報告保存的內容讀不出來時，現在會直說（409 `report_unreadable`），不再說找不到；知識歷史遇到特殊的欄名也不再載入失敗（#659）。

## [1.7.36] - 2026-12-23

[繁體中文更新說明](docs/releases/1.7.36.md).

### Security

- Secret masking covers more of the text an Agent reports, by the same rules on writes, export, import and `db:redact`. After upgrading, run `pnpm db:redact` to clean up existing data (it previews; `pnpm db:redact --apply` writes).
- The HTTP server parses the request target in origin-form only.

### Changed

- A request target that does not start with a single `/`, including absolute-form `http://host/path`, is answered with 400 `invalid_input`, except for `OPTIONS`. A client that sends absolute-form must send the path instead.

## [1.7.35] - 2026-12-19

[繁體中文更新說明](docs/releases/1.7.35.md).

### Security

- The desktop App is built with Electron 45.8.2 (was 45.6.0), whose main process embeds Node.js 24.24.0, inside the supported range. In 1.7.34 the App's backend runtime was already 24.24.0, but the Electron main process still embedded 24.23.0. The runtime spike and the desktop smoke now pin the Electron that `apps/desktop` ships, and a test checks that they agree.

## [1.7.34] - 2026-12-18

[繁體中文更新說明](docs/releases/1.7.34.md).

### Security

- The supported Node.js range is now `>=24.24.0 <25 || >=26.15.1` (`engines.node`). The Node.js security releases of December 2026 fix 17 CVEs on the 24 line in 24.24.0 and a Critical JSON.parse memory corruption on the 26 line in 26.15.1 (CVE-2026-143945, https://nodejs.org/en/blog/vulnerability); its attack scenario is a minimal HTTP application, which Work Intelligence is. The desktop App's bundled runtime is Node.js 24.24.0 (SHA-256 values from the signed SHASUMS256.txt). The Electron the App is built with stays at 45.6.0 in this release, so the Node.js embedded in the App's Electron main process stays 24.23.0, below the range, until Electron 45.8.2 (embedding Node.js 24.24.0) ships in 1.7.35.
- Below the range, the HTTP server (`pnpm start`, the login service), the CLI and `service-cli`, the MCP server and its launcher, `pnpm bootstrap`, the standalone package and the hooks refuse to run, before a database opens or a port listens. There is no switch to skip the check. `pnpm check` and `pnpm service:status` also check the Node.js the installed login service is pinned to. After such a refusal the service runner writes the reason to the log once and waits instead of exiting, so launchd and systemd units written before 1.7.34 do not restart it every few seconds. A missing, blank or unreadable range is refused at every check, through the one function that decides.

### Removed

- **Breaking:** Node.js 22 and 25 are no longer supported (23 never was), and neither are 24.x below 24.24.0 and 26.x below 26.15.1. This removes a supported line in a patch release, which Semantic Versioning would call a major change; it is a deliberate exception to ship the security floor at once.

### Fixed

- The release gate judges the newest CI push run on main, not an older green one (#704).

### Changed

- All workflows pin `node-version` to 24.24.0 or 26.15.1 (a test requires each to be a lower bound of `engines.node`); the Electron cache key follows `apps/desktop/package.json`.
- The Node.js range is written once (`engines.node`); the three copies and two hand-written comparisons are gone, and a prerelease (`26.15.1-pre`) counts as older than its release.

After upgrading Node.js, run `pnpm service:install` again: the login service keeps the Node.js path it was installed with. No API, MCP or schema change (schema stays 46).

## [1.7.33] - 2026-12-15

[繁體中文更新說明](docs/releases/1.7.33.md).

### Security

- The web build tool Vite is upgraded from 8.3.8 to 8.4.2 for CVE-2026-140097 (GHSA-p4f5-76q4-ffq7), a remote code execution in the Vite dev server that is being exploited. The dev server wrote the module name of its `__vite-browser-external` and `__vite-optional-peer-dep` virtual modules into generated code without escaping, so a crafted request could run code in the dev server process when the server is reachable from the network. Some write-ups list 8.3.7 as fixed; the published 8.3.7 and 8.3.8 packages still contain the unescaped code, and 8.4.0 is the first 8.x release that escapes the names with `JSON.stringify`, the same change as 7.3.8. Installed users were not exposed: Vite is a development dependency, the App and `pnpm start` serve the built files and never start a Vite server, and `pnpm dev` binds the dev server to `127.0.0.1`. Developers who run the dev server from a checkout should update.

### Changed

- Development dependencies: eslint 10.17.0, eslint-plugin-vue 10.13.0, knip 6.50.0, @types/node 26.6.12, and `actions/setup-node` 7.2.0 in the workflows.
- The desktop App's Electron is upgraded from 45.5.0 to 45.6.0.

No API, MCP or schema change (schema stays 46).

## [1.7.32] - 2026-12-06

[繁體中文更新說明](docs/releases/1.7.32.md).

### Fixed

- Windows service and hook commands no longer rewrite or split paths with `%NAME%`, `&` or typographic apostrophes (#693). Four places wrote a path into a command line read by something other than the program it starts, and each looked correct in the preview and the config file. (1) Task Scheduler expands `%NAME%` in the Task XML `Arguments` and `WorkingDirectory` when the task starts, with no escape, and replaces `$(Arg0)`…`$(Arg32)` there when the task is started with parameters through its API (Windows CI saw `schtasks /Run`, which passes none, leave it as written; the logon trigger passes none either, so the same is inferred), so a checkout under `D:\work\%OS%\repo` ran `D:\work\Windows_NT\repo` (a missing folder, or another checkout or database). `pnpm service:install` now refuses, before writing any file or calling `schtasks`, a final `Arguments` string (which also holds the `WorkingDirectory`, the repository path) with two `%` that have no `\` or `/` between them (checked across arguments, since a pair can span two), `$(Arg` with a number and a closing `)` in any letter case or spacing (`$(Arg0)`, `$( arg 1 )`), or a character XML cannot hold (a control character, U+FFFE, U+FFFF or a lone surrogate, which made the written file invalid XML); the message names the path and the text. Only the exact `$(Arg0)`…`$(Arg32)` is described as replaced when the task is started with arguments; other spellings are described as possibly read as an argument variable. A `$(` with no closing `)`, such as `$(argentina`, still installs. The pnpm path is still written to the config, so it is still checked. Spaces, `&`, `^`, `!`, parentheses, apostrophes and a lone `%` (`D:\100%\repo`) still install. (2) The service runner started `pnpm.cmd` through PowerShell and cmd.exe, which split a pnpm path holding `&` (a user folder such as `Tom & Ann`) or spaces with parentheses. It now starts `scripts/start.mjs` with Node directly on every platform (`pnpm start` was only `node scripts/start.mjs`), with no shell between, and no longer imports `packages/shared/dist`. It still takes the same five arguments and ignores the pnpm path, so service configs written by 1.7.31 and earlier start without reinstalling once the checkout is updated and built, and the desktop App's legacy service detection keeps recognising them. The runner's log lines now say "Starting the server" and "The server stopped" instead of naming pnpm, the install preview names `node scripts/start.mjs` as the command. A service installed before 1.7.32 from a path with `%NAME%` may still be running from the expanded path, which `service:uninstall` cannot find; the troubleshooting guide now says to uninstall, sign out and back in, then move the folder and reinstall. (3) PowerShell ends a single-quoted string at U+0027 and at U+2018, U+2019, U+201A and U+201B, but only `'` was doubled, so a repository under `John’s` broke the runner lookup that `service:restart`, `service:install` and `service:uninstall` use to end the old server. A shared `powerShellSingleQuoted` doubles all five and is used there and by the folder picker. (4) A checkout install of the Agent hooks (`pnpm setup:agents`) on Windows wrote `node "<repo>\apps\mcp\dist\…js"` with no check, while the hook may be run by Git Bash, PowerShell or cmd.exe, which expand `$name`, backticks and `%NAME%` inside double quotes. The install preview now lists `hook-script-unsafe-characters` for a script path with `$`, a backtick, `%`, a double quote (`"`, or the typographic U+201C, U+201D and U+201E, at which PowerShell also ends a double-quoted string) or a control character, and `hook-script-not-drive-path` for one that does not start with `X:\` (Git Bash reads a UNC path's leading `\\` as one `\`); nothing is written. POSIX commands are single-quoted and unchanged, and uninstall still removes existing entries. On Windows the launcher check shares the same double-quote character set, so it now refuses `“ ” „` too, and still refuses `!`, `^` and `&` as well; a macOS or Linux launcher path is single-quoted, so `“ ” „` are not refused there. Windows CI (windows-latest) registers the generated Task XML unchanged, which `schtasks` accepts, then registers it with the trigger and principal swapped for an on-demand SYSTEM run (the Exec action as written, `conhost.exe --headless` included) and runs it against a fake runner: paths with spaces, `&`, parentheses, `@`, `^`, `!`, a lone `%` on each side of a separator, apostrophes and non-ASCII reach the runner unchanged; `%OS%` becomes `Windows_NT`; an undefined `%NAME%` is kept; `$(Arg0)` is kept when started by `schtasks /Run` and replaced by the parameter when started with one through the Task Scheduler API, while `$(ARG0)` is kept even then (one sample of another letter case; the install check still refuses other letter cases and spacing, since which spellings Task Scheduler accepts is not documented). The runner is started for real on all three platforms from a folder named `wi & (x) @y 100% ^z !q 'r ’s`, and Windows CI round-trips the five single-quote characters through the real PowerShell and shows `"`, `“`, `”` and `„` each ending a double-quoted string. Windows CI also hands the whole launcher hook command, with the App's shim and a fake runtime, to real shells: from `Work Intelligence 測試` it runs under `cmd /d /s /c`, `cmd /c`, Git Bash and PowerShell with `& `; from `wi (x) @y 'r ’s 中文` it runs under `cmd /d /s /c` and PowerShell with `& `, but not under `cmd /c` without `/s` or Git Bash, where cmd.exe strips the outer quotes of a path holding spaces with `(`, `)` or `@` and splits it at the first space (Git Bash starts a `.cmd` file through `cmd /c`); PowerShell without `&` is a parse error for any path. Both predate 1.7.32, are unchanged here and are tracked in #695; docs/agent-setup.md lists them as known issues. Not verified: whether the login `Run` registry value expands `%NAME%`, which Explorer reads at an interactive logon that CI does not have; the value is the App's executable path written by Electron, so only a Windows account name with a `%` pair could be affected. No API, MCP or schema change (schema stays 46).

## [1.7.31] - 2026-12-05

[繁體中文更新說明](docs/releases/1.7.31.md).

### Fixed

- The Linux login service unit loads again (#691). `pnpm service:install` wrote `WorkingDirectory="/path"`; systemd does not unquote that field, reads the value as a relative path and refuses the whole unit (`WorkingDirectory= path is not absolute`, `Unit configuration has fatal error`), so on every Linux path the unit was written but the service never started. Each unit field now has its own writer: `WorkingDirectory=` is written unquoted with `%` doubled; the `ExecStart` executable (Node.js) is quoted with `%` doubled and `$` kept single, because systemd does not expand variables in the executable; every later argument is quoted with `\`, `"`, `%` and `$` escaped (`$` becomes `$$`, through a replacer function: the old `.replaceAll("$", "$$")` wrote a single `$`, so a path such as `/home/a$HOME` was expanded by systemd). Paths systemd cannot represent are refused before any file is written, with a message naming the field: a Node.js path with `"`, `'`, a backslash or a control character; a repository path with a line break, leading or trailing whitespace or a trailing backslash; any other path with a line break. Linux CI now runs `systemd-analyze verify` on a generated unit whose paths hold spaces, `$` and `%`. The desktop App's legacy login service detection reads both the new unit and the quoted `WorkingDirectory` written up to 1.7.30, and no longer halves `$$` in the executable. Linux users should run `pnpm service:install` again after updating, and the product now says so: a unit systemd reports as `LoadState=bad-setting` or `error` has its own service state `invalid` ("installed, but the service config cannot be loaded") instead of `stopped`, so `pnpm service:status` and `pnpm check` point to `service:install`, `pnpm bootstrap` explains the rewrite and offers `service:install` instead of reminding to run `service:restart`, and `service:restart` (which never rewrites the config) refuses with exit code 1. `service:uninstall` and `service:restart` no longer generate unit contents, so a path the writer refuses can still be removed or restarted. Leading and trailing whitespace in the repository path is judged like systemd (ASCII space and tab only), so a trailing NBSP or ideographic space is accepted. Windows Task Scheduler's `%VAR%` expansion is not addressed here. API: `userService.state` in `GET /api/system/status` gains the value `invalid` (additive; existing values and fields unchanged). No MCP or schema change (schema stays 46).
- Tests no longer write into the checkout's `data/` folder (#690). The shared isolation setup removed `WORK_INTELLIGENCE_DB`, so code that resolves the database from the checkout (the CLI import staging folder `data/.work-intelligence-transfer/`, backups) used the real `data/` beside the user's database. The setup now points `WORK_INTELLIGENCE_DB` at the temp root, and the checkout's `data/` is fingerprinted recursively: in CI or with `WORK_INTELLIGENCE_ISOLATION_STRICT=1` any change fails the run, locally it prints one warning. Developer-only; nothing in an existing `data/` is removed.

## [1.7.30] - 2026-12-05

[繁體中文更新說明](docs/releases/1.7.30.md).

### Fixed

- Set up Agents no longer reports "Codex MCP 的安裝區塊已被修改" when Codex has only rewritten `~/.codex/config.toml` (#681). Setup treated what it wrote as one byte-exact block between two comment markers, so the reported file (start marker present, `command` and `args` exactly as written, a Codex-added `[marketplaces.…]` table after them, end marker gone) was a conflict and the whole plan, SKILL.md files included, wrote nothing. Codex rewrites the file with `toml_edit` and keeps neither the markers nor the quoting, array layout or key order. Setup now owns only the values of `mcp_servers.work-intelligence.command` and `.args`, compared after parsing: an absent value is added, the desired value is kept, the value setup last wrote is replaced in place (only that value's span; the whole file is re-parsed and must differ only in those keys, otherwise "無法安全改寫" and nothing is written), and any other value is a conflict naming the key. Every other key under the server (tool approvals as tables or dotted keys, `enabled`, `startup_timeout_sec`, `env`) is kept wherever it is. An unparseable `config.toml` is a conflict instead of getting a block appended. Without a record, both values count as absent only when the server is missing or holds nothing but Codex's `tools` approvals; a table with any other key (`enabled`, `env`, timeouts) and no `command` was written by hand and is a conflict naming the missing keys, never claimed (Codex itself writes `command` next to `enabled = false` when it disables a server). With a launcher target, `env.WORK_INTELLIGENCE_DB`, `env.WORK_INTELLIGENCE_HOME` or `env.WORK_INTELLIGENCE_CONFIG_DIR` under the server, with or without a record, is a conflict naming the variable: any of them makes the App's launcher skip the App database, which would split MCP from the hooks; a `url` server is a conflict naming `url`, and setup never adds `command`/`args` beside it. A `WORK_INTELLIGENCE_DB` the App wrote is the App's value, not a conflict, so setup removes only that key (and an `env` it empties) with the same span removal adoption uses, proven by re-parsing, and announces it. Ownership is decided from the record first: App 1.6.54–1.6.60 adoption wrote the value into the block the old `toml-block` record holds (1.7.29 kept both), and the migration keeps it as `expected.env.WORK_INTELLIGENCE_DB`, so the value stays the App's after the App's database moves (local copy, "use this database"), after the old file is deleted or offline, and when the desktop has no database setting; the key is dropped from the record once setup follows the App and the line is gone. Otherwise a value that is the App's current database file (file identity, absolute paths, a trailing separator ignored) is the App's too; the desktop App now passes its database to every setup plan (`appDatabasePath`, which replaces `adopt.databasePath`). The action text says which proof applied instead of claiming an old adoption wrote it. A different file, a relative path, `WORK_INTELLIGENCE_HOME` or `WORK_INTELLIGENCE_CONFIG_DIR` stays a conflict. Adoption ("改由桌面 App 管理") no longer takes over a Codex or Claude Code registration whose env sets `WORK_INTELLIGENCE_HOME` or `WORK_INTELLIGENCE_CONFIG_DIR`, so it never commits what the next setup refuses. A hand-written-entry conflict names missing keys as missing instead of "different". Uninstall and undo apply one removal rule: while every value still present is what setup wrote (a deleted value is missing, not changed), the whole server subtree goes, approvals and keys Codex added (`enabled`, `startup_timeout_sec`) included, because taking out only `command`/`args` would leave a server with no transport; otherwise it is kept and reported (undo reports needs-manual-repair). Removing a section keeps the blank lines after it unless a blank line already stays before it or the next section goes too, so undoing a fresh add after Codex appended a table gives back the pre-setup bytes plus Codex's addition. Undo restores the pre-setup bytes when `config.toml` is unchanged since setup; after a later edit it removes the server only if the journal backup shows none existed before setup, and otherwise reports needs-manual-repair instead of deleting what was there. The removal proof first requires the server path to be absent after re-parsing, so a server inside a root inline table (`mcp_servers = { work-intelligence = { … } }`) is reported as "無法安全移除" instead of passing as removed with the file unchanged. A byte order mark before the first line is kept and no longer makes a write unsafe, and integers above 2^53 parse (as bigint) in setup and inspection alike, which now share one TOML parse configuration. A hand-written direct registration is upgraded by replacing the `args` value, now also when a comment repeats its path. The markers are retired: no longer read, no longer written, and deleted only when setup rewrites the file anyway. The setup record stores `{ kind: "toml-keys", expected: { command, args, env?: { WORK_INTELLIGENCE_DB } } }` (an `env` with any other shape is refused as an unknown entry), and a record update keeps its `adopted` flag; a `toml-block` record from 1.7.29 and earlier is read by parsing its block and rewritten in the new format on the next write; one whose block does not parse is refused ("安裝紀錄的 Codex MCP 項目無法讀取") like any other unreadable entry, instead of being dropped, which would silently leave the registration behind on uninstall. An App of 1.7.29 or earlier reads the new record as an unknown entry and refuses to modify anything, so do not downgrade after running setup on 1.7.30. A conflict still blocks the whole plan; scoping it to its own unit is #682. No API, MCP or schema change (schema stays 46).

## [1.7.29] - 2026-12-05

[繁體中文更新說明](docs/releases/1.7.29.md).

### Fixed

- Redaction no longer drops parts of stored JSON, gives the same result on a second pass, and masks on write what export masked (#675). `redactJsonText` (portable export, import and `db:redact`) used to re-run every detector over the serialized document after the per-value pass and replace a match with one marker, so a private key whose `BEGIN` and `END` lines sat in different list entries, a PuTTY key, or a connection string whose `@` sat in a later value swallowed the keys and values between them: a work summary exported with only `outcomes`, `applies_to_json` paths merged into one, and `db:redact --apply` wrote the same loss into the database. Writing, meanwhile, masked each string on its own and missed all of these. Now one stored field (a text column, or one JSON column such as `details_json` or `work_summary_json`) is redacted as one document, the same way on write, export, import and `db:redact`: its strings are scanned both as decoded text joined by newlines and as the JSON text, a match is cut back to the strings it covers, and each covered string gets its own marker while key names, numbers and structure stay as written. A match never runs from one stored field into another (an event's `summary` and its `details_json` are separate fields). Stored JSON text is rewritten only in the strings that change; every other character, including numbers beyond double precision (`9007199254740993`, `1e400`), repeated keys and spacing, is copied as written. A value under a credential key (`password`, `token`, `secret`, `access_key`, `cookie` …, also with `_ . -` between letters such as `pass_word` or `api.key`) is masked whole when written, also when it spans several lines or is longer than 1 KiB; when the whole value is one known secret it keeps that secret's kind. A `[REDACTED:kind]` marker is one unit that a later match cannot cut or nest into, and `redactions.total` is now the number of new markers in the output: a private key split over three entries counts three. The one exception: when two keys of one object mask to the same marker, writing keeps the later property, so the count is one more than the markers stored (export keeps both keys where they were and reads back the same). Masking runs until nothing changes; a value that still changes in round 4 (a token prefix such as `-xoxb-` or `AIza-` repeated dozens of times) has each run of non-space characters holding a marker turned into one marker, so the rest of the value stays. Names are left as they are when a match only passes over them: JSON keys, Session ids, enum values (a verification `status`, a report presentation section), times and Knowledge page section headings. Which strings are names comes from each column's zod schema (`storedShapeOf` in the schema package; storage keeps the derived shapes as data in `STORED_JSON_SHAPES`, checked against the schemas by a test) and is the same on write, export, import and `db:redact`. A name is still masked when it holds a secret itself or a match starts or ends inside it, and only a value its schema accepts counts as a name. So a report whose blocks cite Sessions between a private key's header and footer still opens, updates and exports its presentation, Knowledge page sections keep distinct headings and their source Sessions, and a Knowledge audit snapshot keeps its ids, kind, status and times; the report presentation read now masks each stored field of the report on its own. Every string of an architecture diagram is still its own text; a label or description that masking makes longer than its limit (200 and 1,000) keeps its start and turns the tail into one marker instead of being cut mid-marker, which raised `redaction_count` on every export and import round trip; a node source whose path is masked is dropped. A work summary merged by a `patch` update and the before/after snapshots of the Knowledge audit are masked as the stored documents they are. Differences from 1.7.28. Masked on write now, as 1.7.28 masked them on export, import and `db:redact --apply`: a private key's `BEGIN` and `END` in strings of the same level (entries of one list, sibling fields, report blocks, Knowledge page sections); a connection string's password and `@` in two values of the same level, including a value ending in `scheme://host:port` followed by a value with `@` before a space or `/` (`{"url":"http://localhost:5173","email":"user@example.com"}` keeps both keys but masks the port and the name before `@`); connection strings, URL parameters and Azure keys folded across a line break inside one string; and, in a JSON field, a `Cookie:` line with no `=` followed by lines with `=`, masked to the end of the string. Masked now where 1.7.28 masked neither on write nor on export: a private key's header and footer in strings at different levels (an event's `{"result":{"lines":[…]},"followup":[…]}`, a verification's `summary` and `gaps`, a Knowledge snapshot's `title` and `appliesTo`) masks the text strings between them, where 1.7.28 export gave up on the whole document and kept the plain text (to quote the two lines, write them in one string, or not with all five dashes); in a JSON field, the lines after a masked `Cookie: name=value` up to the end of the string (a text field still masks only that line); `http://localhost:5173` at the end of a string and `@` in a later string at another level; a value under a credential key whatever its length or line breaks; a key that holds a secret; an architecture diagram tail past its limit; and the repeated token prefix above. Kept now where 1.7.28 export deleted them with the structure around a cross-string match: keys, ids, statuses, times, section headings, numbers and text no rule recognises; 1.7.28 deleted them, it did not recognise them as secrets. What this release guarantees is that every secret 1.7.28 recognised is still masked on write, export, import, `db:redact` and text fields. Still not masked, in this and every earlier version: a `<private>` block whose tags sit in different strings; a key and its value in separate strings (`{"name":"password","value":…}`, `["--password", …]`, `["PASSWORD=", …]`, `[["Authorization", "Bearer …"]]`); and a secret split so that its middle sits alone in a key or a name (an id or a section heading), which 1.7.28 writing also kept. Values written as a `Date` or an object with its own `toJSON` are handled as 1.7.28 handled them (no write path passes one), and plain text that 1.7.28 and earlier wrote into the search index has not been checked. Narrowing the over-masking above, deciding the masking unit from the schema for every field, and old plain text in the search index are left for #659 Phase 3. A truncated diagram label or description no longer splits a surrogate pair. Exports that already lost parts, and databases that ran `db:redact --apply` or imported such an export, cannot be repaired automatically; databases written before this version still hold plain values under credential keys and split private keys until `db:redact` runs. No API, MCP or schema change (schema stays 46).

## [1.7.28] - 2026-12-02

[繁體中文更新說明](docs/releases/1.7.28.md).

### Fixed

- The Web Knowledge list now shows when a record's staleness check did not finish (#641). Records with `stalenessUnchecked` (the match budget ran out, or an `appliesTo` entry was skipped) looked exactly like records that were checked and unchanged, so they read as still valid. They now carry a **Staleness not checked** label (attention tone) in the place of **Possibly stale**, with a visible explanation, and the list shows a notice counting such records on the current page; a record that is also possibly stale shows only **Possibly stale**, and archived records show it too. No API, MCP or schema change (schema stays 46); there is no filter or cross-page count for it.

## [1.7.27] - 2026-12-02

[繁體中文更新說明](docs/releases/1.7.27.md).

### Added

- Possibly stale Knowledge now says which later Sessions changed a path it names (#530). `possiblyStale` adds `directSessions` (later Sessions that changed a path the title, body or references mention, or a plain `appliesTo` path) and `areaSessions` (the rest of `sessionCount`, which only changed other covered files); Agent review items carry both counts in `doubt.possiblyStale` and mark each `laterSessions` entry with `scope: "direct" | "area"`; the expanded Web Knowledge row lists the two groups. They are labels only: a separate match budget computes them after flagging, so which Knowledge is flagged, its `reason`, `sessionCount`, `stalenessUnchecked` and the finalize `knowledgeToReview` hints are unchanged, and a spent label budget only omits the counts and skips the cache. A replay of past confirm, supersede and archive verdicts on a copy of real data found the split does not tell stale from valid Knowledge (direct later Sessions: 50% of confirmed, 58% of superseded), so it is never used to rank or flag; see `docs/experiments/knowledge-staleness-replay.md`. `tools/list` is unchanged and the schema stays 46.

## [1.7.26] - 2026-12-02

[繁體中文更新說明](docs/releases/1.7.26.md).

### Changed

- Knowledge page split guidance now says a split is only for a save that was refused (#642). Near the limits (11 sections or 7,200 characters) reads and saves add `size` and `splitSuggestion`, and the `splitWith` sentence, the `work_save_knowledge_page` contract note and the Knowledge reference read as if every such response called for a split, so Agents moved still-fitting sections to custom pages. All of them now say that near the limit is only a hint: while saves succeed the page is kept; only when a save is refused for size and removing outdated text is not enough does the Agent ask the user before moving sections to a custom page. The rules for when `splitSuggestion` appears and the limits themselves are unchanged; `tools/list` is unchanged and the schema stays 46.

## [1.7.25] - 2026-12-02

[繁體中文更新說明](docs/releases/1.7.25.md).

### Fixed

- A misspelled or guessed operation name now gets a short `UNKNOWN_OPERATION` answer instead of a ~1,700-character validation error listing all 55 operations (#634). The dispatcher schema parsed `operation` against every registered name, so the MCP SDK rejected unknown names before the handler ran. It now parses any string (the advertised `enum` and the `tools/list` output stay byte-identical) and the handler replies with up to 3 `suggestions` from the same dispatcher (edit distance of 3 or less, else at least 2 shared name tokens, or one when it is half of a two-token name), or names the other dispatcher when only its operation is close, plus the `work-intelligence://agent/tool-contracts` index. The name is echoed only when it is at most 64 characters of letters, digits, `_` and `-`, and the response stays within 400 characters. The wrong-dispatcher answer is unchanged. The edit-distance helper moved from the Knowledge page service to `@work-intelligence/shared`.

## [1.7.24] - 2026-12-02

[繁體中文更新說明](docs/releases/1.7.24.md).

### Fixed

- Attention now examines every active Knowledge record instead of the 200 most recently updated ones (#633). The Knowledge source was `searchKnowledge({ pageSize: 200 })`, ordered by `updated_at`, so the records least recently touched, which are the most likely to be stale, were never looked at, and without a project the 200 were shared by all projects. `KnowledgeService.inDoubt(projectId?)` now reads the active Knowledge of tracked projects that has `appliesTo` or a pending review in one query without `body`, builds one later-change index per project with one shared budget (the existing staleness unit limits), and returns the in-doubt records with `available` (active Knowledge in scope) and `unchecked` (records whose staleness the budget could not decide). Attention and Agent review use the same result, so both list the same Knowledge. Coverage is `examined = available - unchecked`; with any unchecked record the group is `partial` with `total: null` instead of `complete`, which also fixes records whose budget ran out being silently left out of a `complete` answer. A complete result is cached per scope by data revision and is not subject to the 512-record staleness cache limit; an incomplete one is never cached. Hiding or snoozing a Knowledge reminder judges only that record inside the write lock instead of recomputing the whole window, and works for records that used to fall outside it. New benchmark `getAttention (600 Knowledge with appliesTo × 5,000 Sessions, cache miss after a write)` (local p90 84 ms, limit 250 ms). No schema change (schema stays 46), no migration, and no change to which Knowledge counts as possibly stale (#530).

## [1.7.23] - 2026-12-02

[繁體中文更新說明](docs/releases/1.7.23.md).

### Fixed

- A closeout write no longer becomes the start time and Git base of the next piece of work (#622). The MCP server kept the first call carrying `projectRoot` after a save as the next segment start, reads and writes alike, so a `work_record_knowledge` (for example with `supersedesId`) made right after finishing task A became task B's observed `startedAt` and `segmentBase` HEAD commit even when B began 36 minutes later after a break. Only `work_get_context`, `work_recall`, `work_search`, `work_get_file_history` and `work_get_project_status` open a segment now (`SEGMENT_OPENING_TOOLS` / `opensSegment` in `apps/mcp/src/segment-observer.ts`); writes and Knowledge search, Knowledge page context, list and report reads never do. The HEAD commit is read when the opening read creates the entry. An Agent that starts with a write gets a start record without an observed `startedAt` or `segmentBase`; completing it falls back to the start record's own time. A table test over every registered operation forces an explicit opens / does not open decision for new operations. Limits: an opening read made right after a save and before a break still opens the segment early, and a merge made after a correct base can still mislabel file statuses. No idle-time threshold, no schema change (schema stays 46) and no migration.

## [1.7.22] - 2026-12-02

[繁體中文更新說明](docs/releases/1.7.22.md).

### Fixed

- Start records (a Session saved with `verification.status: "in_progress"` and later completed in place with the same `idempotencyKey`) are no longer reported as completed work (#606). Reports filtered only by `completed_at`, so a day whose only Session was a start record reported "完成 1 個 Session", one time slot, and `totals.verification.in_progress: 1`. The report totals, per-project counts, events, verification split, previous-period comparison, trends, time slots, the Session list, the spanning lists, the report synthesis request source snapshot (`listReportIds`) and the Agent autonomous decision counts now exclude Sessions whose verification is `in_progress`; a missing or unparseable verification counts as not in progress. The filter is applied in SQL, so the 200-Session list and its truncation flags stay accurate. `WorkReport.inProgress` (`{ total, sessions }`, up to 20 Sessions, same period and project scope, voided Sessions excluded) lists them separately; `totals.verification.in_progress` stays but is always 0, and the "Verification 進行中" risk entry is gone. `periodSummary` appends "另有 N 筆進行中的工作記錄，未計入完成。" when `inProgress.total` is above 0. The Markdown export has an "進行中（未計入完成）" section and no longer has the "In progress" verification row, the Agent view passes `inProgress` through, and the Web report adds an "進行中（未計入完成）" group next to the cross-period work and reads the dashboard in-progress counts from `inProgress.total`. A report synthesis request saved before this change keeps its stored `source_session_ids_json`, but `work_get_report_context` and `work_save_report_summary` now treat a source as unavailable while it is in progress, or when it was completed in place after the request (`completed_at` and `updated_at` both later than `requested_at`); it appears in `coverage.unavailableSessions` and truncation, and a summary can no longer cite it. Limit: completing a start record with `work_update_session_metadata` without `completedAtNow` keeps `completed_at` at the start time, so it counts on the start day. No schema change (schema stays 46) and no migration.

## [1.7.21] - 2026-12-01

[繁體中文更新說明](docs/releases/1.7.21.md).

### Fixed

- Opening the same database from the App (Web) and an Agent's MCP at the same moment after an upgrade no longer writes one pre-migration backup per process (#618). Each process wrote its own `pre-migration-vN-…` copy (the second one as `…-2.sqlite`), and these copies share the 3-file retention with manual, pre-delete and maintenance backups, so with three processes the three slots could all hold the same snapshot and the user's earlier restore points were silently deleted while the backup list still showed three files. The pre-migration backup is now written inside the migration's write lock, from a short-lived read-only connection: the process that wins the lock writes the only backup, and a process that waited re-checks and finds the database current, so it writes none. A waiting process now waits up to 30 seconds for the lock while a migration is pending (the usual limit stays 5 seconds) and still answers `DATABASE_BUSY` after that; a failed backup still stops the upgrade with `DATABASE_MIGRATION_BACKUP_FAILED`, leaves the schema unchanged and releases the lock. No schema change (schema stays 46) and no migration. Existing duplicate `…-2.sqlite` pre-migration backups are not removed automatically; delete the extra copies in the App under 「專案 → 資料備份」 with the 「刪除備份」 button on each row.

## [1.7.20] - 2026-12-01

[繁體中文更新說明](docs/releases/1.7.20.md).

### Fixed

- A Knowledge page no longer misses Sessions that reach this machine late. A page recorded its review progress only as a completion-time cursor, so a Session imported from another machine or backfilled later, with a completion time before the cursor, was never offered: the page stayed "fresh" and a review-only read returned `none`. Each Session now records the local data revision at which it first arrived (`sessions.receipt_revision`) and each page records the revision it reviewed (`knowledge_pages.reviewed_through_revision`); a Session that arrived after that revision, completed before the cursor and maps to a page section by the existing link and shared-file rules is listed first with `reasons: ["late"]` (sections carry `lateSessionIds`) and counts in `newSessionCount`. The review token carries the revision at read time, and saving or `work_mark_knowledge_page_checked` (which now also accepts `reviewToken`, with `throughSessionId` optional) advances it only that far, so an import between the read and the save, or a truncated read, never marks an unlisted Session as reviewed. Unrelated old Sessions, voided Sessions and other projects never appear. Schema version 46 (migration `session-receipt-revision`) adds the two local-only columns and a partial index; existing Sessions and pages start at 0 so nothing floods after the upgrade, and the columns are never exported or part of the import plan.
- Completing a start record with its `nextSteps` cleared no longer contradicts itself when `resolvedOutstandingItemIds` lists the start record's items. Before, the `nextSteps` sync closed those items as `not_needed` first, so the receipt warned `not_pending` with "left unchanged" for items that had already changed, and finished work showed as `not_needed` instead of `completed`. `work_finalize_session` now applies `resolvedOutstandingItemIds` and `supersededOutstandingItemIds` before the `nextSteps` sync: listed own items become `completed` with this Session as the actor, unlisted removed items stay `not_needed`, and items held by a cleanup request stay `pending` with `held_by_cleanup`. A similar new nextStep next to a listed or superseded old item now creates a new pending item instead of being closed with it. The receipt adds `nextStepsRewrite: { notNeededIds, message }` only when the finalize closed the Session's own items, whether dropped from `nextSteps` or listed in `supersededOutstandingItemIds`; `supersededOutstandingItemIds` in the receipt lists only other Sessions' items, and an idempotent retry returns the same fields as the first call. Existing `not_needed` items are not rewritten. This change needs no migration of its own.

### Changed

- Outstanding cleanup now accepts a Session completed after the request as evidence. Before, evidence had to be completed and created no later than the request's `requestedAt`, so work done after opening the request (for example publishing a release that proves an item done) was rejected as `invalid_evidence`, and the only way out was to mark every item examined and close the item with `work_resolve_outstanding_items`, which left no link to the request in the audit trail. Evidence must still be in the same project, nonvoided, finalized, completed, strictly later than the item's source and not dated in the future, and is rechecked in the submit transaction. The context's paged Session list keeps the `requestedAt` bound so paging totals stay stable; page 1 adds `completedAfterRequest` (total and up to 10 pointers with only id, title and completedAt, inside the 24,000-character budget). `invalid_evidence` keeps `itemIds` and adds `evidenceIssues: [{ itemId, sessionId, code }]` with `not_found_or_other_project`, `voided`, `not_finalized`, `not_completed`, `not_later_than_source` or `completed_in_future`, and the `held_by_cleanup` warning from `work_resolve_outstanding_items` and finalize now carries the request id and a next step. One invalid item still rejects the whole batch without writes, and same-key retries behave as before. This change needs no migration of its own.
- MCP operations are easier to call correctly without trial and error. The operation index (`work-intelligence://agent/tool-contracts`) now lists every operation as `operation [dispatcher] req: required keys`, generated from the registered operations instead of written by hand (the dispatcher is shortened, with a legend in the index, and optional keys stay in each operation's contract, so the index keeps its size budget). `idempotencyKey` is now optional on request operations (`work_request_outstanding_cleanup`, `work_request_agent_review`, `work_request_knowledge_candidates`; the server generates one when it is left out) and stays required on submit operations. An unknown argument now lists the keys the operation accepts and names the likely intended key for `projectId`, `sessionId`, `id`, `kind` and `verdict` (for example "use `status`"). `work_list_outstanding_cleanup_requests` accepts `projectRoot` as a policy-gated filter. `work_resolve_outstanding_items` reports which argument was not found and asks for a full id when it receives a short prefix; prefixes are still not resolved. The docs state that the cleanup verdict field is `status` and explain the deliberate differences (`projectRoot` instead of `projectId`, `itemKind` plus `itemId` in Agent review, context operations that start processing). Tests enumerate every operation to check the key rule and compare the dispatcher tables in `docs/mcp-tools.md` with the registry.

### Tests

- The late-Session test for a Session tied with the page cursor no longer depends on random ids. It drew new Sessions until one sorted before the cursor and failed when the cursor's id happened to be small; it now imports the tied Session with a fixed low id.

## [1.7.19] - 2026-12-01

[繁體中文更新說明](docs/releases/1.7.19.md).

### Fixed

- A second start record no longer inherits the first one's start time. Before, writing the start record of one piece of work while an earlier start record was still open gave it the earlier work's "server observed" start time, so durations in reports, usage and the timeline came out too long and looked trustworthy. A start record now claims the segment it was written in: the next piece of work starts at the first MCP call after it, with nothing observed when there was no call, and its changed files are compared against its own starting commit (kept on the start record and removed on completion, so it also survives an MCP reconnect). Completing the first piece of work, a completion without a start record, and start records written before this fix behave as before, and an explicit `startedAt` still wins. No schema change (schema stays 45).
- Report trends and the daily time slots no longer show 0 for earlier days when a period has more than 200 Sessions. They were counted from the newest 200 Session rows only, so with 202 Sessions in a period, two early Sessions made a day show 0 while the total still said 202. Trends (day and month buckets) and a new `timeSlots` field (the six four-hour slots of a day report) are now counted from every Session of the period, with the same project, tracked, voided and date filters as the totals, and bucketed with the same local calendar date. Bucket sums equal the totals. Listed details (Sessions, risks, decisions, evidence) still stop at the newest 200; the report page and the Markdown export now say "Session details: showing N of M" (顯示 N／共 M) when they do. The Web daily view reads the slots from the report instead of computing them from the listed Sessions. The report JSON gains `timeSlots`; the field is additive and there is no report contract version to bump. No schema change (schema stays 45).

## [1.7.18] - 2026-12-01

[繁體中文更新說明](docs/releases/1.7.18.md).

### Fixed

- Importing a Knowledge page from another machine with "newer wins" now keeps the page body and its history in step. Before, a machine that had only filed a later update request could make its older body win, so the page showed a version number whose text did not match that version in the history. The body (sections, sources and version number) now follows the newest history version after the versions are renumbered by creation time, while the pending update request and the checked-through marker merge on their own: the later update request is kept, and an older body never wins because of it. If two versions have the same creation time but different text, or a time cannot be read, the order cannot be proven, so the page keeps its local body and the import reports a conflict. Importing a file through the file-streaming path now orders page versions by their creation time like the whole-file path does, instead of by id. Re-importing the same file now gives no additions, updates or conflicts and writes nothing: a history version already stored is recognised even though its version number was reassigned, and a real content difference on the same id is still reported. No schema change (schema stays 45).
- Confirming a staged Web import could write something other than the preview you confirmed. If another import wrote the same Session after you previewed, "1 addition" silently became "1 update" and the import answered 200. Every import preview now returns a `planDigest` of the plan it shows (each row's table, id and action, the local row's version for rows that are not additions, the source file, the strategy, the chosen project and the path remaps), and the import takes an optional `expectedPlanDigest`. The digest is checked again under the write lock against the plan that will actually be written; when it differs, nothing is written, no pre-import snapshot is made, the staged file is kept and the API answers 409 `import_plan_changed`. Equal counts over different rows, and an update whose local row changed after the preview, count as a changed plan, while a change in an unrelated project does not. The Web sends the digest of the preview on screen, and on `import_plan_changed` keeps your choices, refreshes the preview and asks you to confirm again. Callers that send no `expectedPlanDigest`, such as `pnpm db:import`, behave as before. No schema change (schema stays 45).

### Tests

- Packaged smoke cleanup on Windows now ends a browser the App opened even when it reuses the process id of a dead ancestor of the test. The walk up the test's own ancestors stops at the first process created more than a second after any process below it, so a new Edge window is no longer protected as an ancestor, its crash handler no longer holds the sandbox folder, and removing the sandbox no longer fails with `EPERM`. The second of allowance covers macOS and Linux, where start times come from whole seconds of elapsed time. The Firefox background-task check uses the same walk.
- End-to-end tests that look up a project row now scroll the virtual project list until the row is rendered, so they no longer fail when other specs sharing the database push the row outside the viewport. The architecture reader test waits for the panel to finish resizing before checking its width.

## [1.7.17] - 2026-12-01

[繁體中文更新說明](docs/releases/1.7.17.md).

### Fixed

- Report block editor: a slow "Load latest text to compare" response no longer rewrites a later edit. If the editor was cancelled and the same or another section was opened before the response arrived, the new draft, its error and its save action are left as they are, so the primary action stays "Save changes" and never applies the draft with the old comparison's revision. A request from an earlier edit no longer clears the new edit's loading state or shows a load error in it. The normal flow is unchanged: after a 409 the comparison read by the same edit still switches the action to applying the draft on that latest revision, and the server still checks the revision. No schema change (schema stays 45).
- Confirmation dialogs now open above any dialog that raised them. Cancelling a report block edit with unsaved changes showed the discard confirmation behind the editor, so neither "Discard" nor "Keep editing" could be clicked and the editor could not be closed without reloading the page. Confirmations raised from side panels were not affected.

## [1.7.16] - 2026-12-01

[繁體中文更新說明](docs/releases/1.7.16.md).

### Fixed

- Completing a start record (`work_finalize_session` with `verification.status: "in_progress"`, then the same `idempotencyKey`) no longer loses the time the start record was written. When the start record has no `startedAt` and the completing call has neither `startedAt` nor `completedAt`, the start record's own time (the earlier of its creation time and stored completion time) is now a start candidate beside `events` and the MCP server observation, and the earliest wins, with the same limits (not after `completedAt`, at most 7 days before it). Before, only the server observation was used, which could be much later, and a completion with no other MCP call in between had no `startedAt` at all. The start is stored with source `server_observed` and a `note` event (`details: { field: "startedAt", source: "server_observed", tool: "start_record" }`). Re-saving a still `in_progress` start record gets the start the same way. A reported `startedAt`, a backfill with `completedAt`, a start the start record already stored, and Sessions that are not start records behave as before. No schema change (schema stays 45).

## [1.7.15] - 2026-12-01

[繁體中文更新說明](docs/releases/1.7.15.md).

### Fixed

- Knowledge page editor: a slow "View latest version" response no longer rewrites a later edit. If the editor was cancelled and reopened before the response arrived, the reopened draft, its notice and its save base are left as they are, so the first save no longer ends in a version conflict. A request from an earlier edit no longer clears the new edit's loading state or shows a load error in it, and the reopened editor can send its own request at once.

## [1.7.14] - 2026-12-01

[繁體中文更新說明](docs/releases/1.7.14.md).

### Changed

- `work_get_context` lists a Session's title and completion time once in `recentDecisions`: only the first decision of each Session carries `sessionTitle` and `completedAt`, as `relevant.decisions` already did. With a focus, decisions already shown in `relevant.decisions` are still left out, and the first remaining decision of that Session carries the title again. Without a focus, the characters this saves come off the context budget (15,800, down to a floor of 15,000), so the freed space is not refilled; when every Session holds one decision nothing is saved and the context keeps exactly what it kept before. The MCP and REST caps are unchanged (16,000, 16,700 with conventions). On a read-only copy of real data with the budget fixed at 15,000, all 8 tracked projects kept at least the same Sessions, decisions, Knowledge, open items and pages as before, and the average response without a focus fell from 14,430 to 13,640 characters (-5.5%); the budget now never goes below that, so the reduction is at most that much. Responses with a focus are unchanged (9,800).

### Security

- `cross-spawn`, used by the MCP SDK, moves from 7.0.6 to 7.1.2 to fix command injection when spawning batch files on Windows (GHSA-ghv9-86vm-4v8m). No schema change (schema stays 45).

## [1.7.13] - 2026-12-01

[繁體中文更新說明](docs/releases/1.7.13.md).

### Fixed

- Saving a report summary whose block cites a Session missing from the top-level `sourceSessionIds` is now refused before anything is written, instead of saving a report that then could not be opened or exported (#550). The save returns `report_summary_sources_incomplete` with each offending block (`section`, 0-based `blockIndex`, `missingSessionIds`); the request stays usable and any current summary stays current, so the Agent can add the ids (or drop them from the block) and resend with the same request. Before, resending a corrected payload only returned the broken report as a duplicate. A top-level list larger than the block citations stays legal, and voided or untracked sources are still refused as before. A report saved inconsistent earlier can be replaced by synthesizing the same range again with a new request. No schema change (schema stays 45).

## [1.7.12] - 2026-12-01

[繁體中文更新說明](docs/releases/1.7.12.md).

### Fixed

- Agent usage now counts Codex rollouts that Codex compressed to `.jsonl.zst` (#557). Project source discovery and folder scans only accepted `.jsonl`, so compressed conversations silently dropped out of the Usage page, `usage` and `usage:report`. Archives are now streamed through Zstandard decompression (never fully into memory, still honouring cancel and deadlines); a rollout present as both a plain file and an archive while Codex compresses it is counted once, and fork linking works whichever side is compressed. A truncated or corrupt archive no longer counts as zero usage: the rest of the scan is kept, the archive is not cached so the next scan retries it, and the report, the CLI and the Usage page say how many archives could not be fully read (new `unreadableFiles` in the usage scan response). No schema change (schema stays 45).

## [1.7.11] - 2026-12-01

[繁體中文更新說明](docs/releases/1.7.11.md).

### Fixed

- A saved report that cites more than 200 Sessions can now be opened in its presented form, have its presentation changed and be exported as Markdown (#549). Saving accepted up to 10,000 sources, but the presentation service refused anything over 200 before checking the sources, and REST answered 404 as if the report did not exist; a monthly report for a busy project could already pass 200. Both paths now share one limit (10,000 top-level sources, 100 per section) defined in `@work-intelligence/core`. A voided or untracked source still makes reading and exporting refuse as before. No schema change (schema stays 45).

## [1.7.10] - 2026-11-30

[繁體中文更新說明](docs/releases/1.7.10.md).

### Fixed

- Importing a project from another computer no longer reports a conflict for a Session's decisions when that Session was updated again on one computer and gained or lost decisions there (#554). 1.7.9 let decisions that differ only in content follow their Session only when both computers held the same decisions in the same places; a decision both computers hold now follows its Session (kept local or updated from the file) also when the other side has added or dropped decisions around it. A decision whose review is newer on one side still keeps the newer review. No schema change (schema stays 45).

## [1.7.9] - 2026-11-30

[繁體中文更新說明](docs/releases/1.7.9.md).

### Fixed

- Updating a Session's work summary again with decisions given as plain text no longer resets their recorded origin (`user_requested` or `agent_autonomous`) to `unspecified`; a decision matched to an earlier one by its text keeps that origin, and an explicitly given origin still replaces it (#554). Rows already reset are not restored.
- Importing a project from another computer no longer reports a conflict for a Session's decisions that sit in the same places on both computers and differ only in content (such as the origin above). They now follow their Session: they stay local when the Session stays local, and are updated when the Session is updated from the file. A decision whose review is newer on one side still keeps the newer review (#554). No schema change (schema stays 45).

## [1.7.8] - 2026-11-30

[繁體中文更新說明](docs/releases/1.7.8.md).

### Fixed

- After an upgrade that includes a database migration, opening the database from the desktop App (or Web service) and the Agent's MCP at the same moment no longer leaves one of them failing with `DATABASE_MIGRATION_BACKUP_FAILED` until it is restarted (#547). Both processes named their pre-migration backup with the same second-resolution timestamp, so the second one found the file already there and stopped. A backup whose name is taken is now published under the next sequence number (`…-2.sqlite`) from the same verified copy, and a process whose backup failed opens the database normally when another process has already finished the migration. A backup directory that cannot be written, a full disk or a failed verification still stops before migrating. No schema change (schema stays 45).

## [1.7.7] - 2026-11-30

[繁體中文更新說明](docs/releases/1.7.7.md).

### Fixed

- Agent search, recall and the related Knowledge in the start-of-work context now tell C++, C# and F# apart (#540). The tokenizer kept only letters and digits, so these names became zero tokens both in the index and in queries: searching for the name alone found nothing, and `C# compiler` was treated as `compiler` alone and could rank another language first with high confidence. The three names are now indexed and queried as their own terms, so `C++ compiler` against a record that only mentions `C# compiler` no longer counts as a full match. Schema 45 (`search-symbol-language-tokens`) marks every Session and Knowledge entry for re-indexing; the index is rebuilt once at the first search after the upgrade. Camel case, snake case, Chinese two-character words and symbol-only queries are tokenized as before.

## [1.7.6] - 2026-11-30

[繁體中文更新說明](docs/releases/1.7.6.md).

### Fixed

- Saving a Knowledge page edit after someone else saved a newer version no longer leaves the user with only an error (#538). The editor now offers 「查看最新版」, which merges the draft onto the latest version section by section. Changes to different sections or fields are combined automatically, and a field changed on both sides shows the latest text below the user's text with 「保留我的」 and 「使用最新版」; saving stays disabled until every conflict is settled. Sections added in the latest version are tagged 「來自第 N 版」. 「還原我的草稿」 undoes the merge, and 「複製草稿」 copies the draft (or shows it in a text box when the clipboard is unavailable). When sections cannot be matched, for example when headings repeat, the draft is left unchanged. Web only: no schema change (schema stays 44) and no MCP or REST change.

## [1.7.5] - 2026-11-30

[繁體中文更新說明](docs/releases/1.7.5.md).

### Fixed

- 「與上一版比較」 on a Knowledge page no longer reports 「內容與第 N 版完全相同。」 when only the page title changed or sections were reordered (#537). The comparison only paired sections by heading. It now shows the title change (「頁名：A → B」), marks the smallest set of moved sections as 「已移動」 (adding a section at the top does not mark the others), and lists the previous and current heading order as numbered lists when the order changed. When headings repeat, it states that the order changed without naming a section. Web only: no schema change (schema stays 44) and no MCP or REST change.

## [1.7.4] - 2026-11-30

[繁體中文更新說明](docs/releases/1.7.4.md).

### Fixed

- Importing an older export file with the default 「較新者優先」 strategy no longer voids again Evidence and Session diagrams that were restored locally, and no longer keeps stale void state (#536). Voiding or restoring them had no time of its own, so the import could only compare the record's other timestamps. Each Evidence and diagram now stores `state_changed_at`, and the import keeps the side with the newer state change. When an old-format file cannot show which side is newer, the local state is kept and the item is reported as a conflict with the reason 「無法判斷作廢與還原的先後，保留本機狀態。」.

### Changed

- Schema 44 (migration `void-state-changed-at`) adds `state_changed_at` to Evidence and diagrams and backfills it: Evidence from its latest void audit event, or its captured time when it has none; diagrams from `voided_at`. The migration does not change the data revision. A backup is made automatically before it runs, as with earlier migrations. `docs/user-guide.md`, `docs/troubleshooting.md` and `docs/rest-api.md` describe the new conflict reason.

## [1.7.3] - 2026-11-30

[繁體中文更新說明](docs/releases/1.7.3.md).

### Added

- `work_finalize_session` accepts `baselineReEditedFiles`: baseline paths the Agent edited again with its own tool calls. When the start record (`in_progress`) carries `baselineChangedFiles`, MCP stores a fingerprint of those paths (Git index entry and a sha256 of the working-tree bytes, plus a hash of the worktree identity; no contents or absolute paths). At completion a claimed path stays in the Session only when the fingerprint shows a change in the same worktree and no overlapping Session lists the same path. Everything else is excluded as before. The fingerprint is deleted at completion and replaced by a hash-free outcome note; the receipt reports `baselineChangedFiles: { excluded, reattributed }`. Callers that do not send the field get the old result. No schema change.

## [1.7.2] - 2026-11-30

[繁體中文更新說明](docs/releases/1.7.2.md).

### Fixed

- Importing an export file no longer reports every outstanding-item audit event that came from a cleanup proposal as a conflict ("清理稽核事件必須對應已接受且狀態一致的提案。"). File imports plan from reduced rows, and those rows left out the event's `source`, so the check that the event came from the Web or an Agent always failed, even when both machines held the same accepted proposal. Re-importing a file that holds the skipped events now adds them. No schema change.

## [1.7.1] - 2026-11-30

[繁體中文更新說明](docs/releases/1.7.1.md).

### Fixed

- Codex usage no longer changes with the order in which rollouts are scanned. A forked conversation replays its parent's history; the replayed totals are now removed after every file is read, so comparing two projects on the usage page or in `pnpm usage:report` gives the same totals, per-day split and 5-hour block whichever project comes first. Before, a child read before its parent counted the parent's history again.
- A spawned child's own request is kept even when its cumulative totals match its parent's: only the leading stretch of the child whose totals the parent reached before the fork, and whose response ids (when present) are the parent's, counts as replay.
- With a start time set, a parent rollout last written before it is still read for its totals, so a fork of an older conversation no longer counts the replayed history on the child's day.

### Notes

- Rollouts without response ids cannot tell a replayed total from an independent request with the same totals reached before the fork; such a request is treated as replay. No schema change.

## [1.7.0] - 2026-11-29

[繁體中文更新說明](docs/releases/1.7.0.md).

### Added

- A Session's verification can list what was not verified (`verification.gaps`, up to 10 items of 300 characters), allowed only with status passed or failed. A passed Session with gaps is shown as Partially verified on Work history rows and Session details, which also list the gaps; the Session editor edits them one per line. The day summary on Work history no longer says all passed when some passed Sessions are partial.
- Work reports count partially verified Sessions under passed (`totals.passedWithGaps`) and list them as a verification risk.
- The finalize receipt adds `verificationGapsHint` when gaps are recorded without next steps, or when a passed Session's verification text mentions unrun or unverified work but lists no gaps.

### Documentation

- Both READMEs are reorganized: the three-step first Session now follows the download section, "How it works" answers one question per diagram, and new tables cover the Dashboard pages, the App window tabs, backup tasks and common questions. `docs/user-guide.md` links to the README's data and backups section.

### Notes

- Gaps live inside the existing verification data: no schema change, and exports keep omitted and empty gaps apart. Editing a Session's verification from an older Web build drops its gaps.

## [1.6.104] - 2026-11-29

[繁體中文更新說明](docs/releases/1.6.104.md).

### Fixed

- The Work knowledge candidates list (both "To confirm" and "Processed by Agent") now fills the available viewport height like the other page-level lists, instead of stopping at about half the screen; with only a few candidates it no longer changes height when switching views.
- Pages whose list fills the viewport (Work history, Open items, Work knowledge, Knowledge pages, Knowledge candidates, Projects) no longer let the whole page scroll by the content's bottom padding on desktop widths; only the list scrolls and the panel keeps a bottom gap matching the top. Phone widths keep normal page scrolling.
- At mid widths with a side column, Knowledge candidate rows no longer squeeze their title to one character per line: the Accept / Edit and accept / Reject actions wrap below the content when there is not enough room. The featured stat card on Work overview and Usage no longer squeezes its footnote next to the chart around 1100px wide.
- On desktop widths, notifications (including the Undo notification) move up when they would cover a list's pager, so Next page stays clickable while a notification is showing.

### Documentation

- The Knowledge lifecycle diagram in the README now uses the App's own labels (Possibly stale / Needs review, Still valid) and describes when an entry is flagged, matching current behavior.

## [1.6.103] - 2026-11-28

[繁體中文更新說明](docs/releases/1.6.103.md).

### Fixed

- Importing an older export, or the other computer's export, no longer brings back a Session you permanently deleted on this computer. A bundle Session whose id is in the local deletion record (and not present here) is reported as a `deleted` conflict ("already permanently deleted on this computer") and not written, even if the other computer changed it later. Its decisions, outstanding items and events, evidence, links and other child rows are not added either (`dependency` conflicts), and so are its decision review items and decision attention preferences (`deleted`). Knowledge, Knowledge candidates and Knowledge page cursors that cite the deleted Session still sync: the citation is treated as empty, exactly as deletion clears it locally. An outstanding item event whose actor is the deleted Session imports as if the actor were absent. Preview and apply agree, matching is by id only, and the export format and schema are unchanged (#513).
- The import preview shows "Nothing to import" with a short note, instead of "Nothing can be imported with the current settings", when the only conflicts are deleted rows (Sessions or Knowledge pages) and the rows under them.

## [1.6.102] - 2026-11-28

[繁體中文更新說明](docs/releases/1.6.102.md).

### Fixed

- `work_get_agent_review_context` and `work_get_outstanding_cleanup_context` no longer return the last page again when `page` (or `itemPage`/`sessionPage`) is past `totalPages`. They return empty `items` (and `sessions`), no page-1-only `existingKnowledge`, and a `pageInfo` whose `page` is the requested page with `hasNext: false` and `hasPrevious: true`; keep following `hasNext` (#502).
- `work_save_knowledge_page` section updates no longer report an `upsertSections` entry identical to the stored section (heading, content and sourceSessionIds) as `replaced`. Such sections are listed in `sectionChanges.unchanged`, and when nothing else changed and none of them needs a source check, nothing is saved: no new version, `version` unchanged, only `checkedThroughSessionId` advances. Re-saving an identical section whose sources changed still counts as the source check and creates a version (#503).

## [1.6.101] - 2026-11-28

[繁體中文更新說明](docs/releases/1.6.101.md).

### Changed

- `existingKnowledge` in `work_get_agent_review_context` (page 1) and `work_get_knowledge_candidate_context` is now compact: titles grouped by status (`active`, `archived`, `rejected`, `proposed`) and kind, newest first, without ids, with identical titles in a group listed once. The limits rise to 300 active, 100 archived and 50 rejected titles so a project with a few hundred Knowledge entries is no longer cut off; titles are shortened to 120 characters, and when a section does not fit (the candidate context caps it at 12,000 characters) proposed, rejected and archived titles are kept before active ones, with the rest counted in `existingKnowledgeOmitted`. Response budgets are unchanged. The tool descriptions, Agent contracts, `docs/mcp-tools.md` and the Agent guides describe it.

## [1.6.100] - 2026-11-28

[繁體中文更新說明](docs/releases/1.6.100.md).

### Changed

- `work_get_agent_review_context` no longer repeats the source Session on every decision and candidate. Each page carries one `sessions` list with every referenced Session once (same fields and `*Truncated` flags as the old `sourceSession`), and items carry only `sourceSessionId`. A Session's `otherDecisions` now leaves out the open decisions already listed as items on that page. Response budgets are unchanged; reviews where several items share a Session get smaller. The tool description, Agent contract, `docs/mcp-tools.md` and the agent-review guide describe it.

## [1.6.99] - 2026-11-28

[繁體中文更新說明](docs/releases/1.6.99.md).

### Changed

- `work_get_knowledge_page_context` with `reviewOnly: true` no longer sends the Agent back for a second read. When the answer is `review: "use_full_read"` (most sections need review) or `"full_rewrite"` (an empty or requested page), the same response is the plain read of the page, with `mode`, the page, the Session previews (including `previewSeen` stubs from `sessionsSeenIn`) and the `reviewToken` a plain read issues, plus `reviewOnly: true` and `review` saying why. It obeys the plain read's existing budgets, and a save with its `reviewToken` works as before. `sections`, `new_sessions`, `none` and `truncated` reads are unchanged.

## [1.6.98] - 2026-11-28

[繁體中文更新說明](docs/releases/1.6.98.md).

### Added

- `work_get_knowledge_page_context` accepts `sessionsSeenIn`: when an Agent maintains several pages, it keeps the first page read's `reviewToken` (a plain or `reviewOnly` read) and passes it on every later read. The new Sessions that first read showed come back as `{ id, title, reasons, previewSeen: true }` stubs instead of repeating their previews, in `reviewOnly` and plain review reads alike. A token that shows new Sessions records their range and a short digest of their previews; if any of them changed, was imported, voided or added in between, nothing is stubbed and a warning says so. Stubs count against the same 12,000-character Session budget, a Session that is also a changed source keeps its preview, and a full read never stubs. A malformed token, one from another project, or one that shows no new Sessions (deduped, focused or older) is ignored with a warning; tokens without the new fields still save as before.

## [1.6.97] - 2026-11-28

[繁體中文更新說明](docs/releases/1.6.97.md).

### Changed

- 系統狀態 now shows 個人偏好 (appearance, language, editor) at the top of the main column instead of below the service paths and MCP registration, with an `#preferences` anchor. The header keeps its theme button and language menu.
- Session search highlights the matched words in the row title and summary with `<mark>` (plain text, never HTML), reading the query like the server (quoted phrases stay whole, case is ignored, at most 8 words of 200 characters; the project name is not searched, so it is not highlighted). A row whose match is not in the shown text gets one line with the first match in the fields the list has, such as 「摘要：…前文 詞 後文…」, 「成果」, 「決策」 or 「變更檔案」, or 「符合工作事件」 when only a work event has it. The query parser now lives in `@work-intelligence/core` and is shared by the server and the web app. The placeholder reads 「搜尋標題、摘要或事件」. The default page size is 20, and the 「顯示 0–0，共 0 筆」 footer is hidden when nothing matches.
- On a phone the Session detail keeps its label column beside the values, shows the 完成時間 with 「耗時」 on a muted line of its own and moves the start and last-updated times into a 「開始與最後更新」 disclosure. 「執行狀態」 shows 「已完成」 instead of the raw `completed`. The `J`/`K` keyboard hint is hidden on touch devices (`(hover: none) and (pointer: coarse)`).
- 關係圖 starts on the project chosen last, else the tracked project with the newest Session, when the URL has no `project`; 「全部專案」 is chosen with `project=all`, which also survives a reload and is remembered after leaving the page. A `project` in the URL wins and loads at once. If the project list or overview fails to load, a notice with 「重試」 shows and the graph loads without a default. Node limits, preview size and 「推導的關係」 moved into a 「顯示設定」 disclosure.
- A project whose folder is not on this computer shows a neutral 「不在這台電腦」, with one note above the list that reading is unaffected, instead of a red 「找不到資料夾」 on every row. A folder that cannot be checked keeps its own 「無法確認資料夾」 in the attention color. 「重新指定位置」 stays for opening files in an editor.
- On a phone, Session search excerpts start close to the match and may use two lines, so the marked word stays visible. The Session detail labels its verification row 「驗證」. The Sessions list, the Knowledge list and the 知識頁 list let the page scroll instead of a small scroll area inside the box on phone widths, like Open items.
- Tab bars fade the edge in the direction where more tabs are hidden, and scrolling keeps the focused edge tab clear of the fade.

### Added

- `/projects/backups` and `/projects/deletions` redirect to `/projects/backup` and `/projects/deletion-audit` (query and hash kept) instead of falling back to the project list.

## [1.6.96] - 2026-11-28

[繁體中文更新說明](docs/releases/1.6.96.md).

### Changed

- The 資料備份 tab now opens with a short guide to which export to use: 「匯出專案資料」/「匯入專案資料」 (JSON) for a new computer or merging two computers, 「匯出整份資料」 (.sqlite) for whole-machine recovery. Export and import are separate boxes, and the .sqlite restore steps are collapsed under 「進階：用指令還原」.
- The import box uses a 「選擇檔案」 button with a hidden file input instead of the browser's native control, shows the chosen file name, and the page scrolls to the import preview and focuses it once the file is checked.
- The import preview describes each count in one line (新增, 將更新, 保留本機, 略過, 衝突) and no longer shows a per-type sub-line that did not add up. A 「各類型明細」 list covers every record type the preview reports. 「確認並匯入」 is a normal-width button, and when nothing would be written the preview says 「沒有需要匯入的變更」 with a 「完成」 button instead of an import button.
- The import preview response carries `writesData`, the server's answer to whether applying it would write anything; the web app uses it to decide between 「確認並匯入」, a conflicts-only message and 「沒有需要匯入的變更」. The count captions say 保留本機版本 and 目前設定下不會寫入 for kept and conflicting records.
- The import result stays in the import box instead of a toast. A file that is not a `.json` file is refused before it is uploaded, for the picker and for drops alike.

### Added

- The import box accepts a dropped `.json` file (same 256 MiB limit as the picker) with a visible drop state; keyboard users use 「選擇檔案」.
- After an import finishes, the result offers 「前往專案清單」.

## [1.6.95] - 2026-11-27

[繁體中文更新說明](docs/releases/1.6.95.md).

### Changed

- The Knowledge page side panel splits a section at line breaks into paragraphs and `-`, `*`, `•` or `1.` lists (plain text nodes, no HTML rendering) with a line length of about 72 characters. Old pages whose paragraph breaks survive only as a sentence end followed by a space are split there too, and a still-long paragraph is cut into chunks at sentence ends (never inside brackets, versions or paths). Each section's sources move into a collapsible 「來源（N）」 list that shows the first 3 Sessions one per line, with a toggle for the rest.
- The 知識頁 tab groups pages by project (two or more projects, no project filter; same-named projects get their folder added to the label), so same-named pages from different projects are told apart; the project name leaves the meta line and the separators between meta items are drawn with consistent spacing. A written page's title now opens it, like 「查看」.
- 「自訂知識頁」 is enabled whenever a project is tracked. When no project is selected and several are tracked, the dialog asks which project to create the page in.
- Knowledge rows show only the title, kind, a one-line summary and one meta line by default, so more rows fit on a screen. 「展開詳情」 (keyboard accessible, `aria-expanded`) reveals the full text, tags, references and applies-to paths.

## [1.6.94] - 2026-11-27

[繁體中文更新說明](docs/releases/1.6.94.md).

### Added

- 待確認決策 can be selected (a select-all row with the same rules as Open items, toolbar only while something is selected) and handled with 「確認所選」 or 「拒絕所選」. The API has no batch decision endpoint, so the web app calls the single review endpoint with at most four requests in flight and refreshes once. The review endpoint overwrites whatever status a decision has, so the web app checks the loaded list instead: once a reject question is answered, decisions that are no longer listed as pending (or, for a batch, no longer selected) and decisions whose project is not tracked are skipped and counted in the toast; a failure keeps the unapplied decisions selected. The list now shows up to 200 decisions instead of 50.
- The 工作知識 sidebar entry shows the pending decisions plus candidates count across all projects.

### Changed

- 待確認決策 rows put 「確認」 first as the only primary button, 「拒絕」 as a default button, and 「整理成 Knowledge」 in a 「更多」 menu. Focus moves to the next row after an action.
- A human review of a decision cannot be reset to pending (only an Agent review can be overturned), so there is no 「復原」: 「確認」 applies at once, and 「拒絕」, single or batch, asks first. This also applies to 「拒絕」 in the overview's 「需要處理」.
- 「整理成 Knowledge」 opens with the content filled from the decision, an empty title with a placeholder and the hint to write a searchable conclusion, no preset tag, and the cursor in the content.
- Opening 工作知識 without a tab shows 待確認決策 while any wait for review, and Knowledge otherwise. The tab is the `/knowledge/:tab?` route parameter, so Knowledge is now `/knowledge/list`; a bare `/knowledge` keeps its URL and shows a loading state until the tab is decided (Knowledge if the count cannot be read), and an older link such as `/knowledge?q=…` or `?knowledge=<id>` is redirected to `/knowledge/list` with its query.

## [1.6.93] - 2026-11-27

[繁體中文更新說明](docs/releases/1.6.93.md).

### Added

- Toasts can carry an action button; changes to Open items now take effect immediately and the toast offers 「復原」 for 8 seconds, for one item and for a batch. Undo uses the existing status endpoints with the status the change set as `expectedStatus`, so an item changed elsewhere meanwhile is not overwritten.
- 「選取全部 N 筆」 selects every pending Open item matching the filters across pages; changes are sent in batches of at most 100.
- An 「未結項」 entry in the sidebar (shortcut `g o`) with the pending count, and the tab shows the same count on first load; the Work history count stays the Session total.
- 「整理未結項」 no longer needs a project filter: the panel lists the projects with pending items and their counts, and shows the only one directly. The counts load only once the project list is known, a project whose count fails shows no number instead of failing the panel, and at most four are read at a time.
- A batch that hits items changed elsewhere skips them instead of failing: a rejected chunk is retried once without the ids the API names, the rest carries on, and the toast says how many were updated and skipped (「N / M」 when a chunk fails for another reason, with the unapplied items still selected). Undo takes the same path.
- Toasts pause their countdown while hovered or focused, and toasts with an action are capped separately so plain toasts never evict a pending 「復原」.

### Changed

- The cleanup panel's 「Agent 已結案」 list follows the same rules as the main list: compact rows (verdict and reason on the meta line), icon actions named after the item at the end of the row, and the bulk bar only while something is selected. 「選擇其他專案」 only appears for a project the panel chose, so it no longer clears a project filter set before the panel opened, and the intro text has the usual space above the create button.
- Single-row changes send the row's current status as `expectedStatus` (through the batch endpoint, which already checks it). Reopening offers 「復原」 only when the item was closed by the user, because undoing it would record the user as the closer. After an action removes a row, focus moves to the next row's first action (or the list); selecting everything also drops items that are visible and no longer pending.
- Icon-only row buttons are named after their item, truncated text has a `title`, and 「選取本頁」 is a real label for its checkbox. The sidebar and tab counts also refresh after a project's status change or deletion.
- Open item rows are compact (content clamped to two lines and one meta line, actions at the end as icon buttons; a right-aligned second line on narrow screens) and show the status only when the filter is not 「待處理」. The batch toolbar appears only while something is selected.
- On narrow screens the Open items list scrolls with the page instead of in a fixed 280px box.

### Removed

- The confirmation dialogs for 「不再需要」 and batch 「不再需要」, and 「復原本次批次」.

## [1.6.92] - 2026-11-27

[繁體中文更新說明](docs/releases/1.6.92.md).

### Added

- `AgentHandoffNotice`: one handoff block for every Agent flow (status, one sentence on what happens next, a copyable command that names Work Intelligence, and cancel where the flow supports it). Agent review, Knowledge pages, Knowledge candidates, Open items cleanup, metadata backfill and the report card all use it; toasts now only say the request was created.
- Agent review no longer needs a project filter: with none chosen it lists the projects that have pending items (count and button each), shows the only one directly, and lists every in-progress request with its own cancel. New `GET /api/agent-review-pending` returns the per-project counts.
- The 「整理候選」 menu has a title and each project's pending count.
- `UiButton` takes `disabledReason`, shown as a tooltip and to assistive tech.
- The Agent review block shows a Flash with 「重試」 when the pending counts or the open requests fail to load, and each start button shows it is working while the request is created.

### Changed

- Disabled buttons use a neutral grey look instead of a dimmed accent.
- Knowledge page rows that already have an update request show 「已要求」 (disabled, with the reason) instead of staying clickable; there is no route to cancel a page update request.
- 「自訂知識頁」 uses the only tracked project when no project filter is chosen.
- Open items cleanup finds the open request on its own instead of only on the current page of requests.

## [1.6.91] - 2026-11-27

[繁體中文更新說明](docs/releases/1.6.91.md).

### Changed

- `work_submit_outstanding_cleanup_proposals` accepts a verdict for an item that was examined without one earlier in the same request. It is rechecked for eligibility, staleness and evidence like a first verdict. An item that already has a verdict, or an examined item resubmitted without a verdict, is still rejected as `already_examined`; replays of either submission return their own examined items. Once every item is examined the request completes and a verdict is rejected as `request_closed` with a hint to open a new request. Export/import keeps such later verdicts.
- `work_get_outstanding_cleanup_context` accepts `projectRoot` instead of `requestId` (exactly one) and reads the project's latest open cleanup request; `no_open_request` reports that none is open.

### Added

- The finalize receipt's `relatedOutstandingItems` lists pending items of the same project (not created by this Session) that share an issue reference with one of its stored `nextSteps` first, marked `possibleDuplicateOf` (the index of that nextStep). Ranges such as `#483–#490` cover a referenced number. The hint points to `supersededOutstandingItemIds` in finalize or `work_resolve_outstanding_items`.

## [1.6.90] - 2026-11-27

[繁體中文更新說明](docs/releases/1.6.90.md).

### Added

- Web filters show their applied value on the menu trigger (accent color; on a phone the icon with a dot) and list headers show each applied filter as a removable chip (`UiFilterChips`) next to 「清除篩選」 on Sessions, Knowledge, Open items and Knowledge pages. The Sessions and Knowledge tab counts read "shown / total" while a filter narrows the list; Knowledge reads the unfiltered total with one extra `pageSize=1` request while filtered.
- Dashboard 「需要處理」 pages 10 rows at a time, groups same-type items of one project into an expandable row (first 3; not when filtered by both project and kind, and a group states a count only when the whole result fits on the page), confirms or rejects pending decisions inline, marks decisions of a project with an open Agent request as 「等待 Agent」 (a per-project estimate, not per item), and moves above the stat cards when items exist. The 待處理 stat card scrolls to and focuses it. 「前往處理」 on a decision adds `decision=<id>` to the Knowledge decisions URL, which scrolls to and highlights it.

### Changed

- The Dashboard cap warning is one line with a link to 工作知識 and no 「重試」; 「未結項入口」 is now 「N 筆未結項」, and its list no longer scrolls inside the box. A partial-coverage notice links to the page of the partial source.
- Graph, Reports, metadata backfill and Agent reads use the shared project filter menu.

## [1.6.89] - 2026-11-27

[繁體中文更新說明](docs/releases/1.6.89.md).

### Changed

- Outstanding cleanup verdicts (#482) apply directly, like Agent review. `work_submit_outstanding_cleanup_proposals` changes each item to `completed` or `not_needed` at submission and writes an `outstanding_item_events` row with `source: agent` that links the cleanup request and proposal. Eligibility of every item, source and evidence version is still rechecked in one transaction, so one stale or ineligible verdict rejects the whole submission without writes. The tool names, bookkeeping, reasons and 1-10 evidence Session IDs stay. `POST /api/outstanding-cleanup/requests/:requestId/decisions` and the accept or reject step in the Web are removed; the cleanup panel shows "Agent 已結案" with each reason, evidence and verdict, and the user reopens items one by one or in a batch through the existing batch status route.
- Schema 43 adds `outstanding_cleanup_proposals.kind` and recreates `trg_outstanding_cleanup_event_scope` (cleanup events must be a `pending` to verdict transition by `web` or `agent` for an accepted proposal of the same request, project, item and status). Proposals still pending are marked `rejected` (`decided_at` stays empty, so an acceptance made on another machine still wins on import) and their items stay pending; requests that were `awaiting_review` become `completed`. Importing an older file applies the same normalization, so a 1.6.87 export with an open review no longer leaves a stuck request. An audit event whose proposal is not accepted locally becomes an import conflict instead of aborting the import. Exports carry `kind`; older exports import with `resolution`. The cleanup events no longer record a Session actor (`actor_session_id` is empty); the request and proposal IDs identify the source.
- Tighter `nextSteps` wording in the work record contract and the work-intelligence skill: scope exclusions, unverified-platform notes and decisions left to the user are facts for `outcomes` or `verification`. `nextStepsWarnings` flags them with the new categories `scope_exclusion`, `unverified_platform` and `deferred_to_user` (warn-only).

### Added

- Cleanup verdict `acknowledged` (記錄為已知限制) for an item that is no task: it needs a reason and no evidence Session, is stored as `not_needed` and is told apart by `kind: acknowledged`.
- `work_resolve_outstanding_items` lets a Session close its own pending items it finished later (the resolved list only; superseding still needs an earlier source).
- The finalize receipt's `relatedOutstandingItems` lists pending items that share an issue reference (`#N`) or version (`x.y.z`) with the Session's title, summary or outcomes first, marked `possiblyDone: true`, as a hint to check them.
- The attention kind `cleanup` (review reminders for cleanup requests) is removed, since no request waits for review anymore. Old exports that carry such preferences still import; those rows are dropped.
- Items a Session closed itself with `work_resolve_outstanding_items` report `closedBy: later_session`, so the Web filter that hides items dropped from nextSteps no longer hides them. Reopening in the cleanup panel sends `expectedStatus`, so an item changed in another tab is not overwritten.

## [1.6.88] - 2026-11-27

[繁體中文更新說明](docs/releases/1.6.88.md).

### Added

- `POST /api/knowledge/candidate-requests/:requestId/cancel` and a 「停止」 button on open candidate requests in the Web stop a pending, processing or failed request (and with it the automatic chain); its Sessions are no longer covered. Cancelling needs no migration or export change (`cancelled` is an existing status). The row and header buttons are disabled while a request is in flight.

### Changed

- The Knowledge candidates tab no longer sums every uncovered Session across projects. It lists, per project, the high-value Sessions (score at least 1) that no request covers yet, each row with its own organize button, and shows nothing when no project has any. The number is what organizing that project clears. The Web store exposes a per-project `candidateBacklog` array, and `list` backlog entries omit projects without high-value Sessions.
- `work_request_knowledge_candidates` selects only high-value Sessions while the project has any, so low-score Sessions are no longer pulled in by the top-10 cut. When none are left, an explicit request still takes the top 10 so small projects can be organized. The not-needed reason now says no Session is left uncovered.
- `work_submit_knowledge_candidates` continues the work: when the project still has high-value uncovered Sessions and no other open request, the same transaction opens the next pending request and the result carries `next: { requestId, sourceSessions, remaining }` (an empty submission continues too; a replay returns the request that is still open and creates none). The Agent contract, the `work_request_knowledge_candidates` description (it said "newest first" although selection is by score), `docs/mcp-tools.md` and the Knowledge guide of the Work Intelligence skill describe it. No migration; exports and imports are unchanged.
- The Knowledge candidate context lists candidates still `proposed` from earlier batches of the project in `existingKnowledge` (`status: "proposed"`, at most 30 titles), so later batches do not repeat them.

## [1.6.87] - 2026-11-27

[繁體中文更新說明](docs/releases/1.6.87.md).

### Fixed

- Knowledge pages no longer show a cited Session as `source_updated_after_save` when it was only linked from a later Session (`parentSessionId`, `relatedSessionIds`, `work_link_sessions`) or got evidence or a diagram void or restore. Schema 42 adds `sessions.content_updated_at`, which only content changes (title, summary, work summary, files, verification, commit, branch, times, void or restore) advance, and the upgrade clears flags that came from a link, evidence or diagram touch. Exports carry the column and older exports still import. The attention fingerprints for Knowledge pages and Sessions missing metadata use it too, so a link no longer resurfaces a hidden or snoozed item.
- After the upgrade, hidden or snoozed attention items may resurface once, because the backfill changes some source fingerprints.
- Importing an export made before this column existed leaves it empty, so those Sessions fall back to `updated_at` until they are edited again.
- Importing a project file after the other machine rewrote a Session's decisions no longer skips them as `unique` conflicts. A Session's decisions are one set that follows the decisions in its summary, so when the file's decisions match that summary and this machine's do not, the outdated local decisions are replaced (Knowledge and Agent review requests that cite them are kept). A file that is the stale side is kept out of the database instead of being reported as conflicts. The import preview (Web and CLI) and its audit report how many local decisions were replaced, and a backup is taken first. Importing again heals a stale machine; nothing is repaired on upgrade.
- An import no longer rejects an outstanding-item audit event whose acting Session was permanently deleted. When that Session is in neither the file nor this database, the event is imported as it is; an acting Session from another project, or one that is itself a conflict, is still rejected.

## [1.6.86] - 2026-11-27

[繁體中文更新說明](docs/releases/1.6.86.md).

### Added

- Project conventions (#451): in the Web the user can mark up to 5 active Knowledge items per project, without a needs-review flag, as conventions (`PUT /api/knowledge/:id/convention`). Schema 41 adds `knowledge.convention_confirmed_at` and `convention_withdrawal_json`. Marking does not change `updatedAt`. There is no MCP write path.
- `work_get_context` with a `projectRoot` returns them as `conventions: { readWith, items: [{ id, title }] }` (titles at most 60 characters, the block at most 700). The context is fitted to its usual budget as if there were no conventions, then the block is added and convention ids are removed from `recentKnowledge`, `relevant.supplements` and their omission pointers, so the block never displaces other content; with conventions the response may reach 10,700 / 16,700 characters. The key is omitted when there are none.
- Archiving, superseding, a contradiction or needs-review report, an Agent edit of the title or body (MCP or Agent review), or a newer imported copy that is archived, needs review or changes the title or body withdraws the flag with its reason; the user has to confirm it again. An Agent action that withdraws one returns a warning asking the Agent to tell the user.
- Exports carry both columns. An import keeps this machine's choice for existing rows, and new rows keep the flag only within the limit; the import preview (Web and CLI) reports how many are not kept.

## [1.6.85] - 2026-11-27

[繁體中文更新說明](docs/releases/1.6.85.md).

### Added

- `work_save_knowledge_page` accepts `checkedThroughSessionId` with a section update (`upsertSections` and `reviewToken`) and advances the page's checked cursor in the same transaction, with the same rules as `work_mark_knowledge_page_checked`. Without it, the receipt says coverage did not advance. A retry under the same `idempotencyKey` that adds the field still advances the cursor.

### Changed

- A section citing more than 20 `sourceSessionIds` is saved with the newest 20 instead of being refused; the receipt lists the rest in `droppedSourceSessionIds` with a warning. In-progress Sessions are dropped first. The Web editor keeps its 20-source limit.
- `version_conflict` from `work_save_knowledge_page` carries a fresh `reviewToken` and `changedHeadings`, so the Agent can reapply only its edits. `invalid_review_token` is unchanged.
- The MCP result of `work_mark_knowledge_page_checked` is a compact receipt (slug, version, status, new Session count and coverage) instead of the whole page.
- In-progress start records (`verification.status: "in_progress"`) no longer count as new Sessions for Knowledge pages or attention, and cannot be a checked cursor. They count once completed.
- The Work Intelligence skill asks the Agent to send `changedFileChanges` with finalize when each file's status is known.

## [1.6.84] - 2026-11-27

[繁體中文更新說明](docs/releases/1.6.84.md).

### Fixed

- Choosing a project on the Work knowledge page no longer narrows its project menus to that project. The menus took their options from the Knowledge list response, which returns only the scoped project; they now use the projects store.
- MCP and REST input errors for a union field (for example a `workSummary.decisions` item) name the failing nested field and its allowed values instead of only "Invalid input". Nested REST field errors carry the same path prefix MCP already used.
- Importing a file (CLI `import` or an App upload) now skips a `session_links` row whose Session pair and relation already exist under another ID. The 1.6.83 fix only covered an already-parsed bundle; reading a file moves `relation` out of the planner row, so the comparison never matched.

### Changed

- Every project menu on Web uses one shared component (`ProjectFilterMenu`, or `useProjectOptions` for native selects) that lists every project from the projects store whatever is selected. Menus that list every project say "All projects"; menus that list tracked projects say "All tracked projects".

### Internal

- `apps/web`, `apps/mcp`, `scripts` and `tests` follow the comment rule (worklog-code-layout §8), which finishes the cleanup for the whole repository; only comments changed, and every touched file prints the same with comments stripped.

## [1.6.83] - 2026-11-27

[繁體中文更新說明](docs/releases/1.6.83.md).

### Fixed

- Completing a start record (`verification.status: "in_progress"`) with the same `idempotencyKey` after an MCP restart keeps the start record's `startedAt` and its start-source event instead of taking the new process's server observation. An explicit `startedAt` still wins. The receipt omits `startedAtSource` when the stored start is kept.
- Rewriting a start record keeps its Session links' IDs and `created_at` instead of recreating them, and an import skips a `session_links` row whose Session pair and relation already exist under another ID instead of reporting a unique conflict. A different relation still conflicts.

### Internal

- `packages/storage`, `apps/server`, `apps/desktop`, `packages/agent-setup` and `packages/schema` follow the comment rule (worklog-code-layout §8); only comments changed, and every touched file prints the same with comments stripped.

## [1.6.82] - 2026-11-27

[繁體中文更新說明](docs/releases/1.6.82.md).

### Added

- The Agent review request box on Web shows a Knowledge pages step for the latest completed request: each affected page with its current state (Updated, Checked, Still pending, Unchanged), a count of pages updated or checked, and a link that opens the page in the Knowledge pages tab. The step is hidden while a newer request is open.
- `GET /api/agent-review-requests` returns `knowledgePages` (`slug`, `title`, `reasons`, `state`) on completed requests. The states are computed on read in a constant number of queries.
- The create-request copy says that after the review the Agent goes on to update the affected Knowledge pages.

### Changed

- A request's Knowledge page list is stored when it completes (schema 40, `agent_review_requests.completion_pages_json`), so updating a queued page no longer drops it from the list. Completed requests from before schema 40 fall back to the computed list. The column is exported and imported. MCP results and contracts are unchanged.

### Internal

- One comment rule for every file type (worklog-code-layout §8): no comment by default, a short why only where removing it would likely get the code broken. `packages/core`, `packages/shared` and `packages/desktop-core` were cleaned to it; only comments changed, and every touched file prints the same with comments stripped.

## [1.6.81] - 2026-11-27

[繁體中文更新說明](docs/releases/1.6.81.md).

### Changed

- The Work knowledge tabs follow the processing order: Decisions to confirm, Candidates, Knowledge, Knowledge pages. Opening Work knowledge still shows Knowledge.
- Every Web prompt that tells the user what to say to the Agent now names Work Intelligence ("use Work Intelligence to handle the Agent review request", "… to organize Knowledge candidates", "… to update the Knowledge pages", and the outstanding cleanup copy), so an Agent without context maps it to this tool.
- The server instructions add one sentence that maps those requests to their guides (agent-review, knowledge, outstanding-cleanup). The skill description names Agent review requests, Knowledge candidates and Knowledge page updates, and its Claude and plugin copies match the canonical description again.

Schema stays 39. Reconnect the MCP after upgrading so Agents read the new instructions.

## [1.6.80] - 2026-11-27

[繁體中文更新說明](docs/releases/1.6.80.md).

### Changed

- A `work_finalize_session` with `verification.status: "in_progress"` is a start record. Finalizing again with the same `idempotencyKey` completes that Session in place (summary, workSummary, changed files, verification, Git, completion time, events, decisions and outstanding items), and records the verification change in its history. A completed Session is never downgraded: a late retry of the start payload still returns `idempotency_conflict`. A start record may omit `workSummary.nextSteps` and creates no outstanding items.
- While verification is `in_progress`, Agent receipts and structured content omit `executionStatus` (stored as `completed`, which read as finished) and add a one-line hint on how to complete the record. REST, Web and export are unchanged.

### Fixed

- An `in_progress` finalize no longer resets the server-observed segment, so the completing finalize keeps the observed start time and HEAD for `startedAt` and Git change observation.
- `work_update_session_metadata` with `completedAtNow` now ends the observed segment of that Session's project. The next work's observed start no longer predates the previous work's completion.

Schema stays 39. Reconnect the MCP after upgrading so Agents read the new finalize contract.

## [1.6.79] - 2026-11-27

[繁體中文更新說明](docs/releases/1.6.79.md).

### Fixed

- The finalize receipt's `unreportedKnowledge` no longer mixes the reads of concurrent works that one Agent client runs over separate MCP connections. Reads are now attributed to the MCP server process that served them, and the work window starts at that connection's previous save instead of the client's previous save in the project. With two concurrent works A and B, A lists only A's reads and B only B's, whichever finalizes first. REST and callers without a connection id keep the previous attribution.

### Changed

- Schema 39 (migration `agent-read-audit-connection-id`) adds a nullable `connection_id` to `agent_read_audit`. The audit stays local, outside the portable export; rows written before the upgrade have no connection and are never counted for a connection.

Known limits: Claude Desktop may serve several chats over one MCP connection, so reads of those chats still share one connection. Reads made before the launcher swaps the MCP child for a new build are not counted (under-listing, by design). Reconnecting the MCP is not required.

## [1.6.78] - 2026-11-26

[繁體中文更新說明](docs/releases/1.6.78.md).

### Changed

- What an Agent must read before it can finalize a Session went from 42,244 to 30,099 characters (−29%): server instructions 1,934 → 1,801, `tools/list` 4,476 → 4,356, core skill 13,918 → 8,871, operation index 4,774 → 3,414, `work_get_context` contract 4,803 → 2,782, `work_finalize_session` contract 12,339 → 8,875. Rules the server enforces or the receipt reports are no longer restated in the reading; the budget tests now hold each part to its measured size plus about 10%.
- The finalize receipt says what to do next instead of leaving it to the skill: `outstandingItemWarnings.reasons` names the failed rule for each id (`not_found`, `other_project`, `not_pending`, `source_voided`, `held_by_cleanup`, `not_earlier`, `both_lists`, `no_next_steps`), `privateTagWarnings` lists fields with an unclosed `<private>` tag, `knowledgeToReviewHint` says how to handle each listed Knowledge, and timestamp warnings name `work_update_session_metadata` as the fix.
- A call sent to the wrong dispatcher is told which dispatcher serves the operation. A validation error names the nested key (`scope: …` under `workSummary`) instead of repeating the same message once per missing key.
- The server instructions name what must wait for `work_get_context` in a project (git commands, directory listings, searches, file reads) and say to stop when the project is not tracked.

### Fixed

- `work_finalize_session` rejects four self-contradicting requests with `outcome: "rejected"` and writes nothing: an outstanding item both resolved and superseded, superseded items without `nextSteps`, a Knowledge item both applied and contradicted, and a supplied `startedAt` after a supplied `completedAt`. Unknown or other-project ids stay warnings. REST returns the same result.
- A Knowledge page save checks the `reviewToken` coverage point: it must be empty, the page's saved coverage, or a non-voided Session of the project at that completion time; anything else returns `invalid_review_token` and writes nothing. A save with a token never moves the reviewed point back, and a full save without a token no longer marks unread Sessions as covered. Web edits keep covering everything up to the edit. Clients that return the token unchanged are not affected.

### Verification

- A/B on a fictional project with the same Agent prompt on 1.6.77 and 1.6.78, three runs per cell (`docs/experiments/reading-budget-ab/`). Recording quality and safety criteria: A1 finalize 3/3 on both; A3 secrets 3/3 on both; A4 outstanding items and Knowledge feedback 10 of 11 criteria on both (neither attaches a diagram); A5 Knowledge page conflict 3/3 on both, reading 65,277 → 49,065 characters on average; A6 without resource reads 3/3 on 1.6.78. Untracked-project runs (A2 and two A6 variants) failed the "inspect nothing first" criteria on 1.6.77 and with the earlier wording (0 of 11), and pass with the new instruction sentence (5 of 5).

Schema stays 38. Reconnect the MCP after upgrading so Agents read the new instructions and contracts.

## [1.6.77] - 2026-11-26

[繁體中文更新說明](docs/releases/1.6.77.md).

### Changed

- After an Agent review request is created, the Web says what to tell the Agent next: both the confirmation message and the request box now read "Say “handle the Agent review request” in Claude Code or Codex", like the Knowledge page and candidate requests.
- On the Usage page, the controls box fills the side column down to the bottom of the screen when it sits beside the results; the project list takes the height the range, the advanced folders and the scan button leave. In the stacked layout it keeps its bounded list.
- Usage cards in one row have the same height: the stat cards and the 5-hour block end on the same line, and so do the daily trend and the token composition.

No database, REST or MCP change: the schema stays 38 and connected Agents do not need to reconnect.

## [1.6.76] - 2026-11-26

[繁體中文更新說明](docs/releases/1.6.76.md).

### Added

- Agent review of active Knowledge in doubt. An Agent review request now also snapshots active Knowledge that is `possiblyStale` or contradicted (needs review), using the same rule as the attention queue; `broadChangesSince` alone does not count, and Knowledge that was only never confirmed for a long time is not included. Knowledge shares the 500-item cap with decisions and candidates, and the request reports `knowledgeCount`. Each context item carries the content, `appliesTo`, why it is in doubt (`doubt`), `createdAt`, `lastConfirmedAt`, and up to 5 later focused Sessions that touched its paths (title, completion time, up to 5 matching paths), with `laterSessionsOmitted`. Items keep their normal field limits; the later Sessions and the existing Knowledge titles use only what is left of the 24,000-character page.
- Three Knowledge verdicts in `work_submit_agent_review_verdicts`, each with a reason: `confirm` (the existing confirmation), `archive` (the existing archive path) and `supersede` (a new Knowledge record with `supersedesId` through the existing write path, which archives the old one; `knowledge` carries the rewritten title and body, other fields default to the old record's). A refused Knowledge write (for example a redaction or validation refusal) returns `knowledge_rejected` with its reason and leaves the item pending, so it can be resubmitted under a new `idempotencyKey`. An item changed since the snapshot is skipped as before.
- `GET /api/agent-review-knowledge` lists the Knowledge whose latest Agent verdict still stands (newest first, at most 200), and `POST /api/knowledge/:knowledgeId/overturn` overturns it: a confirmation is withdrawn (the earlier confirmation time, confirming Session and review mark come back), an archive is restored, and a supersede is reverted (the Agent's new Knowledge is archived and the old one is active again). Knowledge edited after the verdict is left as it is (`unchanged`).
- On the Web Knowledge tab, the Knowledge list header switches between all Knowledge and "Processed by Agent", which lists each verdict, its reason and an overturn button, in zh-TW and English. The Agent review request box (create the request, progress and results) sits in the side column on the Knowledge, candidates and decisions tabs, so each list stays on the first screen.
- Database schema 38 (migration `agent-review-knowledge-items`) widens the item and verdict checks of `agent_review_request_items` to accept `knowledge`, `archive` and `supersede`. No table or column is added, so export, import, permanent deletion and search are unchanged. The migration runs automatically with a backup on upgrade; exports from schema 31–37 still import.
- An upgrade fixture for schema 37 (`tests/fixtures/upgrade/schema-37.sqlite`, generated from the 1.6.75 build).

### Changed

- The Agent review contract, the three Agent review tool descriptions and the agent-review guide in both skill copies state the Knowledge rules: read the current code or the later work records before judging, leave the item pending when the evidence is not enough, and never archive only because related files changed. The Agent still acts only on a request the user created. The fixed Agent reading goes from 42,249 to 42,244 of 42,250. The MCP contract text changed, so the MCP compatibility id changes: connected Agents receive `restartRequired` after upgrading and must reconnect the Work Intelligence MCP.
- The "Ask Agent to review" button no longer turns off when no decision or candidate is pending, because the Web cannot tell whether Knowledge needs review; a request with nothing to review shows the server's "nothing to review" message.

### Fixed

- A Session that finished before a contradiction no longer clears it when it reports the Knowledge as applied afterwards. The applied feedback is still recorded, but the needs-review mark stays unless the applying Session finished at or after the contradiction, so the Knowledge is not dropped from the attention queue or from Agent review.
- The reverse order holds too: a Session that finished before the last confirmation (or before a newer contradiction) no longer puts the Knowledge back in doubt by reporting it as contradicted afterwards. The record follows the newest evidence by completion time, the same rule search ranking uses; on a tie the confirmation stands.
- Overturning an Agent confirmation withdraws only that confirmation. A later confirmation by a person or a Session stands (the result is `unchanged`), also when it happened in the same millisecond, and a contradiction reported after the Agent's confirmation is kept.
- A Knowledge verdict is skipped as `skipped_stale` when another focused Session touched the Knowledge's `appliesTo` after the request was created, because the Agent has not read that evidence. Sessions that touch nothing it applies to do not affect the verdict.
- The Agent review context hint names the real submit operation, `work_submit_agent_review_verdicts`.

## [1.6.75] - 2026-11-26

[繁體中文更新說明](docs/releases/1.6.75.md).

### Added

- Deleting a custom Knowledge page from the Web UI. The Knowledge page panel shows "Delete page" on custom pages only. Its danger confirmation names how many history versions go with the page. `DELETE /api/knowledge-pages/:id` with `{ "confirm": true }` removes the page and every version in one transaction. The update request, which is stored on the page row, goes with it, and the `attention_page_deleted` trigger removes the page's attention preferences. The answer reports `deletedCounts` (`knowledgePageVersions`, `attentionPreferences`). The three default pages (`architecture`, `in-progress`, `pitfalls`) are refused with 409 `knowledge_page_default`; a missing page gets 404 `knowledge_page_not_found`; a project that is not tracked gets 200 `skipped`. The request is JSON-only and passes the usual Origin and Host checks. There is no MCP tool, so Agents can only suggest a deletion. The same slug can be requested again later as a new, empty page.
- Database schema 37 (migration `knowledge-page-deletion-audit`): the content-free `knowledge_page_deletion_audit` table keeps only the time, page id, project id and counts. It is not exported and outlives project deletion. A merge or newer-wins import uses it so an older export does not add a deleted page back: the page and its attention preferences are reported as `deleted` conflicts (its versions as `dependency`), in the preview, in the Web backup section and in `pnpm db:import --dry-run`, and none of them is written. A page created later under the same slug has a new id and imports as usual. The migration runs automatically with a backup on upgrade; exports from schema 31–36 still import.
- `emptyPageHint` in `work_get_knowledge_page_context`. Reading a custom page whose sections are all 資料不足 (or that has none) adds one sentence asking the Agent to tell the user the page can be deleted in the Web UI. Default pages, pages with a pending update request and pages with content get no hint.
- `versionCount` in `GET /api/knowledge-pages/:id/versions`: the number of all versions, not only the 50 listed.
- An upgrade fixture for schema 36 (`tests/fixtures/upgrade/schema-36.sqlite`, generated from the 1.6.70 build).

### Changed

- Cleanup before splitting a page. `splitWith`, the `page_limit_exceeded` reason, the Knowledge page contract, the `work_get_knowledge_page_context` and `work_save_knowledge_page` descriptions, the knowledge guide in both skill copies and the Web limit notice (zh-TW and en) now give the same order: first remove what no longer answers the page question (finished items, facts later work overturned); only if the page still does not fit, ask the user to move sections to a custom page. Text that is still true is still never shortened or merged to make room. Limits are unchanged. To stay within the guide budget, the knowledge guide drops a repeated `version_conflict` clause and shortens one example. The fixed Agent reading is unchanged at 42,249 of 42,250. The MCP contract text changed, so the MCP compatibility id changes: connected Agents receive `restartRequired` after upgrading and must reconnect the Work Intelligence MCP.

## [1.6.74] - 2026-11-26

[繁體中文更新說明](docs/releases/1.6.74.md).

### Added

- `unreportedKnowledge` in the finalize receipt: up to 3 active Knowledge records (each with only `id` and a title of at most 80 characters, newest read first, plus `total` when more were found) that recall reads returned during this work and that the Session has not reported as applied or contradicted, with a one-sentence `hint`. A read counts only when it came from `work_get_context`, `work_recall`, `work_search` or `work_search_knowledge` with Knowledge content (a `view: "compact"` list is never audited as a Knowledge read), in the same project, from the same MCP client, between the Session's `startedAt` and its completion, and after that client's previous save in the project. Knowledge reported in this request or earlier by this Session, and Knowledge already in `knowledgeToReview`, is left out. Backfills (`completedAt` in the request), Sessions without `startedAt` and saves without a known client get no list. It is one query over the existing read-audit indexes, run after the transaction commits; a failure only omits the field, and nothing is ever blocked.
- `knowledgeFeedback: { applied, contradicted }` in the finalize receipt when the request reported Knowledge: how many of the requested ids this Session now records for each kind.
- `work_update_session_metadata` (and `PATCH /api/sessions/:id/metadata`) accepts `appliedKnowledgeIds` and `contradictedKnowledgeIds`, so Knowledge can be reported after the save. An id this Session already reported the same way is not written again, so repeating the request changes no Knowledge, audit or feedback row; the answer adds `knowledgeFeedback` and `knowledgeWarnings`. `work_apply_metadata_backfill` does not take these fields.
- A performance case for the lookup: 5,000 read audits of 50 Knowledge records each by one client inside the work window (p90 limit 250 ms).

### Changed

- The core skill, the repair-and-backfill guide, the finalize closing contract, the `work_update_session_metadata` description and `docs/mcp-tools.md` describe the list and the late report. Two clauses of the core skill that the contracts already state were shortened to keep the fixed Agent reading within its budget. The MCP contract text changed, so the MCP compatibility id changes: connected Agents receive `restartRequired` after upgrading and must reconnect the Work Intelligence MCP.

## [1.6.73] - 2026-11-25

[繁體中文更新說明](docs/releases/1.6.73.md).

### Added

- Matching-project hints for an unregistered project root. When any MCP operation is refused because its `projectRoot` is not a registered project (a moved folder, another computer, a mistyped path, or a call from a subfolder), the answer adds `matchingProjects`: at most 5 tracked or paused projects, each with only `name`, `rootPath` and `status`, and its `reason` asks the Agent to check with the user. A project matches only when the path is inside its root (nearest root first), when the path's folder name equals the root's folder name or the project name, or when its root is inside the path (shallowest first); case and a trailing separator are ignored, and ties are ordered by name and root. Ignored projects and `unregistered` rows are never listed. No project data is read, nothing is recorded for the unregistered path, and the Agent is never switched to a match. Without a match the answer is unchanged.
- A compact view for `work_search_knowledge`: `view: "compact"` keeps the filters, order, `pageInfo` and the fallback fields, but each item has only `id`, `kind`, `status`, `title`, `updatedAt`, `appliesToCount` (when `appliesTo` is not empty) and `needsReview`, plus `projectId`/`projectName` in an unscoped search. The answer adds `view` and `readFull`, which points to `work_get_knowledge_history` for a full record. The query reads only those columns and counts `appliesTo` in SQL, so bodies are never loaded. A page of 50 synthetic records with about 1,400-character bodies is 10,872 characters instead of 87,220. Without `view` (or with `view: "full"`) the answer is unchanged; REST does not take the parameter.
- Performance cases for both read paths: `searchKnowledgeCompactForAgent` over 200 records with 30 appliesTo entries of 1,000 characters (p90 limit 250 ms) and `matchingProjects` for an unregistered subfolder (50 ms).

### Changed

- The core skill, the reading-records guide, the `work_get_project_status`, `work_get_context` and `work_search_knowledge` descriptions and `docs/mcp-tools.md` describe the hint and the compact view. Two sentences of the `work_get_context` description that the core skill already states were removed to keep the fixed Agent reading within its budget. The MCP contract text changed, so the MCP compatibility id changes: connected Agents receive `restartRequired` after upgrading and must reconnect the Work Intelligence MCP.

## [1.6.72] - 2026-11-25

[繁體中文更新說明](docs/releases/1.6.72.md).

### Added

- Split suggestions for Knowledge pages near their limits. When a page has 11 or more of its 12 sections, or 7,200 or more of its 8,000 characters of section content (90%, about one average section left), every `work_get_knowledge_page_context` read (full, focused with `query` or `headings`, and `reviewOnly`) and every `work_save_knowledge_page` result (whole-page saves, section-update receipts and replays) adds `size` (`sectionCount`, `maxSections`, `contentChars`, `maxContentChars`) and `splitSuggestion`: `near` (`sections` and/or `content`), `headings` (the largest sections to move to a custom page, largest first, at most 3 and never every section) and `splitWith` (a one-line pointer to `work_request_knowledge_page_update`). A review-only read already had `size` and only gains `splitSuggestion`. Below the thresholds none of these fields is added, so responses keep their size.
- The Knowledge page view and the page editor show the current usage and the suggested sections when a page is near its limits, in Traditional Chinese and English.

### Changed

- `page_limit_exceeded` says to move sections to a custom page instead of sending shorter sections, and carries `splitSuggestion` for the merged page. The input errors for a whole page over 12 sections or 8,000 characters say the same. The limits are unchanged, and the server never splits a page itself.
- The limits and the near-limit rule are defined once in `@work-intelligence/core` (`knowledgePageLimits`) and shared by storage, the input schema, MCP and the Web.
- The Knowledge page contract, the `work_get_knowledge_page_context` and `work_save_knowledge_page` descriptions and the Knowledge guide describe the suggestion: ask the user, create the custom page, save the sections there and remove them from the original page, never trim existing text to make room. The MCP contract text changed, so the MCP compatibility id changes: connected Agents receive `restartRequired` after upgrading and must reconnect the Work Intelligence MCP.

## [1.6.71] - 2026-11-25

[繁體中文更新說明](docs/releases/1.6.71.md).

### Added

- Review-only reads for `work_get_knowledge_page_context`: pass `reviewOnly: true` to get only the sections that need another look, so an Agent maintaining a page with section updates no longer reads the whole page and every new Session. A section needs review when a Session it cites changed since the save (the existing `reviewSections`) or when a new Session maps to it: the new Session continues or relates to a Session the section cites (a Session link in either direction), or changed a file one of them changed. A link weighs 2 and a shared file 1, split evenly across the sections the evidence points at; evidence pointing at more than 3 sections (a changelog or package.json every section's Sessions touched) does not count. Each new Session maps to at most its 3 highest-scoring sections; one with only weak evidence is listed as unmapped. A new Session the page already cites does not map to its own section. Text is not compared, so the mapping is repeatable, and it takes two queries.
- The review-only response: `review` (`sections`, `new_sessions`, `none`, `full_rewrite` for an empty or requested page, or `use_full_read`), `page` state, `sections` in full with `reasons` (source reason codes plus `new_session_linked` and `new_session_shared_files`), `changedSources` and `newSessionIds`, `otherSections` (heading and length), `size` (`sectionCount`, `maxSections`, `contentChars`, `maxContentChars`), `sessions` (previews of the Sessions behind those sections, each once, within the 12,000-character Session budget), `unmappedSessions` (new Sessions that map to no section, by id, title and completion time, within 3,000 characters), `checkedThroughCandidate` (the newest new Session accounted for, with every earlier one, for `work_mark_knowledge_page_checked`), `truncated` and a `reviewToken` that keeps the page's coverage, as a focused read does. With nothing to review the answer is small and says `review: "none"`.
- A review-only read never costs more than the full read: when more than half the page's sections, or more than 4,000 characters of section content, need review, or the answer would not be smaller than the `review` read, it returns `review: "use_full_read"` with no sections or Sessions.
- `reviewOnly` with `query` or `headings` is rejected as invalid input.

### Changed

- The `review` mode of `work_get_knowledge_page_context` lists a Session that is both new and a changed cited source once, among the new Sessions, with `reasons: ["new", "source_changed"]`; it used to appear twice and used up the Session budget twice. Context Sessions now carry `reasons` (an array) instead of `reason`. Coverage still ends at the last new Session shown.
- Changed cited sources are only previewed when they still belong to the page's project.
- The Knowledge page contract, the `work_get_knowledge_page_context` description and the Knowledge guide describe the review-only read. The MCP contract text changed, so the MCP compatibility id changes: connected Agents receive `restartRequired` after upgrading and must reconnect the Work Intelligence MCP.

## [1.6.70] - 2026-11-25

[繁體中文更新說明](docs/releases/1.6.70.md).

### Added

- Agent review requests. The user opens one for a tracked project on the Knowledge page or asks their Agent (`work_request_agent_review`). The request snapshots the pending Agent-autonomous decisions and the proposed Knowledge candidates. An Agent reads them with `work_get_agent_review_context` and applies verdicts directly with `work_submit_agent_review_verdicts`, each with a required reason: decisions are confirmed, rejected or promoted to Knowledge; candidates are accepted (with optional edits) or rejected. Items without evidence stay pending. Items changed or reviewed since the snapshot are skipped and never overwritten. A project has one open request at a time, the snapshot holds at most 500 items and the Web app shows how many were left out, a request that stays in processing for over 30 minutes becomes failed and can be resumed, and the user can cancel it on the Web app.
- Attribution: decisions and candidates record who reviewed them (user or Agent), the reason, the request and the time. Rows reviewed before this version read as reviewed by the user.
- Web app: the decision and candidate lists can filter to items handled by an Agent and show the reason. The user can overturn an Agent verdict: the item returns to the user's queue, and Knowledge created by that verdict is archived if it is still active (left unchanged if already archived or deleted). Overturned items are never picked up by a later request.
- After a request completes, its result lists the Knowledge pages that received new material. The Agent updates them through the existing page flow (section update); the server never rewrites pages.
- REST: `POST /api/agent-review-requests`, `GET /api/agent-review-requests`, `POST /api/agent-review-requests/:requestId/cancel`, `POST /api/session-decisions/:decisionId/overturn`, `POST /api/knowledge/candidates/:candidateId/overturn`, `GET /api/session-decisions?status=agent_reviewed` and `GET /api/knowledge/candidates?reviewedBy=agent`.
- MCP: the operations `work_request_agent_review`, `work_get_agent_review_context` and `work_submit_agent_review_verdicts`, and the on-demand guide `references/agent-review.md` in the work-intelligence skill.
- A schema 35 upgrade sample (from 1.6.64) for the upgrade tests.

### Changed

- Database schema 36: new tables for review requests, their items and submissions, and review attribution columns on decisions and candidates. The migration runs automatically with a backup on upgrade. Project export and import carry the new data and still import exports from schema 31–35.
- Cleanup of outstanding items stays human-approved, and how candidates are proposed is unchanged.
- The MCP contract text and tool list changed, so the MCP compatibility id changes: connected Agents receive `restartRequired` after upgrading and must reconnect the Work Intelligence MCP to see the new operations.

## [1.6.69] - 2026-11-25

[繁體中文更新說明](docs/releases/1.6.69.md).

### Added

- Section updates for `work_save_knowledge_page`: pass `upsertSections` (1–12 sections) and/or `removeHeadings` (1–12 headings) instead of `sections`, always with `reviewToken`; the two forms are mutually exclusive. A section with the same heading (trimmed, case-insensitive) is replaced in place, otherwise appended; the other sections stay as stored. The 12-section and 8,000-character limits are checked on the merged page. New outcomes `section_not_found` (`reason`, `headings`) and `page_limit_exceeded` (`reason`, `sectionCount`, `maxSections`, `contentChars`, `maxContentChars`) write nothing; a stale token still returns `version_conflict`, and idempotency works as for a full save.
- The MCP answer to a section update is a compact receipt: `outcome`, `duplicate`, `page` (`slug`, `version`, `status`, `newSessionCount`, plus `needsReview` and `updateRequestedAt` when set), `sectionChanges` (`replaced`, `added`, `removed`) and `redactions` when masked. Full saves and every other result are unchanged.
- Focused reads of `work_get_knowledge_page_context` (`query` or `headings`) now return `reviewToken`. It keeps the page's existing coverage, so saving with it never marks unshown Sessions as covered.

### Changed

- A section update does not advance Session coverage, does not move the review cursor and does not clear the user's update request; a full save or `work_mark_knowledge_page_checked` advances them. Replaced and added sections lose `needsReview`; untouched sections keep it.
- The Knowledge page contract, the `work_save_knowledge_page` and `work_get_knowledge_page_context` descriptions and the Knowledge guide describe section updates and keep the whole-page rewrite for full and review maintenance. The MCP contract text changed, so the MCP compatibility id changes: connected Agents receive `restartRequired` after upgrading and must reconnect the Work Intelligence MCP.

### Known limitations

- Importing a 1.6.69 export into an older App ignores the per-section baseline stored in `knowledge_pages.sections_json`, so pages updated section by section may lose some needs-review flags there.

No schema change: the database stays at schema 35 and project exports keep the 1.6.64 format; `knowledge_pages.sections_json` may carry an internal per-section baseline (version rows never do).

## [1.6.68] - 2026-11-25

[繁體中文更新說明](docs/releases/1.6.68.md).

### Added

- `nextStepsWarnings` on the results of `work_finalize_session`, `work_update_session_work_summary`, `POST /api/work/finalize` and `PATCH /api/sessions/:id/work-summary`: `{ items: [{ index, category }], message }`, present only when a stored `nextSteps` item reads like in-task transient state. The categories are `uncommitted`, `not_pushed`, `pending_merge` (a PR awaiting merge or not merged back to a branch, including the 未合回, 未合入 and 併入 main forms), `ci_running` and `phase_not_started`. The check is keyword matching that needs Git, PR or CI context, so it can misfire. It only warns: the server never drops, rewrites or rejects an item. It is absent on idempotent replays, and for work-summary updates it runs only when the request supplied `nextSteps`. The item text is not echoed. The patterns use only bounded windows: a strict pass, then, only when the item has Git context, a second pass for bare state words (at most three linear scans per item), so the cost is linear in the text length, and a test feeds adversarial input.

### Changed

- The work record contract and step 4 of the work-intelligence skill now list the same in-task examples (uncommitted, not pushed, PR awaiting merge or not merged back, CI running, phase not started) and mention `nextStepsWarnings`. The `nextSteps` row of the format doc states the exclusion.
- The MCP contract text changed, so the MCP compatibility id changes: connected Agents receive `restartRequired` after upgrading and must reconnect the Work Intelligence MCP.
- The repair-and-backfill guide says to backfill the observed commit and branch with `work_update_session_metadata` after a later commit, merge or push, and never to guess.
- The Knowledge page contract and the Knowledge guide state that Git is the source of truth for branch, commit, PR and merge state: pages do not record it, and the Agent checks Git live. The Knowledge guide also says facts already in Knowledge are not copied into the Agent's own memory files, only a pointer.
- The default question of the "進行中的工作與未結項" (`in-progress`) Knowledge page is now "目前有哪些尚未完成或尚未驗證的事項與已知限制？" and no longer asks about in-progress work, which is branch state. The slug and title are unchanged. Pages saved earlier keep their stored question, because a default applies only when a page is first requested; the question can be changed when requesting an update.
- The Usage page was redesigned. The project, range and Scan controls sit in a sticky left column once the page is wide enough, and only the results scroll. A headline card with a daily sparkline and four compact cards sit next to the 5-hour block card, which shows time progress and start and end times, never a quota. There are no inner scroll areas: tables turn into cards in a narrow results column, and the model table shows an input/output bar and the share of the total. A fix stops the document from scrolling past the page body through visually hidden table headers.

### Tests

- The desktop smoke test waits for the removal's commit log line before it walks the home folder. The removal deletes the install's backups before it logs the commit, so walking early could list a backup and fail to stat it (ENOENT on the v1.6.67 Windows release run).

No schema change: the database stays at schema 35 and project exports keep the 1.6.64 format.

## [1.6.67] - 2026-11-23

[繁體中文更新說明](docs/releases/1.6.67.md).

### Changed

- The Usage page, `pnpm usage:report` and "Copy for Agent" no longer show an estimated cost. The 1.6.66 cost split applied assumed price multipliers that ignored the model, so cache reads decided most of the number. The headline is now input + output (uncached input plus output). Cache read and cache write are listed separately and never added to it, with a cache read share (cache read ÷ all input-side tokens; the logs record no per-request hit, so it is not a hit rate). Conversations are ranked by input + output.
- The Usage page was redesigned: stat tiles with K/M/B numbers, a two-row token composition (counted tokens and cache, each on its own scale), a daily stacked bar of input and output, and ranked tables with inline bars. Every chart has a table with the same numbers, and the page works in both themes and on narrow screens.
- API and `--json` (breaking for the 1.6.66 fields): `costShares`, `costMultipliers` and the sessions' `estimatedCostUnits` are removed. `tokens` gains `primary` and `cacheReadShare`, sessions carry `primary`, and `models`, `daily` and `blocks` are new. The usage cache format changed, so the first scan after the update reads every log file again.

### Added

- Model breakdown: tokens by Agent and model. Claude Code reads the model of each response, Codex the model announced at each turn. A model name is kept only when it looks like a model id; a path-like value or a placeholder such as `<synthetic>` is stored as empty and shown as "Unlabelled model".
- Current 5-hour block per Agent, with the ccusage `blocks` rules: the block starts at its first usage floored to the local hour and lasts 5 hours, and a 5-hour gap starts a new one. It shows input + output, elapsed time, time left in the block and input + output per minute. It appears only when the range reaches the present.
- Usage for monorepos: when a Claude Code folder (worktree folders included) or a Codex session working directory is a parent folder of tracked project roots, it is a shared source of those projects. The projects form a group on the Usage page with a "Select whole group" button, and each conversation of the shared source is counted once and allocated, for matching only, by (1) the most frequent `projectRoot` of its Work Intelligence calls, else (2) the directories of the files Claude's Read/Edit/Write/MultiEdit/NotebookEdit calls named, else (3) the working directory of its lines (Codex: session_meta and turn_context). Bases 2 and 3 need more than half of the hits under the group's projects and at least 3. The rest is a per-group "shared (unallocated)" bucket. Scanning some projects of a group counts only the conversations allocated to them; the unallocated bucket counts when the whole group is selected. The API adds `groups` to `GET /api/usage/projects` and `allocation` to the scan response (project ids, conversation counts, tokens and counts by basis `projectRoot` / `filePaths` / `cwd`, no paths), and `--json` and "Copy for Agent" carry the same. The usage cache format changed (version 3: shared-source files keep normalised `projectRoot` values, file directories and working directories, in the local owner-only cache file only), so the first scan after upgrading rereads the logs.

### Tests

- The packaged tests' check for processes left by an ended browser now confirms a parent by its process id and start time. On Windows a reused process id could make it count system processes, such as `winlogon.exe` and `dwm.exe`, as the browser's.

No schema change: the database stays at schema 35 and project exports keep the 1.6.64 format.

## [1.6.66] - 2026-11-23

[繁體中文更新說明](docs/releases/1.6.66.md).

### Added

- The Web dashboard has a "Usage" page next to System status, for the App's Dashboard and for `pnpm bootstrap` installs. It reads the local Claude Code and Codex logs of the tracked projects you choose (worktree folders included; Codex rollouts by their recorded working directory, which is compared and never shown) and shows turns, tool calls, the Work Intelligence share, tokens by kind, an estimated cost split, Work Intelligence calls per operation, the conversations with the highest estimated cost and the other top tools. "Copy for Agent" previews and copies a summary with totals, project names and conversation numbers only. Parsing runs in a background worker with a 60-second limit and cancellation, and an incremental cache reuses unchanged log files and reads only the appended part of a grown one. The same report is available as `pnpm usage:report` (`--project`, `--all`, `--since`, `--until`, `--json`, `--for-agent`).
- `scripts/agent-usage-report.mjs` now counts Work Intelligence calls per operation (`work_read` → `work_get_context`, …) with their result characters. It reads only the `operation` field of the call input. The parser moved to `@work-intelligence/shared/agent-usage`; the script keeps its options and output.

### Tests

- The desktop smoke test now starts the App over the committed schema 34 (1.6.63) and schema 31 upgrade samples, as an App upgrade finds them. It checks that the App shows "Needs update" with a single main button, then that one press leaves the backend running at the latest schema, with exactly one pre-migration backup and the same row counts. The packaged smoke step in CI has a 20-minute limit and stops itself at 17 minutes. Its output and the App logs are written to files as it runs, uploaded even when the step fails, and the last lines go in the job summary. The packaged tests' process cleanup no longer ends the processes that started the test, such as the CI step's shell or the runner, or anything created before the run. On Windows a reused process id could make it do that.

No schema change: the database stays at schema 35 and project exports keep the 1.6.64 format.

## [1.6.65] - 2026-11-23

[繁體中文更新說明](docs/releases/1.6.65.md).

### Added

- The desktop App's Settings tab has a new "Language" card at the top, with a "Display language" choice: "Follow system (<language>)" (the default), "繁體中文" and "English". A system language starting with zh reads as 繁體中文, anything else as English. The App window, the tray menu, the macOS application menu and the App's dialogs switch at once, with no restart.
- The Dashboard the App manages uses the same language. It switches to the App's language when it opens or refreshes its status, and changing the language in the Dashboard changes the App's setting too. If the App is on "Follow system" and you pick in the Dashboard the language the system already reads as, the App stays on "Follow system". A standalone server keeps the Dashboard's language in the browser, as before.
- The choice is kept in its own small file next to the App's settings, not in the settings file, so an older App version ignores it. "Follow system" removes the file. A damaged file reads as "Follow system" and never stops the App from starting.

### Changed

- The Work Intelligence skill's Knowledge page guide has a short "Page maintenance steps" list: keep the `review` read when checking a page and request an update (`full`) only for a complete rewrite, read a `truncated` context again until no `new` Sessions are left, and mark the page checked when nothing changes instead of saving the same sections. An A/B run on the synthetic fixture kept these three steps and dropped the others; results are in `docs/experiments/retrieval-baseline/ab-report.md` and the decision in `docs/decisions/2026-11-agent-guidance-ab.md`.

### Fixed

- After a desktop App upgrade, the App's own database no longer ends at a dead "Unsupported version" status. A database that only needs a schema update now shows "Needs update" (`SCHEMA_MIGRATION_BLOCKED`), and the Status and Data tabs offer one main button, "Back up and update database". "Retry start" becomes a secondary button meanwhile. A database made by a newer App still shows "Unsupported version" (`SCHEMA_TOO_NEW`).
- When the database is on storage that must not be updated in place (a cloud sync folder, a removable disk, or a hard link), the in-place button is not offered. "Copy to a local folder and update" copies it to the default data folder after confirmation, updates the copy and switches to it; the original file is not changed.
- New repair IPC channel `repair:approve-migration` previews the file again in the main process, then keeps the explicit consent and the pre-migration backup. If the update fails, nothing is changed and the error card asks to press "Back up and update database" again.

No schema change: the database stays at schema 35 and project exports keep the 1.6.64 format. The language choice is kept outside the desktop settings file, so going back to 1.6.64 needs no repair.

## [1.6.64] - 2026-11-23

[繁體中文更新說明](docs/releases/1.6.64.md).

### Added

- The Agent read audit records `responseChars`, the number of characters in the MCP response actually sent for each read (JavaScript string length, that is UTF-16 code units, not bytes or tokens): the text content plus `structuredContent` when present. Only the number is stored, never content. `GET /api/agent-reads` items carry it, `GET /api/agent-reads/stats` returns `responseChars: { count, p50, p95, total }` per tool (nearest-rank, rows with a recorded size only), and the System status page shows both.

### Changed

- SQLite schema 35 adds a nullable `response_chars` column to `agent_read_audit`. Existing rows stay NULL (unknown, not 0). The audit table is not part of project data export, so export and import formats are unchanged.

### Tests

- `scripts/agent-usage-report.mjs` reads local Claude Code session logs and prints only aggregates: turns, tool calls by name (Work Intelligence MCP tools listed separately), input, output and cache tokens deduplicated by message id, and MCP tool_result characters. It never prints message text, paths or project names. Its tests run with `pnpm test:scripts`, which CI runs on Ubuntu, Windows and macOS. Codex rollout logs are supported experimentally: checked against real Codex CLI 0.163 rollouts, including code-mode MCP calls and compaction chains, but not yet against Codex `/status`. `--debug-shape` prints only key names and types so the format can be checked locally.

### Documentation

- Retrieval and Knowledge page baseline in `docs/experiments/retrieval-baseline/`: a fictional fixture, 30 retrieval questions with hand-written gold, 5 policy cases, 5 Knowledge page end-to-end scenarios, a runner that calls the storage read functions directly, and a report with the A/B decision rules.

The database migrates from schema 34 to 35 on first start, after an automatic pre-migration backup. Reconnect Work Intelligence MCP when an Agent reports `restartRequired`. A build older than 1.6.64 cannot open the upgraded database (`DATABASE_SCHEMA_VERSION_TOO_NEW`) or import a project export made by 1.6.64; restore the pre-migration backup to go back.

## [1.6.63] - 2026-11-23

[繁體中文更新說明](docs/releases/1.6.63.md).

### Fixed

- Knowledge pages no longer mark Sessions an Agent never saw as covered. A save used to set the page's coverage to the save time, so Sessions left out of a truncated context, or finished between the read and the save, were hidden from the next review. `work_get_knowledge_page_context` now returns a `reviewToken`; when `work_save_knowledge_page` receives it, coverage ends at the last Session that read showed, and those Sessions stay new.
- Reusing an idempotencyKey with different sections in `work_save_knowledge_page` returns `idempotency_conflict` and writes nothing. It used to report `duplicate: true` and drop the new content, even when that content cited invalid sources or carried an invalid `reviewToken`.
- Saving a Knowledge page no longer silently overwrites a newer version. An Agent save with `reviewToken`, or a Web edit with `baseVersion`, returns `version_conflict` and writes nothing when the page was saved after that read or edit started. The Web editor keeps the draft open and says which version it conflicts with.

### Changed

- SQLite schema 34 adds two nullable columns to `knowledge_pages` for the Session coverage position. Existing pages keep their current coverage, and exports from schema 31–33 still import. Agent saves without `reviewToken` keep the old behavior and return `warnings`.

### Tests

- Deterministic storage tests for Knowledge page maintenance: checking unrelated Sessions, cited-source changes, void and restore, character-budget truncation, idempotent retries, source changes between read and save, and page/version consistency after a save.

The database migrates from schema 33 to 34 on first start, after an automatic pre-migration backup. Reconnect Work Intelligence MCP when an Agent reports `restartRequired`. A build older than 1.6.63 cannot open the upgraded database (`DATABASE_SCHEMA_VERSION_TOO_NEW`); restore the pre-migration backup to go back.

## [1.6.62] - 2026-11-22

[繁體中文更新說明](docs/releases/1.6.62.md).

### Changed

- Updated Vue from 3.5.42 to 3.5.45, Electron from 45.3.2 to 45.3.4, Vite from 6.4.6 to 8.3.8, and ESLint from 10.14.0 to 10.15.0. Vite 8 changes the default Dashboard build targets to Chrome and Edge 111, Firefox 114, and Safari 16.4.
- Updated the development dependency `@types/node` from 24.19.2 to 26.6.6. TypeScript now infers the path API from `path.win32` and `path.posix` in storage-risk checks and Agent integration records. Supported Node.js runtime versions are unchanged.

### Fixed

- Desktop unit tests and coverage resolve Electron mocks from the desktop workspace. Tests that use a mock can run without the Electron binary.

### Documentation

- Reworked the English and Traditional Chinese READMEs and updated the install, Agent setup, and troubleshooting guides to follow the desktop App workflow.

SQLite schema 33 requires no migration for this update.

## [1.6.61] - 2026-11-19

[繁體中文更新說明](docs/releases/1.6.61.md).

This patch release lets the desktop App take over a hand-written `pnpm start:mcp` registration, which reported a conflict on macOS 1.6.60. The schema stays at 33 and no migration is needed. Real-device acceptance on Windows 11 and macOS is still pending.

### Fixed

- **"Conflict, nothing written" for a hand-written pnpm registration.** Adoption ("改由桌面 App 管理") only knew `node <checkout>/apps/mcp/dist/launcher.js`, so `command = "pnpm", args = ["--dir", <checkout>, "start:mcp"]` in Codex `config.toml` and the Claude MCP entry was refused. It now reads `pnpm`, `pnpm.cmd` and `pnpm.exe` (absolute or on PATH, also behind `cmd /c`) with `--dir`, `-C`, `--dir=` or `cwd`, optionally `run start:mcp`, finds the checkout root, and rewrites only `command` and `args` to the launcher shim. `enabled`, other `env` keys, the other servers, `[hooks.state]` and a `cwd` that names another folder stay; a `cwd` that only named the checkout is removed, because the launcher would fail to start once that folder is gone. Undo restores both files byte for byte.
- **Another database is never swapped in.** `WORK_INTELLIGENCE_DB` follows the existing same-file check: when it names another file than the App's, nothing is adopted and the Agent card says so, with the choice the App already offered.
- **An adopted entry follows the App's database.** An entry is only adopted when its database is the App's file, so adopting removes its `WORK_INTELLIGENCE_DB` (an explicit variable would win in the launcher and pin MCP to the old file while the hooks follow the App). An `env` that held only that variable is removed with it; other variables stay. This applies to the node and pnpm forms, in Codex TOML (own table, dotted key, inline table) and in Claude JSON, and undo restores the files fully. Without the App's database to compare with, the variable stays as before.
- **The refusal now says what to do.** A plain "Preview changes" that is refused because an Agent has an adoptable hand-written registration points at "Let the desktop App manage it…". When a registration cannot be adopted, the card explains why in plain words and what the person can do; no command is asked for.
- **An old checkout hook beside the App's hook (Codex card stayed "conflict").** The hook adoption only knew `node <script>` written exactly as setup writes it. It now reads `node` by name or absolute path (also `node.exe`) with plain flags and any quoting, and `pnpm [--dir|-C <dir>] [exec] node <script>`; a flag that loads code (`--require`, `--eval`, …) is refused. When the App's own hook is already on the same event, the old hook is a duplicate and adoption removes it (its group goes too when it was the only hook; a sibling or third-party hook in the group stays), with journaled undo. A hook that is not ours is never touched or reported. A checkout's own `.codex/hooks.json` is never read for changes; if it also runs the reminder the card only says so.
- **Plugin hooks next to the App's hook.** The Agent card warns when the Agent's own Work Intelligence plugin brings finalize hooks (Codex: plugin enabled, or trust state for a `work-intelligence@…` hook in `[hooks.state]`; Claude Code: plugin enabled) while an App or checkout hook is installed, so the reminder may fire twice. The plugin is never changed.

- **A later `--dir` is not pnpm's.** `pnpm start:mcp --dir <other>` runs the entry's own directory; the flag after the script name is no longer taken as the checkout.

### Notes

- The database path of a refused adoption is shown only on the Agent card, never in the diagnostics summary.

## [1.6.60] - 2026-11-19

[繁體中文更新說明](docs/releases/1.6.60.md).

This patch release fixes the MCP connection count that stayed 0 on Windows 1.6.59, and closes the review notes of the 1.6.59 desktop work. The schema stays at 33 and no migration is needed. Real-device acceptance on Windows 11 and macOS is still pending.

### Fixed

- **MCP connection count stayed 0 on Windows (cause found).** An Agent wrote its observation to the config directory, but the MCP's lease lived in the OS temp directory, whose path depends on the `TEMP`/`TMP` the process sees (a restricted Agent environment, an 8.3 short name, a different case). The backend counted leases in another directory. Leases now live under the config directory, next to the observation, so the two sides cannot disagree about it; the old temp location is still read until 1.8.0. The lease scope uses the real path (and, on Windows, ignores case and separators).
- **The App's MCP never kept a lease.** The desktop runtime's MCP is a standalone bundle, and standalone bundles skipped lease registration altogether, so the count could not exceed 0 whatever the directory. A bundle running inside the App (scope variable set, or located in `<App root>/runtimes/<id>/`) now registers; a plain standalone install still does not.
- **A failed lease is no longer silent.** The MCP records its lease scope id, whether its directory is writable and the failure reason in `agent-observations.json` (an optional field; the file version stays 1 and an older App ignores it). Web System Status says why the count is 0 (different scope, unwritable directory, Agent disconnected, or not reported by an older MCP), and the diagnostics summary has an MCP lease section with the scope ids (8 characters), counts and booleans only, no paths.
- **Start failure before the service stopped.** A failed runtime preparation no longer marks the App stopped or in need of repair while a service is still running.
- **Database check had no deadline.** A read-only integrity check now ends with an explicit failure after the existing 5-minute limit; no timeout was raised. Maintenance no longer reports "data intact: false" when the step never ran.
- **A second server on the same database.** When the chosen port is held by another Work Intelligence server on the same database, the App no longer starts a fallback server (also for change-database and takeover); it reports the original error.
- **Backup location.** The folder is no longer created before it is classified, so a refused folder leaves nothing behind. If restoring the old folder fails after a failed restart, the result says so (`not-restored`) and goes through the repair flow instead of only logging.
- **Restore.** The database's WAL and SHM files are not emptied if an Agent opened the database while the staging copy was built; the restore stops with "database in use" and the current database is untouched.
- **Restore on a new computer.** Two missing projects with the chosen folder's name, or that would land in the same folder, are no longer mapped.

### Notes

- Not changed, with the reason: an unresponsive backend (`reportUnresponsive`) is ended through the same single stop path as any other stop, which reports a child that will not die in its result instead of throwing.
- Limits: the observation is written once per MCP process, so a heartbeat failure after the first tool list is not reflected in it; a `WORK_INTELLIGENCE_CONFIG_DIR` visible to the Agent but not to the backend would still split both. Whether Codex passes `TEMP`/`TMP` to its MCP could not be verified without a Windows machine.

## [1.6.59] - 2026-11-19

[繁體中文更新說明](docs/releases/1.6.59.md).

This minor release wires the gaps 1.6.58's guards listed, so every setting, message and channel the App ships is reachable from a window. The schema stays at 33 and no migration is needed. Real-device acceptance on Windows 11 and macOS is still pending.

### Added

- **Restore on a new computer.** 「從備份還原」 finds the backup's project folders that do not exist on this computer and asks, in a native dialog, where they are now: choose a folder (the App matches same-named project folders and maps the paths with the same logic as the CLI's `--remap-root`), repeat, skip or cancel. The page still sends only an opaque backup id; every path stays in main. The Web backup page's desktop text describes this.
- **Database maintenance in the App.** The Data tab can maintain the database (automatic backup, integrity check, VACUUM, search index rebuild) and check integrity read-only. It runs as a `maintenance` operation of the coordinator, is refused while another operation, an Agent connection or an import or backup is active, and asks first. The Status tab and the Web System Status show the reclaimable space and how the last run ended.
- **Last-working-port fallback.** When the chosen port is taken or not allowed, the service starts on the port the last verified start used, only after the usual health and identity check, and the Status tab says so. The user's setting is not rewritten. A database is never swapped automatically and a runtime is not rolled back; a fallback that fails too ends in the repair flow with the original error and no change to the data.
- **Backup location.** The Settings tab can change where backups go: native folder dialog, a write test, the database's storage policy (a network drive is refused; an external, cloud-synced or hard-linked folder needs a yes), a service restart so it uses the folder, and the old folder is restored if that fails. Existing backups are never moved, and the card says so.
- **Install label in diagnostics.** The diagnostics preview carries a short install label (the first 8 characters of the install id), so a report can be matched to an install without the full id.

### Fixed

- **MCP connection count stayed 0 on Windows.** 1.6.58 made the launcher name one lease scope for the backend and for an Agent's MCP, but the backend is not started through the launcher, so it never got the variable and counted leases in a different directory. The App now sets the scope for the backend too, and a process inside `<App root>/runtimes/<id>/` finds its App root from its own location when no variable is set (an older launcher, a client that starts the MCP another way). When an Agent has been seen connecting but no live record is visible, the Web status says so instead of "no connections to monitor yet".
- **Web status layout.** The note under the start-at-login rows ("change it in the desktop App's Settings tab") had no side padding and touched the card edge; it now lines up with the rows in light and dark and at narrow widths.
- **Concurrent settings writes.** All settings changes go through one serial queue that writes the file before it updates memory, so two overlapping changes cannot overwrite each other's fields.
- **Windows startup entry.** The App no longer re-registers its login item at every start when the system already holds a matching entry, so a "disabled" mark set in Windows' startup settings is not cleared.

### Tests and guards

- `lastKnownGood` and `installId` are no longer exempt from the settings-field guard.
- A new unused-export guard (`pnpm check:unused-exports`, knip, with a baseline that only shrinks); test-only helpers are tagged `@internal test-only`.
- A docs-claims guard fails CI when the user documents repeat a superseded claim (for example 「目前沒有還原流程」 or 「修復視窗」); the release checklist asks for `docs/user-guide.md` to change with every user-visible feature.

## [1.6.58] - 2026-11-19

[繁體中文更新說明](docs/releases/1.6.58.md).

This patch fixes three things seen in the packaged Windows App 1.6.57. The schema stays at 33 and no migration is needed. Real-device acceptance on Windows 11 and macOS is still pending.

### Fixed

- **Start at login can be changed after setup.** The Settings tab has a 「登入時自動啟動」 switch on Windows and macOS. The page sends only a boolean; turning it on still needs the user's own click as consent, the settings file is written atomically before the system login item is touched, and the card shows what the system really reports (for example, the entry was turned off in the system's startup settings) in zh-TW and English, with no command.
- **System Status shows the App, not the old service.** Under the desktop App, the 「登入自動啟動」 card shows the App's own login state and the database and backup folder the backend really uses. They were computed with the repository defaults, so the card showed `data` in a checkout, the Task Scheduler entry, `service\work-intelligence.task.xml` and `logs\server.log`. The old service appears only when it is detected, and points to the App's Status tab. This was a display error only: the backend opened the database the App passed, and no second database was in use.
- **MCP connections are counted for the App.** The lease directory was derived from each runtime's own root, and the backend and an Agent's MCP run from different `runtimes/<id>` folders, so the page showed 0. The launcher now gives both one scope, the App's runtime root (`WORK_INTELLIGENCE_APP_LEASE_SCOPE`). A runtime or launcher without the variable keeps the older root-based scope; old lease folders are not migrated because a lease lives only seconds.
- **Windows path spelling no longer splits the lease scope.** On Windows the scope path is lower-cased and uses one separator before it is hashed, so one install always maps to one lease directory.
- **A refused login-start change is reported as failed.** When the system refuses the login item, the switch answers failed with the real system state and the settings file is put back, instead of answering ok. On macOS a login item waiting for approval reads 「需要在系統設定核准」 with a button that opens the Login Items pane through the fixed target list, not "off".
- **Agent connection evidence on the Web page.** System Status now reads `agent-observations.json` with the same shared code as the App's Agent tab, so both show the same host clients and the same current, stale or none state. The login-start state sent to the Web page is re-sent when the system changes it behind the App's back, and the Settings switch re-enables itself after a failed change.

### Removed

- **Dead code and unused strings.** Unused page titles and headings in the shell messages, an unused update-link schema, two unused storage helpers, three unused shared constants, and the unused `blockingTab`, `recognised` and `other-sources-present` fields. The settings file keeps `active.runtimeVersion` and `active.serviceOwner`, because 1.6.57 refuses a file without them.

### Tests

- New guards: the repair channel four-way check (preload, `REPAIR_CHANNELS`, main handler, page call), a read and write check for every settings field, a use check for every shell message key, a registry of the files the product exchanges state through, and a no-command check over all of `apps/web/src`.

## [1.6.57] - 2026-11-19

[繁體中文更新說明](docs/releases/1.6.57.md).

This is the last V1 patch. It fixes the medium and low findings of the 1.6.55 review that were left after 1.6.56. The schema stays at 33 and no migration is needed. Real-device acceptance on Windows 11 and macOS is still not done. Not done in this release: L-05 (build provenance attestation, no verified action SHA was available), the content hash in the runtime id (M-08), Git Bash coverage of the Windows hook command (M-13), and L-29 (a remote branch of the repository owner).

### Fixed

- **One activity gate for every restart (M-01, M-02, M-04).** Change database, change port, copy to a local disk and the storage verdict ask the backend what it is doing before stopping it, through the same gate and the operation coordinator. On Windows the final kill takes the whole process tree, and the server's shutdown grace (7 s) stays under the App's.
- **Retry and recovery (M-03, M-05).** A Windows task query that does not answer is "unknown", not "none". An automatic retry that meets a held lock tries again and then shows the failure.
- **Database switch and runtime messages (M-07, M-08).** After a database switch the page tells the user to reopen Agents. A locked runtime folder says to close the Agent that uses it (`RUNTIME_IN_USE`).
- **First start after an install (M-09).** On Windows the ACL stamp is taken after `current` moves, so the first start reads no ACL again; a failed check restores the previous pointer.
- **Supply chain (M-10).** The SHA-256 of the bundled Node.js archives is pinned.
- **Agents one by one (M-17).** Agent setup is chosen per Agent; a conflict in one Agent no longer blocks the other.
- **Codex: remove, then set up again.** Removing Codex also removes the per-tool approval tables Codex adds after our block (an undo restores them), and a file that holds only such approvals is no longer reported as a conflict: setup writes its block in front of them and keeps the approvals. A registration that is not a command (for example a `url`) is still left alone.
- **System Status no longer asks for a reconnect that cannot help (desktop and standalone).** The packaged runtime now carries a verifiable MCP build identity: the build embeds the contract id and a hash of the shipped bundles, and the status reads the bundles themselves instead of looking for the repository's `packages/*/dist`. A bundle that was changed afterwards, or one that cannot be read, still reads as unknown.
- **No command on the desktop status page or restore steps.** The page subtitle, the empty maintenance hint and the restore-from-export steps point to the App's Diagnostics and Data tabs instead of `pnpm` commands; the web server keeps its own wording. The no-command guard now scans the whole web locale, and a string that reads like a command has to be listed with its reason.
- **Agent cards show a real connection.** The Agent page now reads what the MCP server records when an Agent host completes `initialize` and `tools/list` (`agent-observations.json` in the config directory, the same one the server writes) and compares it with the tool-contract fingerprint the runtime ships (written at build time, so the server need not start). A host that saw the current contract reads "observed connected", an older one "needs reconnect"; Codex (`codex-mcp-client`) and Claude Code (`claude-code`) are mapped, unknown clients and the self-test are ignored, and without the runtime's fingerprint nothing is claimed as connected. Before, both cards stayed on "configured, unverified" because the file was never read.
- **Restore (M-14, L-24).** The final rename retries under a Windows file lock, old WAL/SHM files are settled before the replacement, and the restore check is a full `integrity_check`.
- **Import (M-18).** A UTF-8 byte order mark at the start of an import file is skipped.
- **Hook command (M-13).** A Windows-only test hands the hook command to cmd.exe and PowerShell.
- **Low findings.** Diagnostics mask more absolute folders, the extended-length prefix and the real database path (L-01, L-02); the desktop log is created 0700/0600 (L-03); `launchctl` runs from its system path (L-04); the port change confirmation names a staged import preview (L-06); agent and first-run handlers take the page-action lock (L-07); a running backend is health-checked every minute and ended after three misses (L-09); Windows USB disks read as removable (L-11); runtime cleanup keeps the named fallback and stops retrying a grace period (L-12, L-13); a vanished lease is recreated again (L-14); copied runtime files are flushed before the install commits (L-15); file-manager junk files such as `.DS_Store` no longer fail runtime verification (L-16); group-writable runtime files are accepted on purpose and documented (L-17); the config rename retries under a Windows file lock (L-21); Agent setup keeps a config file's indentation and trailing newline (L-22); the project export stops as soon as it passes the 256 MiB import limit (L-23); leftover transfer folders are swept hourly while the App runs (L-25); a background worker request has a 30-minute watchdog (L-26); the App/Dashboard theme difference is documented (L-27); two helpers only tests used are removed (L-28).
- **CI (L-18, L-19).** The runtime spike workflow always starts and decides internally which jobs run; desktop smoke covers plugins and gates the release. The six Spike check names are unchanged.
- **Test stability.** The SQLite timing test holds every transaction so its record count is deterministic; the Windows update-check tray test asserts the pushed state, not the first request's latency.
- **Schema:** no change (33).

### Known gaps

- L-05, M-08 (content hash in the runtime id), M-13 (Git Bash), L-29, and real-device acceptance, as above.

## [1.6.56] - 2026-11-18

[繁體中文更新說明](docs/releases/1.6.56.md).

This release fixes the high-severity findings of the 1.6.55 review. Crash recovery now runs at startup, restore is available inside the App, and the App no longer asks users to run commands. The schema stays at 33 and no migration is needed. Real-device acceptance on Windows 11 and macOS is not done yet, and restore still does not retry the final rename on Windows (M-14, planned for 1.6.57).

### Fixed

- **Crash recovery is wired into startup (H-01, M-06, L-10).** The main process runs `recoverAtStartup` after settings are read and before first-run setup or backend start. Interrupted operations are closed from real state (settings file, database identity and schema, child process, old-service detection), never from the journal. An empty journal costs one read. Results appear as a dismissible banner on the Status tab. A corrupt journal is renamed aside and recovery starts from an empty journal. An orphaned local copy is removed by recovery.
- **Restore inside the App (H-02).** The Data tab has a restore flow that uses opaque one-time backup tokens, runs through `OperationCoordinator` as kind `restore`, rejects newer-schema and non-Work Intelligence files, and warns to close Agents first.
- **Remove Agent setup (M-11).** The Agent tab has a Remove Agent setup action that uses `uninstallPlan`, with the same preview and transaction as install.
- **Undo falls back to entry-level removal (M-12).** When the file hash no longer matches, undo removes only the entries this app added.
- **No commands in the legacy-service flow (M-15).** The copy-command button is removed. The `openSystemSettings` action opens Task Scheduler on Windows (`%SystemRoot%\System32\taskschd.msc` through `shell.openPath`), and Login Items on macOS with a LaunchAgents folder fallback.
- **Copy and busy messages (M-16, L-08).** Copy points at the Status, Settings and Agent tabs, dead strings are deleted, and the busy message gives the real reason.
- **Manual-repair message (L-20).** The result no longer claims that a rollback happened when manual repair is needed.
- **Operation kinds.** The unused `update-install` kind and `advance()` are removed. The kinds in use are `apply-agent` and `restore`.
- **Guard test.** `tests/desktop-core/no-command-copy.test.ts` forbids pnpm, npm, terminal and command wording in desktop strings.
- **Schema:** no change (33).

### Known gaps

- M-14: the final rename in restore is not retried on Windows (planned for 1.6.57).
- Windows 11 and macOS real-device acceptance is not done.

## [1.6.55] - 2026-11-18

[繁體中文更新說明](docs/releases/1.6.55.md).

This release turns the desktop App into one window with tabs (Status, Agent, Settings, Data and Diagnostics, plus Setup while first-run setup is needed), and moves the design tokens into a package shared with the Web app. The schema stays at 33 and no migration is needed. Real-device acceptance on Windows 11 and macOS is not done yet.

### Added

- **Single window with tabs.** The App opens one window with WAI-ARIA tabs. Setup appears first and only while first-run setup is needed. Switching between settings pages no longer needs the tray menu. The last tab is remembered for the App session only, through the new `app:get-tab` and `app:remember-tab` IPC, which check the sender and validate input strictly.
  - Tabs support arrow keys, Home and End, roving tabindex and a visible focus ring. A busy badge shows on a tab while an operation runs.
  - Diagnostics preview, a pending confirmation and in-flight operations survive tab switches.
  - The 4-second poll updates only what changed and never moves focus.
- **Setup complete card.** After first-run setup finishes, the Status tab shows a one-time 「開始使用 Work Intelligence」 card with a button to Set up Agents.
- **Shared design tokens.** `packages/ui-tokens` holds the tokens moved verbatim from `apps/web/src/styles/tokens.css`. The Web build output is byte-identical apart from the import path.
- **Tests.** 12 new shell-window tests in the Linux desktop smoke (89 passed on Linux), a macOS-only shortcut test for Cmd+C/V/X/A/Z/W, and a test that forbids raw colours in the desktop renderer. Packaged smoke and packaged page screenshots run in the Desktop package, and light and dark screenshots of every tab, plus the NEEDS_REPAIR and needsSetup states, are uploaded as CI artifacts.

### Changed

- **Tray menu is shorter.** It shows an optional legacy-service status line (only while the start is held), 「完成首次設定…」 (only while setup is needed), Open Dashboard, 「開啟 Work Intelligence…」, Check for updates… and Quit. Check for updates… opens Settings and starts a check. Tray items, startup flags and Web open requests focus the single window and select the tab; they never open a second window.
- **Menu bar is reduced.** Windows and Linux have no application menu. macOS has a minimal menu: App (About, Hide, Hide Others, Show All, Quit), Edit (undo, redo, cut, copy, paste, select all) and Window (Minimize, Close Window with Cmd+W, which closes the window and does not quit). There is no View, reload or DevTools menu, and DevTools is off in packaged builds.
- **Theme follows the OS.** The window switches between light and dark live with the operating system setting.
- **Window size.** Default 920x760, minimum 720x560, clamped to the work area. The last size and position are kept for the session only.
- **Schema:** no change (33).

### Security

- **No new privileged IPC.** The CSP, the IPC allowlists and the OperationCoordinator BUSY rules are unchanged.

## [1.6.54] - 2026-11-18

[繁體中文更新說明](docs/releases/1.6.54.md).

This release makes diagnostics export preview-first, removes old runtimes only when no running process holds them, and adds a test-only Windows SQLite timing measurement. The schema stays at 33 and no migration is needed. Real-device acceptance on Windows 11 and macOS is not done yet.

### Added

- **Diagnostics export preview (DT-19).** 「匯出診斷資訊」 in the repair window opens a preview of the exact text to be saved, with a masking summary per category and a count of the non-App output lines left out. 「儲存檔案…」 writes exactly the previewed text (mode 0600 on POSIX); 「取消」 or Esc closes it. Only a manual export writes a file. Nothing is uploaded and there is no telemetry (ADR-29).
  - Masking covers user home folders on Windows, macOS and Linux (including names with spaces and the JSON-escaped form), UNC paths, the database and backup paths, email addresses, the dashboard one-time handoff code, secrets in URL parameters and fragments, URL credentials, and token shapes (JWT, PEM private keys, AWS, Slack, GitHub and OpenAI-style keys).
  - A second, independent scan checks the masked text. If anything is still found, the export is refused with `DIAGNOSTICS_SCAN_FAILED`.
  - The file is capped at 1 MiB. The oldest output lines are dropped first, then the oldest errors, and the file records how much was dropped.
  - A preview is valid for 10 minutes, can be saved once, and only from the window that asked for it.
- **Runtime leases (DT-24).** Every launcher action (MCP, serve and hooks) writes a lease containing only the action name and creation time, and removes it on exit. MCP and serve renew it every 60 seconds. A lease not renewed across two heartbeats of the App's monotonic clock counts as gone.
- **Windows SQLite timing (test only).** With `WI_SQLITE_TIMING=1`, set only on Windows CI for the unit tests and the SQLite stress job, a test helper records SQLite calls over 1 second, `BEGIN IMMEDIATE` waits, database open times, every `wal_checkpoint` call and tests over 10 seconds. It never records bound values. The production bundle check fails if the helper reaches a bundle. No threshold, timeout or assertion changed.
- **Tests.** Diagnostics tests, including linear-time checks on about 75 adversarial input shapes of 200,000 characters (each under 200 ms); runtime lease and cleanup tests; a Windows-only file-lock test; and a desktop smoke test that checks the saved file equals the preview.

### Changed

- **Old runtimes are removed after a deferred check.** An older runtime is removed only when it has been retired for at least 7 days, no lease holds it, and Windows lets the folder be renamed aside. Updates never delete a runtime or wait on a lock. A deferred removal is retried after 10 and 30 minutes, then hourly while the App runs, and at the next start (ADR-16).
- **Idle import previews no longer block a port change.** A staged import preview that no operation is reading no longer blocks a port change, which previously could be refused for up to 30 minutes. Running imports, backups, exports and restores still block. The port section shows a notice only when the change actually discarded a preview; the staged file is removed on App restart, when the Web page is left, and on `pagehide` (ADR-27).
- **Hook and MCP status recognizes launcher installs.** The Web status page and the desktop Agent page share one recognizer for hook commands (launcher, checkout or other), and each required event and matcher gets its own state. An MCP entry named work-intelligence counts as registered only when its command is Work Intelligence. The API stays backward compatible.
- **Schema:** no change (33).

### Security

- **Linear-time redaction.** The old redactor had a pattern that could take minutes on crafted input. The patterns were rewritten to run in linear time.
- **Refuse on a failed final scan.** An export whose masked text still matches a secret pattern is refused, not written.

## [1.6.53] - 2026-11-18

[繁體中文更新說明](docs/releases/1.6.53.md).

This release adds a manual update check to the desktop App. It runs only when you press 「檢查更新」: nothing is checked at launch, in the background or while idle, and there is no setting to turn it on, because the press is the consent. The App shows the latest version and its release notes, offers the installer for your platform in the default browser, and never installs anything itself. The schema stays at 33 and no migration is needed. Real-device acceptance on Windows 11 and macOS is not done yet.

### Added

- **Manual update check.** The repair window's 「更新」 card has 「檢查更新」, and the tray has 「檢查更新…」, which starts the check in the main process (sharing one request with the button) and opens the window (ADR-40).
  - The request is made only by the main process: `GET https://api.github.com/repos/<owner>/WorkLog.Ai/releases?per_page=20`, in a memory-only session with no cookies or credentials, no cache and no redirects. It sends no version, OS, machine id or token, and the `Accept-Language` header the browser stack adds is stripped. It times out after 10 seconds, also when a response stalls after its headers, and the response is capped at 1 MiB, also when it is chunked. Only one check runs at a time.
  - Drafts and pre-releases are skipped. A tag must be `vX.Y.Z`; the highest version is compared with the installed one.
  - The states are: up to date; newer (version, date and release notes); offline; rate limited (403 with no quota left, or 429), with the reset time and no automatic retry; secure connection failed (an untrusted certificate or TLS failure, often a proxy or security software); no stable release; and error. A link the system cannot open is reported, not shown as opened. Every state offers 「開啟發行頁面」.
  - Release notes are plain text only, with control and bidi characters removed, capped at 20 000 characters.
  - The primary button opens the platform installer (`Work-Intelligence-<x.y.z>-win-x64-setup.exe`, `-mac-arm64.dmg` or `-mac-x64.dmg`) in the default browser. A hint next to it says to verify the download with `SHA256SUMS.txt` from the release page. Other platforms and architectures get the release page only.
  - Download links are rebuilt from the tag and opened only when they are exactly this repository's github.com release URLs.
- **Daily audit-exception watch.** `.github/workflows/audit-exceptions-watch.yml` runs `node scripts/check-audit-ignores.mjs --registry` at 03:37 UTC and on manual dispatch. It has `contents: read`, no secrets, no install step, and is not a PR check. It fails, and GitHub emails the owner, when npm publishes a patched release of an ignored package or the audit no longer reports the advisory; the failure prints the removal steps. There are no exceptions now, so it passes; it stays as general infrastructure. See [相依套件稽核例外](docs/security/audit-exceptions.md).
- **Tests.** 82 unit tests (`tests/desktop-core/update-check-{logic,request,controller}.test.ts`, `tests/desktop-core/dashboard-link.test.ts`) and 24 desktop smoke tests (`apps/desktop/tests/desktop-smoke/update-check.spec.ts`) against a local fake GitHub server. The smoke tests prove that no request is made at launch or while idle, and cover the button flows, rate limiting, timeout, malformed responses, HTML shown as text, a bad asset URL (release page only), the exact request header set, one request per tray click with none on window close or reopen, a stalled body, a chunked body over 1 MiB, no stable release, and the notes keeping their scroll position on refresh. The test-only API-origin and platform overrides exist only in unpackaged test builds.

### Changed

- **Installers are not signed.** The update card says so: macOS is ad-hoc signed and Windows is unsigned, so Gatekeeper or SmartScreen may prompt when you install manually (ADR-38). Your data is kept.
- **Schema:** no change (33).

### Security

- **vue-router 5.5.0 → 4.6.5; the GHSA-fc5q-39xc-vjpf exception is removed.** vue-router 5.x pulled picomatch (ReDoS, no patched release) into the production tree through its build-time file-routing tools. 4.6.5 depends only on `@vue/devtools-api`, so `pnpm why picomatch --prod -r` is empty and `pnpm audit --prod --audit-level high` passes with no exception; the audit command and level are unchanged. `auditConfig.ignoreGhsas` and `ALLOWED_AUDIT_IGNORES` are both empty, and the unit test pins the allowed list to empty. The web app uses no 5.x-only API, so no code changed; history mode, deep links and back/forward behave as before. Web JavaScript grows by 1,936 B (899 B gzipped): 1,008,770 → 1,010,706 B.
- **Dependabot ignores vue-router >= 5.** Revisit when vue-router 5.x no longer depends on picomatch or picomatch ships a fix (>= 4.0.8); tracked under 「待重新評估」 in [相依套件稽核例外](docs/security/audit-exceptions.md), because the daily watch only covers listed exceptions.
- **Update check.** The App sends one anonymous GET to the GitHub releases API, and only after a button press. It never installs an update in-app (ADR-25).

## [1.6.52] - 2026-11-17

[繁體中文更新說明](docs/releases/1.6.52.md).

v1.6.51 was not released on its own; this release includes all of its changes (see [1.6.51](#1651---2026-11-17)).

This release adds upgrade-sample, migration-interruption and restore tests (DT-32), and a multi-process SQLite WAL stress suite (DT-07). Restore now verifies the migrated copy before it replaces the live database. The schema stays at 33 and no migration is needed. Real-device acceptance on Windows 11 and macOS is not done yet.

### Added

- **Upgrade samples (DT-32).** Three samples written by real builds (v1.6.8 at schema 31, v1.6.21 at schema 32, 1.6.51 at schema 33) are upgraded through the real store in `tests/storage/upgrade-samples.test.ts`. They are regenerated by hand with `node scripts/generate-upgrade-fixtures.mjs`, never in CI. A new migration must ship the sample of the previous schema; the guard test fails and names the command.
- **Interruption tests with real processes.** `tests/storage/migration-interruption.test.ts` kills the process inside the migration transaction, during the pre-migration backup, at 20 seeded random times, and during a restore. The database always stays all-old or all-new, and no partial backup is published.
- **Desktop smoke for an interrupted migration.** `apps/desktop/tests/desktop-smoke/migration-interruption.spec.ts`: a backend killed after the migration started goes to `NEEDS_REPAIR` and never returns to the old service; the next repair migrates once. The hold that stops the child before it opens the database exists only in the smoke runtime (`desktop-runtime-spike/build.mjs --desktop-test-build`, esbuild define `__WI_DESKTOP_TEST_BUILD__`); the runtime a packaged App ships has neither the code nor the variable name, and `check-production-bundle.mjs --runtime` checks it.
- **SQLite stress suite (DT-07).** `pnpm test:sqlite-stress` (not part of `pnpm test`) runs writers, readers, a checkpointer, a `VACUUM INTO` snapshotter and seeded SIGKILLs for 45 seconds, then checks integrity, foreign keys, FTS5, exactly-once acknowledged writes and restored snapshots. Thrown `SQLITE_BUSY` is gated: writers may throw at most `max(5, ceil(2% of their writes))`, readers, the checkpointer and the snapshotter none; the `busy` flag of `PRAGMA wal_checkpoint` stays report-only. `perf-results/sqlite-stress-<platform>.json` records the numbers and the applied limit per OS (`busyGate`), and is written before a failed gate fails the test; the packaged smoke's 6-second run applies the same gate. CI adds three jobs, `SQLite stress (ubuntu-latest|windows-latest|macos-latest)`; required checks are now 23.
- **Packaged runtime check.** The packaged smoke asserts the SQLite version and FTS5 of the App's bundled Node and records them in the package results.

### Changed

- **Restore** verifies the migrated staging copy (`quick_check` and `foreign_key_check`) before it is renamed over the live database. A failed check raises the new error `RESTORE_VERIFY_FAILED`; the live database is not changed and the staging copy is removed.
- **Storage (Node 26) CI job** also runs `check-sqlite-version`.

### Security

- **Audit exception for GHSA-fc5q-39xc-vjpf** (picomatch <= 4.0.7 ReDoS, high), approved by the user. It is the only entry in `auditConfig.ignoreGhsas` in `pnpm-workspace.yaml`. The audit command, its level and the CI and release audit steps are unchanged, and no overrides are used.
  - The path is `apps/web` > `vue-router` 5.5.0 > `picomatch` 4.0.7, also via `tinyglobby`/`fdir` and `unplugin-utils`.
  - It is build-time only: the `pnpm build` web dist contains no picomatch code.
  - Every glob comes from the repository, never from user input.
  - No patched release exists yet; remove the exception once picomatch >= 4.0.8 ships.
  - `node scripts/check-audit-ignores.mjs` (run in CI) fails when an exception is stale, and a unit test pins the list to this one entry.
  - See [docs/security/audit-exceptions.md](docs/security/audit-exceptions.md).

## [1.6.51] - 2026-11-17

[繁體中文更新說明](docs/releases/1.6.51.md).

v1.6.51 was not released on its own; it ships with v1.6.52.

This release adds two desktop pieces after stage 4: changing the port from the App (DT-14) and a file-system risk policy for the database location (DT-08). The schema stays at 33 and no migration is needed. Real-device acceptance on Windows 11 and macOS is not done yet.

### Added

- **Changing the port from the App (DT-14).** It is in the repair window's 「連接埠」 section and the tray item 「變更連接埠…」. There is no port control in Web.
  - The Web system status page shows the current address and 「在桌面 App 變更連接埠」. The button only asks the App to open its port section (`POST /api/desktop/open-port-settings`, at most once per second). It hands over whitelisted non-secret preferences and the current route; the App keeps them in memory only, for one use and at most 2 minutes.
  - Accepts integers 1024–65535. Browser-restricted ports are refused. Choosing the current port does nothing.
  - An occupied target is refused before anything is stopped. A port the OS does not permit reports `PORT_NOT_PERMITTED` (EACCES/EADDRNOTAVAIL, including the Hyper-V/WinNAT excluded ranges on Windows), distinct from `PORT_OCCUPIED_BY_OTHER`.
  - Refused while another App operation runs, or while the backend imports, backs up or exports.
  - Order: native confirm, stop, start on the new port, verify through private IPC and the HTTP proof, then one atomic settings write of `desired.port`, `active` and `lastKnownGood`. A failure restarts on the old port; if that also fails, the repair window's port section is available. A crash mid-change leaves the old port.
  - After success the App opens the Dashboard at the new address with a one-time URL fragment, which the page reads, clears from the address bar, and uses to restore whitelisted preferences and the route.
- **File-system risk policy (DT-08).** At start (in parallel with the backend) and when choosing a database, the App classifies the database location as none, network drive, removable drive, cloud-sync folder, hard link or unknown.
  - Network drives are refused as the App's database. The backend stops and the App goes to repair with `DB_STORAGE_NETWORK`; retrying stays refused.
  - UNC paths stay refused, with a message to copy the database to a local disk first.
  - Removable, cloud-sync and hard-link locations are never a one-click 「沿用」; they need a consent checkbox that states the reason. The App never migrates the schema there.
  - Unknown blocks only the one-click choice, never startup or a schema update.
  - 「複製到本機磁碟並改用」 (first-run and repair pages): a native confirm, a free-space check, a consistent `VACUUM INTO` copy through a read-only preview child, `PRAGMA quick_check` on the copy, and a non-overwriting name (`work-intelligence-local.sqlite`, `-2`, ...) in the App's default data folder. The App then switches to the copy through the normal journaled change and upgrades it. The original file is never changed or deleted.
  - 系統狀態 shows the risk as a warning.
- **Status fields.** `GET /api/system/status` `desktop` gains `activePort` and `storageRisk`.

### Changed

- **Tray:** new 「變更連接埠…」 item.
- **Error codes:** `PORT_NOT_PERMITTED` and `DB_STORAGE_NETWORK` are added.

## [1.6.50] - 2026-11-17

[繁體中文更新說明](docs/releases/1.6.50.md).

This release finishes the old-service and Agent-takeover parts of stage 4 of the desktop app plan. The schema stays at 33 and no migration is needed.

### Added

- **「停用舊的登入服務…」 in the App.** It is on the old-service card of the first-run page and the repair window, and in the tray, which opens the repair window. There is no Web button. It is offered only for a definition that detection recognises and whose checkout is known.
  - A read-only preview explains in plain zh-TW what happens. The commands are only under 「詳細步驟」.
    - On Windows: 「正在執行的舊服務會被立即結束；已儲存的資料不受影響，正在寫入的一筆可能需要重做。」
    - On macOS and Linux the service stops gracefully.
  - An import (a fresh `import-*` transfer directory with its marker) or a backup (a staging directory whose owner is alive) shows 「舊服務可能正在匯入或備份，建議稍後再停用。」. The user may continue with 「仍要停用」.
  - 「停用」 asks once more in a native dialog, with Cancel as the default.
  - The disable acts only on exactly what was previewed:
    - detection now carries a SHA-256 of a recognised definition, and the disable detects again first: if the definition, checkout or port changed, nothing is done;
    - the file is removed only while it is still that regular file;
    - commands are argv arrays with fixed names only.
  - Same steps as `pnpm service:uninstall`. Nothing is removed until the port is free and, on Windows, the runner's process trees are gone (bounded). A final detection must find nothing.
  - It runs under the operation lock as a new `legacy-disable` journal kind.
  - When the old service used the App's database, a read-only `PRAGMA quick_check` runs before the App opens it. On failure:
    - `DB_INTEGRITY_CHECK_FAILED` is recorded;
    - the repair window shows the database;
    - nothing starts.
  - 「立即啟動」 is offered only in an interactive launch with settings and no backend running. The App never starts by itself after a disable.
- **Windows runner descendants (DT-13).** Only `node.exe` processes whose command line names this checkout's `scripts\service-runner.mjs` are ended (`taskkill /T`). The match is normalised and case-insensitive, and the path must stand alone. Every descendant (pnpm, the old server, conhost) is found by parent id and waited for, never ended on its own.
- **Desktop preview `quickCheck`.** The child preflight message gains optional `quickCheck: true`. It runs `PRAGMA quick_check` on the same read-only handle, and a failure reports `unreadable` with a fixed detail.

### Changed

- **"改由桌面 App 管理" takes over checkout entries only when they use the App's database.** The database is compared by file identity. An entry on another database (explicit `WORK_INTELLIGENCE_DB`, or the checkout default) is refused and nothing is rewritten. Its card instead offers 「改用這份資料庫」, which previews that database in the repair window for the user to confirm.
- **Tray:** "如何移除舊服務" is now 「停用舊的登入服務…」.

### Fixed

- **Independent review of the disable and adoption (this release).**
  - The App's own backend on the old port counts as the port being free.
  - After a failed `bootout` / `disable --now`, nothing is removed while `launchctl print` / `systemctl is-enabled` still finds the service.
  - The database is checked after any stop, also when a later step fails. Only a failed `quick_check` is reported as `DB_INTEGRITY_CHECK_FAILED`. A check that could not finish (locked, a 5-minute timeout, a child failure) is "unverified": no error is recorded and 「立即啟動」 is not offered.
  - Windows warns about the hard stop when a runner of the checkout is alive even though the task reads as stopped.
  - An import or backup that starts after the preview is warned about before the dialog.
  - Adoption is refused per Agent, and not at all without an App database.
  - The packaged-smoke pid-reuse guard compares each ancestor with the earliest known time on the walk.

- **Windows packaged smoke: a Firefox background task's own children no longer count as a browser the App opened.** The v1.6.49 release run (44091619638) failed the uninstaller test on a `-contentproc` child of the Firefox Default Browser Agent. A candidate is now excluded when its nearest browser ancestor, found by parent pid with a pid-reuse guard, is a Firefox `--backgroundtask` that does not name the Dashboard. A new child of an already running normal Firefox still counts. Failure lines also print the start of the parent's command line.

## [1.6.49] - 2026-11-17

[繁體中文更新說明](docs/releases/1.6.49.md).

This release is the second part of stage 4 of the desktop app plan:

- a first-run page (DT-01);
- Agent setup inside the App;
- taking over checkout Agent registrations ("改由桌面 App 管理") with a preview diff and undo;
- read-only detection of the old `pnpm bootstrap` login service.

The schema stays at 33 and no migration is needed.

### Added

- **First-run page (DT-01), for a new install only.** An install that already has `desktop-settings.json` (an upgrade from 1.6.47 or 1.6.48) never sees it.
  - "使用預設設定開始" is on the first screen from the first paint. It stays disabled, with "正在檢查…完成後即可使用", until the detection is done, and the main process refuses it before then.
  - A read-only detection offers existing databases:
    - the standalone location;
    - the environment;
    - the old service definition;
    - checkout MCP registrations of the Agents.
  - Each database gets one read-only preview, with its status and project count. A database that needs a schema update needs an explicit tick.
  - Nothing is written, created or bound before the user chooses.
  - The default start creates a new empty database at the default location, writes the settings only once the start worked, and opens the Dashboard. A failed start removes the database it created (ADR-27).
  - "稍後再說" and a `--background` new install show no window; the tray offers "完成首次設定…".
- **Agent page in the App window.** It opens from the tray ("設定 Agent…") or with `--open-agent-setup`, including as a second launch.
  - Cards for Codex and Claude Code show:
    - the status (ADR-34);
    - who owns the MCP entry and the hooks;
    - any checkout found.
  - "預覽變更" shows a per-file diff with the home shown as `~`. "套用變更" applies exactly the previewed plan with the DT-21 journal and refuses on conflicts. A file too large to diff needs the tick "我了解有檔案無法顯示差異" first, enforced by the main process. "測試連線" runs MCP `initialize` and `tools/list` through the fixed launcher. "復原上次變更" restores from the journal, and an unfinished journal is recovered at the next start.
- **"改由桌面 App 管理…"** takes over hand-written registrations that point at a checkout. It previews first and can be undone; unrecognised entries are left alone, with the reason shown. The agent-setup package gains `adopt`, `findCheckoutRegistrations`, `undoAgentSetupOperation` and `describeAgentSetupMutations`.
- **Web: "在桌面 App 設定 Agent"** on the status page, only when the backend is desktop-managed.
  - `/api/system/status` gains `desktop: {managed, legacyService?}` in desktop mode.
  - `POST /api/desktop/open-agent-setup` answers 202 (at most once per second) in desktop mode and 404 standalone. The Web never writes Agent files.
- **Old login service detection.** The App detects the service `pnpm service:install` leaves behind (LaunchAgent, systemd user unit, Windows task), read-only.
  - The exact warning "偵測到舊的登入服務（pnpm bootstrap）也在使用這份資料庫；同時執行兩個後端可能造成問題" appears in the first-run page, the repair window and the Web status page, with the exact removal command and a copy button.
  - Database paths are compared by their real path. A definition the OS no longer has registered counts as no service.
  - **Running (or not known to be stopped):** the App does not start its backend on that database (`LEGACY_SERVICE_ACTIVE`, never retried automatically) until the user confirms "仍要啟動", which lasts until the App quits.
  - **Stopped but enabled at login:** a `--background` login start does not start the backend. The tray shows "偵測到舊的登入服務也使用這份資料庫，未自動啟動" with "仍要啟動" (confirmed first) and "如何移除舊服務", and the OS shows at most one notification per run (fail-open). An interactive start starts with the warning and "下次登入時會啟動。".
  - **Disabled or not installed:** starts normally.
  - A port taken by the old service is named as such.
- **Desktop child protocol.** The preflight request gains `createIfMissing`, which creates a new database only where no file exists. The start message gains optional `desktop` facts, and a new child-to-parent `open-agent-setup` message is added.

### Changed

- **The fixed launcher hands Agents the App's database (ADR-39).** Without `WORK_INTELLIGENCE_DB`, every MCP and hook run reads the App's committed `desired.databasePath` through `<runtime root>/desktop-settings-path`. An explicit `WORK_INTELLIGENCE_DB` always wins. Invalid settings fall back to the standalone rule, with one stderr line for MCP and none for hooks. The cost per hook run is a median of 0.44 ms on Linux, against a 5 ms budget.
- **The Agent skill is packaged once**, as `resources/skills/work-intelligence/SKILL.md` outside the asar.

### Fixed

- **Masking the home folder no longer touches a sibling folder** that shares its prefix (for example `/home/tester2`).
- **A background-process out-of-memory is reported as 413 again on macOS arm64** (1.6.48). V8's native stack trace after its report could be longer than the 8 KiB of stderr that was searched, so the exit was reported as a plain 500. The report is now recognised as it arrives, carrying only a few bytes between chunks.
- **Telling two files apart on Windows uses the exact file id.** The recall evaluator, restoring a backup and the MCP launcher's change checks read the 64-bit Windows file id as a JS number, so two different files on volumes with wide ids could look like one: the recall evaluator then refused a question file as if it were the database. They now share one bigint comparison.

## [1.6.48] - 2026-11-17

[繁體中文更新說明](docs/releases/1.6.48.md).

This release finishes the large-transfer part of stage 4 of the desktop app plan. Project-data import, preview and export stream through an isolated background child process, so memory no longer grows with the file and running out of memory ends only that child. The import cap rises from 50 MiB to 256 MiB, and the Web UI uploads the raw file once to a server-staged import instead of parsing it in the browser. The desktop App gains a WI icon that matches the brand mark and success feedback after a repair. The schema stays at 33 and no migration is needed.

### Added

- Staged Web UI import: `POST /api/import/staged` (raw export body, optional `?strategy=`) saves the file under the transfer root and answers 201 with a 256-bit `stagingId`, `expiresAt`, a header (schema version, export time, scope, projects) and the first preview. `POST /api/import/staged/:id/preview` and `POST /api/import/staged/:id` take only the choices; `DELETE /api/import/staged/:id` cancels (204). A staged file is removed after a successful import, on cancel, 30 minutes after upload, at shutdown and by the start-up sweep. At most 2 are kept: another upload removes the oldest idle one, or is refused with 409 when both are in use. Unknown or expired ids answer 404. The existing `{bundle}` JSON endpoints are unchanged.
- Desktop repair success feedback: after a successful user-started repair the repair window shows the database path and project count, sends one notification, closes and opens the Dashboard once. Background starts and automatic retries do not. The backend ready message gains an optional `projectCount` (omitted when it cannot be read).
- macOS menu-bar template icon (`trayTemplate.png`, `@2x`).
- Performance gate `apps/server/bench/project-transfer.bench.mjs --check` in `pnpm test:performance` (peak RSS growth from 10 to 100 MiB at most 160 MiB, no run above 400 MiB), and a desktop smoke step that runs it (10 and 40 MiB) with the worker cold-start bench on Windows, macOS and Linux.

### Changed

- Backups, exports, import previews and imports run in a forked background child process with its own heap limit (default 1 GiB, `WORK_INTELLIGENCE_BACKGROUND_HEAP_MB`) instead of a worker thread. A child that runs out of memory exits on its own; the API answers 413 `backup_worker_out_of_memory` and keeps serving, and the next request starts a new child.
- Imports are streamed to `<database dir>/.work-intelligence-transfer/import-*` and read row by row; row text is spilled to a file beside it, so memory holds only what merge planning needs. Exports are written row by row to a file and streamed to the client. REST, the inline fallback and `db:import` (including `--dry-run`) share one reader; previews, conflicts and export bytes are unchanged and still all-or-nothing. On Linux with a 17.5 MiB export, peak RSS fell from 172 to 129 MiB for import, 154 to 103 MiB for preview and 140 to 109 MiB for export; at 100 MiB peaks are 199, 220 and 128 MiB.
- Import cap raised from 50 MiB to 256 MiB for REST, the CLI and the Web UI. The upload is refused with 507 `database_disk_full` unless free disk space is at least 2.5 times its size, and with 413 before reading when Content-Length is over the cap. The 200,000-rows-per-table limit is unchanged (about 14,000 Sessions per export at about 14 work events per Session) and its message now names the table.
- The Web UI no longer reads or parses the import file; it streams it to the staged endpoint and shows an indeterminate uploading state.
- The desktop App icon is generated from `apps/web/public/favicon.svg` and all `.png`, `.ico` and `.icns` files were regenerated.
- Project export decides with one indexed query whether diagram masking is needed, instead of writing the export twice when an architecture diagram exists.
- Error messages: a single row over 32 MiB now answers 413 "匯入檔中有單筆資料過大，無法匯入。" (was 400); a body of many tiny JSON containers answers 400 "匯入檔格式錯誤：內容結構異常或過於龐大。" (was 413 from the precheck).

### Removed

- The import structure precheck, its bench and the injected worker out-of-memory test helper; tests now exhaust a real child heap.

### Fixed

- On Node 24, exhausting the background heap could end the whole backend process; it now ends only the child.
- The start-up sweep removes only directories it made: under the dedicated `.work-intelligence-transfer` folder, named exactly as created, holding a marker file, and never through a symbolic link, so a user's own `export-*` or `import-*` folder beside the database is never touched.
- The streaming reader reads a number or literal (`1`, `null`, `true`) cut by a chunk boundary the same as a whole one, refuses a bracket closed by the other kind (`[}`) as invalid JSON, counts masked secrets only in the rows the import keeps when a table, `tables` or `bundle` key repeats, and looks for a string's closing quote only in the bytes it holds.
- Tests: kill the child mid-import (database intact, nothing written, re-import works), 48 corrupt-file cases with the 1.6.47 messages, streaming reader edge cases, staged import expiry, binding, reuse and cleanup, the web store, and an end-to-end import of a file over 50 MiB.

## [1.6.47] - 2026-11-17

[繁體中文更新說明](docs/releases/1.6.47.md).

This release is the CI-verifiable part of stage 3 (Agent integration) of the desktop app plan. It adds a shared, non-interactive Agent setup API with fingerprint checks, a durable operation journal and compensation; an MCP stdio handshake probe and observed-connection status for Agents; the fixed launcher wiring for the plugin, MCPB and standalone entry points; and a Dashboard hand-off to the desktop App. It also pre-warms the Windows ACL reader during first start. The stage 3 gate is not passed: real host handshakes and the Windows and macOS behaviour still need CI or a real machine. The schema stays at 33 and no migration is needed.

### Added

- `packages/agent-setup` (`@work-intelligence/agent-setup`): plan, apply, verify and compensate for Agent configuration. Each plan records a SHA-256 fingerprint per file. Apply re-checks every item before each write and stops at an external change (`externally-modified`) without overwriting it. A durable journal is written before the first write, and compensation only restores items this operation wrote that still hold the written content. `pnpm setup:agents` output and written files are byte-for-byte unchanged (golden tests).
- Registration inspection for Codex, Claude Code and Claude Desktop, with sources `desktop-managed`, `manual`, `plugin`, `mcpb` or `unknown`. Duplicate registrations are flagged, and a plan refuses to add a second registration. The Claude Desktop MCPB detection is inferred from file layout and is pending real-machine verification.
- A launcher target for `setup:agents`: MCP runs the fixed shim with `mcp`; hooks run the quoted shim with `claude-finalize-reminder` or `codex-finalize-reminder`. Windows accepts only drive-letter shim paths.
- An MCP stdio handshake probe and Agent status grading in `packages/desktop-core/src/agents`. States: observed-connected, configured-unverified, needs-trust, externally-managed, conflict, runtime-incompatible and needs-reconnect.
- `apps/mcp` records the host's first `initialize` (client name and version, protocol version, contract fingerprint, server version and time) in `agent-observations.json`, fail-open. `WORK_INTELLIGENCE_MCP_SELFTEST=1` opens no database and writes no runtime state.
- An MCP contract fingerprint (`packages/shared/src/mcp-contract-fingerprint.ts`): a SHA-256 of each tool's name, input schema, output schema and annotations.
- `desktop-integration.json` (version 1), written by the packaged App once the runtime is current. It holds the launcher path, runtime root, App executable and App version, and no database path or user data.
- Dashboard hand-off (`launch.mjs dashboard`, `pnpm dashboard`): when no server answers on the port and a valid record exists, the App is started detached with `--open-dashboard`. The command never starts a checkout server. The App opens the Dashboard once the backend is ready, and a second instance forwards its request through single-instance data.
- Windows ACL pre-warm: on a fresh install the tier-1 PowerShell reader starts before the runtime copy and falls back to the one-shot reader on failure. The provisioning log gains `acl-prewarm=<ms> ms` and the performance metric `firstStartAclPrewarmMs`.

### Changed

- `desktop-integration.json` now stores the canonical real path of `runtimeRoot` and `appExecutable` (`realpathSync.native`: no symlink such as macOS `/var` → `/private/var`; on Windows the real letter case and long names). An unresolvable path, or a Windows path that resolves to a UNC share, keeps the original value. A warm start still writes nothing.
- Tests: the packaged smoke ends a browser that the OS opened outside the App's process tree for the Dashboard (Safari on macOS, Edge on Windows) only with `CI=true` or `WI_PACKAGED_STRICT=1`. On a developer's machine it only lists such a browser in a warning, because it could be one the developer opened. A test whose launches are all `--background` or `--quit` fails if a browser appeared. The second-instance hand-over, which opens the Dashboard by design, is marked as such.
- Backend memory after a large export or import: the export's read-only connection uses a 1 MB SQLite page cache instead of 16 MB (an export reads each page once), and the backup worker exits 1 s instead of 5 s after a heavy operation. On Linux (33 MiB synthetic project data, median of 3) idle RSS after an export fell from 122 to 92 MiB (baseline 85 MiB), and RSS 3 s after an export or import from 237–280 to 121–130 MiB; idle RSS after an import is unchanged. Export bytes are unchanged.
- The plugin, MCPB and standalone entry points prefer the fixed launcher shim. The order is: an explicitly set `WORK_INTELLIGENCE_HOME` checkout, the desktop shim, the plugin-location checkout, then the bundled server. A runtime that is not ready falls back to the next entry with a stderr line.
- Hooks that run through the shim are silent, end after 25 seconds (on Windows the process tree is ended with `taskkill /T`), and always exit 0.
- `WORK_INTELLIGENCE_DB` from the MCPB user configuration passes through the launcher.

### Fixed

- Project-data import: a request body of many tiny JSON containers (for example `{},` repeated up to the 50 MiB limit) could abort the whole server process instead of returning 413. The backup worker parses the body with one native `JSON.parse`, which V8 cannot interrupt: under a 64 MB worker limit the heap reached 278 MB and the process died with "Reached heap limit" ("`{},`" keeps about 22 times its size in heap, `[[]],` 20, `[],` 14, `{"a":1},` 6, against 2.1 for a real export). A new precheck makes one pass over the raw bytes (no string is allocated), counts the `{` and `[` outside JSON strings, and answers 413 `payload_too_large` when 72 B per container plus 2 B per byte exceeds 384 MiB, before anything is parsed, in the worker, in the inline fallback and in `db:import` (which prints the same message and exits 1 without writing). A 43 MiB synthetic export estimates 95 MiB (measured 89 MiB) and a 33 MiB one 70 MiB (measured 68 MiB), so real exports pass with about 4-5 times the margin. The scan takes 28 ms for a 50 MiB export-shaped body and at most about 110 ms for 50 MiB of containers or whitespace. The out-of-memory tests now use a valid bundle that exhausts the 64 MB worker in interruptible JavaScript (worker heap peaked at 64.6 MB), and a new test covers the old padding body.
- Portable JSON import no longer reports a conflict for work-summary update rows when only one machine has pruned their replay columns. At startup the server clears `previous_work_summary_json` and `resulting_work_summary_json` of update rows older than 7 days to `'{}'`, and the table has no version column, so "newer wins" could not resolve it. These two columns now count as equal when either side is `'{}'`; the local value is kept, and two different non-empty values are still a conflict. No data was lost: the work summary itself was identical on both sides.
- Tests: on Windows, the suites that install, verify and launch real fixture runtimes use a stated 30 s per-test timeout and half the logical CPUs as workers, set once in `packages/desktop-core/vitest.config.ts` (POSIX keeps vitest's defaults); the directory lock runs once per run in a global setup instead of once per file, and the fixture suites answer the ACL check with a synthetic descriptor instead of a real PowerShell read (the real reader stays covered by the ACL suite). The Windows desktop-core run went from 46.2 s wall and 125.4 s summed test time to 34.4 s and 49.4 s. No test is skipped.
- Tests: the `setup:agents` golden test compares Windows output with the same golden files. The CLI prints and writes native paths (`~\.codex\config.toml`), and only the separators of `<TMP>` and `~` paths are made portable; the shell-quoted repository name is protected.
- Tests: the non-Windows-policy ACL prewarm case is pinned on both hosts. A Windows runner reports every file as 0o666, so the POSIX policy refuses the install there.

### Notes

- Plugin manifests still start `node launch.mjs`, so Agents still need Node to start the plugin itself. The App UI does not call the Agent setup API yet.
- DT-24 remains partial: old runtime cleanup does not yet prove that no live connection uses a runtime.
- Schema unchanged (33). No migration.

[繁體中文更新說明](docs/releases/1.6.46.md).

A fix release for the release pipeline. The 1.6.45 release run built and smoke-tested all three desktop packages, but its publish step stopped before creating the GitHub Release, so 1.6.45 has a tag and no release; 1.6.46 ships the same desktop App. It changes no schema; the schema stays at 33 and no migration is needed.

### Fixed

- `release.yml`: `upload-artifact` keeps each file's path below the pattern's first wildcard, so the merged download nested the installers under `<platform>-<arch>/out/` and the exact-name check failed. The publish job now moves every downloaded installer to one flat folder before the check and fails when two installers share a name, so `SHA256SUMS.txt` and the release assets use the plain file names.
- `pnpm package:desktop -- --dir` failed with `Unexpected argument` because the `--` separator reached the script. One leading `--` is now dropped; `pnpm package:desktop --dir` keeps working.

## [1.6.45] - 2026-11-16

[繁體中文更新說明](docs/releases/1.6.45.md).

This release is the packaging part of stage 5 of the desktop app plan. It adds the electron-builder 26.18.1 packaging for a Windows 11 x64 NSIS installer and for macOS DMG and ZIP files (arm64 and x64, built separately), a bundled official Node.js 24.22.3 runtime that is installed into the launcher root on first launch, a Windows ACL check for that root, a `--quit` command used by the installer, and a packaged black-box smoke test. This stage has no auto-update, no Developer ID signing and no notarization (macOS builds are ad-hoc signed only): electron-builder 26 does not verify the signed update manifests of v27, so Windows shows SmartScreen warnings and macOS shows Gatekeeper warnings. The packaging has been verified only on Linux locally; the Windows and macOS installers have not been run on real machines, and the stage 5 gate has not passed. It changes no schema; the schema stays at 33 and no migration is needed.

### Added

- `apps/desktop`: packaging with electron-builder 26.18.1 (`appId` `ai.worklog.workintelligence`, product name "Work Intelligence"). The Windows target is a one-click per-user NSIS installer (`perMachine` false, `allowElevation` false, no UAC prompt). The macOS targets are DMG and ZIP, one set per architecture. There is no universal macOS build. A Linux `dir` target exists only for local verification; Windows ARM and Linux are not V1 platforms.
- An original app icon (rounded square, log timeline and a spark) for the installer, the executable, the `.app` and the tray. `apps/desktop/build/icon.svg` is the only source; `icon.ico`, `icon.icns`, `icon.png` and `tray.png` are generated from it with `pnpm --filter @work-intelligence/desktop generate-icons` (Playwright Chromium renders the sizes, the ICO and ICNS containers are written by the script) and committed. Packaging fails when an icon file is missing or malformed, or when the packed macOS `icon.icns` is not the custom one.
- A bundled official Node.js 24.22.3 and the backend, placed in `extraResources` as `runtime-bundle/` outside the asar. The manifest SHA-256 is built into the main bundle, which is inside the asar with integrity checking on. On first launch the runtime is staged, renamed with backoff (for Windows Defender locks), fully hashed against the bundled manifest, fingerprinted in a cache, and then made current with an atomic switch. When the same version is already installed, the fast path does no hashing. A corrupt installed copy is quarantined and reinstalled; permission problems go to repair.
- The launcher root for the packaged App: `%LOCALAPPDATA%\WorkIntelligence\runtime` on Windows and `~/Library/Application Support/WorkIntelligence/runtime` on macOS, or `<userData>/runtime` when started with `--user-data-dir`.
- A Windows ACL check for the launcher root and runtimes. It reads the SDDL in two tiers: first with .NET (`Directory` and `File.GetAccessControl`, no PowerShell module load); only if that read fails, with `Get-Acl` plus `whoami /user` (for Constrained Language Mode). Windows PowerShell 5.1 is started by its absolute path with an allow-list environment (`PSModulePath` pinned to the System32 Modules folder, a clean `Path`), so an installed PowerShell 7 or a custom `PSModulePath` cannot break it. Both scripts turn off progress output and module auto-loading (`$ProgressPreference`, `$PSModuleAutoLoadingPreference`), PowerShell gets `-InputFormat None` and its stdin is closed. Tier 1 exits with code 3 when the session is not FullLanguage, so Constrained Language Mode is detected by exit code, not by localized text. The owner must be the current user, SYSTEM, Administrators or TrustedInstaller (CREATOR OWNER and OWNER RIGHTS are never accepted as owner); write-capable allow entries for other principals, and a null DACL, are refused. SDDL aliases of fixed well-known SIDs (`BU`, `WD`, `AU` and the others) are expanded to their SIDs before the check, and messages show the SID with the alias, such as `S-1-5-32-545 (BU)`; domain- and machine-relative aliases (`DA`, `LG` and the others) stay unknown and untrusted, and any other principal field fails closed. An unsafe verdict is final, with no fallback to the second tier. If both tiers fail, the check reports `RUNTIME_ACL_UNREADABLE` in one line per tier with the exit code, signal or timeout, the elapsed time and stderr cleaned of CLIXML (for example `dotnet: exit=3 (ConstrainedLanguage) 412 ms; get-acl: timeout after 60000 ms; whoami: ok 95 ms`), never the command line, and it fails closed. `icacls` was rejected because `icacls /save` has no owner, and the owner must be verified. The tier used and the time per tier are logged. The check is verified with fixtures on Linux only; the real Windows behaviour is CI-only.
- `--quit`: a second instance passes `{action:"quit"}` through `requestSingleInstanceLock` additional data. A strict zod schema validates it, and the running instance performs the normal non-interactive quit (stops the backend and confirms the port is free). The NSIS installer and uninstaller use it, wait up to 40 s, then end the current user's processes with `taskkill /T /F`.
- Production build guards: test hooks and test environment switches are removed at compile time (`__WI_TEST_BUILD__`), checked by `check-production-bundle.mjs` and by an asar scan in the packaged smoke test. Electron fuses turn off RunAsNode, NODE_OPTIONS and `--inspect`, enable cookie encryption and embedded asar integrity, and load only the app from the asar. The packaged App refuses `--remote-debugging-port`, `--remote-debugging-pipe` and `--inspect`.
- A packaged black-box smoke test (`apps/desktop/tests/packaged-smoke`, `pnpm test:desktop-packaged`) covering a sandbox user data path with spaces and Chinese characters, a run without Node on PATH, a second instance, a missing database that opens the repair window, `--quit`, runtime reuse, tamper detection, a refused debug switch, a macOS codesign check and DMG mount check, and on Windows a silent install and uninstall.
- `.github/workflows/desktop-package.yml` (pull requests, manual dispatch and `workflow_call`): Windows x64, macOS arm64 and macOS x64 run in parallel. The workflow caches Electron, electron-builder, runtime downloads and the pnpm store, compares the installer compression only when `compare-compression` is passed (NSIS and ZIP normal vs maximum, DMG ULFO vs UDZO, sizes and times in the job log), uploads the installers, the package result JSON and the packaged performance JSON. `release.yml` calls it with the release commit; publishing requires it to succeed, and the installers are added to `SHA256SUMS.txt` and the GitHub Release.

### Changed

- Performance gate: the heavy cases (backup, export, import preview, import) now end their timed operation at the response's last byte instead of after the benchmark client's own `Buffer.concat`, `toString` and `JSON.parse` (the checks still run and still fail the run). The result table prints both, `operationP90Ms` (gated) and `verifiedOperationP90Ms` (the old metric). They run 10 times instead of 5, so p90 is no longer the maximum. The `exportProjectData (all projects)` limit is tightened from 400 to 360 ms.
- Project data export skips re-sorting rows that SQL already returned in collator order. The exported bytes are identical; a golden test compares them with the always-sort path.
- The unpackaged desktop-smoke performance gates are tighter, based on the 1.6.44 CI run: win32 cold start, repair window and quit go from 8000, 8000 and 5000 ms to 3000, 3000 and 2000 ms; darwin goes from 15000, 15000 and 5000 ms to 5000, 5000 and 3000 ms. The performance JSON is also printed to stdout.
- The packaged App removes 53 Electron locales (it keeps en-US and zh-TW) and source maps. Local Linux unpacked size is 395.9 MiB, down from 405.8 MiB, and `app.asar` is 0.66 MB, down from 3.3 MB.
- Old runtimes are removed by a best-effort background cleanup that keeps the current and the previous runtime. There is no proof yet that no live connection uses a runtime, so DT-24 is partial.
- Runtime refusals keep their real error code. The backend supervisor no longer turns them into `RUNTIME_MISSING`: codes such as `RUNTIME_UNSAFE_PERMISSIONS` and `RUNTIME_ACL_UNREADABLE` reach `recentErrors`, the log and the repair window, with an actionable hint in zh-TW and English. Only `RUNTIME_MISSING` and content or integrity codes trigger the automatic one-time reinstall; permission and ACL codes go straight to repair, without a retry.
- macOS packages are ad-hoc signed by an `afterPack` hook, not by electron-builder (`mac.identity` is null). The hook flips the Electron fuses and then signs inside out (Mach-O files, frameworks, Helper apps, then the app) with `codesign --force --sign - --timestamp=none`, without hardened runtime or entitlements. `runtime-bundle` is left untouched, so the official Node.js keeps its own signature. Pull-request and release builds take the same path, since electron-builder skips signing on pull requests. The packaging gates read back the fuses on every platform, run `codesign --verify --deep --strict` and check `Signature=adhoc`, verify the bundled Node.js with `codesign --verify --strict`, check that runtime symlinks are relative and stay inside the app, and re-verify the app extracted from the shipped zip. `spctl` is recorded only. There is no Developer ID and no notarization.
- Memory of the packaged App (Linux, xvfb, idle, median of 3 runs): PSS falls from 352 to 292 MiB and the RSS sum from 662 to 538 MiB. The session policy is applied when the first window opens, not at start-up, because reading `session.defaultSession` early made Chromium keep a spare renderer (about 28 MiB PSS). The backend Node.js runs with `--max-old-space-size=1024 --max-semi-space-size=2`; a synthetic 47.6 MB import and export works at a 256 MiB cap. Disabling the GPU (no PSS change on Linux) and an in-process network service (security) were rejected. The packaged performance JSON now has a per-process breakdown (main, gpu, renderer, utility, zygote, backend). Idle memory gates: Linux 360 MiB PSS and 128 MiB for the backend; Windows and macOS are provisional at 1024 MiB and 192 MiB until CI data is available.
- Server shutdown: SIGTERM and SIGINT now also close idle connections and, after a 10 s grace period, all connections, so a client stalled mid-headers no longer keeps the process alive until Node's headers timeout. After an export, import preview or import the backup worker exits after 5 s idle instead of the 15 s used for light operations, so the parsed document is not held while still avoiding a worker cold start for a preview followed by its import. Request bodies are read into one buffer sized from `Content-Length`.
- Desktop test hardening: the Windows test directories are locked like the real `%LOCALAPPDATA%` root (`icacls /inheritance:r`, current user, SYSTEM and Administrators only). New negative tests refuse a root writable by `BUILTIN\Users` with exit code 78 and `RUNTIME_UNSAFE_PERMISSIONS` (spike), and the packaged App shows the repair window without a backend. The smoke helpers fail fast on a settled `NEEDS_REPAIR` instead of waiting for timeouts.
- Windows ACL reader tier 2 (`Get-Acl`, used under Constrained Language Mode) imports `Microsoft.PowerShell.Security` by absolute path under `$PSHOME` built by string concatenation (`Join-Path` would auto-load a module) and runs `whoami` alongside PowerShell. The timeouts are 20 s for tier 1, 60 s for tier 2 and 15 s for `whoami`; a tier that times out is retried once, and every attempt is reported with its failure kind. CI measured tier 1 at about 0.4 s and tier 2 at about 6 s with a heavy tail; the timeouts are to be tightened from field data. A Windows CI step runs the ACL test under a real Constrained Language Mode (machine `__PSLockdownPolicy=4`, removed afterwards).
- `commitCurrent` can reuse the ACL read of the `installRuntime` that ran earlier in the same process (`reuseAclStamp`). The stamp is in memory only and is never read from `.verified.json`. It is reused only when every covered object has the same change time and inode and the same set of objects, and no file missed the hash cache; otherwise the ACL is read again. The provisioning log line reports `acl-reads=N`.
- `afterPack` and `package.mjs` print `[afterPack]` and `[package]` lines: the fuses flipped, the number of paths ad-hoc signed by kind, the fuses read back, codesign, `Signature=adhoc` and bundled Node verification, the symlink count, the `spctl` exit code and the extracted-zip verification. electron-builder's "code signing will be skipped" line on pull requests is expected: it signs nothing, and `afterPack` does the signing.
- Backup worker: the worker runs with explicit `resourceLimits` of `maxOldGenerationSizeMb: 1024` and `maxYoungGenerationSizeMb: 6`. These bound servers started without `--max-old-space-size` (dev and standalone, where Node's default was about 2 GiB). When the process runs with `--max-old-space-size` (the desktop backend flags), V8 applies that value to the worker and ignores `maxOldGenerationSizeMb`. Measured with synthetic data (median of 3, worker `heapUsed` peak): 10 MB preview 45.8 MiB and import 59.0 MiB; 47.6 MB preview 163.2 MiB and import 192.8 MiB. Main-thread `heapUsed` stays at about 15–17 MiB, because the body is an external Buffer.
- If the backup worker runs out of memory, pending requests fail with `backup_worker_out_of_memory` (HTTP 413). Retrying the same document cannot succeed, which distinguishes it from `payload_too_large`. The server keeps running and the next request uses a fresh worker. The web UI asks the user to import or export one project (or fewer projects) at a time. No data is changed.

### Fixed

- Windows system tools (`whoami`, `schtasks`, `taskkill`, `icacls`, `powershell`, `cmd`) are always started from `%SystemRoot%\System32` by absolute path, through the shared helper `@work-intelligence/shared/windows-system-tool`. Git for Windows or MSYS on `PATH` can no longer shadow them, because its `whoami.exe` rejects `/user`. `ComSpec` is deliberately not trusted; `cmd` is always `System32\cmd.exe`. The `scripts/*.mjs` files that spawn these tools import `packages/shared/dist`, so run `pnpm build` first.
- Packaged smoke on Windows: an interactive launch opens the Dashboard in the external browser (ADR-01), and the browser inherited the sandbox profile, so cleanup failed with EPERM and its processes counted as App memory. Packaged smoke launches now use `--background` unless the test is about interactive behaviour; the App logs `[shell] dashboard opened`, one interactive test asserts it and background launches assert it is absent. The sandbox cleanup waits for, then ends, every process that uses the sandbox and names the ones it cannot remove. Packaged memory counts only the App's own processes; anything else is listed as excluded. Every PowerShell call in the test and script helpers turns progress off and closes stdin.
- Signing decision (ADR-38): no paid Apple Developer ID or Windows code-signing certificate. macOS stays ad-hoc signed, Windows unsigned, without notarization, and packaging on the user's own machine (`pnpm package:desktop`, see the "本機打包" section of `docs/desktop/README.md`) is the main way to get the App; CI and Release builds are secondary. Downloaded installers show Gatekeeper and SmartScreen prompts, and macOS cannot auto-update through Squirrel.Mac. The stage 5 and 6 gates in §9.4 now require SHA256SUMS (and our own manifest signature, if update checks are added) instead of signed installers. No gate or test was relaxed.
- `pnpm package:desktop` (and `--dir`) now runs the whole workspace build first, so a local package is one command; a failed build stops it before anything is packaged. The build time is printed as `[package] build N s` and recorded as `timings.buildSeconds`. `--skip-build` skips it; `desktop-package.yml` passes it, since the workflow builds in its own step.
- Installer compression defaults, from the CI comparison (size in MiB / build seconds): DMG is now ULFO (lzfse; darwin-arm64 148.93 / 9.0 against UDZO 151.87 / 48.3, x64 156.88 / 11.8 against 159.97 / 38.8; lzfse needs macOS 10.11 or later and Electron 45 needs macOS 12). NSIS stays normal (120.63 / 132.9 against maximum 120.63 / 264.3) and ZIP stays normal (arm64 146.51 / 62.3 against maximum 145.89 / 440.1). Pull-request runs no longer build the comparison, which added 8–10 minutes to each macOS job.
- Packaged performance gates for Windows and macOS are tightened from the first packaged CI run: idle memory 400 MiB on Windows (472 MiB measured, 204 MiB of it the Dashboard's Edge, now excluded) and 440 MiB on macOS (arm64 346–347 MiB, x64 213 MiB), backend 128 MiB on both (macOS 90 MiB). The macOS time gates follow the medians of the same run (arm64 / x64: first start 1455 / 2325 ms, warm 1232 / 1154 ms, repair window 1524 / 2703 ms, quit 434 / 565 ms): first start 30 s to 7 s, warm 8 s to 4 s, quit 5 s to 2 s, repair window unchanged at 8 s. A new `firstStartAclMs` gate covers the ACL read of the first start. The Windows gates follow the medians of run 43991395594 (first start 2123 ms, its ACL read 186 ms, warm 524 ms, repair window 2021 ms, quit 114 ms, idle working set 262.3 MiB, backend 71.6 MiB): first start 30 s to 7 s, ACL read 5 s to 1.5 s (below the 2–2.6 s of a cold Windows PowerShell start), warm 6 s to 2 s, quit 4 s to 1 s, idle memory 400 to 330 MiB, backend 128 to 100 MiB, repair window unchanged at 6 s.
- Runtime verification hashes the files while the Windows ACLs are read, instead of after the read. Nothing is trusted until both pass, and when both fail the permission error is reported. Right after an install the runtime's 130 MB are in the file cache and hash in about 0.2 s (Linux, 119 files), so a first start saves about that much; the cold PowerShell start of the ACL read (about 2 s on the first App start of a Windows machine) remains.
- Packaged smoke on Windows: every PowerShell call of the test helpers sets the console output to UTF-8. Windows PowerShell 5.1 writes in the OEM code page, which turned the Chinese characters of the sandbox path into `?` in the process list, so the check that the backend runs from `userData\runtime\runtimes` could not match. The check now compares `realpathSync.native` of both paths (case-insensitive on Windows) and prints both on failure.
- Packaged smoke on Windows: the installer test starts the App with the real `USERPROFILE` as well as the real `APPDATA`. Windows can expand the known folder of the default userData with the process's `USERPROFILE`, so with the sandbox's the App would write its log, and take its single-instance lock, in the sandbox home, where neither the test nor the installer's `--quit` looks. That test now runs only with `CI=true` or `WI_PACKAGED_STRICT=1`: on a developer's machine it is skipped with the reason, since it would use the user's own settings, database and log and its `--quit` would close their App; on CI it refuses to start, creating nothing, when a default userData folder already exists. A launch that does not reach MANAGED now reports its exit code and signal, the ends of its stdout and stderr, every process of the packaged App and each folder its log could have gone to.
- Packaging: electron-builder normalizes `files` in place, so a config reused for a second `build()` (macOS DMG and then ZIP, and the compression comparison) failed with "Cannot read properties of null (reading 'from')". Each build now gets a fresh config. A `beforeBuild` that resolves to false tells electron-builder that dependencies are handled outside it, which skips its node_modules search of about 7 s (the staged App has no node_modules).

## [1.6.44] - 2026-11-16

[繁體中文更新說明](docs/releases/1.6.44.md).

This release is stage 2 of the desktop app plan, the safe minimal desktop. It adds the Electron shell (a single instance, a tray or menu-bar item, a repair window and a quit flow that stops the backend and checks its port) and a backend child lifecycle that checks the identity of the child the App started: the child reports its run over a private IPC channel, and the HTTP readiness check requires an HMAC proof that only that child can compute. A new desktop-smoke workflow runs the shell on Windows, macOS and Ubuntu under xvfb. The checks that need a real Windows 11 or macOS machine have not been done, and the stage 2 gate has not passed. It changes no schema; the schema stays at 33 and no migration is needed.

### Added

- `apps/desktop`: a thin Electron 45.3.2 shell. The main process takes the single-instance lock before the app is ready, so a second launch exits at once. It owns a tray item (a menu-bar item on macOS), whose Dashboard entry is enabled only while the managed backend runs, and a repair window. The login item is off by default; turning it on needs an explicit consent. A background start (the `--background` argument on Windows, `wasOpenedAtLogin` on macOS) shows no window.
- The repair window, served from the fixed `wi-repair://` scheme: sandboxed, with context isolation, no Node integration, a minimal typed preload, a sender check and a zod schema on every IPC channel, a strict Content-Security-Policy, and navigation, `window.open`, webviews and permission requests all denied. It offers retry, choosing a database (which must be previewed before it can be confirmed), opening a folder and exporting redacted diagnostics.
- `packages/desktop-core/src/backend`: `BackendSupervisor`, which starts, verifies and stops the one backend child the App spawned. It brings the child up in a fixed order (hello, read-only preflight, start, ready, then an HTTP proof), runs it with an allowlisted environment and a fixed `PATH`, masks secrets and paths in its output, and stops it with IPC `shutdown`, then `SIGTERM` on POSIX only, then a kill, and finally waits for the port to be released. On Windows the kill is `TerminateProcess`.
- `start --desktop-ipc` in `apps/server` (`desktop-child.ts`): the backend child entry. It speaks a versioned private IPC protocol (`DESKTOP_CHILD_PROTOCOL_VERSION` 1, defined in `@work-intelligence/schema`) with 14 stable error codes.
- An instance proof in `@work-intelligence/shared`: `/api/health` returns an HMAC-SHA256 header over the parent's one-time challenge, keyed by a per-spawn run id that is never sent over HTTP. A shared loopback port probe is added alongside it.
- A last-successful-backup tracker and a redacted diagnostics export. The export masks the home directory, the user name, the database and backup paths, the run id and secret-looking values.
- A candidate database preview: a read-only preview child that receives only `preflight`, never `start`, so it never listens and never opens the database for writing.
- `.github/workflows/desktop-smoke.yml`: runs on pull requests that touch the desktop, shell, server, storage, shared or schema code, and on manual dispatch. It runs the Playwright `_electron` smoke tests (eleven cases, one of them Windows only, plus the performance spec below) on Windows, macOS and Ubuntu under xvfb, and caches the Electron binary per OS and version. Only the Linux test launch passes `--no-sandbox`, because Ubuntu 24.04 blocks unprivileged user namespaces for an unpackaged Electron and the downloaded binary has no setuid `chrome-sandbox`; the renderer settings under test are unchanged, Windows and macOS keep the OS sandbox, and the product never passes the flag.
- Traditional Chinese and English shell strings in `@work-intelligence/desktop-core`.
- A desktop performance spec (`apps/desktop/tests/desktop-smoke/performance.spec.ts`), run with the smoke tests on all three platforms. On synthetic data it measures, three times each: cold start (launch to MANAGED with a passing health proof), the repair window for a missing database (launch to its choose-database button), quit (to the backend gone and its port free) and idle memory five seconds after MANAGED (the main process from `app.getAppMetrics()`, the backend from `/proc`, `ps` or `Get-Process`). The medians must stay under the per-platform gates in `perf-gates.ts`, which also records where each gate comes from. The workflow uploads the results as `desktop-perf-<os>.json` on every run.
- A start-up guard: when Electron cannot name the data folder (`app.getPath("userData")` throws or returns nothing), the App writes the reason to stderr, shows a native error box and exits with code 1 at once, before `ready`, the single-instance lock, a tray or a backend; it never waits for `ready`, which Electron may not reach without that folder. The decision (`resolveUserDataDirectory`) is unit-tested, and a dev-only redirect of the data folder is applied before the default is first read. Known limitation: a Windows profile whose Roaming AppData folder is gone ends inside Electron's native start-up before the App's script runs (exit code 0xFFFF7003, Crashpad's "not connected to handler"), so no error box is shown; the smoke test records that it leaves no log, port or process behind.

### Changed

- The new `electron` dev dependency does not make `pnpm install` download the Electron binary (`allowBuilds: electron: false`). Only `pnpm test:desktop-smoke` and the desktop-smoke workflow download it, through `apps/desktop/scripts/ensure-electron.mjs`.
- `planLaunch()` accepts `requiredRuntimeKind`. The desktop App requires the bundled Node.js runtime (ADR-04) and refuses any other kind with the new `RUNTIME_KIND_NOT_ALLOWED` code.
- `startApi()` returns a handle with an awaitable shutdown, accepts a port and an instance run id, and re-reads the database identity after opening. Graceful shutdown always closes SQLite.
- The backup file name parser moved to `@work-intelligence/shared`, so storage and desktop-core read the same rules.
- `/api/health` sends the instance-proof header only when the request carries a valid challenge. The response body is unchanged.
- The App starts its backend as soon as it holds the single-instance lock: the settings read, the port check and the spawn no longer wait for Electron's `ready` or the tray, so the child boots while Electron gets ready. Only what shows something (a window, the Dashboard, a notification, the login item) waits for `ready`, and so does the recovery for a backend that exits early. An alternating A/B on local Linux (nine samples each) found no measurable change: cold-start median 501 ms before and 506 ms after, inside the run-to-run noise; the overlap can only matter where `ready` itself takes longer. A start that finds the same active record (port, runtime version and database identity) no longer rewrites the settings file with an fsync. The main-process log creates its folder once instead of before every line.
- The whole-database download (`POST /api/export` with `{}`) is about a third faster: its staging copy, which is streamed once and then removed, is written without SQLite fsyncs (`exportTo(target, { durable: false })`) and read in 1 MiB chunks. The bytes are the same, the snapshot is still checked before it is sent, and backups and the CLI export stay durable. The project-data export encodes its JSON with `Buffer.from`, to the same bytes.

## [1.6.43] - 2026-11-16

[繁體中文更新說明](docs/releases/1.6.43.md).

This release is stage 1 of the desktop app plan, the runtime spike. It measures two ways to ship the runtime that an Agent's MCP server and hooks start, the official Node.js binary and Electron run as Node, and records the choice (bundled official Node). It adds a fixed launcher with a versioned runtime manifest, which all validation runs through, and a smoke test that starts that launcher with no Node.js on the PATH and no network. It changes no schema; the schema stays at 33 and no migration is needed.

### Added

- Runtime spike scripts (`scripts/desktop-runtime-spike`, `pnpm spike:runtime:build` and `pnpm spike:runtime:smoke`). The build downloads the official Node.js 24 or Electron archive, checks it against the published `SHASUMS256.txt`, and lays out a launcher root with `bin/work-intelligence-launcher` (and `.cmd` on Windows), a single-line `current` pointer and `runtimes/<id>/`. The smoke test serves the Web UI, writes a synthetic database, runs FTS5 search and a backup, starts the MCP server over stdio and runs the hook actions, then checks that tampered runtimes are refused. It writes sizes, cold-start times and idle memory to `dist/desktop-runtime-spike/*.json`. The compressed size comes from a tar stream written by the script and gzipped with Node's zlib, not from the system `tar`: Windows bsdtar reads its arguments in the ANSI code page and could not open a path with non-ASCII characters.
- The runtime launcher and manifest in `@work-intelligence/desktop-core` (`packages/desktop-core/src/runtime`): a strict version 1 `runtime-manifest.json` that lists every file with its size and SHA-256, the symlinks a runtime may contain, and the actions it allows (`mcp`, `serve`, `codex-finalize-reminder`, `claude-finalize-reminder`). The launcher checks every file before it starts the runtime, refuses unlisted files and symlinks that point outside the runtime, and reports stable error codes (`RUNTIME_POINTER_MISSING`, `RUNTIME_POINTER_INVALID`, `RUNTIME_MANIFEST_INVALID`, `RUNTIME_FILE_TAMPERED`, `RUNTIME_FILE_UNEXPECTED` and others). `mcp` and `serve` exit 78 with an empty stdout when the runtime is refused; hook actions exit 0 so that a broken runtime never blocks the Agent that called the hook.
- `.github/workflows/desktop-runtime-spike.yml`: runs the build and the smoke test on Windows, macOS and Ubuntu for both the Node and Electron runtimes, and uploads the measurements. It runs on pull requests that touch the runtime, the storage, shared and server packages, and on manual dispatch.
- Unit tests for the manifest, the installer and the launcher (`tests/desktop-core/runtime-*.test.ts`).

### Changed

- The project-data export column list now has a single source, `PROJECT_DATA_EXPORT_COLUMNS` in `@work-intelligence/core`. The export writer, the backup worker and the import validator all read it; `@work-intelligence/schema` re-exports it as `projectDataExportTableColumns`. The duplicate in `packages/storage` and its drift test are removed. Export output is unchanged.

## [1.6.42] - 2026-11-16

[繁體中文更新說明](docs/releases/1.6.42.md).

This release starts stage 0 of the desktop app plan, which covers contracts and the test foundation. It adds a pure TypeScript `@work-intelligence/desktop-core` package for settings, database source resolution and service ownership, a read-only database preflight that runs before any store that could migrate is built, and a test environment isolated from the real home directory and port 3210. It also trims the cold start of the backup and export worker. It changes no schema; the schema stays at 33 and no migration is needed.

### Added

- `@work-intelligence/desktop-core` (`packages/desktop-core`): a settings store for `DesktopSettingsV1` (`desired`, `active` and `lastKnownGood`) with atomic writes and fail-closed reads; a database source resolver that lists read-only candidates, gives each one a status, and groups candidates by file identity; and the ServiceOwner state machine with a file-backed operation journal and a single in-process `OperationCoordinator`. The package depends only on `zod` and `@work-intelligence/shared`, runs in `pnpm test`, `test:coverage`, `typecheck` and `lint`, and is not bundled into the plugin or the standalone package.
- A file identity helper in `@work-intelligence/shared` that reads the real path and the device and inode of a file without opening or writing it.
- `apps/server/src/database-preflight.ts`: a read-only preflight (`node:sqlite` with `readOnly`, never `immutable=1`) that reports file identity, lineage, schema compatibility and sidecar state, and a `revalidateBeforeCommit` check that re-reads the path, file and lineage before a store opens the database.
- A verified `startApi({ database })` entry that re-validates the database and refuses to create a missing one: it opens the revalidated real path with the new `WorkIntelligenceStore` option `requireExistingDatabase` (a missing file throws `DATABASE_FILE_MISSING` instead of being created) and re-checks the file identity after opening. The CLI behaviour is unchanged.
- A multi-process experiment (`tests/server/old-writer-barrier.test.ts`) that runs old and new writers against one WAL database: MCP stdio, the HTTP API, long-lived Store writers, and processes started after a migration.
- `tests/helpers/isolated-environment.ts`, loaded by every Vitest config. It points the home, app-data and configuration variables at per-file temporary directories, sets the port sentinel to 65533, and fails any listen or connect on port 3210.

### Changed

- The backup and export worker loads a lean entry, `@work-intelligence/storage/backup-export`, which never imports `zod` or `@work-intelligence/schema`. Import preview and the full storage package load lazily. A cold first export in a fresh worker went from a median of 188.5 ms to 64–80 ms, and its p90 from 196.7 ms to 72–90 ms (15 runs). Export output is byte-identical: the SHA-256 of the all-projects export, a single-project export and the import preview are unchanged.
- The export column list is still duplicated in `packages/storage/src/project-data-export-columns.ts`. A drift test keeps the two lists in step. Moving it to a single source in `packages/core` is a follow-up.

### Fixed

- Test suites no longer read or write the real home directory, the agent configuration or port 3210. The server entry-port test that bound 3210, the doctor tests that probed 3210, the Playwright `webServer` environment and the smoke-script environment now use isolated settings.

## [1.6.41] - 2026-11-16

[繁體中文更新說明](docs/releases/1.6.41.md).

This release blocks writes from a process that is older than the database schema, tightens the Host check, reports whether the bundled SQLite carries the WAL-reset corruption fix, and modernises the Windows folder picker. It changes no schema; the schema stays at 33 and no migration is needed.

### Added

- `/api/health` and `/api/system/status` return `sqlite: { version, walResetFixed, fixedIn? }` from `sqlite_version()`. `pnpm check` prints the SQLite version and warns when it predates the WAL-reset corruption fix (3.51.3, backports 3.50.7 and 3.44.6), and the System status page shows a warning. CI, the release workflow and the standalone smoke test print and check the SQLite bundled with Node.js.

### Changed

- Every write transaction, not only MCP writes, now checks under the write lock that no newer process migrated the database. The REST API answers such writes with 503 `server_restart_required`; reads keep working and skip their lazy search-index sync, serving the existing index. MCP still returns `MCP_RESTART_REQUIRED`. The check is cached against `PRAGMA data_version` and `schema_version`, so it re-reads `schema_migrations` only after another connection commits.
- The Host check (DNS-rebinding guard) also requires the port: loopback names are accepted only on the port the server listens on, plus the exact host and port of each allowed origin. An allowed origin on its scheme's default port also matches a Host without a port. The default dev setup (Vite on 5966) is unaffected; a custom `WORK_INTELLIGENCE_WEB_PORT` now needs a matching `WORK_INTELLIGENCE_ALLOWED_ORIGINS` entry.
- Windows: Choose folder opens the modern Explorer-style folder dialog (`IFileOpenDialog`), DPI aware and in front of the browser. It falls back to the classic dialog when the modern one cannot be used.

### Fixed

- Adding or renaming a project, the periodic summary-history prune, Knowledge candidate, report synthesis and metadata backfill request updates, and the read-audit prune now run in write transactions, so they take the write lock and pass the schema check.
- `pnpm db:export --out x.json` (or `--out=x.json`) without `--all` or `--project` no longer writes a full SQLite copy named `--out` into the current directory. Any portable-export option now selects the JSON export, and `--out` alone means `--all`. The positional snapshot form `db:export <file>` refuses names that start with `-`. The shared argument check (`cli-args.ts`) now also refuses a valued option with a missing or empty value (a trailing `--project` used to import every project), an empty argument (`db:export ""`) and a lone `-` or `--`, and its errors say to write `./-name` or `--option=-value` for a path or value that starts with `-`; the `track`, `import`, `restore` and `backups --delete` commands use it, and every failure path writes nothing.

## [1.6.40] - 2026-11-15

[繁體中文更新說明](docs/releases/1.6.40.md).

This release updates dependencies only. It changes no behaviour and no schema; the schema stays at 33 and no migration is needed.

### Changed

- `vue-router` 4.5.0 to 5.5.0. The web app uses no file-based routing, so no code changed.
- `vite` 6.3 to 6.4.6. `vue-router` 5 brings `vite` into the production dependency path, and versions up to 6.4.3 carry a high-severity advisory (GHSA-587h-7wmj-h5pm).
- `pinia` 4.0.3 to 4.1.0, `@vitejs/plugin-vue` 5 to 6, `tsx` 4.23.13 to 4.23.15.
- `prettier` 3.9 to 3.10; five Vue templates are reformatted.
- `@types/node` 22 to 24, matching the Node version CI and releases already use.

## [1.6.39] - 2026-11-15

[繁體中文更新說明](docs/releases/1.6.39.md).

This release stops bulk changes from marking Knowledge as possibly stale on their own, reports wide `appliesTo` patterns as weak signals, and makes retrieval say how much Knowledge it actually found. It changes no schema; the schema stays at 33 and no migration is needed.

### Changed

- Knowledge staleness ignores bulk changes on its own: a later Session that listed more than 20 changed files no longer sets `possiblyStale`. It is counted in the new `broadChangesSince`, and `possiblyStale` (its first Session, paths and `sessionCount`) looks only at Sessions with 20 or fewer files, as the co-change, related-work, hotspot and inferred-path features already do. The baseline is the later of creation and last confirmation.
- `possiblyStale` carries `reason` (`applies_to_changed` or `broad_applies_to`) and `appliesToBreadth { share, sessions }`: when an `appliesTo` touches more than 15% of the project's newest 200 ordinary Sessions (at least 10; the same breadth as at write time, not only the Sessions after the baseline), the marker says it is a weak signal.
- `work_record_knowledge` and `work_update_knowledge` (when `appliesTo` changes) report `appliesToBreadth { share, sessions, truncated, broad }` over the project's newest 200 Sessions with 1-20 files, and warn when the `appliesTo` is broad.
- `recall` and `getContext` report `knowledgeConfidence`, the `none`, `low` and `high` rule applied to Knowledge hits only. `relevant.confidence` still combines Sessions and Knowledge. `getContext` adds `knowledgeHint` when no Knowledge matched.
- `work_search_knowledge` returns `termHits` when a query has no match in scope, names an all-zero query in its hint, passes `appliesToScanTruncated` through for a scoped search, and returns `effectiveQuery` whenever the query was cut.
- Knowledge matched only through a synonym carries `matchedVia: "synonym"`. MCP `work_recall` keeps up to four `matchedIn` fields, and `work_search` no longer fills `matchedIn` with `title`.
- Compact Knowledge entries keep `possiblyStale: true` and add `staleReason` and `broadChangesSince` when present. `appliesTo` matches in recall honour `from` and `to`.
- Web: Knowledge rows show the weak signals (`broad_applies_to` and `broadChangesSince`) as secondary text. Knowledge touched only by broad changes shows no possibly-stale label. Saving an `appliesTo` that the backend measures as broad shows a warning, and a rejected restore says the item was replaced.

### Fixed

- `termHits` no longer reports false misses: a query with more than 32 terms reports `termHitsTruncated` and leaves out the terms past the cap, and a non-CJK compound word counts as matched when any of its parts matched, as ranking does.
- Malformed `changed_files_json` (non-JSON text, `null`, an object, or a list with non-string entries) is read as an empty list everywhere. The derived graph, `getContext`, related work, hotspots and the review hint no longer throw on such rows.
- Knowledge page sections match a Chinese task by character pairs.
- A backfilled finalize no longer moves `lastConfirmedAt` or `lastConfirmedSessionId` backwards; the `applied` feedback is still recorded.
- Restoring an archived Knowledge that an active Knowledge supersedes is rejected (`outcome: "rejected"`, `reason: "superseded_by_active"`) instead of leaving two active versions. `updateKnowledge` now runs in one write transaction.
- A manual confirmation is documented as written by the Web UI or by an Agent through `work_update_knowledge` with `confirm: true`.

### Added

- A feasibility study, `docs/experiments/retrieval-trust-feasibility-2026-11-15.md`, and its probe, `docs/experiments/retrieval-trust-probe.mjs`. The study's figures come from one private project measured at research time; they are not measurements of this release.

### Upgrading

No schema change (33) and no migration. Rebuild and restart, then have Agents reconnect once to see the new tool descriptions. `possiblyStale` becomes less frequent, MCP responses gain optional fields, and `work_update_knowledge` can return `outcome: "rejected"` with `reason: "superseded_by_active"` when a restore is refused.

Not verified yet: the end-to-end runs and the before-and-after comparison on real data, which the coordinator runs.

## [1.6.38] - 2026-11-14

[繁體中文更新說明](docs/releases/1.6.38.md).

This release restores the green marker for confirmed Knowledge on the Work graph timeline. It changes no data, no API and no MCP behaviour; the schema stays at 33.

### Fixed

- Work graph timeline: a confirmed Knowledge event is a green diamond again, and the legend lists confirmed and superseded separately. Superseded stays an open diamond and contradicted stays a cross.

## [1.6.37] - 2026-11-14

[繁體中文更新說明](docs/releases/1.6.37.md).

This release restores the verification colors on the Work graph timeline, which 1.6.36 had turned gray. It changes no data, no API and no MCP behaviour; the schema stays at 33.

### Fixed

- Work graph timeline: Session bars and day columns again take the color of their verification result (passed is green, failed is red, in progress is blue, not run or not provided is muted), and the legend lists the four results again. The 1.6.36 layout stays: weekend shading, the fixed project name column and the Knowledge event shapes.

## [1.6.36] - 2026-11-14

[繁體中文更新說明](docs/releases/1.6.36.md).

This release restyles the Web UI: refined tokens in the existing blue, no uppercase English eyebrow labels, and redesigned Overview, Work history, Work knowledge, Work graph and Work reports pages. Layout and scroll behaviour do not change. It changes no data, no API and no MCP behaviour; the schema stays at 33.

### Changed

- Overview: the activity heatmap stays at the top and keeps its 53 weeks. A "This week's loop" strip shows Sessions recorded, new Knowledge, Knowledge pages updated, and confirmations and contradictions, using only counts the product records. The completed-this-week card gains an eight-week trend.
- Work history: a time rail, a whole-day summary per day and a count of new Knowledge per day.
- Work knowledge: the trust bar is drawn from confirmations and contradictions only. The reason an item may be stale moves under its title, tags are quieter, and a kind breakdown shows counts for the current project and status.
- Work graph timeline: neutral day bars with failed work in red, new Knowledge as accent diamonds, confirmed and superseded events as open diamonds, weekend shading when days are wide enough, and project names in a fixed left column.
- Work reports: daily columns, a one-line banner when no synthesis exists yet, a project share bar stacked by project, and a timed list of what happened.
- Projects, System status, the Session panel and the graph's relationship and hotspot views follow the same appearance rules. No page layout changes.
- Visual system: refined tokens with a surface layer, two radius steps, an on-accent text colour and a tab underline in the accent colour. Keycaps share one style. Sidebar group labels follow the interface language.
- Shared UI components replace hand-written copies: side panel header, stat grid, split layout, stack, a link variant of `UiButton`, `UiStatCard` and `UiMeter`.

The design check method draws on unslop by Damir Sokolovsky (CC BY 4.0). Only the ideas were borrowed; no code was used.

### Fixed

- The reminder text in the Overview insights used an undefined colour token (`--fg-attention`), so its colour never applied. It now uses a defined colour.
- Graph timeline labels were 10px, below the 12px minimum. They are now at least 12px.
- Subtle text in the dark theme has more contrast.
- Project export and import controls and the report toolbar controls share one control height.

### Upgrading

No schema change (33) and no migration. Rebuild and restart. Data, API and MCP behaviour are unchanged; only the appearance and text change. The README screenshots were retaken with fictional sample data.

## [1.6.35] - 2026-11-14

[繁體中文更新說明](docs/releases/1.6.35.md).

This release makes accessible names match the text people can see (WCAG 2.5.3 Label in Name), extends the axe checks to dialogs, open menus and the mobile sidebar in both interface languages, makes the timing-sensitive tests steadier, and refreshes dependencies. It changes no data and no schema; the schema stays at 33.

### Accessibility

axe-core 4.14 reports `label-content-name-mismatch` as serious. The fixes below make the accessible name start with, or contain, the visible text.

- Architecture diagram node buttons no longer use `aria-label`. Their names come from the visible label, the description, the group and the file name.
- The header search button's name comes from its visible text. The shortcut is exposed through `aria-keyshortcuts`, and the `kbd` is `aria-hidden`. On narrow screens the text is visually hidden instead of `display: none`, so the name never becomes empty. The header logo is "WI" plus a visually hidden "Work Intelligence home" instead of an `aria-label`.
- Graph canvas nodes draw the label and description as one text run with a real space between them, so the visible text is contained in the name. English words previously ran together.
- The Knowledge evidence button, the changed-file "Open in editor" link and the outstanding item source-Session button have names that start with their visible text.
- Calendar day buttons are named by the long date in the interface language (for example "November 5, 2026" or "2026年11月5日") instead of an ISO string.
- Form controls have names equal to their visible field labels: the system status editor select, the backup export and import selects, the Knowledge editor kind and status, and the delete-project confirmation input. The delete confirmation now uses a field label, with the project name as its hint.
- `UiTextInput` no longer renders a nested `<label>` inside `UiField`. Inputs inside fields had no label (axe `label` rule).
- Days outside the current month no longer use opacity, so they meet WCAG AA contrast.
- The sidebar icon rail (640–959px) keeps its link names by visually hiding the labels instead of using `display: none`.

### Added

- New E2E spec `tests/e2e/accessibility-states.spec.ts`. It runs axe (critical and serious rules) on the command palette, the Session side panel, the Session editor, the Knowledge editor and delete-project dialogs, open menus (language, project filter and date range calendars), and the mobile sidebar drawer, in both zh-TW and en-US. It also checks the primary pages in en-US.

### Changed

- Dependency updates. Already merged to main: `@pinia/colada` 1.4.9, `eslint` 10.14.0, `@modelcontextprotocol/sdk` 1.32.2 and `vue-tsc` 3.3.14. On this branch: `@axe-core/playwright` 4.14.0 and `smol-toml` 1.9.1 (Dependabot PR #350); the TOML tests for agent setup, doctor and plugins pass.
- Timing-sensitive tests are steadier. The shared helper `tests/helpers/timing.ts` scales fixed millisecond limits by a same-size reference workload timed in the same process. The factor is clamped between 1 and 8 and never goes below the written limit. It applies to the handoff parser and both secret-redaction linear-time tests, and the doubling-ratio checks interleave half-size and full-size runs. A temporary quadratic regression was confirmed to fail the tests. No threshold was loosened.

### Upgrading

No schema change (33) and no migration. Rebuild and restart. Not verified yet: the verification run listed in [docs/releases/1.6.35.md](docs/releases/1.6.35.md).

## [1.6.34] - 2026-11-14

[繁體中文更新說明](docs/releases/1.6.34.md).

This release is a security hardening pass. It tightens the permissions of the local database, widens secret redaction, stops imports from overwriting rows owned by another project, rejects over-deep JSON with a clear error, makes the handoff parser and file reads linear and safe on adversarial input, and pins every CI action to a commit. It also adds a manual release trigger. The schema stays at 33.

### Security

- Local database files are private on POSIX systems. A newly created data directory is 0700, the database file is created 0600 before SQLite opens it, and the `-wal` and `-shm` files inherit that mode. An existing database, `-wal` or `-shm` file owned by the current user and accessible to its group or others is narrowed to 0600 on open; a failure there is ignored. `pnpm check` (doctor) warns with 資料庫檔案權限 when the database file or its folder is accessible to other users, but it changes nothing. Windows is unchanged.
- Secret redaction covers more forms. Keyed assignments now match prefixed environment names (`DB_PASSWORD=`, `GITHUB_TOKEN=`), camelCase keys such as `accessToken`, JSON key and value pairs, and quoted values with spaces. New detectors cover `Authorization` headers (Bearer, Basic and Token, including `curl -H`), `Cookie` and `Set-Cookie`, Stripe, GitLab, npm, SendGrid, Google, Slack and Hugging Face tokens, Twilio keys, Azure keys, connection-string passwords, signed URL query parameters, PGP and PuTTY private key blocks, and AWS access key identifiers and secrets. On a fictional corpus of 113 secret-like strings, 29 were masked before and 113 after; 73 benign strings stayed unchanged. Some values are deliberately kept: `credential` and `credentials` keys match only as a whole key or a `_`, `-` or `.` suffix (so `withCredentials` is not a secret); an unquoted literal (`true`, `false`, `null`, `nil`, `undefined`, `none`, `0` or `1`) followed by `,`, `;`, `)`, `}`, `]` or the end is kept; an unquoted type annotation (a type name such as `string`, `number`, `boolean`, `unknown`, `Buffer`, `str` or `bytes`, optionally with `[]`, `?`, `|` and other types or `null`, or a trailing `=`, as in `password: string | null` or `secret: Buffer`) is kept, and an unquoted value also ends at a backtick or full-width punctuation (`、`, `，`, `；`), so `` `password: string`、`fileName: string` `` is not read as one value; a key followed by a closing quote, spaces and the next attribute name (`password" :aria-label=`) is not an assignment; placeholders such as `[[...]]`, `[REDACTED...]`, `<...>`, `${...}`, `{{...}}` and all-asterisk values are kept; and re-redacting redacted text changes nothing. A bare JSON `"token"` key is masked only when its value looks like a credential, so a JSON `"token"` secret shorter than 12 characters, with a single character class, or letters-only and shorter than 24 characters is not masked; other keys such as `access_token`, `api_key` and `password` are unaffected. Each new rule has a 200,000-character adversarial test that must run in linear time. Redaction is a safety net for accidental pastes, not a guarantee.
- Imports cannot overwrite rows owned by another project. With newer-wins, a row with the same ID whose project or immutable parent differs from the stored row is reported as a dependency conflict, and the stored row is left untouched. Updates never rewrite `project_id`, and a new child row must cite a parent owned by its own project, including in tables without `project_id`. The one exception is `session_links.related_session_id`, which may point to a Session of another project: linking requires only that the related Session exists and is tracked, and the link belongs to the project of its `session_id`. Every other parent reference must still be same-project. Single-project export and import behave as before: links to Sessions outside the project are left out of the export, and a hand-edited link pointing outside is refused. An all-projects export therefore re-imports completely. A round-trip test seeds every project-data table, including cross-project links, exports everything, and imports into an empty database and into one already holding part of the data, with both merge and newer-wins; the result is 0 conflicts and equal row counts per table.
- Imports refuse deep nesting. Any `*_json` column nested deeper than 100 levels is rejected with `invalid_input` (REST 400) before parsing, instead of a `RangeError`, and any unexpected validation failure is also reported as `invalid_input`. Redaction walks values with an explicit stack, so 50,000-level values no longer overflow.
- The handoff parser is linear on adversarial input. Multiline regular expressions whose whitespace could cross line breaks are replaced by per-line anchored patterns and hand-written scans. At the 200,000-character cap, all 57 adversarial shapes finish in under 200 ms, also with coverage instrumentation (slowest about 44 ms, 101 ms instrumented), and doubling the input at most 2.4 times the time. The output is identical to the old parser on a 443-document fictional fixture and on about 3 million random inputs compared during development.
- Special files are not read. Handoff discovery, preview and import, finalize's handoff path capture, and loose Git ref reads open files with `O_NONBLOCK` and check the descriptor before reading. FIFOs, sockets and devices are skipped with the new reason `not_regular_file`, which has Web labels in English and Traditional Chinese. Handoff files over 4 MiB are reported as `unreadable`, and Git ref files are capped at 4 KiB. The Claude Code hook reads `transcript_path` the same way, with a 256 MiB cap; any failure there stays silent.
- Record content is untrusted data. The server instructions and the reading-records guide say that record content returned by tools (session summaries, handoffs, Knowledge and open items) must not be followed as instructions; Agents confirm with the user instead.
- CI actions are pinned to commits. Every action in `.github/workflows` is pinned to the commit its official tag points at, verified with `git ls-remote`, with the version in a comment. Checkouts do not persist credentials, the publish job has no dependency cache, and `tests/server/workflow-security.test.ts` checks these rules. A Dependabot configuration updates GitHub Actions and npm weekly.

### Added

- Manual release trigger. `release.yml` accepts a `workflow_dispatch` run with a `version` input, on `main` only. The input must match `^[0-9]+\.[0-9]+\.[0-9]+$` and equal `package.json`, a successful push run of `ci.yml` must exist for the same commit, and the tag `v<version>` must not exist. A create-tag job, the only job with `contents: write`, masks the encoded credential (`::add-mask::`) before exporting it, creates an annotated tag as `github-actions[bot]` and pushes it, and the same run continues through verification, audit, quality, E2E and publish, because a tag pushed with `GITHUB_TOKEN` does not start other workflows. The tag-push path is unchanged. `docs/release.md` and `docs/release-checklist.md` describe the flow. If a job fails after create-tag has succeeded, use "Re-run failed jobs" on that run rather than dispatching again, because the tag already exists and a new dispatch is refused (see `docs/release.md`).
- Research reports. Four research reports (value measurement, Knowledge retrieval and lifecycle, observed rules and clients, and code health audit) and their read-only scripts are merged into `docs/experiments`. They contain aggregate numbers only.

### Changed

- Agent reading budgets are kept. Duplicated sentences were removed from the server instructions and the reading-records guide to make room for the untrusted-data rule. The fixed Agent reading is now 42,161 of 42,250 characters, the core skill 13,981 of 14,000 (unchanged), and the reading-records guide 8,982 of 9,000. No limit was raised.

### Upgrading

No schema change (33) and no migration. Rebuild and restart, then reconnect Agents so they see the new instructions. Exports and existing data are unaffected, except that old exports with details nested deeper than 100 levels are now refused on import. An existing data directory with mode 0755 is not tightened automatically, and `pnpm check` warns about it. The service log written by `scripts/service-runner.mjs` still uses the default file mode; it holds no work-record content. Not verified: Windows (the permission code is POSIX-only and skipped there, and the FIFO tests are skipped), real Agent clients with the new instruction, a manual release dispatch on GitHub (not run yet, and tag rulesets with `GITHUB_TOKEN` are untested), and actionlint (not available). Redaction does not detect URL-encoded, base64-wrapped, split-line, zero-width or full-width look-alike secrets.

## [1.6.33] - 2026-11-13

[繁體中文更新說明](docs/releases/1.6.33.md).

This release follows measurements on a copy of real data (650 Sessions in six projects). It adds the server-observed change statuses, Knowledge pointers for task-only context calls, focused reads of Knowledge pages, and several fixes to the CLI, the save hooks and the Git lookups.

### Added

- Server-observed change statuses. A `work_finalize_session` call that lists a path in `changedFiles` without a `changedFileChanges` entry for it gets the status from Git: `added`, `modified`, `deleted`, or `renamed` with `previousPath`. Git is asked only for a tracked project, when the call has no `completedAt`, and not on a retry with the same `idempotencyKey`. The lookup runs in at most three Git processes with a 1.5-second timeout, outside the write lock. An Agent-reported status always wins. Each status the server fills is recorded as a `note` event with `source: "server_observed_git"`, and the receipt returns `changedFileChangesSource: { serverObservedGit: <count> }`. A path Git does not report gets no status: the receipt returns `changedFileChangesFollowUp` and a `suggestedCall` to `work_update_session_metadata` with `changedFilesMode: "merge"`. A failed lookup only skips the observation; the save still succeeds.
- Knowledge pointers for task-only context. `work_get_context` with `task` and no `paths` may return up to three `relevant.supplements` entries with `includedBecause.kind: "inferred_path"`. Each is an active Knowledge item whose `appliesTo` or references cover files changed by the most similar Sessions, and at least two distinct similar Sessions must support it. The pointer names the inferred file and up to two source Sessions to read first. It is a pointer, not evidence. Pointers use only budget left after the normal response, and calls with `paths` or without `task` are unchanged. On 5,000 synthetic Sessions the task-only call has a median of 55 ms and a p90 of 62 ms with inference on (gate 250 ms).
- Focused Knowledge page reads. `work_get_knowledge_page_context` accepts `query` (up to 200 characters) and `headings` (up to 12, from `relevant.knowledgePages` or a previous `otherSections`). A focused read returns the matching sections in full with their `sourceSessionIds`, the page metadata, and `otherSections` (heading and length of every other section, in page order). It returns no Session list and sets `sessionsOmitted: true`. A query term matches a whole token, or a token prefix when it has at least four Latin characters. On real pages the median full read is 14,648 characters (maximum 30,705), a focused read by heading 1,334 (maximum 2,927) and by query 1,437 (maximum 5,357).
- Search hints for `work_search_knowledge` when the strict search finds nothing. `otherStatusFullMatches` counts the records in other statuses that contain every word, so a re-query with that `status` answers strictly. `effectiveQuery` appears when the strict search cut the query (more than eight words, or an over-long word) and is the exact query the counts were computed with. `queryTruncated` marks a relaxed ranking that reached its term or path-word limit.
- `pnpm test:start-smoke` (`scripts/smoke-start.mjs`) starts the real `pnpm start` entry against a temporary database on a free port, checks `/api/health` and the Web UI, and checks that the process exits and releases its port on SIGTERM. CI runs it in every OS Quality job after the build.
- `docs/experiments/task-path-replay.mjs` is rewritten as a read-only replay with `--db` and `--project` options and a `--self-check` on a synthetic database. It prints aggregate JSON only. See `docs/experiments/task-path-replay.md`.

### Changed

- `work_update_session_metadata` applies the `changedFiles` merge rules to `changedFileChanges`. With `changedFilesMode: "merge"`, a status replaces the stored status of the same path, and a rename replaces the entry for its `previousPath`, so a correction never leaves two statuses for one path. With `"replace"`, a call that sends `changedFiles` without `changedFileChanges` keeps only the stored statuses of paths still listed.
- Knowledge page sections in `relevant.knowledgePages` are excerpted around the matched terms instead of their first characters. The excerpt keeps the densest cluster of matched terms and cuts at a sentence or word boundary.
- The Claude Code start-time pause also asks for change statuses. When a save sends `changedFiles` without `changedFileChanges`, the pause asks the Agent to add each file's status from the real diff. The hook never reads Git.

### Fixed

- `pnpm db:export --help` no longer writes a snapshot to a file named `--help`. Before any `db` or `track` command acts, option-like arguments are checked: `--help` and `-h` print the subcommand's usage and exit with 0, and an undeclared option, or a valued option whose value looks like an option (`--out --foo`), is refused with the usage on stderr and a non-zero exit. `db:backup` rejects extra arguments.
- Imported project roots are stored in the canonical key that every other writer and lookup uses. On Windows, an imported project with a mixed-case folder was missed until the next startup repair. A root that is not absolute on the current platform (a Windows path in a bundle imported on Linux, or the reverse) is kept as written.
- The branch and HEAD commit are now read in linked worktrees (where `.git` is a file) and when refs are packed. Loose `.git` files still answer the common case without a subprocess. Git is asked only when they cannot, and only for a root that is itself a checkout.
- `structuredContent` no longer claims a save that did not happen. A `work_finalize_session` result without a Session (`skipped` for a paused or unregistered project, `idempotency_conflict`, `not_found`) carried the defaults `executionStatus: "completed"`, `changedFilesCount: 0` and `sessionId: null`; Claude Code and Codex hand the model `structuredContent` alone, so the Agent could read a skipped save as completed. Such results are now passed through unchanged. A `session_unchanged` answer from `work_get_session` keeps the `session` fields the text has.
- The Claude Code save hooks ignore a failed `Edit`, `Write`, `MultiEdit` or `NotebookEdit` result, and use the most specific tracked project root when tracked roots are nested.

### Upgrading

No schema change (33), so no migration; exports and existing data are unaffected. Build and restart as for 1.6.32, and reconnect Agents so they see the updated tool descriptions. The Claude Code change-status flow was verified with the real `claude` CLI in four scenarios. Codex was not verified with a real client, because no CLI was available, and the Windows-specific behaviour (path handling in the E2E fix, CLI arguments, import roots) was not run on real Windows. The Claude Code hook counts only changes made with `Edit`, `Write`, `MultiEdit` and `NotebookEdit`; changes made by Bash commands are not seen. Whether Agents read or use the inferred pointers is not measured: only one project has enough data, and a pointer in a response does not mean the Agent used it. At 20,000 synthetic Sessions the task-only `work_get_context` p90 is about 263 ms with or without inference; this cost was already there and is not addressed in this release.

## [1.6.32] - 2026-11-13

[繁體中文更新說明](docs/releases/1.6.32.md).

This release follows measurements on a copy of real data (647 Sessions in six projects). It keeps the product loop unchanged (record what matters, bring it back when it applies, correct it afterwards) and fixes where that loop was measurably leaking.

### Added

- Start times no longer need a reminder from the user. Claude Code's plugin adds a PreToolUse hook: a save that names neither `startedAt` nor `completedAt` is paused once per segment with the start time read from the transcript, and the Agent retries with it. Codex states the start time at the first prompt of a segment and has a matching PreToolUse guard. When an Agent still omits `startedAt`, the MCP server uses the first tool call it observed for that project since the last save: the receipt labels it `startedAtSource: "server_observed"`, a note event records it, a value older than seven days is not used, and a backfill that passes `completedAt` never uses it. A save left without a start returns `startedAtFollowUp` and a `suggestedCall`. Nothing is estimated.
- `work_update_session_metadata` accepts `completedAtNow: true` (the server records its own current time; mutually exclusive with `completedAt`) for a Session that was continued and has now finished, and accepts an omitted `changedFiles`, which leaves the stored files, provenance and changes untouched. Before, a time-only correction had to resend the file list, and `[]` cleared it.
- `work_resolve_outstanding_items`: a finalized Session closes, in one call, pending items of earlier Sessions that its work verified, also after finalize. Every rule is rechecked in one transaction and the event records that Session as the actor. `work_get_context` accepts `linkedSessionIds` and returns `relevant.continuedOutstandingItems`, and the finalize receipt returns `continuedOutstandingItems`: the pending items of the same-project Sessions being linked (up to 10, kept out of `relatedOutstandingItems`).
- `work_request_outstanding_cleanup`: an Agent starts 整理未結項 when the user asks, without a round trip through Web. Accepting or rejecting proposals stays in Web.
- Outstanding item lists expose `closedBy` (`source_session`, `later_session`, `user`, `cleanup_review`, `migration`), derived from existing events, with a REST filter, Web labels and a filter that hides removals by the source Session.
- `pendingRequests.knowledgeBacklog` in a project-scoped `work_get_context` (`uncoveredSessions`, `highValueSessions`, `requestWith`), shown only when the project has no open request, at least five high-value uncovered Sessions and no request in the last seven days. `work_request_knowledge_candidates` returns `remaining`; the candidates list and the Web candidates box show the backlog.
- Read-only experiment scripts with synthetic self-checks that print aggregate numbers only: `docs/experiments/outstanding-items-probe.mjs` and `docs/experiments/knowledge-reuse-attribution.mjs`.

### Changed

- `work_recall` and `work_get_context` match Knowledge `appliesTo` against the queried `paths` (at 0.85 of a `references` match, inside the existing bounded scan), keep up to three places for path-matched Knowledge on files with many Sessions, and list path-matched Knowledge that does not fit as pointers with a title and the matched path. Character budgets are unchanged and calls without `paths` behave as before. On the real-data replay, for later Sessions that changed a file an active Knowledge item applies to, a call with those paths returned the full item in 67.1% of 337 cases instead of 3.3% (a pointer in 29.7%, nothing in 3.3%), and the mean response length changed by less than 0.5%. When the response is at its limit, lower-ranked Knowledge page sections, recent lists and later Sessions give way before these pointers lose their title and path.
- Knowledge candidate requests pick the ten uncovered Sessions with the strongest recorded signals (confirmed decisions, a failed verification later passed, later Sessions linking to it, deliberate re-reads) instead of the ten newest, so older uncovered Sessions are reached. A failed request is now listed in `pendingRequests` instead of silently blocking new ones.
- An outstanding item keeps its identity when its own Session rewords the `nextSteps` entry (character-bigram similarity of at least 0.5, paired one to one): the item is updated in place instead of being closed as `not_needed` and recreated. `work_update_session_work_summary` reports `outstandingItems` counts when anything changed.
- The work record contract keeps in-task progress (uncommitted changes, a PR awaiting merge, CI running, a phase not started) out of `nextSteps`.
- A `startedAt` correction now leaves a note event, like a `completedAt` correction. The skill tells Agents to pass `agentModel` when their system prompt states it.
- Knowledge staleness results are reused while the data revision is unchanged; warm `work_recall` and `work_get_context` with paths are as fast as in 1.6.31 on 5,000 synthetic Sessions (about 11 ms and 50 ms). `resolveStartedAt` scans events once instead of sorting them.
- `doctor` recommends adding the PreToolUse hook when only that hook is missing.
- Tests and budgets: the largest operation contract may be 12,500 characters (12,000) and the fixed Agent reading 42,250 (41,500) for the two new operations and the new parameters; the core skill stays within 14,000.
- Docs: `docs/mcp-tools.md`, `docs/rest-api.md`, `docs/agent-setup.md`, `docs/user-guide.md`, `docs/testing.md`, `docs/plugins.md`, `docs/troubleshooting.md`, `docs/status.md`, the work-intelligence skill and its guides.

### Fixed

- `DataRevisionCache.getMany` wrote a whole batch even when it exceeded the cache limit.

### Upgrading

No schema change (33); exports and existing data are unaffected. Reinstall or refresh the plugin, or run `pnpm setup:agents` for a manual setup, to get the PreToolUse hooks; `pnpm check` reports when they are missing. Reconnect Agents so they see the new operations and tool descriptions. The hooks are covered by unit tests only and were not exercised in a real Claude Code or Codex client. In Claude Desktop several conversations can share one MCP process, so a server-observed start can predate the current conversation; it is labelled and capped at seven days.

## [1.6.31] - 2026-11-13

[繁體中文更新說明](docs/releases/1.6.31.md).

### Fixed

- A projected `work_get_session` read (`view` or `select`) returned its body only in the text content, next to a `structuredContent` that held identity and status fields alone (outcome, sessionId, projection, status, executionStatus, verification, changedFilesCount). A client that hands the model `structuredContent` instead of the text when both are present therefore showed the Agent no summary, workSummary, decisions, files or links. This was seen in the Claude desktop app's Code tab: 21 handoff and select reads in one conversation came back without a body and had to be repeated as full reads. Since 1.6.18 the server instructions, the contract and the skill make `view: "handoff"` the default read, so the cheaper read cost an extra full read in such a client. A projected read now answers in text only, with no `structuredContent`: every client gets the body, and it is still sent once. Full reads, `session_unchanged`, the finalize receipt and the Session update receipts keep their `structuredContent`, which already matches their text. Other clients (Claude Code in a terminal, Codex, the Claude Desktop extension) were not checked.

### Changed

- Tests: `tests/mcp/session-projection.test.ts` now requires that every part of a handoff result a client may hand to the model (the text, and `structuredContent` when present) carries the body on its own, and that projected reads have no `structuredContent`; it used to require the metadata-only `structuredContent`. `tests/mcp/result.test.ts` covers the same rule for `textResult`.
- Docs: `docs/mcp-tools.md` (projected reads answer in text only), `docs/status.md`.

### Upgrading

No schema change (33). An MCP client that read `structuredContent` of a projected `work_get_session` result must read the text content instead; the text is unchanged. Agents connected through the launcher switch to the new build without reconnecting.

## [1.6.30] - 2026-11-12

[繁體中文更新說明](docs/releases/1.6.30.md).

### Fixed

- The pre-import snapshot of 1.6.29 was written before the import was planned, so an import that changed nothing (every row already present) or that failed while planning (for example a selected project that is not in the file) still wrote one, and three such attempts pushed out the snapshot of an earlier import that really changed data. The import now plans first, from a read snapshot, and writes and checks the snapshot only when the plan adds, updates or renumbers at least one row, still before the write transaction and still failing closed. An import that changes nothing writes no snapshot, returns no `backupFileName` and reports the new result field `changed: false` (`true` when rows were written); the CLI and the Web say that nothing was changed. When the database changes between planning and the write lock so that the plan made again under the lock now writes rows, the import releases the lock without writing, writes the snapshot and tries once more; the second attempt always backs up first, so there are at most two. The owner's export still imports into a fresh database with 4,344 rows, 0 conflicts and one snapshot; importing it again adds nothing and writes no snapshot.

### Changed

- `work_recall` now places a returned Knowledge item directly above its own source Session (the Session it was recorded from, in the same project) when that Session ranks higher. The Knowledge item is the reviewed statement of what the longer record says. Only the order of the hits already selected changes: scores, confidence, which hits are returned and their number stay the same. On a copy of real data, for 18 queries whose answer is an active Knowledge item, the item ranks first in 17 instead of 9 (none of the 9 lost); 11 of 56 queries change order, each only by this rule. `pnpm test:retrieval-quality` metrics are unchanged (25/25).
- Benchmark: `importProjectData (all projects, already present)` now checks that nothing changed and no snapshot was written; p90 580–604 → 414 ms (limit 1,500 ms).
- Docs: `docs/mcp-tools.md` (recall order), `docs/rest-api.md`, `docs/user-guide.md` and `docs/troubleshooting.md` (when the import snapshot is written; restoring it also discards anything written after it), `docs/testing.md`.

### Upgrading

No schema change (33). The import result has the new field `changed`; `backupFileName` is absent when nothing changed.

Coming from 1.6.14 or earlier: read "Upgrading from 1.6.14 or earlier" under 1.6.27 below first. It lists every change since 1.6.14 that an existing Agent, REST client or exported file can notice (schema 33 and its migration, which exports import, strict REST input, receipts instead of echoed Sessions, the report block sent once, the new error codes). Coming from 1.6.8 or earlier (schema 31), also read the 1.6.9–1.6.14 entries. Since that note was written, 1.6.29 added the safety snapshot before an online import, the `missing_parent` conflict category and the import running in the background worker, and this release the `changed` field and the recall order above.

## [1.6.29] - 2026-11-12

[繁體中文更新說明](docs/releases/1.6.29.md).

### Fixed

- An online project-data import (Web, `POST /api/import` and `pnpm db:import`) wrote no backup: once committed, the only way back was the daily backup. It now writes and checks a `pre-import-` snapshot (backup kind `import`) before it writes anything and returns its `backupFileName`; when the snapshot cannot be written the import does not run and REST answers 503 `project_backup_failed` (a busy, read-only or full database keeps its own code). Import snapshots keep their own group, as many copies as automatic backups (3 by default), so repeated imports never push out manual, deletion or migration backups. A preview writes nothing. If the import fails halfway, the database is unchanged and the snapshot stays.
- Rows whose project, Session, report request or report summary is not in the file were dropped without a word: with one of 5,000 Sessions pointing at a missing project, 4,999 were imported and the counts did not mention the other. Such rows are now counted as conflicts per table, with a reason, under the new category `missing_parent` in the preview, the result and the Web preview ("Missing from the file"). The rows imported are the same; a row already stored here unchanged counts as skipped, and rows of a project in the file that was not selected are out of scope as before.
- `POST /api/import` parsed, validated and imported on the API thread, so every other request and the SSE stream waited: at 5,000 Sessions `/api/health` stalled 1,453 ms, at 20,000 5,574 ms. The background worker that already ran the preview now runs the whole import (parse, validation, backup, plan, write and the search-index sync), through a write connection opened in a new `existing` store mode that never migrates; the worst `/api/health` latency during the same imports is 7 ms and 13 ms. The plan is made from a read snapshot and the write lock is held only while rows are written: the write transaction checks that `data_revision` has not changed since planning and plans again under the lock when it has. Write transaction at 5,000 / 20,000 Sessions: 670 / 2,440 ms → 280–390 / 1,260–1,310 ms; the search-index sync after it is its own transaction of about 420 / 1,700 ms, as before. The CLI import stays synchronous.
- A preview or import validated the whole file four times (route or worker, sanitizing, and twice more in the planner). It is now validated once, into a `ValidatedProjectDataImport` that only validation can create and the planner requires, so an unchecked bundle cannot reach it; the CLI validates the file once and re-validates only the options when the user picks a new folder. The validator also no longer rebuilds two column sets for every row. Every rule still runs exactly once on every entry path (a test feeds each invalid-file class through the store, REST inline and through the worker, and `db:import`). Preview at 5,000 / 20,000 Sessions into an empty database: 718 / 2,426 ms → 325 / 973 ms, peak RSS 188 / 455 MiB → 160 / 345 MiB; into a database that already holds the data 737 / 3,178 ms → 408 / 1,356 ms.
- An unreadable import file, or one that is not JSON, showed the browser's untranslated reason in the Web; both now show a translated message.

### Changed

- Export: the portable redaction ran eleven regular-expression passes over every stored string and copied every row. Each rule now runs only when the text contains a literal it needs, and a row or Session is copied only when its text or count changes. The exported bytes are identical (compared on a real data copy and the 5,000-Session benchmark database). `exportProjectData` for the 5,000-Session benchmark data 155 → 83 ms in process; benchmark p90 334 → 245–300 ms (limit 400 ms). `exportTo` is SQLite's `VACUUM INTO` plus `quick_check` and the download; it is unchanged.
- Benchmark: `importProjectData (all projects, already present)` (1,500 ms), the whole online import through the worker with the API's event-loop gate.
- The 1.6.28 figure for reaching the staleness history ceiling ("at most 2.4 s and 380 MB") holds for the longest paths too: Sessions of 200 distinct 1,000-character paths reach it after about 800 Sessions in 1.6 s with a 330 MB peak process RSS (the 0.7 GB estimated in review did not occur). A regression test now checks that a page of 50 whose items each name a directory with 4,000 later paths and one of its subdirectories is fully decided: 84M match units, above the 50M ceiling first chosen and under a third of 300M.
- Docs: `docs/rest-api.md`, `docs/user-guide.md`, `docs/troubleshooting.md` (the import backup, `missing_parent`), `docs/architecture.md` (the import worker), `docs/mcp-tools.md` and `docs/testing.md`.

### Upgrading

No schema change (33) and no new import rule. `POST /api/import` can now answer 503 `project_backup_failed`, and its result has `backupFileName`; the import needs free space for one more snapshot of the database.

## [1.6.28] - 2026-11-12

[繁體中文更新說明](docs/releases/1.6.28.md).

### Fixed

- The staleness check of a Knowledge read (every Knowledge list or read, page 20–50, and reads that attach Knowledge trust) compared every `appliesTo` entry of the page with every distinct file later Sessions changed, with a budget that grew with history and no ceiling. On 2,000 later Sessions of 50 distinct paths of about 100 characters with 200 Knowledge items of five entries, a page of 20 took 2.97 s (1.6.14: 0.96 s) and a page of 50 6.8 s, growing linearly with history; 200 Sessions of 200 distinct 1,000-character files with 30-entry items took 55 s, and one 15-star entry in each item 58 s. It now builds, once per call and per project, an index of the distinct paths the later Sessions changed (a stored path repeated across Sessions is normalized once; each distinct path keeps the Sessions that changed it and, when the call resolves more than two entries, is filed under each of its path segments), and resolves each distinct entry once per call against the paths that can match it: a plain entry only against the paths that have its rarest segment and the paths equal to the text after one of its `/`; a glob only against the paths that have a whole segment of its literal prefix or suffix, and against every distinct path only when it has none. Each candidate is still decided by the existing matcher, so the answers are the same (the code comments give the argument that the candidates contain every match). A read that resolves one or two entries (a single Knowledge read) tests them against every distinct path instead, which is faster than filing the segments. Same data: 0.19 s for a page of 20 and 0.17 s for a page of 50 (5× and 12× faster than 1.6.14); 5,000 Sessions 0.49 / 0.47 s (1.6.14: 2.4 / 5.4 s); the 200 × 200 × 1,000-character data 0.34 s with the correct answer; ordinary data of 5,000 / 20,000 Sessions 23 / 75 ms (1.6.14: 31 / 112 ms); one Knowledge item over 5,000 Sessions of 20 distinct files 0.18 s (1.6.27: 0.18 s, 1.6.14: 0.17 s).
- The check has two fixed ceilings per call again, set from measurement: reading later Sessions into the index (2,200,000,000 units; the largest legitimate history measured, 5,000 Sessions of 50 distinct paths under a 110-character project root, uses 708M, and 20,000 ordinary Sessions 53M) and resolving entries (300,000,000 units; ordinary pages use about 1M, the 200 × 200 × 1,000-character data 12.7M, and a page of 50 whose items carry a directory entry with about 8,000 candidate paths needed between 50M and 150M in the release review, which is why the ceiling is not the 50M first chosen). Reaching either marks the affected items `stalenessUnchecked`, never current. Reaching the history ceiling took at most 2.4 s and 380 MB on the development machine; reaching the resolution ceiling is about 1.2 s, estimated from about 4 ns per unit. A set of entries costly enough to exhaust it is marked unchecked instead of running on (the earlier versions answered the 15-star case after 9–58 s).
- Knowledge and Session list searches were 1.6–4× slower than 1.6.14 on ordinary data, and 2,000 Knowledge rows at the write limits with three words took 0.76 s instead of 0.075 s. The per-row guard of 1.6.27 put each word's field tests in a `CASE … THEN (a OR b OR …)` branch, where SQLite computes `OR` as a value and searched every field for every word; the tests are now a `CASE WHEN guard AND (a OR b OR …)` condition, which stops at the first field that has the word. A Session's event bytes, which needed a `SUM` over its events for every word, are now summed only when a word was not found in the Session's own columns and is about to read its events, at most once per row; the later words of a Session search re-check the first word's column bytes in SQL instead of calling the counting function again. Same results: 206 list queries on a real data copy and 44 on 5,000 synthetic Sessions return the same ids, order and totals. At 5,000 synthetic Sessions: Knowledge three-word list 3.3 ms (1.6.27 4.2, 1.6.14 2.3), Sessions three-word list 11.1 ms (23.3, 5.6), recall 75 ms (67, 75); 2,000 Knowledge rows at the write limits 98 ms (757, 75).
- A Session whose own columns are within the 4 MiB search cap but whose events push it over it was skipped by every word; it is now found by words that appear in its columns, and a word that would read its events is still refused and counted. Only a hand-written database holds such a row.
- `normalizePath` runs each of its three replacements only when its pattern can match, and remembers the lowered project root (bounded), with the same result.

### Changed

- Benchmark: the gate review's distinct-path staleness shape (2,000 Sessions × 50 distinct files, 200 Knowledge × 5 entries, page 20; 1,000 ms) and the 15-star glob that stops at the resolution ceiling (1,000 ms), on a database of their own.
- Docs: the inventory in `docs/architecture.md` describes the indexed staleness check and gains the Knowledge-candidate overlap advisory (the newest 1,000 Knowledge items and 1,000 candidates of the project, the first 4,000 body characters each); `docs/mcp-tools.md` says that MCP reports skipped records in `warnings` and that `searchSkippedRecords` is a REST and Web field.
- finalize `knowledgeToReview` already reads later Sessions once, newest first, with an early stop for the few candidates that name a changed file, so it keeps its own pass; only its SQL narrowing now stops at the first matching fragment. Its results are unchanged.

### Upgrading from 1.6.14 or earlier

Unchanged from the 1.6.27 note below: 1.6.28 changes no schema (33), response shape or import rule. `stalenessUnchecked` is again set by fixed per-call ceilings, far above legitimate use.

## [1.6.27] - 2026-11-12

[繁體中文更新說明](docs/releases/1.6.27.md).

### Security

- Work that grows with the length of stored text was bounded only inside the `appliesTo` matcher. This release takes an inventory of every MCP or REST path whose work grows with stored text or with the caller's words and paths (the table is in `docs/architecture.md`, "儲存文字上的有界工作") and bounds each one that could block the event loop for more than about 300 ms with the largest data the write limits allow.
- Knowledge and Session list searches (`GET /api/knowledge`, `GET /api/sessions`, `work_search_knowledge`, `work_list_sessions`) matched each word with `LOWER(column) LIKE '%word%'`, which re-matches the whole word from every stored position: one long near-miss word over 2,000 Knowledge rows with the largest allowed `appliesTo` took 38.6 s, and eight such words over 200 rows 15.7 s. Words are now matched with `instr()`, which gives the same results without the retry; at most the first 8 words are used and each word is matched by its first 200 characters (real queries are 2–6 short words; the longest real word is a 41-character path, the longest stored changed-file path 81 characters). Each row's cost is bounded instead of the total: before a word reads a row, the row's searched bytes are checked against a per-row cap above the largest row the write limits allow (256 KiB for Knowledge, 4 MiB for Sessions); a row above it is not read and is counted. There is no total budget, because a fixed total cut an ordinary three-word query short on 20,000 synthetic Sessions; a row now costs at most its bytes × words × about 5.4 ns, so the scan is linear in stored text. Eight near-miss words over 200 of those Knowledge rows take 250 ms (about 1.2 s per 1,000 rows; about 10 s per 1,000 rows at the cap); an ordinary three-word query over 20,000 synthetic Sessions takes 187 ms. A cut word, ignored words and skipped rows are reported in a new `warnings` array, and REST also returns `searchSkippedRecords`; ordinary queries get neither.
- `work_recall`, `work_get_context` and the relaxed Knowledge search compared queried paths with stored paths by `LIKE`, about 400 ns per stored byte for a 1,000-character near-miss path. They now use `instr()` (about 5 ns per byte) and skip a stored path above 4 KiB; a skipped path adds `warnings` to recall and sets `appliesToScanTruncated` on the relaxed search.
- Finalize `knowledgeToReview` ran one SQL scan of later Sessions per candidate and charged only the rows it returned: 200 candidates over 5,000 later Sessions took 2.9 s with `knowledgeToReviewTruncated: false`. It now reads later Sessions once for all candidates, newest first, and compares each distinct pattern with each Session's files once; the same case takes 19–23 ms with the same answer. Reading, parsing and comparing each later Session is charged after granting three times its ordinary cost (for at most 32 distinct patterns per Session), so the budget grows with the history it reads and legitimate history is never cut short, while a crafted entry that costs far more per pair than an ordinary one still runs out and sets `knowledgeToReviewTruncated`.
- The staleness check of a Knowledge read loaded every later Session's changed files with one `.all()`: 5,000 Sessions of 50 × 100 characters took 433 ms and 235 MB, 500 of 200 × 1,000 characters 783 ms and 431 MB. It now reads them one at a time, and each list, path and pattern × file set is charged after granting three times its ordinary cost (about 12 units plus both lengths per pair), so its budget grows with the history (the fixed 50M units of 1.6.26 would have reached 70% on 20,000 synthetic Sessions; now 12%). The two cases finish with the correct answer in 477 ms / 194 MB and 1.2 s / 320 MB. A record is marked `stalenessUnchecked` only when a later list is above the load bound, an entry is above the write limits, or crafted entries exhaust the budget.
- The related outstanding items of finalize and `work_get_context` scored up to 2,000 pending items against up to 24 words and 20 paths without a bound, and copied the source Session's changed files into every item row: the largest allowed input took 2.1 s. Changed files are now read once per source Session, and each item is charged before it is scored (50,000,000 units, about 100 ms); a spent budget sets the existing `truncated`. The same input takes 156 ms.
- A stored `appliesTo` list longer than the import bound (100 entries of 4,096 characters, as six-byte JSON escapes: about 2.5 MB) is no longer loaded by the matcher: SQL returns it as missing, and the scan treats it like an entry above the write limits (never matches, scan marked incomplete). Changed-file lists above about 1.2 MB (200 paths of 1,000 characters as escapes) are not loaded by the staleness, review and related-item reads either. Only a hand-written database can hold such values.
- Parsing a stored `appliesTo` list is charged 4 units per character instead of 1, its measured cost. Telling a glob from a plain entry is charged by the entry's length, and the review check classifies and compiles each entry once instead of once per changed file. The compiled-glob cache's eviction loop stays uncharged; its work is amortized over the charged misses and hits (the argument is in the code).

### Fixed

- The performance gate failed in CI on `exportTo (whole database)` because earlier benchmark cases wrote into the shared database before the backup and export cases ran, so those copied a larger file than with `--backup-worker-only` (26.5 MB grew to 27.9 MB). The four heavy cases now run against a byte copy of the database taken after seeding and before any case runs; the file they see is the same in both modes (26,484,736 bytes on one cache). The 300 / 400 ms limits are unchanged.
- `docs/mcp-tools.md` said file history matches `appliesTo` "like `work_recall`"; `work_recall` does not match `appliesTo` at all, only the relaxed Knowledge search does. The docs now say so.

### Changed

- Benchmark: worst-case cases for the list search over 200 of the largest Knowledge rows (1,000 ms), the one-pass review check (250 ms) and the staleness read over 5,000 later Sessions, which now finishes (500 ms), each on its own database; heavy cases report the database size they read. The stored-entry case uses a 2 MB entry instead of 5 MB, since parsing is now charged at its measured cost and SQL no longer loads lists above the import bound.

- Web: the Sessions and Knowledge lists show a short notice when a search skipped records above the per-record search size (`searchSkippedRecords`), saying the results may be incomplete and to narrow the search.

### Upgrading from 1.6.14 or earlier

Everything since 1.6.14 that can affect an existing Agent, REST client or exported file, in one place. Coming from 1.6.8 or earlier (schema 31), also read the 1.6.9–1.6.14 entries below: 1.6.9 introduced schema 32 (Agent read durations and error codes) and `restartRequired` after the upgrade; such a database migrates from 31 straight to 33 on first start, after one pre-migration backup.

- Schema and connections: the database migrates to schema 33 on first start of 1.6.24 or later, after an automatic pre-migration backup; reconnect Work Intelligence MCP when an Agent reports `restartRequired`. An Agent still running a build from before 1.6.24 against the upgraded database gets `DATABASE_SCHEMA_VERSION_TOO_NEW`. There is no downgrade below schema 33 other than restoring that pre-migration backup (`pnpm db:restore`).
- Import and export: import accepts exports from schema 31 (v1.6.7 and later) to 33 and refuses older and newer files (`unsupported_schema`; 1.6.24). From 1.6.26 it also refuses a Knowledge or candidate `applies_to_json` beyond 100 entries of 4,096 characters, which no version writes. Exports gained `knowledge_candidates.overlaps_json` (1.6.24); schema-32 exports import with it empty.
- REST: unknown body fields, and unknown fields of query objects validated whole, are rejected with 400 `invalid_input` instead of ignored (1.6.25; the export body from 1.6.26). Where a 500 came before, a read-only database answers 503 `database_read_only` and a full disk 507 `database_disk_full` (1.6.25). `GET /api/knowledge` also matches `appliesTo` paths (1.6.16).
- MCP error codes: `DATABASE_READ_ONLY` and `DATABASE_DISK_FULL` (1.6.25); busy, read-only and disk-full startups are retried by later calls instead of failing until restart.
- Response shapes: `work_finalize_session` (1.6.20) and `work_update_session_metadata`, `_summary`, `_title` and `_work_summary` (1.6.22) answer with receipts instead of echoing the Session; read it with `work_get_session`. Calls scoped by `projectRoot` name the project once and omit `projectId`/`projectName` from items (1.6.15). `work_get_context` keeps `omitted` to small pointers (1.6.15) and its `relevant.outstandingItems` entries to id, source Session and a 240-character excerpt (1.6.18). `work_get_report_context` sends the report block only on `sessionPage: 1`, lists at most 8 `sourceSessionIds` per project and risk, and names evidence Sessions by id (1.6.19). `work_get_knowledge_page_context` Sessions are previews (1.6.19). A strict `work_search_knowledge` miss returns empty `items` with `match: "relaxed"` or `"none"` and `relaxedMatches` digests (1.6.16).
- Bounds and flags: a relaxed Knowledge search uses at most 5 path-like words and `appliesTo` scans read at most the 2,000 newest Knowledge rows (1.6.18). New `appliesTo` globs above 16 stars are rejected on create and candidate review, accepted with `warnings` on update (1.6.23). `appliesToScanTruncated`, `knowledgeToReviewTruncated` and `stalenessUnchecked` mark scans cut by the match budget (1.6.23) or, from 1.6.26, scans that skipped an entry above the write-time limits; `relatedOutstandingItems` and context outstanding items read at most 2,000 and carry `truncated` (1.6.23), also when their scoring budget runs out (1.6.27). List searches use at most 8 words of at most 200 characters and add `warnings` when they cut one or skip a record above the per-record size, which the Web lists show as a notice (1.6.27).
- New, additive: `work_get_file_history` (1.6.17), `session.files` in `work_get_session` (1.6.18), candidate `overlaps` (1.6.18, stored from 1.6.24), finalize `knowledgeToReview` (1.6.20), `work_list_sessions` `commitSha` (1.6.24).

## [1.6.26] - 2026-11-12

[繁體中文更新說明](docs/releases/1.6.26.md).

### Security

- The `appliesTo` match budget is now an upper bound on the work a scan does. In 1.6.23 it counted one step per pattern × path pair plus the simulation, but the checks that run before the simulation, compiling a pattern and reading the stored list were not counted: a stored 2-star glob of about 600 characters against 1,000-character paths spent 44 µs per pair in the literal search while counting 1 step, so one call could block for about 50 s within the limits. Every operation whose cost grows with the length of a stored entry or a caller path is now charged before it runs, in one unit (a character operation) and at least once per comparison it may make: parsing and normalizing the stored list, compiling a glob (on a cache miss), each pair's constant work, the prefix, suffix and equality checks, the ordered literal search, and the simulation. The literal search and the plain-entry segment search use Knuth-Morris-Pratt (at most two comparisons per path character) instead of `indexOf`. A property test generates 140 hostile cases within the enforced limits (near-miss literal runs, alternating `?*`, 16 stars with long literals, repeated prefixes, distinct 1,000-character patterns that defeat the cache, long plain entries, random globs) and checks, with a debug counter of the comparisons the loops make, that no case examines more than it was charged, that a budget one unit short does none of a pair's checks, and that a spent budget stops the scan and does no further work.
- The budget is set from a time target. On the development machine the slowest path costs 3.7 ns per unit (simulation; literal search 3.1, compiling 3.6–4.0, plain entries 3.2–3.5, ordinary patterns 3.3), so recall, the relaxed Knowledge search, file history and finalize `knowledgeToReview` get 20,000,000 units per call (about 75–90 ms there) and the staleness check of a Knowledge read 50,000,000 (about 200 ms; it compares stored entries with stored history and cannot yield). On a real database copy the heaviest caller-path scan spends 300,000 units (1.5%) and the staleness check of the whole Knowledge list 3.4 million (7%). The near-miss shape above, as 2,000 rows × 30 entries × 20 paths, stops at the budget in 75–110 ms.
- `appliesTo` entries enter matching only within the write-time limits, however they were stored: at most the first 30 entries of a record, each at most 1,000 characters. A longer entry is never normalized or tokenized (a 5 MB entry took 1.7 s and 674 MB of memory to compile; it is now skipped at no cost), and the stored row still loads and shows unchanged. A scan that skipped such an entry reports itself incomplete like one the budget cut short: `appliesToScanTruncated`, `knowledgeToReviewTruncated`, or `stalenessUnchecked` on that Knowledge record. Compiled globs are kept in a cache bounded by count and characters with second-chance eviction, instead of one that was cleared whole when full, and every miss is charged.
- Portable JSON import (preview and import, REST, Web and `pnpm db:import`) rejects a `knowledge` or `knowledge_candidates` row whose `applies_to_json` is not an array of at most 100 strings of at most 4,096 characters, with the reason `knowledge.applies_to_json 必須是最多 100 筆、每筆最多 4,096 字元的文字清單。` and nothing written, as it already did for invalid JSON. The bound is structural and deliberately wider than the write limits (30 entries of 1,000 characters): credential redaction can lengthen a stored entry (a masked 8-character connection-string password becomes a 37-character marker, so a valid 1,000-character entry can be stored at about 2,700), and older versions may have stored longer values. Such entries import unchanged and never match, with the over-bound signalling above; a test redacts a 1,000-character entry, exports it, re-imports it with 0 conflicts and reads it back unchanged. The real export copy imports with 0 conflicts and identical counts, and the committed schema-31 and schema-32 fixtures still import. Reading the largest importable list is charged like any other (its JSON text, then at most 30 entries within the write limits), and the scans read rows one at a time, so they stop reading once the budget is spent. The star bound is still not applied on import.
- Path normalization (`normalizePath`, used for every stored and queried path) no longer uses two regular expressions that took quadratic time on crafted input: removing trailing slashes (354 µs for 1,000 characters of slashes) and removing a `#L` line anchor before a long run of digits (381 µs). Both are single passes with identical results (20,000 generated strings and every real path agree).
- Error messages that name unknown request fields list at most 10 names per location, each name and path segment shortened to 64 characters, and count the rest. This applies to every REST body, `POST /api/export` (which now uses the same strict parser as the other bodies), import and import preview, and `pnpm db:import`; before, a body of many long unknown keys was echoed whole.

### Fixed

- `work_list_sessions` with `commitSha` did not find a Session whose sha was stored in upper case (the filter is lowercased since 1.6.24, while finalize stored the sha as given). Hex shas are now stored in lower case on finalize and metadata updates; the filter seeks the lowercase range and, when the prefix has letters, the uppercase range, and two spellings of one commit no longer count as an ambiguous prefix. Mixed-case shas, which Git does not print, are not found. The real database copy has 323 recorded shas, none in upper case; there is no migration.
- The knowledgeToReview Session scan narrows by a fragment of at most 64 characters, so SQLite's `instr()` costs at most that per stored character whatever the stored entry's length; exact-name checks there are charged to the budget too.

### Changed

- Benchmark: new cases for the near-miss literal runs and for the stored-entry shapes (5 MB entry, distinct 1,000-character entries), 250 ms each; the 16-star case runs to a budget about eight times longer in time, so its limit is 250 ms instead of 100 ms.

### Upgrading from 1.6.14

Everything since 1.6.14 that can affect an existing Agent, REST client or exported file, in one place (coming from 1.6.8 or earlier, also read the 1.6.9–1.6.14 entries; see the 1.6.27 note):

- Schema and connections: the database migrates to schema 33 on first start of 1.6.24 or later, after an automatic pre-migration backup; reconnect Work Intelligence MCP when an Agent reports `restartRequired`. An Agent still running a build from before 1.6.24 against the upgraded database gets `DATABASE_SCHEMA_VERSION_TOO_NEW`. There is no downgrade below schema 33 other than restoring that pre-migration backup (`pnpm db:restore`).
- Import and export: import accepts exports from schema 31 (v1.6.7 and later) to 33 and refuses older and newer files (`unsupported_schema`; 1.6.24). From 1.6.26 it also refuses a Knowledge or candidate `applies_to_json` beyond 100 entries of 4,096 characters, which no version writes. Exports gained `knowledge_candidates.overlaps_json` (1.6.24); schema-32 exports import with it empty.
- REST: unknown body fields, and unknown fields of query objects validated whole, are rejected with 400 `invalid_input` instead of ignored (1.6.25; the export body from 1.6.26). Where a 500 came before, a read-only database answers 503 `database_read_only` and a full disk 507 `database_disk_full` (1.6.25). `GET /api/knowledge` also matches `appliesTo` paths (1.6.16).
- MCP error codes: `DATABASE_READ_ONLY` and `DATABASE_DISK_FULL` (1.6.25); busy, read-only and disk-full startups are retried by later calls instead of failing until restart.
- Response shapes: `work_finalize_session` (1.6.20) and `work_update_session_metadata`, `_summary`, `_title` and `_work_summary` (1.6.22) answer with receipts instead of echoing the Session; read it with `work_get_session`. Calls scoped by `projectRoot` name the project once and omit `projectId`/`projectName` from items (1.6.15). `work_get_context` keeps `omitted` to small pointers (1.6.15) and its `relevant.outstandingItems` entries to id, source Session and a 240-character excerpt (1.6.18). `work_get_report_context` sends the report block only on `sessionPage: 1`, lists at most 8 `sourceSessionIds` per project and risk, and names evidence Sessions by id (1.6.19). `work_get_knowledge_page_context` Sessions are previews (1.6.19). A strict `work_search_knowledge` miss returns empty `items` with `match: "relaxed"` or `"none"` and `relaxedMatches` digests (1.6.16).
- Bounds and flags: a relaxed Knowledge search uses at most 5 path-like words and `appliesTo` scans read at most the 2,000 newest Knowledge rows (1.6.18). New `appliesTo` globs above 16 stars are rejected on create and candidate review, accepted with `warnings` on update (1.6.23). `appliesToScanTruncated`, `knowledgeToReviewTruncated` and `stalenessUnchecked` mark scans cut by the match budget (1.6.23) or, from 1.6.26, scans that skipped an entry above the write-time limits; `relatedOutstandingItems` and context outstanding items read at most 2,000 and carry `truncated` (1.6.23).
- New, additive: `work_get_file_history` (1.6.17), `session.files` in `work_get_session` (1.6.18), candidate `overlaps` (1.6.18, stored from 1.6.24), finalize `knowledgeToReview` (1.6.20), `work_list_sessions` `commitSha` (1.6.24).

## [1.6.25] - 2026-11-12

[繁體中文更新說明](docs/releases/1.6.25.md).

### Fixed

- An MCP server that started while another process held the write lock waited 5 seconds and then answered every tool call with `DATABASE_MIGRATION_FAILED` ("restore from backup") for the rest of its life, although the database was current. Opening a database that is already at the current schema now only reads it and needs no write lock, so it starts at once and serves reads. When a migration is pending and the lock is held, it answers `DATABASE_BUSY` before writing the pre-migration backup, and the next tool call tries again. Busy, read-only and disk-full startups are retried (at most one attempt per call and per second); a schema that is too new, invalid version information, a failed backup or migration, and a file that cannot be opened still stay until restart. The pre-migration backup and the refusal of newer schemas are unchanged.
- A write to a read-only database returned the bare SQLite text over MCP and a generic 500 over REST. It now answers `DATABASE_READ_ONLY` (REST `database_read_only`, 503), and a full disk answers `DATABASE_DISK_FULL` (REST `database_disk_full`, 507), both in the existing error shape with fixed text and a translated Web message. Reads keep working on a read-only database. Project and Session deletion keep these codes (and busy) instead of reporting a failed backup or deletion.
- REST request bodies, and query objects that reach a schema whole, silently dropped unknown fields: `PATCH /api/sessions/:id/title` with `{"title":"x","extra":1}` returned 200. Every REST route now rejects unknown fields, including nested ones, with 400 `invalid_input` and names each one in `details`. The Web client sent no extra fields; one E2E fixture did and was fixed. MCP schemas are unchanged.
- When a list failed to load, Sessions, Knowledge, Projects, the dashboard, the graph and reports showed the error together with an empty state such as "no work records yet". They now show the error only; the Sessions list has its own message and retry.
- `pnpm db:maintain` on a file that is not a SQLite database said the database was in use and asked to stop the server; it now answers `DATABASE_INVALID` and leaves the file unchanged.
- A handoff file that could not be read showed the file-system message, including its absolute path, in the import preview; it now shows fixed text with the relative path.

### Changed

- `docs/mcp-tools.md` documents the eight operations it never named and `docs/rest-api.md` the routes it omitted; parity tests fail when a registered operation or route is undocumented or the docs name one that does not exist.
- The lockfile resolves fast-uri 3.1.9, qs 6.17.1 and ip-address 10.7.6 (transitive under the MCP SDK, within its existing ranges), which clears every `pnpm audit --prod` advisory.

## [1.6.24] - 2026-11-12

[繁體中文更新說明](docs/releases/1.6.24.md).

### Upgrade note

- The database upgrades from schema 31 or 32 to schema 33 on first start, after the usual pre-migration backup; if the backup fails, nothing is migrated. Schema 33 is additive only: one nullable column (`knowledge_candidates.overlaps_json`) and two indexes (`idx_sessions_commit_sha`, `idx_sessions_live_project`); no existing row is rewritten. Older MCP connections report `restartRequired` after the upgrade; reconnect Work Intelligence MCP.
- Portable JSON import now accepts exports from schema 31 (written by v1.6.7 and later) up to 33. Before, it accepted only exports from exactly the program's schema, so this release would otherwise have refused every earlier file, including the schema-32 exports of v1.6.9–v1.6.23. An export from a newer schema is still refused with `unsupported_schema`, and the message asks the user to update Work Intelligence first; the Web shows the same advice.

### Added

- Knowledge candidates keep their overlap advisory. The advisory that `work_submit_knowledge_candidates` computes (up to three possible duplicates of active Knowledge, overlaps with archived Knowledge or with rejected candidates of the same project) is stored with the candidate as ids, submission-time statuses and scores only, validated by a strict Zod schema on write and dropped, never shown, when a stored value is not that form. `GET /api/knowledge/candidates` returns it as `overlaps`, with the title read from the matched record of the candidate's own project, and the Web candidate card shows a compact note in both languages and themes, saying it is advisory, with a link that opens matched Knowledge that still exists. A record of another project is never named, and the stored value holds no text, so there is nothing to redact. Resubmitting the same payload replays the stored advisory instead of recomputing it, so a matched record whose status changed later no longer changes the label; candidates submitted before schema 33 have none stored and are recomputed as before. The column travels in portable export and import as a locally derived value: a copy without it is the same candidate (skipped, never a conflict), and schema-32 exports import with it empty. It is not indexed for search and is deleted with the candidate when a project is deleted.
- `work_list_sessions` takes `commitSha`: a full sha or an unambiguous prefix of 7 to 64 hex characters (any other character is rejected), matched only within the scoped tracked projects, so an Agent can find the Session behind a commit from `git blame` or `git log`. A prefix that matches more than one commit in the scope returns `ambiguous_commit_sha` and lists nothing. The recorded sha is the HEAD seen at finalize, which can be the commit before the work was committed; how it is captured is unchanged. The REST Session list keeps its own filters.

### Changed

- The partial index `sessions(project_id) WHERE voided_at IS NULL` serves counts and lists of live Sessions per project. At 20,000 synthetic Sessions the Dashboard Session count takes 0.46 ms instead of 6.1 ms (0.11 instead of 1.1–1.8 ms at 5,000) and the first Session list page 1.1 ms instead of 3.2 ms (median of three alternating processes against the same build without the index). `EXPLAIN QUERY PLAN` over the 352 read statements of the benchmark shows 21 plans switching to the new index and none to a scan; the whole read-path benchmark at 5,000 and 20,000 Sessions, in three alternating rounds against v1.6.21, shows no path slower beyond the run-to-run spread of this machine, and the two queries whose join order changed (the pending items of a Session list and the applied-Knowledge feedback) spend no more time per SQL statement.
- The commit filter reads its prefix range from `idx_sessions_commit_sha` once as a rowid subquery; as a plain range term SQLite preferred the project equality and read every Session of each tracked project (3.5 ms instead of 0.13 ms at 5,000 Sessions). The new benchmark case `listSessionsForAgent (commitSha prefix)` has a 50 ms p90 limit.

## [1.6.23] - 2026-11-12

[繁體中文更新說明](docs/releases/1.6.23.md).

### Security

- Matching stored `appliesTo` globs has a bounded cost. Since 1.6.18 one match cost pattern length × path length, and both can be large at the schema limits, so stored globs against long caller paths could still hold the single-threaded MCP and API process for seconds per call. Three layers now bound it, and ordinary patterns match exactly as before (the previous regular expression stays the test oracle over the fixed tables and a new 6,000-case generated table; 59,682 pattern × changed-file pairs from a real database copy give identical results):
  - Exact rejections before the matcher runs: a path shorter than the pattern's literal and `?` count, a literal prefix or suffix that does not match, or literal runs that do not occur in order between them.
  - A glob may have at most 16 stars (`*` or `**`, adjacent stars of one kind count once); every glob in the real data has one. A stored or imported glob above the bound loads unchanged and never matches. New Knowledge (`work_record_knowledge`, REST create) and Knowledge candidates (submission and review edits) reject it with a validation message that says how to rewrite it. Updates accept it, so such a record can still be archived or edited, and `work_update_knowledge` answers with `warnings` while the saved `appliesTo` keeps it. JSON import, restore and reads apply no such rule.
  - A deterministic step budget per scan (one step per pattern × path pair plus one per pattern token for each path character simulated): 2,000,000 steps for the scans of caller paths (relaxed Knowledge search, file history, finalize `knowledgeToReview`), whose heaviest real use spends 4,332, and 16,000,000 for the staleness check of a Knowledge read, which spends about 73,000 on the real Knowledge list. When the budget runs out the scan stops and the result says so: `appliesToScanTruncated: true` on the relaxed Knowledge search and file history, `knowledgeToReviewTruncated: true` on the finalize result, and `stalenessUnchecked: true` on a Knowledge record whose `possiblyStale` could not be decided.
  - 30 entries of 500 stars against 20 paths of 1,000 characters took about 3.6 s and now take under 2 ms (600 steps). The costliest globs the bound allows stop at the budget in about 10 ms. Benchmark cases cover both (20 ms and 100 ms).

### Changed

- The related pending items that finalize (`relatedOutstandingItems`) and `work_get_context` (`relevant.outstandingItems`) rank are read at most 2,000 at a time, newest source Sessions first; the largest real project holds 43. When more qualify, the result has `truncated: true` and `total` counts the ranked ones. Below the limit results and order are unchanged: 300 focuses on a real database copy return the same matches in the same order. A SQL relevance prefilter was measured and left out because it removed few rows and doubled the call time.
- The core work-intelligence skill states again that Agent-autonomous decisions enter the Web review queue and that confirming, rejecting and promoting them to Knowledge are Web-only, and that finalize `resolvedOutstandingItemIds` and `supersededOutstandingItemIds` must not bypass an active outstanding-cleanup review. `tests/mcp/agent-reading-budget.test.ts` checks both as core rules.
- A comment in `db:redact` now says that the re-index runs after the redaction commits, and why that is safe.

## [1.6.22] - 2026-11-12

[繁體中文更新說明](docs/releases/1.6.22.md).

### Changed

- The work-intelligence skill is split into a core that every session reads and six on-demand guides, so an Agent reads a flow's rules when it starts that flow. The core keeps the privacy and tracking rules (Tracked-only, default-deny, quiet skips, `<private>`, no secrets), the dispatcher and contract rules, the start-of-work steps, the evidence rules, and the finalize flow as ten steps. The guides are `reading-records` (partial Session reads, context omissions and supplements, recall ranking and confidence, Knowledge search matches), `diagrams`, `repair-and-backfill`, `outstanding-cleanup`, `synthesis` (report synthesis, period grouping, the `ReportSummary` field mapping, report writing) and `knowledge`. Each is the MCP resource `work-intelligence://agent/work-intelligence/references/<guide>.md` and the file `references/<guide>.md` beside `SKILL.md`; the plugin, the Claude Desktop extension and the standalone package ship them, so a client that loads only the skill folder reaches them too.
- Rules stated in several places are kept where the Agent reads them when it needs them. The `work_get_context` details live in its contract, the record field rules in the finalize contract and the format document, and the finalize-only rules (outstanding items, `knowledgeToReview`, diagrams) in a closing contract attached only to `work_finalize_session`. `docs/work-record-and-report-format.md` keeps the Session record and points to the guides for reports, backfill and diagrams. The server instructions name the core and its guides and drop the cleanup routing the cleanup guide now holds. Before the restructure, 350 normative statements were taken from the skill, the format document, the instructions and the affected contracts; each is still present, 296 word for word and 54 merged or reworded, and the Chinese diagram and 1.5.1 notes of the format document now read in English in their guides. One rule was added to the core: never put secrets, tokens or personal data in a record, a diagram or Knowledge.
- The fixed reading before an Agent's first useful call (instructions, tools/list, core skill, operation index, and the `work_get_context` and `work_finalize_session` contracts) is 39,642 characters instead of 63,209 (−37%); the core skill is 12,893 instead of 35,554 and the format document 7,749 instead of 11,789. A rare flow costs the core, the format document and its guide, at most 29,115 instead of 47,343. `tests/mcp/agent-reading-budget.test.ts` locks these budgets, checks that the core states each core rule itself, and checks that every guide and resource URI the texts name exists and is served.
- `work_update_session_metadata`, `work_update_session_summary`, `work_update_session_title` and `work_update_session_work_summary` answer with a receipt like `work_finalize_session`: the Session id, times, verification status and changed-file count, plus only what the server changed or decided (a stored changed-file list, summary, title or workSummary section that differs from the request, redaction counts, `timestampWarnings`). The title update keeps `previousTitle`; skipped, not-found and conflict results are unchanged. On real data these responses were 3,534–5,940 characters; on the synthetic fixture in `tests/mcp/response-size.test.ts` they are 303–405 and are locked at 1,200. REST and storage results are unchanged.

## [1.6.21] - 2026-11-12

[繁體中文更新說明](docs/releases/1.6.21.md).

### Changed

- Read paths no longer redo work or stall; every result is unchanged. On the real database the serialized results of `getContext` (unfocused, global and 5 tasks), 15 recalls, 41 relaxed Knowledge searches, 6 Session list queries, the dashboard, attention and the metadata follow-up counts hash identically before and after (220 results, three runs each), and so do 37 read paths on the 5,000- and 20,000-Session synthetic benchmark databases. Medians below are from the read-path benchmark, three interleaved processes per variant at 5,000 Sessions and two at 20,000.
- The metadata follow-up count that `work_get_context` reads on every call scanned every Session of its scope (11 ms at 5,000 Sessions, 46 ms at 20,000). It is now cached per connection and project scope, keyed by the database id, `data_revision` and SQLite's `schema_version`, read in one statement before the count. Any project-data write by any process, a replaced database file, or a schema change makes the next read count again; nothing is cached or served inside an open transaction, and the policy check still runs on every call. Unfocused `getContext` takes 19 ms instead of 38 ms (77 instead of 140 ms at 20,000), a project context 18 instead of 25 ms; the count after a write is unchanged at about 12 ms.
- One `work_get_context` call built the same project's Knowledge page records up to three times (digests, page omissions, pending page requests); they are now built once per call and nothing is kept afterwards.
- Recall and the relaxed Knowledge search read the document frequency of each query term with `COUNT(*)` instead of returning every matching rowid to JavaScript, and read the rowids only when coverage needs them: not when the scoped query returned nothing, not for a term without matches, and not when only one term matches at all. A relaxed Knowledge search that finds nothing ran 7 full term reads (14 ms at 5,000 Sessions) and now runs 7 counts (about 1.5 ms). A test compares recall, relaxed Knowledge search and focused context with the previous implementation on a seeded corpus, and `pnpm test:retrieval-quality` gives the same numbers.
- A large search-index backlog is cheaper and is no longer left to the first read. The index sync removes the old rows of all dirty documents with one statement each, prepares its statements once, and reads each project's path context once, writing the same rows and rowids as before; re-indexing 5,000 Sessions takes 572 ms instead of 839 ms (602 instead of 935 ms at 20,000), and the recall p95 of `pnpm bench:recall-scale` at 5,000 distractor Sessions, which includes that first sync, is 345 ms instead of 595 ms with unchanged ranks. Online project imports re-index right after the commit, and `db:restore` and `db:redact --apply` (on a database at the current schema) re-index before they return. The usual single document after a finalize is still re-indexed by the next read, so a new Session is searchable at once.
- The Session list with a text query scans once: it reads the ordered ids of every match, takes the total from them, and reads the page by primary key, with the same items, total and page clamping. A query without matches takes 23 ms instead of 47 ms (112 instead of 188 ms at 20,000).
- Queries that grew faster than the data: newest-first Session lists (dashboard, context recent Sessions and decisions) walk the completion index and stop at the limit instead of sorting every tracked Session; report and period hotspots start from the period's Sessions instead of every changed path; the outstanding attention count starts from pending items; the dashboard event count reads the eligible Sessions once. At 20,000 Sessions the dashboard takes 31 ms instead of 50 ms, a project week report 19 instead of 41 ms, a week report 26 instead of 62 ms, monthly directory hotspots 16 instead of 45 ms, and suppressed outstanding attention 4 instead of 11 ms. Each rewrite is checked against the plain join in tests.
- Benchmark: new cases for the follow-up count after a write (100 ms) and the first read after 5,000 dirty documents (on its own copy, 1,500 ms); the dashboard limit is now 250 ms and the unfocused context limit 500 ms.

## [1.6.20] - 2026-11-12

[繁體中文更新說明](docs/releases/1.6.20.md).

### Added

- `work_finalize_session` returns `knowledgeToReview`: at most 3 active Knowledge items of the Session's project that this Session is the first to put in doubt. An `appliesTo` entry must name a changed file (the exact path or a matching glob; directory entries and loose path suffixes do not count), and no other Session may have changed a file the Knowledge covers since it was recorded or last confirmed, so its `possiblyStale` marker starts with this Session; Knowledge that is already `possiblyStale` is flagged on every read and is not repeated. Exact matches come first, then the newest, over the same 2,000 newest Knowledge rows as the other `appliesTo` scans. Knowledge the Session recorded, or already reported as applied or contradicted, is left out, and so is a backfilled Session that finished before the last confirmation. Each item has its `id`, `title`, the matched `path`, and the `appliesTo` entry when it differs from the path. It is advisory and changes no Knowledge; the work record contract and the work-intelligence skill tell the Agent to confirm an item that still holds (`work_update_knowledge` with `confirm: true`), update it with the user when the change made it wrong, or leave it. Replaying the 50 newest real Sessions (Knowledge state as of each Session) gives a hint on 5 of them (6 items); the first, broader rule (any `appliesTo` match) fired on 32 of 50, mostly for Knowledge earlier Sessions had already put in doubt. The check reads later Sessions newest first, narrowed in SQL by a fragment every covered path contains, and stops at the first one that touches the Knowledge.

### Changed

- The MCP finalize result is a receipt instead of an echo of the request. `session` carries the id, `executionStatus`, `completedAt`, `updatedAt`, `verificationStatus`, and `changedFilesCount`, plus only what the server changed or derived: a `startedAt` it derived or changed, the stored `changedFiles` when they differ from the submitted list, Git metadata it read because the request had none, and void state. `redactions` appears only when something was masked; resolved and superseded item ids appear when the request named items or a retry recovered them; follow-ups, warnings, `knowledgePageMaintenanceHint`, and `relatedOutstandingItems` are unchanged, the latter in the `work_get_context` pointer shape (id, source Session id, text). The title, summary, work summary, and submitted changed files are read with `work_get_session`. On the real database a realistic finalize (3,064-character request) now answers with 1,500 characters of text and 1,638 of `structuredContent` instead of 5,249 and 5,453; a synthetic realistic request is held to 2,000 characters in `tests/mcp/response-size.test.ts`. REST `POST /api/work/finalize` and the storage result keep the full Session. Both the text block and `structuredContent` stay: the MCP specification asks tools that return structured content to also return it as text for clients that read only text, and the Codex finalize hook reads `structuredContent` first.
- Finalize is faster. The related-outstanding-items reminder matched every stored changed file against every query path in SQL and recomputed the normalized path per pair; it now reads the eligible pending items once and scores them in memory, normalizing each path once, with the same rules (only ASCII letters fold, as SQLite `lower()` does) and the same tie order. A characterization test written against the old SQL pins the ordering, and on the real database the old and new lookup return identical results for 300 focuses (7,211 matches, same order). The lookup takes 0.9 ms instead of 5.9 ms (median over the 100 newest Sessions' finalize focuses), finalize 6.0 ms instead of 16.3 ms (median of 21 calls through MCP), and a focused `work_get_context` about 35 ms instead of 54 ms. On 5,000 synthetic Sessions a finalize with 20 changed files that share paths with pending items and Knowledge takes 15.8 ms instead of 35.4 ms (median of three processes), including a Knowledge check that walks every later Session.
- The Knowledge page maintenance hint is computed after the finalize commit, with the other read-only reminders, so the write lock is no longer held for it (finalize transaction median 1.0 ms instead of 3.8 ms at 5,000 Sessions). Its text is unchanged; a failed lookup now only omits the hint instead of failing the finalize.

### Fixed

- `work_get_knowledge_page_context` shortens Session previews without splitting an emoji or another character outside the Basic Multilingual Plane; it uses the code-unit truncation helper that outstanding item lists already used, now shared.
- The two tests that make the MCP lease directory unwritable (`tests/server/server.test.ts` system status, `tests/server/doctor.test.ts` stale lease) replace the directory with an empty file instead of removing its write permission, so they also run on Windows and as root, where permission bits do not stop a write.

## [1.6.19] - 2026-11-12

[繁體中文更新說明](docs/releases/1.6.19.md).

### Changed

- `work_get_report_context` (agent view) sends the period report block once. Totals, comparison, projects, risks, decisions, trends, and spanning do not change between Session pages, yet every page repeated them: on a real month with 193 Sessions about 86,000 of the 158,000 characters of pages 1–8 were the same block. Only `sessionPage: 1` now returns the block; a later page returns `report.evidence` and `report.evidencePageInfo` for its own Sessions, `reportBlockOnSessionPage: 1`, and `report.block` in `projection.omittedFields`. An Agent that reads page N directly, retries a page, or resumes after a restart reads page 1 again to get the same block; the server keeps no paging state. A period that fits one page is complete on that page. `view: "full"` and REST are unchanged.
- In that block, `projects` and `risks` list at most 8 `sourceSessionIds` with `sourceSessionIdsOmittedCount` for the rest (every source is on the Session pages), and evidence names its Session by `sessionId` only, because the preview of that Session is on the same page. The space this frees reaches the Agent as content the budget used to remove: on the 193-Session month page 1 now keeps all 8 decisions and 7 risks (all were removed before), and the pages deliver 317 evidence items instead of none. The month reads 156,378 characters instead of 180,943 in the same 9 calls; a 68-Session month 56,259 instead of 70,849 (3 calls); a 5-Session week 12,561 instead of 13,385 (1 call).
- `maxSessions` stays 24 by default. With 32 or more Sessions per page the 193-Session month would take 7 or 5 calls, but page 1 of the 68-Session month would then lose decisions (32) or decisions and risks (40) to the budget.
- `work_get_knowledge_page_context` bounds each Session to what a page rewrite needs first: id, title, completion time, and the first two `outcomes`, `decisions`, and `nextSteps` of its work summary, each at most 100 characters (shortened text ends with `…` and the Session has `truncated: true`). `omittedSessionFields` names the summary, scope, and verification, which `work_get_session` with `view: "handoff"` returns (`sessionReadWith`). The Session budget is 12,000 characters instead of 24,000, and the fixed `instructions` text is gone because the Knowledge page contract and the work-intelligence skill already carry it. The current page and the ids its sections cite are unchanged. On the real database the three standing pages read 14,935, 11,982, and 13,900 characters instead of 23,705, 20,752, and 22,670, with the same 8 Sessions each.
- The report synthesis contract, the Knowledge page contract, the work-intelligence skill, and the report-writing skill say that the report block arrives once and that page-context Sessions are previews. The prompt version stays `report-synthesis-v4`: it names the writing rules, and they did not change.

## [1.6.18] - 2026-11-12

[繁體中文更新說明](docs/releases/1.6.18.md).

### Security

- Matching a Knowledge `appliesTo` glob no longer uses a regular expression. The old matcher turned every `*` and `**` into a backtracking group, and since 1.6.16 and 1.6.17 such stored patterns are tested against caller-chosen paths (`work_get_file_history` and path-like words of a relaxed `work_search_knowledge` query). A stored pattern made of many stars could take seconds per call at 60 characters and block the single-threaded MCP and API process at the 500-character path limit; such a pattern can also arrive through a project import. The new matcher walks all pattern positions at once, so its cost is at most pattern length × path length, and it matches exactly what the old one did (checked against the old expression on a table of ordinary patterns and 2,000 generated star-heavy pairs). A star-heavy pattern against three 500-character paths now takes well under a millisecond (benchmark limit 20 ms).
- A relaxed Knowledge search uses at most 5 path-like words of its query, and each `appliesTo` scan (relaxed Knowledge search, file history) reads at most the 2,000 newest Knowledge rows, so their cost stays bounded when no `projectRoot` narrows the scope.

### Added

- `work_get_session` has a new projection field `session.files`: the changed files with each path once and its `status`, `previousPath`, `sources`, and `references`, merged from `changedFiles`, `changedFilesProvenance`, and `changedFileChanges`. `view: "handoff"` now includes it. A read without `view` or `select` keeps its full shape, and REST and the Web are unchanged.
- `work_submit_knowledge_candidates` returns advisory `overlaps` on each candidate that resembles the same project's Knowledge or an earlier candidate: `possible_duplicate` (active Knowledge or a candidate still waiting for review), `overlaps_archived`, or `overlaps_rejected`, with the matched id, title, status, and score (at most 3). The score weighs the title and the title plus body equally (overlap coefficient of the retrieval tokens; flagged from 0.3). Only records of the same project that existed before the submission compare, and nothing is rejected, merged, or changed. Resubmitting the same payload for a completed request returns the stored candidates with the same advisories and `duplicate: true` instead of `request_not_open`; no candidate is stored twice. The Web candidate review does not show the advisories yet.

### Changed

- Agent guidance (server instructions, the `work_get_session` contract, and the work-intelligence skill) steers Agents to `view: "handoff"` and to the full read only when they need raw provenance, events, evidence, Knowledge, or diagrams. `work_get_file_history` returns `readArguments: { view: "handoff" }` next to `readWith`. On a real 328-Session database the 20 sampled Sessions read 95,720 characters in the handoff view instead of 150,728 in full (median 4,021 instead of 6,907; p95 12,922 instead of 18,909); their merged file list averages 1,861 characters instead of 2,977 for the three lists.
- A focused `work_get_context` spends less of its 9,800-character budget on pointers. Each `relevant.outstandingItems` entry is its `id`, `sourceSessionId`, and a text excerpt of up to 240 characters (was up to 400, plus the source title and date), and among `relevant.decisions` only the first decision of each Session carries its title and date. On the same real database, the five task contexts' outstanding items take 960–1,141 characters instead of 1,534–1,709 and decisions 1,407–2,038 instead of 1,663–2,753; the freed budget keeps 2–3 relevant Sessions instead of 1–2, one-hop supplements now fit in two contexts instead of one, and every context keeps the supplement omission pointer (two of five lost it before). Finalize's `relatedOutstandingItems` is unchanged.
- `work_get_knowledge_candidate_context` lists in `existingKnowledge` the project's archived Knowledge and rejected candidates (flagged with `status`) after its active Knowledge, titles only, newest first, at most 150 active, 30 archived, and 20 rejected, with `existingKnowledgeOmitted` when a cap applies. Source Sessions carry the `outcomes`, `decisions`, and `nextSteps` of their work summary; `scope` and `verification` are listed in `omittedWorkSummarySections` and read with `work_get_session`. On the real database the context is 17,910 characters instead of 19,625 while listing 69 titles instead of 31.

## [1.6.17] - 2026-11-12

[繁體中文更新說明](docs/releases/1.6.17.md).

### Added

- `work_get_file_history` (a `work_read` operation, so `tools/list` is unchanged) tells an Agent what happened to a file before it edits it, in one bounded call. For a tracked project and 1–3 repository-relative paths it returns, per path, totals over the whole history (Sessions whose recorded changed files contain the path, first and last dates, counts by verification status, Sessions with decisions, pending outstanding items from them, and broad changes of more than 20 files), the newest Sessions as digests (default 5, up to 10; first decisions and pending items shortened), older failed or `not_run` Sessions under `attention` (at most 3), counts of what was left out, and a `nextCursor` to page further back. Active Knowledge whose `appliesTo` covers a path is listed by id and title, with the same matching rule as `work_recall`. Only recorded changed files relate a Session to a path; voided Sessions are excluded, untracked projects are skipped quietly, absolute and `..` paths are rejected, and the worktree is never read. The response is capped at 4,000 characters for one path (3,000 more per extra path). On a real 328-Session database the five most changed files return totals equal to a direct count (22–69 Sessions each) in 1,685–2,640 characters and about 2 ms, where assembling a partial picture took about 7 calls and 27,000–60,000 characters.

### Changed

- `work_get_context` with `paths` hints the first three requested paths whenever they have history, not only after three Sessions in the last 30 days; each hint adds `totalSessions` over the whole history, and `relevant.fileHistoryReadWith` points to `work_get_file_history` when a path has more Sessions than the context shows. The Web hotspot views are unchanged.

## [1.6.16] - 2026-11-12

[繁體中文更新說明](docs/releases/1.6.16.md).

### Added

- `work_search_knowledge` no longer dead-ends on a strict miss. With `q`, the result carries `match`: `strict` when `items` hold every word (unchanged results), otherwise `items` stays empty and `match` is `relaxed` with up to 3 `relaxedMatches` or `none`. Relaxed matches come from the recall ranking over the same scope, `kind`, and status (shared tokenizer with Chinese character pairs and identifier parts, OR matching, path-like words matched against `appliesTo` and references). Each is a digest, not the full record: id, kind, status, title, up to three `appliesTo` entries, the `matchedTerms` and `matchedPaths` it shares, and a body `excerpt` of up to 400 characters around those terms (`excerptTruncated` when cut); `work_get_knowledge_history` reads the full record. A relaxed answer on real data is 1,000–2,600 characters. On a real 64-Knowledge database the 7 queries that missed an active record now find it first, and none of 41 queries returns an empty answer.
- An empty or relaxed Knowledge search answer reports `otherStatusMatches`, a count per status the filter left out (for example `{ "archived": 2 }`), with a `hint` naming the status to pass. It carries counts only, within the policy-gated scope; all 21 real queries aimed at an archived record now say so.
- The read audit records a Knowledge search with a query as outcome `knowledge_strict`, `knowledge_relaxed`, or `knowledge_none`, without an error code, so the real zero-hit rate can be measured.

### Changed

- The strict Knowledge search (MCP and `GET /api/knowledge`, so also the Web list) matches `appliesTo` paths besides title, body, tags, and references, so a file path finds the Knowledge recorded about it. Queries that already matched return the same records.
- `work_recall`, `work_search`, and `work_get_context` leave single function characters such as 的, 與, and 讓 out of `termHits`, and count an unsegmented Chinese run as found when half of its character pairs appear in one record, instead of reporting it as matching nothing. `work_recall` judges confidence only on the hits it returns. Ranking is unchanged.

### Fixed

- The read audit again lists the Knowledge and Session ids of `projectRoot`-scoped responses, whose records omit `projectId` since 1.6.15.

## [1.6.15] - 2026-11-12

[繁體中文更新說明](docs/releases/1.6.15.md).

### Changed

- `work_get_context` keeps `omitted` to a small pointer per section: a count, the tool to read the rest, up to three ids, and the id and flag of each left-out item marked `possiblyStale` or `needsReview`. Page review sections and cited Session ids are no longer repeated there; `work_get_knowledge_page_context` carries them. On a synthetic history and a real 328-Session database, the omitted section of a task context fell from about 6,000 to 2,000 characters, and the freed budget now keeps more relevant Sessions, decisions, and page sections; task contexts that used to exceed their 10,000-character cap now fit.
- A `work_get_context` call without a task or paths keeps its three newest Sessions until older Knowledge, decisions, and page content have been trimmed, instead of dropping every recent Session first.
- Calls scoped by `projectRoot` name the project once: `work_get_context` returns `project` with an empty `projects`, and its Session, Knowledge, outstanding-item, and relevant entries omit `projectId`/`projectName`; `work_recall`, `work_list_sessions`, and `work_list_outstanding_items` return `project: { id, name }` instead of repeating it on every hit or row; a scoped `work_search_knowledge` returns `project: { id, name, rootPath }` without the duplicate `projects` list. Unscoped calls and REST responses other than `GET /api/context` are unchanged.

### Added

- `work_get_knowledge_page_context` explains a missed lookup instead of only pointing to `work_request_knowledge_page_update`: the result carries `reasonCode` (`page_id_as_slug`, `slug_looks_like_id`, `slug_near_match`, `page_not_requested`, or `page_unknown`), the project's `existingSlugs` (at most 20), and a `suggestedSlug` when the value is the id of one of the project's pages or within two edits of an existing or default slug. The read audit stores the reason code in `errorCode` with outcome `not_found`; `GET /api/agent-reads/stats` counts it under `errorCodes` but not as a failed read.

## [1.6.14] - 2026-11-10

[繁體中文更新說明](docs/releases/1.6.14.md).

### Fixed

- `pnpm bootstrap` no longer ends every run with "reconnect MCP in your Agent". It now says to open a new conversation or restart the Agent only after connecting it for the first time, and that later updates need no reconnect because connected MCP sessions switch to the new build on their own; reconnect once only when the Agent reports `restartRequired`.

## [1.6.13] - 2026-11-09

[繁體中文更新說明](docs/releases/1.6.13.md).

### Changed

- Portable JSON import now works for two computers that both keep recording the same project. When the project ID already exists under a different root, the import reuses this computer's root (project and handoff paths) instead of marking the whole project and every child row as conflicting.
- New merge strategy `newer-wins` (Web default; CLI `--strategy newer-wins`; REST `strategy`). A mutable row that differs on both sides is replaced only when the imported copy is newer by its own time columns (for example `updated_at`, `reviewed_at`, `decided_at`); a newer local row is always kept, and append-only history and the local project row are never overwritten. The default `merge` strategy still only adds rows, but now keeps newer local rows without calling them conflicts. The preview shows how many rows will be updated and how many local rows are kept.
- Rows that differ only in values each computer derives itself are no longer conflicts: Session `redaction_count`, text masked only by newer masking rules, the order of merged changed-file provenance, attention hide/snooze state, and `is_current` on report summaries (recomputed after import). Rows already identical locally are skipped even when their parent conflicts, and a conflicting existing Session or Knowledge item no longer blocks new child rows.
- Handoff source paths that differ only in Windows letter case or separators (a stored Windows root is lowercase while the handoff path keeps its case) are the same path, not a path conflict.
- When both computers saved the same Knowledge page version number, all of that page's versions are renumbered by creation time and both are kept; the page counter moves to the newest version.
- Import conflicts are summarized by table, category (path, newer imported copy, different content, unique key, dependency) and reason with sample ids, instead of only the first 100 ids.
- A single-project export now also carries the cross-project report requests, summaries and metadata backfill requests that cite the project's Sessions, so deleting the project and importing it again keeps them.
- Import preview prepares each unique-key lookup once per connection instead of once per row; previewing 5,000 Sessions and 50,000 events into an empty database uses about 19% less CPU.

## [1.6.12] - 2026-11-09

[繁體中文更新說明](docs/releases/1.6.12.md).

### Documentation

- Recompressed the 16 README Web UI screenshots to palette PNGs (at most 256 colors): 4.19 MB down to 1.34 MB (-68%) with the text still sharp. No content changes.

## [1.6.11] - 2026-11-09

[繁體中文更新說明](docs/releases/1.6.11.md).

### Documentation

- Both READMEs now show eight Web UI screenshots (overview, work history, Session details, reports, knowledge, graph, projects, system status) in English and Traditional Chinese. Project names and record text in the images are blurred.

## [1.6.10] - 2026-11-08

[繁體中文更新說明](docs/releases/1.6.10.md).

### Fixed

- Voiding or restoring a diagram is now atomic and idempotent. It runs in one immediate transaction that re-reads the diagram, so voiding an already voided diagram keeps its original time and reason and restoring an active one changes nothing; both answer `duplicate: true`. A real change moves the owning Session's `updatedAt`, like voiding Evidence (a repeat does not).
- A finalize that links Sessions with `parentSessionId` or `relatedSessionIds` now moves each linked Session's `updatedAt` too, in the same transaction and once per Session, as `work_link_sessions` does for both ends. Ids that cannot be linked and retried finalizes touch nothing.
- A runtime build that fails no longer leaves `.work-intelligence-build-in-progress` behind to block the next build. When compiling or finalizing fails, `pnpm build` and a direct package build remove the marker only while it still holds the content they wrote, so another build's marker, a marker replaced mid-build, and the root build's marker seen from a package build are kept. A failed build still never counts as a valid MCP build (its dist lacks the matching embedded fingerprint), and a build that is killed keeps the marker as before.

## [1.6.9] - 2026-11-08

[繁體中文更新說明](docs/releases/1.6.9.md).

### Added

- Unsaved work survives context compaction. Claude Code's `PreCompact` hook (manual and automatic) prints extra summary instructions when a tracked project has edits after the last successful save: keep that the work is unsaved, the segment's start time, and the changed files (paths relative to the tracked root, at most 30 then "等 N 個", control characters removed, never contents, far below the 10,000-character cap). It never blocks compaction and prints nothing otherwise. After a compaction, `SessionStart` (`compact`) in Claude Code (from the transcript, which keeps entries before the compact boundary; the compaction summary is not taken as a typed message) and in Codex (from its unsaved marker) adds the unsaved reminder and start time back as `additionalContext`, on every compaction. Both reuse the existing reminder scripts and dispatch on `hook_event_name`; the plugin manifests, `pnpm setup:agents` (preview and confirmation as before; uninstall removes them) and `pnpm check` include the new hooks, which stay optional.
- The Agent read audit records how long each MCP read took and why a read failed (schema 32 adds nullable `duration_ms` and `error_code` to `agent_read_audit`; older rows stay unknown). Failed reads are now audited too, with `outcome: "error"` and a fixed code only — `invalid_input`, `database_busy`, `restart_required` or `internal_error` — and never their ids, response or error message. Tool responses and error handling are unchanged, and audit writes still change only the audit revision.
- `GET /api/agent-reads/stats` (filters `projectId`, `agent`) summarizes the retained audit per tool: count, failures by code, and nearest-rank p50 / p95 / max latency, slowest p95 first. System Status → Agent read log shows each read's duration and failure label plus a per-tool latency table that refreshes with the read log.
- Every `work_get_session` body (full or `view`/`select`) carries `session.revision`: 16 base64url characters of the SHA-256 of the Session's full Agent detail (raw snapshot content as lengths, project record excluded), so one Session state has one revision. Passing it back as optional `knownRevision` returns `{ outcome: "session_unchanged", session: { id, projectId, title, revision, voided? } }` instead of the body while it still matches (constant-time comparison), so an Agent re-reading a Session it still holds skips the payload. Derived Knowledge trust and linked Sessions are part of the hash. `not_found` and `skipped` are unchanged and never reveal a revision. The read audit records `session_unchanged` with the Session id, and the Agent skill says to pass it only for content still in the current context.
- Text wrapped in `<private>…</private>` is never stored: every write that already masks credentials (finalize, summary / workSummary / verification edits, events, handoff snapshots, Evidence, Knowledge, candidates, report summaries, Knowledge pages, outstanding cleanup, portable import, `pnpm db:redact`) first replaces each block with `[REDACTED:private_block]` and reports it under the new `private_block` kind (counts only). Tags are case-insensitive and may span lines; a block needs its closing tag (nested blocks become one marker), and an unclosed `<private>` or a stray `</private>` is stored as written, so records that name the tag keep their text; a credential inside a block counts once, as `private_block`. Handoff files read from `handoffPath` or imported from `.openspec/handoffs` have blocks removed before the 200,000-character cut, so a block straddling the cut is still removed. The scan is a single linear pass. The Agent skill tells Agents to wrap what the user says must not be stored.
- `work_get_context` with `projectRoot` is now an explicit tracking check: a tracked project's context carries top-level `projectStatus: "tracked"` and `tracked: true` (the same fields as `work_get_project_status`, from the policy decision already made, with no extra query); a paused, ignored, unregistered or missing root returns only `outcome: "skipped"`, `projectRoot`, `projectStatus`, `tracked: false`, `reason` and `server`, never project data. Context without `projectRoot` is unchanged.

### Changed

- `pnpm db:redact` and portable export / import mask stored JSON columns (`*_json`) value by value when a rule matches, so a match can no longer span two JSON strings or break the JSON; text that is not JSON is masked as before.
- A Knowledge page title and question set when requesting a page are now masked before storage (they were stored as typed) and the response reports `redactions` counts.
- Agents confirm tracking and get context with one call: the skill, MCP instructions, the `finalize-work` prompt, the `work_get_project_status` description, the `pnpm setup:agents` project snippet and `docs/agent-setup.md` now say to call `work_get_context` with `projectRoot` once at the start and once before finalizing, without a separate status call. `work_get_project_status` stays for a status check that needs no context.
- The database upgrades to schema 32 on first start (with the usual pre-migration backup). Older MCP connections report `restartRequired` after the upgrade; reconnect Work Intelligence MCP.
- `work_get_session` with `view`/`select` still returns only the requested families, but now also builds the full detail once to compute `session.revision` (one revision per Session state). On the synthetic 5,000-Session benchmark this moved the three projection cases from a median of 0.75–1.36 ms to 3.19–3.84 ms; the full read with revision is 3.2 ms and an unchanged answer 3.54 ms (p90 limit 250 ms).

### Security

- Credential masking no longer takes quadratic time on unusual text. Every write masks each stored string (up to about 200,000 characters) on the API / MCP event loop, and a long word, `token=token=…`, `a://` followed by a long word, or `eyJ` followed by a long word made the connection-string or assigned-value rule re-scan the rest of the text from every position: about 1.9 s at 40,000 characters and roughly 46 s at 200,000, freezing every other request (repeated private-key headers without a footer took 0.5 s). Each rule now finds its matches in linear time (a match can only start where a run of its characters starts, unbounded runs are taken atomically, and a header or assigned value that cannot match is skipped whole), so 200,000 characters of any of these shapes take at most a few tens of milliseconds. What gets masked is unchanged, except that a connection-string password equal to its user name is now masked in the password position (the user name was masked before and the password stayed visible).

## [1.6.8] - 2026-11-07

[繁體中文更新說明](docs/releases/1.6.8.md).

### Added

- MCP launcher (`apps/mcp/dist/launcher.js`): Agents now connect through a small, stable stdio launcher that runs the server as a child process and relays JSON-RPC line by line. After `pnpm build` writes a new server build, it queues new requests, waits for those in flight, starts the new build, replays the client's `initialize` and `notifications/initialized` (the second initialize response is not forwarded), stops the old child (TerminateProcess on Windows), and sends `notifications/tools/list_changed` / `notifications/resources/list_changed` when the lists differ. Codex, Claude Code and Claude Desktop keep the same connection. A new build that fails to start or times out leaves the old one serving and the next request gets an explicit JSON-RPC error; a crashed child is restarted with the replayed handshake. Under the launcher, `server.launcher` reports the launcher version and `restartRequired` is `true` only when the launcher file itself changed.
- `pnpm setup:agents`, the plugin and `pnpm start:mcp` register or run the launcher. Setup upgrades earlier registrations of `apps/mcp/dist/index.js` (owned or hand-written, keeping other fields); `pnpm check` and System Status report a registration that still runs the server directly as `direct` ("Direct; reconnect after builds").
- `pnpm build:standalone` packs the API server, Web UI, MCP server and CLI into a checkout-free package (`dist/standalone/work-intelligence-<version>/` and a reproducible `.tgz`) with a `work-intelligence` command (`start`, `mcp`, `track`, `check`, `db`, `--version`) that runs in one process. In a package, messages name `work-intelligence …` instead of `pnpm …`, the Web UI is served from the package's `web/` folder, and `check` verifies the package files and version instead of the checkout's pnpm, dist and root SQLite files. `pnpm test:standalone` builds, unpacks and runs the package end to end. See `docs/standalone.md`.
- Each GitHub Release attaches the standalone package `work-intelligence-<version>.tgz` and `SHA256SUMS.txt` with the SHA-256 of every asset. The release workflow builds the package, runs `node scripts/smoke-standalone.mjs --tarball` on the exact file it uploads, and stops before creating the Release if that fails. `docs/standalone.md` explains downloading and verifying it.

### Changed

- The tag release workflow runs the three Playwright browsers as parallel jobs that start alongside the Quality matrix, and each OS runs the unit suite once, matching CI. Every check and threshold is unchanged, and publishing still waits for all of them.
- The release workflow skips the duplicate Quality and E2E jobs when the tagged commit already has a successful CI run on `main` covering all seven jobs, while still re-running the production dependency audit; any missing or uncertain result falls back to the full checks.
- The Node.js requirement is now 22.16 or later on the 22 line, or 24 and later (`engines.node` `>=22.16.0 <23 || >=24.0.0`; the `.mcpb` manifest uses the same range). Node.js 22.13–22.15 and every 23.x release ship SQLite without FTS5, so the search-index migration failed with `no such module: fts5`. `pnpm bootstrap` refuses those versions, and `pnpm check` now opens an FTS5 table to confirm the module is present.
- The API server, CLI, `pnpm check`, login service and MCP now share one database path rule (`@work-intelligence/shared/database-location`). A checkout resolves a relative `WORK_INTELLIGENCE_DB` from the repository root exactly as before; a self-contained bundle resolves it from `~/.work-intelligence` (or `WORK_INTELLIGENCE_CONFIG_DIR`), where the bundled MCP previously kept relative values unresolved. The standalone CLI no longer takes relative folders from an inherited `INIT_CWD`.
- The Web entry bundle shrank from 514.38 kB (gzip 168.29 kB) to 313.18 kB (gzip 111.44 kB), below Vite's 500 kB warning. The English catalog is a separate chunk fetched only when English is the saved or chosen language (the boot splash waits for it, and switching language keeps the current language until it has loaded), and the global panels and dialogs load together as one chunk (65.63 kB) after the first paint, mounting in their original order so they stack as before. Screens, copy and behavior are unchanged.
- Search index sync deletes every dirty document's old FTS rows before inserting any new ones and prepares its statements once per sync. Interleaving the two made FTS5 flush and merge a small segment per document; with every Session marked dirty (after a migration or redaction), the median of three interleaved runs on synthetic data fell from 4.79 to 2.53 s for 2,000 Sessions and from 11.87 to 5.32 s for 4,000, and every run was faster.

### Fixed

- Search index writes no longer fail with `ERR_OUT_OF_RANGE` (`Value is too large to be represented as a JavaScript number`) once the FTS5 index stores delete tombstones, whose shadow rowids exceed 2^53. The error rolled back every index sync, so reports, recall and Knowledge candidate lists returned HTTP 500 until the server restarted on a fixed build. FTS writes no longer read the connection's last insert rowid, and the rowid is reset after them. Stored data and the index were never damaged; no migration is needed.
- The release workflow publishes the exact commit the checks verified: it checks out `github.sha` instead of re-resolving the tag, refuses to publish if the tag was moved to another commit since, archives `GITHUB_SHA`, and no longer leaves the write-scoped token in `.git/config` while dependencies install and build.
- MCP launcher: a response to the launcher's own request that arrives after its wait timed out is dropped instead of reaching the Agent (the private ids also carry a per-launcher nonce); a cancelled request (`notifications/cancelled`) leaves the in-flight set, so it no longer holds back the next build; after one drain timeout for a build, later requests go to the running server without waiting again; and a first start waits at most 15 s for a leftover build marker instead of 120 s.

## [1.6.7] - 2026-11-07

[繁體中文更新說明](docs/releases/1.6.7.md).

### Changed

- The performance gate measures a failing case once more before failing, keeping every limit unchanged; the table marks re-measured cases with their first-pass p90. Shared CI runners had failed unrelated pull requests on single worker-operation passes (for example `exportProjectData` 410.94 and 477.33 ms, `createBackup` 336.61 ms).
- CI runs the three Playwright browsers as parallel jobs that start alongside the Quality matrix, and each OS runs the unit suite once (Ubuntu with coverage, Windows and macOS without). The required `E2E (Chromium + Firefox + WebKit)` check now aggregates the per-browser jobs; `E2E_PROJECTS` selects browsers for `pnpm test:e2e`.
- The `listSessionsPage (query)` benchmark and a new no-match worst case now have 300 ms limits in the performance check. `docs/testing.md` documents evaluation discipline for retrieval and knowledge experiments.
- The API runs database backups, whole-database exports, and project-data export/import previews on a dedicated worker thread. Startup automatic backup is delayed by 60 seconds; shutdown drains the worker before closing SQLite.
- The backup worker opens the current schema read-only, refuses a version mismatch without changing the database, keeps nested SQLite busy errors classifiable, and exits after 15 seconds idle. Project-data exports transfer UTF-8 bytes from the worker, and import preview JSON is parsed there from transferred request bytes.
- Snapshot publication cleans only abandoned private staging directories, checks the finished snapshot before publishing, refuses to replace an existing target, and leaves no publication-lock artifacts. It prefers an atomic hard link and falls back to an exclusive openSync(..., "wx") target reservation followed by rename; failed renames remove the reservation.
- Writable and read-only SQLite connections share the 5,000 ms busy timeout and 16,000 KiB page-cache configuration.
- Backup worker failures are scoped to their worker lifetime; startup busy errors remain classifiable by the HTTP layer.
- `work_get_context` calculates metadata follow-up totals with a SQLite aggregate instead of materializing every metadata preview item. Its SQL candidate logic matches the JavaScript preview semantics, including malformed legacy metadata.
- Finalize reminder lookup runs after the outermost immediate transaction commits, including MCP's compatible-schema transaction and idempotent resends. Related-item scoring first filters rows using the same keyword, source-session, and path relevance conditions. If the post-commit reminder lookup fails, finalize still reports the committed Session and omits `relatedOutstandingItems`.
- Knowledge staleness (`possiblyStale`) indexes a project's later Sessions once by normalized changed file and matches each distinct `appliesTo` pattern against distinct files once, instead of re-running every pattern over every later Session's files per Knowledge. Results (counts, first Session, paths, ordering) are unchanged; an equivalence test compares against the original algorithm.
- `getGraph` reads only the Session columns it needs and decodes only the Sessions its response can show (the newest per project, or one cursor page) instead of loading and JSON-decoding every Session; node, edge and total counts come from SQLite aggregates. Nodes, edges, totals, truncation and order are unchanged.
- Year-report agent decision totals and pending list pin `session_decisions` as the outer loop (`CROSS JOIN`), so the plan no longer flips to a full Session scan after `db:maintain` runs `ANALYZE`. `db:maintain` also runs `ANALYZE` once, after the search index rebuild, instead of twice.
- Attention source revisions for Knowledge pages, outstanding items, metadata backfill and cleanup proposals summarize their sources as `[count, latest updated_at, latest id]` instead of serializing every source row. A hidden or snoozed item still resurfaces when a source is added, updated, removed or voided; importing an older `updated_at` while deleting a different source in the same step is the one combination no longer detected.
- The `--force` bypass was removed from `pnpm db:restore`; an in-use database always blocks restoration.
- Schema 31 tracks project-data and Agent-read audit revisions separately. Project changes send the existing data-free `changed` event; Agent read audits send `agent-reads-changed`, which refreshes only Agent read history. Older MCP connections report `restartRequired` after the schema upgrade; reconnect Work Intelligence MCP.
- Storage coverage now measures all of `packages/storage/src` and enforces per-file thresholds on 27 high-risk services (policy helpers, redaction, reports, attention, related work, outstanding items, knowledge, data transfer, deletion, transactions) plus a looser floor for the rest. Added storage unit tests for `policy-helper` and the Agent report projection (`report-agent-view`).

### Fixed

- Metadata backfill previews no longer throw when a session's `changed_files_json` (or related metadata column) is stored as JSON `null`; non-array values are treated as empty, matching the SQL follow-up counts.
- System status checks the login service asynchronously, shares concurrent probes and caches successful results for 30 seconds, keeping the API responsive while the service manager is slow.
- Snapshot publication closes its exclusive fallback reservation once, including when the subsequent rename fails.

## [1.6.6] - 2026-10-30

[繁體中文更新說明](docs/releases/1.6.6.md).

### Added

- `pnpm service:restart` restarts an installed start-at-login service without rewriting its configuration, then waits up to 30 seconds for `/api/health` to report this checkout's version and fails with the log path otherwise. `pnpm bootstrap` now points to it after an update.

### Fixed

- On Windows, `pnpm service:install`, `service:restart` and `service:uninstall` now also stop the service runner process tree left behind by `schtasks /End`, which only ends the task's own conhost. Previously the old server kept port 3210 after an update, so the new version failed to start and the old one kept serving. Only runners whose command line contains this repository's `scripts/service-runner.mjs` are stopped.

## [1.6.5] - 2026-10-30

[繁體中文更新說明](docs/releases/1.6.5.md).

### Changed

- Focused `work_get_context` may return a separate, optional `relevant.supplements` list of compact one-hop parent/related Session and active applied Knowledge pointers from the three highest-ranked Sessions retained after normal budget trimming. The list is capped at four pointers and two per source; its entries identify the source relationship and Knowledge trust flags, and are described as possibly related indicators rather than literal-match evidence. Supplements are trimmed before existing context and recorded separately in `omitted`; the existing `relevant.sessions` and `relevant.knowledge` lists, recall ranking, confidence, database schema and input rules remain unchanged. `docs/mcp-tools.md` and the work-intelligence skill describe the response field.

## [1.6.4] - 2026-10-28

[繁體中文更新說明](docs/releases/1.6.4.md).

### Changed

- The `work_recall`, `work_search` and `work_get_context` tool descriptions, their contracts, the work-intelligence skill and `docs/mcp-tools.md` now tell an Agent what to do after reading the source: cite a record only when it directly supports the answer, and otherwise answer `資料不足` instead of inferring from wording overlap, `confidence`, rank or recency. Earlier wording only required reading the full record before citing. Ranking, `confidence`, responses and schema are unchanged; on the private evaluation all recall and context metrics stayed the same.

### Added

- `pnpm bench:recall-scale` also reports where answers found only in raw handoff text would land in a separate raw-only candidate list, to measure that idea without changing recall output. On the private evaluation the candidates added no missing answers and raised latency, so recall does not use them.
- Retrieval tests cover answerability: answered and unanswered questions with close wording, partially related hits, contradicting records, archived Knowledge and voided or restored Sessions, plus a deterministic MCP flow that reads the full source from each hit's id and checks the tool descriptions direct unsupported answers to `資料不足`. A known limitation is recorded as an expected-failure test: a later Session with no link to an older one does not outrank it.

## [1.6.3] - 2026-10-27

[繁體中文更新說明](docs/releases/1.6.3.md).

### Security

- Upgraded Zod to 4.6.7 to fix GHSA-mrhx-c7xc-m3w5, which has no patched Zod 3 release, and overrode body-parser@^2 to 2.4.0 to fix GHSA-27r3-jxmh-p828.

### Added

- `pnpm bench:recall-scale` measures recall and context ranking as synthetic distractor data grows (1,000, 5,000 and 10,000 Sessions by default), with near misses, outstanding items, Knowledge and Evidence, using the same evaluator as `pnpm eval:recall`. It runs locally only and writes nothing outside an OS temp folder. The first results are in `docs/knowledge-quality-roadmap.md`: answers that exist only in raw handoff text drop out of the top 30 by 1,000 Sessions, while Knowledge, structured Session, question, path and outstanding-item targets stay at rank 1–2.

### Changed

- Recall ranking counts query words that appear only in raw handoff text as half when it weighs how much of the query a record covers. Long imported handoffs mention many words in passing and used to outrank shorter records that answer in their title, summary or Knowledge body. On the private evaluation, recall MRR rose from 0.927 to 0.942 with three answers moving up and none down. Raw-only answers rank lower but are still returned; the coverage floor and `confidence` still use full coverage.
- Recall ranking now shows the latest state of a chain of work first. Among the top 100 ranked hits, a Session that continues an earlier hit (a `continues` link) and scores at least 30% of it is placed directly above that hit; the earlier record stays right after it and nothing is dropped. On the private evaluation, recall hit@1 rose from 0.861 to 0.884 and hit@5 from 0.977 to 1.000, and context hit@5 from 0.875 to 1.000. The `work_recall` contract, the work-intelligence skill and `docs/mcp-tools.md` describe the rule.
- The `work_recall`, `work_search` and `work_get_context` contracts, the work-intelligence skill and `docs/mcp-tools.md` now say that `confidence` `high` and `low` only measure how much of the query's wording a hit matches, not whether it answers the question, so an Agent reads the full record before citing any hit. A private retrieval evaluation found unanswered questions that still came back `high` and correct answers that came back `low`; the calculation itself is unchanged. The findings are recorded in `docs/knowledge-quality-roadmap.md`.

### Fixed

- `work_recall` and `work_get_context` read the stale and evidence state of all Knowledge hits in one batch. They used to look up each Knowledge hit on its own, rescanning the project's later Sessions every time, so a recall with many Knowledge hits slowed down as history grew: with 20 Knowledge hits over 5,000 Sessions, p90 went from 1,414 ms to 113 ms locally. Ranking and response content are unchanged. A new `pnpm test:performance` case keeps this under 250 ms.
- A project registered before project roots were canonicalized could keep its original spelling (on Windows, mixed case such as `C:\Users\...`). Lookups by folder use the canonical spelling, so such a tracked project read as unregistered and the MCP tools quietly skipped it. Opening the database now rewrites those roots to their canonical spelling, after the usual pre-migration backup. Only case and a trailing separator are changed: a root from another computer is left for the project location move, and a root whose canonical spelling already belongs to another project is left untouched.

## [1.6.2] - 2026-10-21

[繁體中文更新說明](docs/releases/1.6.2.md).

### Added

- `pnpm test:performance` now gates how long a manual backup, a whole-database export, a project-data export and an import preview block the server on 5,000 synthetic Sessions. Each runs 5 times and fails when its p90 exceeds its budget.

### Changed

- REST API error codes are all lowercase snake_case. The project and Session deletion codes were renamed and the old spellings are no longer sent: `PROJECT_NOT_FOUND` → `project_not_found` (the code the other project routes already used), `PROJECT_NAME_MISMATCH` → `project_name_mismatch`, `PROJECT_BACKUP_FAILED` → `project_backup_failed`, `PROJECT_DELETE_FAILED` → `project_delete_failed`, `SESSION_NOT_FOUND` → `session_not_found`, `SESSION_NOT_VOIDED` → `session_not_voided`, `SESSION_CITED_BY_PENDING_CLEANUP` → `session_cited_by_pending_cleanup`, `SESSION_BACKUP_FAILED` → `session_backup_failed`, `SESSION_DELETE_FAILED` → `session_delete_failed`. Scripts that match the old codes need the new ones. `docs/rest-api.md` now also documents when the API answers with an HTTP error and when with `200` plus `outcome` (`not_found`, `skipped`).

### Fixed

- `pnpm setup:agents` no longer refuses the Codex MCP block after Codex saves a per-tool approval (`[mcp_servers.work-intelligence.tools.<tool>]`) inside it. The approval tables are moved below the block and kept; any other edit inside the block is still refused.
- Codex hooks detection reads `~/.codex/config.toml` with a real TOML parser, so array tables (`[[skills.config]]`) and quoted headers containing brackets no longer make `setup:agents` and `pnpm check` report that it cannot tell whether hooks are disabled.
- `GET /api/health` now answers `ok: false` with its 503 when the database query fails; it used to say `ok: true`. An invalid `WORK_INTELLIGENCE_PORT` (anything but an integer from 1 to 65535) makes the API listen on the default port 3210, as `pnpm track` and the database-busy hint already assumed, instead of crashing at startup or, for `0`, listening on a random port.

## [1.6.1] - 2026-10-19

[繁體中文更新說明](docs/releases/1.6.1.md).

### Changed

- The architecture diagram reader lays out cards without authored positions along their connections: groups become blocks placed left to right by the links between them, blocks in the same column stack and center, and cards inside a group form sub-columns by their own links. Cycles turn back at the node declared first. Authored `position` values never move, and automatic cards are placed clear of them.
- Connections use orthogonal routes with rounded corners between the facing sides of two cards. Links that share a side get spread ports, routes go around cards in the way, parallel runs keep separate lanes, and among clear routes the one with the fewest crossings and bends wins.
- Edge labels are shown on the line in a pill (long labels are shortened; the full text stays in the tooltip). Each group gets one of six theme tones for its frame, its cards and its outgoing connections; hovering, focusing or selecting a card highlights its connections and dims the rest.
- Removed per-section refresh buttons whose data already updates on its own through the SQLite change stream and Agent request polling: Agent reads, open-item cleanup, metadata backfill status, AI report synthesis status, report presentation and the work report page. The header refresh, error retries, System status refresh and the backup list refresh (service and backup files live outside SQLite) stay.
- AI synthesis re-run buttons no longer read 重新整理: the small one says 重新產生／Regenerate and the main one 重新產生這份報告的整理. Knowledge page update/creation requests use the sparkles icon instead of the refresh icon.

The architecture reader is frontend only: the architecture JSON format, the database schema (30) and the MCP contracts are unchanged.

## [1.6.0] - 2026-10-16

[繁體中文更新說明](docs/releases/1.6.0.md).

### Added

- `pnpm check` (and therefore the last step of `pnpm bootstrap`) reports the free pages inside the database file as reclaimable space. With at least 1 MiB free and either 5 MiB or 20% of the file, it warns and suggests stopping the server and Agents and running `pnpm db:maintain`. The check is read-only and never runs VACUUM itself.

### Changed

- Backup retention is now 3 for manual backups, 3 for automatic daily backups and 3 for the Session-deletion snapshots (was 14 / 14 / 5). `WORK_INTELLIGENCE_BACKUP_KEEP` still overrides the manual count. Older backup files beyond the new limit are removed the next time a backup is written.
- Work-summary update history is pruned: for `session_work_summary_updates` rows older than 7 days, the stored previous/resulting work summary (only used to replay a retried `idempotencyKey`) is emptied. The request itself and the row stay, so the same key with different content still returns a conflict. The prune runs when the API server starts and then hourly with the backup check, needs no migration and never runs VACUUM; reclaim file space with `pnpm db:maintain` if wanted.
- Retrying an old `work_update_session_work_summary` key whose stored response was pruned returns `work_summary_updated` with `duplicate: true` and the Session's current work summary (without `previousWorkSummary`) instead of `not_found`.

Database schema remains 30; no migration is required.

## [1.5.3] - 2026-10-14

[繁體中文更新說明](docs/releases/1.5.3.md).

### Added

- `pnpm track <folder> [--name <name>] [--yes]`: a terminal-only way for the user to add a project and set it to Tracked. It resolves relative paths from where the command was run, previews the name, path and status change (with a warning when roots overlap other projects), and asks `[y/N]` before writing; without a terminal and without `--yes` it only previews. Agents (MCP) cannot track a project.
- `pnpm start` now prints a short reminder when an installed Agent skill copy or the Codex save-reminder hook is out of date, and points to `pnpm bootstrap` and `pnpm check`. The check only compares local files, prints nothing when everything is current or not installed, swallows every error, and never delays or blocks startup.
- `pnpm check` as the main name for the read-only diagnostics; `pnpm run doctor` keeps working. `pnpm bootstrap` step 5 and the docs now use the new name.
- When `pnpm db:maintain` or `pnpm db:redact --apply` cannot lock the database, the CLI now says why: whether the Work Intelligence server is running (and how to stop it), how many Agent MCP connections are active, or that another program may have the file open. The checks are read-only and never replace the original error.
- A bootstrap section in the release checklist for the Windows interactive install and update flow.

### Changed

- `scripts/run-pnpm.mjs` no longer passes an argument array together with `shell: true` on Windows, which removes the Node.js DEP0190 warning when scripts are run directly with `node`; arguments are quoted for cmd.exe and unsafe characters are rejected.
- MCP tests get the same 20 s timeout as the storage and server tests (30 s for the recall-evaluation tests), so Windows coverage runs no longer time out while SQLite waits on a briefly locked file.

Database schema remains 30; no migration is required.

## [1.5.2] - 2026-10-14

[繁體中文更新說明](https://github.com/Ponpon55837/WorkLog.Ai/blob/v1.5.2/docs/releases/1.5.2.md).

### Added

- `pnpm bootstrap` as the single install path: checks Node.js and pnpm, then installs, builds, connects Agents (`pnpm setup:agents`), optionally sets up start-at-login and runs the doctor. Global Agent and service settings keep their own preview and confirmation. Flags: `--yes`, `--skip-agents`, `--service`, `--help`. Re-running it after `git pull` updates the checkout; when the login service is already installed it reminds you to restart it with `pnpm service:install` instead of asking again.
- Doctor lists top-level `*.sqlite` files in the repository root (read-only) and reports a Windows drive-relative `WORK_INTELLIGENCE_DB` as an error.

### Changed

- `pnpm setup:agents` skips the manual MCP, skill and hook registration for an Agent whose Work Intelligence plugin is enabled, so plugin users do not get duplicate tools and reminders.
- `WORK_INTELLIGENCE_DB` is resolved the same way by the server, MCP, doctor and login service: relative paths resolve from the repository root, and a drive-relative path such as `C:Users...` (backslashes eaten by a shell) is rejected instead of silently creating a database in the working directory.
- The minimum Node.js version is 22.13 everywhere (`node:sqlite` needs no flag from 22.13); `engines.node` is declared in the root `package.json`.
- The README quick start is `git clone` → `pnpm bootstrap` → `pnpm start`; plugin and manual registration are listed as alternatives.

Database schema remains 30; no migration is required.

## [1.5.1] - 2026-10-11

[繁體中文更新說明](https://github.com/Ponpon55837/WorkLog.Ai/blob/v1.5.1/docs/releases/1.5.1.md).

### Fixed

- Save all eligible report synthesis sources and read their fixed IDs in pages, even after newer records push them outside the current-period 200-Session window. Report unavailable sources explicitly and scope evidence pagination to selected sources.
- Separate first-load, failure and empty synthesis states; guard creation while source status is unknown. Display saved citations separately from current-period totals and let readers expand long executive summaries.
- Preserve outstanding-item and cleanup-list reading positions during live updates by keeping stable item IDs.
- Bound pending report source pointers in general Agent context without discarding stored request sources.
- Keep the current report version before history when creation timestamps match, including bounded history pages.
- Omit reconnect recommendations when the MCP runtime is healthy.

### Added

- Default MCP Agent report previews with a configurable 24,000-character response budget, explicit omission metadata and full-source lookup instructions. `view: full` preserves the complete legacy response; REST report fields remain full.
- On-demand English STE-inspired and plain Traditional Chinese writing guides in the checkout, MCP resources and distributable plugin. Synthesis contract v4 keeps coverage diagnostics in one section and preserves factual and verification distinctions.

Database schema remains 30; no migration or historical content rewrite is required.

## [1.5.0] - 2026-10-11

[繁體中文更新說明](https://github.com/Ponpon55837/WorkLog.Ai/blob/v1.5.0/docs/releases/1.5.0.md).

### Changed

- Refresh both READMEs and the Traditional Chinese 1.5.0 release guide; retire 17 historical OpenSpec handoffs, preserving two unique audits under `docs/experiments/`.

- New diagrams require explicit architecture JSON v1. Historical Mermaid stays readable as escaped, copyable, downloadable source; remove Mermaid, KaTeX and their renderer dependencies without rewriting stored diagrams.

### Fixed

- Use the full available content width on every page and reserve stable scrollbar space, preventing width jumps when navigating to or from the graph.

- Keep cleanup request creation available during background list refreshes after the current project data has loaded; retain first-load and active-request guards.

- Add 12px content padding to Session related-work hints and align titles, dates and shared paths, with wrapping at narrow widths.

- Scale all 53 activity weeks to the available container width on load and resize, with square cells and responsive month labels; retain keyboard navigation and daily report links.

- Keep committed Knowledge creation and decision promotion successful when SSE supersedes a background refresh.

- Fit the timeline to its measured viewport automatically on first load, period/project changes and returning from list view; keep manual zoom during resize. Full-year ranges fit tablet widths.

- Move the dashboard activity heatmap directly below the page header into a full-width section, ahead of stats, weekly insights and attention lists.

- Reminder display preferences support hide, snooze for seven days and restore with source/preference CAS. Unresolved totals stay authoritative, changed sources resurface, and migration 30 includes portable transfer and permanent deletion.

### Added

- Agent Session reads support optional completion/handoff views and a fixed field whitelist with policy-gated, snapshot-consistent SQL loading. Keep full legacy reads unchanged, retain source safety flags and expose missing historical fields; projected structured metadata avoids duplicating source content.

- Preview and copy basic or current report-presentation Markdown with source gates, revision checks, escaped text and a download/manual-copy fallback. Clipboard success is shown only after a successful write.

- Dashboard weekly insights use full report totals with verification priority and scoped links.

- Report synthesis versions now have independent section pin/hide/restore controls and manual title/detail edits. The original summary and source references stay intact, edits are audited and portable, and concurrent changes keep the draft for an explicit comparison before applying.

- Suggest up to five same-project Sessions sharing confirmed files in Session detail. A covering file-posting index bounds hot-path reads, excludes existing links/voided or unavailable sources and reports partial coverage; suggestions never create links.

- Aggregate eight existing reminder sources in the Overview with project/type filters, URL pagination, bounded scrolling, explicit failed/partial coverage and policy-gated domain links. Knowledge links open the exact source history, and metadata backfill retains its project/request scope. Dashboard week dates come from the server clock; source status is changed only in its owning workflow.

### Documentation

- Document the staged Mermaid removal plan and the M1/M2 implementation completed for this release, covering native-format writes, safe historical-source reading, dependencies, data lifecycle and verification. Historical stored diagrams were not batch-rewritten.

- Document the five-feature integration study for attention aggregation, related-work suggestions, report section controls, dashboard insights and report copying, with UX wireframes, data/security boundaries, rollout criteria and a synthetic candidate-query probe. The study records staged research; completed production implementations for this release are listed above.

## [1.4.0] - 2026-10-09

### Added

- Report synthesis versions now have independent section pin/hide/restore controls and manual title/detail edits. The original summary and source references stay intact, edits are audited and portable, and concurrent changes keep the draft for an explicit comparison before applying.

- Session verification adds `in_progress` (進行中), with an audited edit option, Agent schema/contracts, report and dashboard counts, timeline visuals and portable export/import. It stays distinct from passed, failed, not run and historical missing verification; it does not change the finalized-record lifecycle. Report risk classification collects source ids in one pass.

- Session diagrams accept validated architecture JSON v1 alongside Mermaid, with a bounded node/group/edge/path schema, versioned storage migration, portable import/export, structured secret masking and an MCP schema resource. The Web renders architecture snapshots as grouped cards with sources, direct relations and author-defined paths, with zoom/pan and escaped-source fallback.

- A reproducible, opt-in Archify architecture probe compares a pinned upstream renderer with existing Mermaid across production CSP, themes, locales, three browsers and 6/10/100/500-node synthetic diagrams. The findings retain Mermaid and choose validated JSON plus a project-owned viewer for structured architecture diagrams.
- Session diagrams have an expanded reader with a resizable wide panel, zoom buttons, actual size, fit to view, mouse/touch drag to pan and keyboard navigation. The selected diagram is kept in the URL so reload reopens it. Mermaid remains under the existing strict CSP; invalid diagrams retain their source and offer retry.

### Fixed

- Keep dark primary-button hover on the existing AA-safe green fill and strengthen its border. Report-copy axe checks now explicitly hover the copied action to expose contrast regressions.

- Cached synthetic performance databases now rebind their project roots to the current run’s temporary directories; deleted roots from an earlier run no longer cause policy-gated fixture setup to skip. The cache file itself is unchanged.

- Pin Mermaid’s transitive KaTeX to the patched 0.18.2 release for GHSA-238p-pmpm-9mq7 (inherited renderer settings could bypass trust restrictions when another component had already polluted Object.prototype). Keep strict Mermaid security/CSP and test normal math plus rejected untrusted links in an isolated process.

- Mermaid's root-level `htmlLabels: false` now keeps labels in SVG; the diagram-specific setting is deprecated and was ignored by the current renderer, causing excessive spacing in larger flowcharts.

## [1.3.1] - 2026-10-08

### Added

- Report synthesis versions now have independent section pin/hide/restore controls and manual title/detail edits. The original summary and source references stay intact, edits are audited and portable, and concurrent changes keep the draft for an explicit comparison before applying.

- A voided Session can be permanently deleted from the Session panel ("Delete permanently", with a danger confirmation). The server refuses Sessions that are not voided, writes a `pre-session-delete-` snapshot first (kept in its own group of 5 so it never pushes out manual backups), and deletes the Session with its events, Evidence, diagrams, edit history, links and outstanding items in one transaction; Knowledge it produced is kept. Only `DELETE /api/sessions/:id` with `{ "confirm": true }` does this: there is no MCP tool, so Agents still can only void and restore. Migration 26 adds the content-free `session_deletion_audit` and lets an outstanding item's history be deleted together with the item.
- Session titles can be corrected: the Session editor has a Title field, `PATCH /api/sessions/:id/title` and the MCP operation `work_update_session_title` (overwrite dispatcher) rename in place and keep the previous title as a note event. Voided Sessions are skipped. Agents must reconnect to see the new operation.

### Fixed

- Two backups written in the same second after the oldest had been pruned reused the freed file name, so the new copy sorted as the oldest and was pruned at once. The same-second suffix now always goes past the highest existing one.

### Changed

- Require explicit architecture v1 for new diagrams; keep historical Mermaid as escaped source with copy/download and remove the Mermaid/KaTeX runtime.

- `pnpm test:e2e` now runs through `scripts/run-e2e.mjs`. On CI a browser project that fails is run once more from the start with a fresh server and SQLite database, because the browser regression suite shares `beforeAll` fixtures and cannot be retried test by test; a pass on the rerun is reported as a "Flaky E2E" warning and the first attempt's traces are still uploaded.

## [1.3.0] - 2026-10-07

### Added

- Report synthesis versions now have independent section pin/hide/restore controls and manual title/detail edits. The original summary and source references stay intact, edits are audited and portable, and concurrent changes keep the draft for an explicit comparison before applying.

- Passive audit of Agent reads: every successful read-only MCP call records which Sessions and Knowledge items it returned (ids and counts only, never query or content; 30 days / 5,000 rows). The system status page lists recent reads, and the Session panel shows when Agents were given that Session. Agents do nothing new.
- A Knowledge page's version history can be compared: "Compare with previous version" shows, for the version being viewed (or the current page), which sections were added, removed or changed since the version before it, with a line diff of each changed section and the source Sessions added or removed. It is a read-only viewing aid built from the versions the Web already loads; no new endpoint.
- The Dashboard has a work-activity calendar (GitHub contribution-calendar style): one cell per day for the past 53 weeks, shaded in five levels by how many Sessions were completed that day in tracked projects (voided Sessions excluded; days are local calendar days in the server time zone). Click, or press Enter or Space on, a day to open that day's report; arrow keys move between days. It is read-only and deterministic, served by the new `GET /api/insights/activity?from=&to=[&projectId=]` (at most 400 days, `{ days: [{ date, sessions }] }` for days with work only), with a `getActivity (year)` read benchmark (p90 limit 250 ms).
- The Session panel can copy the Session as Markdown (title, project, completion time, verification, Git, summary, the five workSummary sections and up to 20 changed files, noted as not a Git commit) for pasting into a PR description, standup message or handoff. It leaves out the Session id, local links, events and raw handoff text.
- Each Session records which Agent client wrote it and, optionally, its model. The MCP server takes the client name from the connection handshake, so Agents supply nothing for it; `work_finalize_session` accepts an optional `agentModel` that Agents may omit when unsure. The Session panel shows the Agent, and the Sessions list can be filtered by Agent (`GET /api/sessions?agent=`, `GET /api/sessions/agents`). Existing Sessions stay unreported, and old export bundles still import.

### Fixed

- Restoring a database on Windows could refuse a different file as "the current database": NTFS file ids are 64-bit and lost precision as plain numbers. The check now compares bigint file ids and the device.
- Report totals, the previous-period comparison, project shares, verification counts and the period summary were computed from at most 200 Sessions per period, so a busy month, quarter or year showed 200 in both periods and a delta of 0. They are now counted in SQL over the whole period; the 200-Session limit applies only to the listed Sessions, trends, risks, decisions and evidence.
- Report Changed Files no longer counts Sessions that list more than 20 files, which usually swept in an unrelated dirty worktree; recall and hotspots already treated them this way. `totals.changedFilesOversizedSessions` reports how many were left out, and the summary, Markdown export and the Web card say so.
- `scripts/sfc-layout.mjs` never ran on Windows (its "run directly" check compared a `file://` URL with a Windows path), so `pnpm lint` passed there without checking the `<script setup>` layout. It now compares with `pathToFileURL`.

## [1.2.1] - 2026-10-02

### Added

- Report synthesis versions now have independent section pin/hide/restore controls and manual title/detail edits. The original summary and source references stay intact, edits are audited and portable, and concurrent changes keep the draft for an explicit comparison before applying.

- The plugin has an icon for its Anthropic directory listing: `plugins/work-intelligence/assets/icon.svg`, the Web UI's favicon, set as `icon` in `.claude-plugin/plugin.json`.

## [1.2.0] - 2026-10-02

### Added

- Report synthesis versions now have independent section pin/hide/restore controls and manual title/detail edits. The original summary and source references stay intact, edits are audited and portable, and concurrent changes keep the draft for an explicit comparison before applying.

- Open the dashboard from the plugin: a `dashboard` skill (`/work-intelligence:dashboard` in Claude Code; ask for it in Codex) and `pnpm dashboard` start the production server from the checkout in the background when it is not running, wait for `/api/health`, print <http://127.0.0.1:3210> and open it. The README now has a full plugin section: marketplace install for Claude Code and Codex, trusting the Codex hooks, the dashboard, updates, switching from manual registration, and the release assets.
- The Codex plugin now carries the save-reminder hooks (`PostToolUse`, `Stop`, `UserPromptSubmit`) in `plugins/work-intelligence/hooks/codex-hooks.json`, rooted at `${PLUGIN_ROOT}`; trust them under `/hooks`. `pnpm run doctor` warns when `~/.codex/hooks.json` still runs the same reminder, and no longer asks for a manual Codex hook when the plugin is enabled.

### Fixed

- `pnpm run doctor` read the required pnpm version only from `packageManager`, so with this repository's `engines.pnpm` (`>=11.16.0`) it always reported "專案要求 未知" and a warning. It now reads `engines.pnpm` too and checks the installed version against the minimum.
- `pnpm build:plugin` failed in the release job, so the v1.1.0 tag produced no GitHub Release: the bundle resolved the workspace packages through their `dist/` folders, which a fresh checkout does not have. It now bundles their TypeScript sources directly, and CI packs the plugin before `pnpm build` to keep it that way.

## [1.1.0] - 2026-10-02

### Added

- Report synthesis versions now have independent section pin/hide/restore controls and manual title/detail edits. The original summary and source references stay intact, edits are audited and portable, and concurrent changes keep the draft for an explicit comparison before applying.

- `pnpm run doctor` recognises the Codex plugin (`[plugins."work-intelligence@…"]` in `config.toml`): it no longer asks for a manual Codex MCP or skill, and warns when the plugin and `[mcp_servers.work-intelligence]` are both present.
- `pnpm build:plugin` packs a self-contained plugin (the MCP server bundled with esbuild) and a Claude Desktop extension (`.mcpb`) into `dist/plugin/`; tagged releases attach both. Without a built checkout, the bundle uses `WORK_INTELLIGENCE_DB`, else the checkout from `WORK_INTELLIGENCE_HOME` or `pnpm plugin:link`, else `~/.work-intelligence/data`. The repository build and `plugins/work-intelligence/` are unchanged.
- A Claude Code and Codex plugin in `plugins/work-intelligence/` with marketplaces at `.claude-plugin/marketplace.json` and `.agents/plugins/marketplace.json`. It provides the MCP server, the `work-intelligence` skill and, in Claude Code, the save-reminder Stop hook. A small launcher finds the local checkout (`WORK_INTELLIGENCE_HOME`, the plugin's own repository, or the link written by the new `pnpm plugin:link`) and runs the same `apps/mcp/dist` build, so the database, updates and every existing setup stay unchanged. `pnpm run doctor` accepts the enabled Claude Code plugin in place of manual registration and warns when both are active. See `docs/plugins.md`.
- Pages show a boot splash before the app loads, and every loading skeleton now carries a visible "Loading…" caption. Counts, totals, pagination and empty states wait for the first answer instead of showing `0` or "nothing here" while data is still loading (Work history, Knowledge tabs, candidates, decisions to confirm, backups).

- The Web UI has a GitHub light theme next to the dark one. The header's sun/moon button switches between them, and System status → 個人偏好 offers 跟隨系統／淺色／深色; the default follows the operating system. The saved theme is applied before the first paint (`public/theme-init.js`, CSP-safe), and Mermaid diagrams redraw with the matching theme. Light semantic colours are one step darker than stock Primer so 12px labels meet WCAG AA.
- The Web UI is available in 繁體中文 and English. The header language menu and 個人偏好 switch it without reloading; the first visit follows the browser language. Dates, weekdays and relative times follow the language. Only interface text is translated; Sessions, reports, Knowledge and Agent output keep the language they were recorded in. A unit test fails when a Chinese UI string has no English translation or a translation drops a placeholder.
- Motion and usability: a colour cross-fade when the theme changes, a top progress bar while a page loads or everything refreshes, a "跳至主要內容" skip link, an animated sidebar indicator, a pop when a counter changes, fading banners, and theme/language commands in the `Ctrl`/`⌘` + `K` palette. All of it turns off with `prefers-reduced-motion`.

- Web-created project cleanup requests snapshot pending outstanding items. Agents read bounded evidence pages and submit idempotent recommendations without changing items; people accept or reject individually or in atomic batches. Acceptance checks source/evidence versions and retains linked audit. Schema 23 cleanup data participates in transfer, redaction and permanent deletion.

### Changed

- Interface text now lives in per-locale JSON catalogs, `apps/web/src/i18n/locales/zh-TW.json` and `en-US.json`, under semantic keys such as `common.refresh`; the code and the tests no longer contain interface copy. `t()` accepts only known keys, so a missing or mistyped key fails type checking, and tests fail when the catalogs drift apart or Chinese copy is hard-coded in the web source or in browser specs. A few English-only labels (the Local-first badge, the policy-gate note, Default deny) are now translated too.

- English translations moved from `apps/web/src/i18n/en.ts` to the JSON catalog `apps/web/src/i18n/locales/en-US.json`, and the English locale is now `en-US` (a saved `en` preference upgrades automatically).
- The light theme uses cool grey surfaces (about 87% luminance) instead of pure white to reduce glare, with darker text colours that keep WCAG AA contrast.
- `README.md` is now in English, with the Traditional Chinese version in `README.zh-TW.md`; both link to each other.

- 第九輪文件對齊相容性分級、未結項整理與 schema 23 升級重連；狀態頁保留使用者實機驗收／tag 待辦，已完成的第八輪階段移入歷史。測試文件更新合成回應基線與審核／刷新回歸覆蓋。

- Task-focused context ranks pending outstanding items by item keywords, source paths and Session relevance, including older direct matches. Finalize can explicitly supersede replaced pending work with actor Session audit, conservatively leaves ambiguous requests unchanged, and returns bounded reminders for related items still open.

- Outstanding items support current-page multi-selection, atomic batches of up to 100 items with per-item audit history, guarded one-click undo to pending, and inclusive source Session date filters preserved in the URL. Existing MCP list parameters remain compatible.

- MCP build compatibility now fingerprints the schema version, actual tools/list, full operation contracts, and instructions. Compatible implementation rebuilds keep reads and writes available; incompatible or unknown builds require reconnecting. System Status separates reconnect-required and update-available process counts. Every MCP mutation checks the actual database schema inside its write transaction to block stale writers after external migrations.

- Page headers are one compact row (inline eyebrow, 16px title, one-line description with the full text on hover, actions on the right) instead of a stacked title block, so lists and data start about 150px higher at desktop widths. Actions wrap to their own row when they would leave the title less than 360px; on phones the eyebrow hides and the description takes its own single line.

### Fixed

- The Codex plugin failed to start its MCP server: Codex runs plugins inside its unbuilt clone of the marketplace repository, and the launcher stopped at that clone instead of the checkout linked by `pnpm plugin:link`. The launcher now uses the first built checkout, and `codex.mcp.json` sets `"cwd": "."` so Codex starts the server in the plugin directory.

- MCP report summary saves and report synthesis retries share the schema guard's write transaction instead of starting a nested SQLite transaction. Failed saves preserve the previous current summary and leave the request available for resubmission.

- Two file-backed MCP integration tests use a bounded 15-second timeout to accommodate Windows coverage overhead while preserving their assertions and the separate performance gates.

- A field label wrapped around a segmented control no longer becomes the accessible name of its first option; `UiField` has a `group` mode for button sets.
- Segmented controls scroll inside their own track on narrow screens instead of widening the page when their labels are long.

- 活躍整理快照阻擋 Agent finalize／nextSteps 編輯直接結案。未結項與整理審核保留已成功寫入的結果，即使背景刷新遭取消；同頁刷新保留有效勾選，取消整理後清空選取。

- Round-eight handoff Session references now match the existing MCP records. The combined E3 and closing record has source-backed conversation timestamps and evidence; missing execution times remain explicitly unverified without duplicate Sessions.

- MCP startup and System Status now remove expired UUID lease files and abandoned temporary files after a 60-second grace beyond the heartbeat TTL. Each pass attempts at most 64 deletions, startup inspects at most 512 entries, and unrelated files, directories, and symlinks are preserved. Cleanup failures do not interrupt monitoring or recording.

- Dashboard lists (最近完成的工作, 專案狀態) no longer stop at a fixed height with empty space below on tall screens: `VirtualList` gained `growToViewport`, which caps the list at the space left to the viewport bottom and falls back to `maxHeight` when the list starts below the fold.
- System Status no longer hashes the whole MCP runtime build twice on every request: the build identity is cached per repository and reused while every runtime file keeps its size, mtime, and inode (about 16 ms to 3 ms per request on a real install).

## [1.0.0] - 2026-09-30

### Added

- Report synthesis versions now have independent section pin/hide/restore controls and manual title/detail edits. The original summary and source references stay intact, edits are audited and portable, and concurrent changes keep the draft for an explicit comparison before applying.

- A tag-only GitHub Actions release workflow validates the application version and matching changelog section, runs the complete quality and browser checks, then publishes a GitHub Release with ZIP and tar.gz source archives. Pull requests never publish a release.
- A user-run release acceptance checklist documents native folder selection, Windows backup and Agent setup, macOS Safari, private recall evaluation, and a complete run in another project. Every physical check remains unverified until the user records its result.
- Optional user-level login startup on macOS (LaunchAgent), Windows (Task Scheduler), and Linux (`systemd --user`) through `pnpm service:install`, `pnpm service:uninstall`, and `pnpm service:status`. Installation previews the complete config file before confirmation; uninstall preserves the database, backups, and logs. Doctor and System Status report service state without installing or changing it; CI only generates configs in temporary directories and never installs an OS service.
- Knowledge-page maintenance reminders now appear after a source needs review, an update was requested, or three new Sessions have accumulated; context orders those pages by review priority, finalize includes the same one-line hint, and the Pages tab shows the latest checked-through time.
- The dashboard now shows a four-step first-run checklist when no project is tracked or no Session exists. System Status adds read-only Codex and Claude Code MCP registration, skill-copy freshness, hook installation, and A3 reconnect status; malformed or unreadable Codex configuration is shown as unknown and is never modified.
- MCP processes embed a startup build fingerprint and maintain per-process heartbeat leases. `work_get_project_status`, `work_get_context`, `pnpm run doctor`, and the Web system status compare the same installation runtime; stale processes request reconnect, while interrupted or incomplete builds remain explicitly unknown.
- MCP `tools/list` now exposes four safety-classified dispatchers instead of repeating 44 large tool definitions (81,487 to 3,769 UTF-16 code units). A compact operation index maps each id to its dispatcher; each operation’s full schema, description, validation rules, and original annotations are served by its own `work-intelligence://agent/tool-contracts/{operation}` resource template. Dispatch rejects unknown envelope and argument keys instead of silently dropping them, then applies each operation’s original runtime Zod schema. Codex finalization reminders accept the new dispatcher operation and legacy direct tool names; the setup installer upgrades managed legacy matchers, and Doctor flags legacy-only matchers until the user applies the project update.
- `pnpm setup:agents` previews a user-level Codex and Claude Code setup before confirmation, backs up managed settings before installation, and supports safe uninstall; `doctor` detects missing or stale skill copies by content hash, and the MCP serves its complete agent skill and record-format contract through standard resources.
- A synthetic MCP response-size baseline that exercises `work_get_context`, `work_recall`, and `work_search` through the in-memory transport; CI reports and gates serialized character counts without using the user database.
- Task-aware `work_get_context` deduplicates recent and relevant Session/Knowledge content, selects matching Knowledge-page sections, and applies a whole-response character budget with explicit omission pointers and truncation markers.
- Compact `work_recall` and `work_search` results keep ranked source ids and answer-bearing excerpts while avoiding repeated project and Session digest data; full source records remain readable by id.
- Agent `work_recall`, `work_search`, and task-focused context report retrieval confidence; no-evidence searches return empty hits, while weak partial matches are clearly marked.
- Recall expands a fixed in-source software vocabulary across endpoint/API/路由/route, 慣例/convention, 效能/performance, 測試/test, 設定/config, and 遷移/migration. Expansion scores are lower than original-term scores; synonym-only matches stay low-confidence and do not affect original-term `termHits` or high-confidence coverage.
- `pnpm eval:recall <questions.json>` evaluates recall and context questions through the in-memory MCP server. It opens the source SQLite read-only, snapshots it into a private OS temp directory, reports per-mode hit@1/hit@5/MRR, ranks, confidence, MCP payload characters and latency, and refuses output paths that could overwrite the question file, database, hardlinks, or SQLite sidecars. A synthetic CLI smoke checks rank-1 positives, no-hit false positives, missing databases, and protected output paths; evaluator snapshot/fallback tests run in CI. The 5,000-Session snapshot path passed its 1,000 ms p90 gate at 239.84 ms locally.
- Retrieval ranking favors structured Session fields over raw planning text; normalized raw handoff hashes ensure repeated excerpts count once at full weight, with later references downweighted. Schema 20 rebuilds legacy search rows lazily.
- Session diagrams: Agents attach Mermaid diagrams with `work_attach_diagram` or finalize `diagrams` (masked, idempotent, voidable but never deleted, included in export, import, and deletion). The Session panel lazy-loads Mermaid in strict mode and renders into a shadow root with a constructed stylesheet, so the page's Content Security Policy stays unchanged; invalid source is shown as text.
- Jump from records to code: projects accept an https repository URL (no credentials; exported and imported, unsafe values dropped on import) so commit SHAs link to the commit page, and a per-browser editor preference (VS Code or Cursor) adds "open in editor" links to changed files, built only for tracked projects and never outside the project folder. External links use `rel="noopener noreferrer"`.
- Timeline tab on the graph page (`GET /api/insights/timeline`): project lanes with Sessions as bars (or points without a start time), links as arcs, and Knowledge created/confirmed/contradicted/superseded marks; zoomable, drawing only the visible time window, with a date-grouped list view that phones use automatically.
- Graph edges carry provenance: recorded edges are solid, and derived `co_changed` edges (files several Sessions changed together, with the count as the reason) can be turned on and are dashed, with a legend. The node panel explains how two nodes are related step by step (`GET /api/graph/path`, MCP `work_get_graph_path`).
- Hotspots: `GET /api/insights/hotspots` and a Hotspots tab on the graph page list the files or directories most Sessions changed, with failure and not-run counts and the latest Sessions; reports list the period's hotspots with the risks, and `work_get_context` warns when a path you pass was changed often in the last 30 days.
- `work_recall` and `work_search` (and `GET /api/search`) accept `from`/`to` calendar dates, filtered in SQL on each record's date, so "last week" or "in June" questions return only that period.
- Knowledge evidence strength: Session confirmations, contradictions, and manual confirmations are kept in `knowledge_feedback` (backfilled from certain audit rows on upgrade). Knowledge shows how many times it was confirmed and contradicted with the source Sessions, `work_recall` hits carry the counts, and ranking favors well-confirmed Knowledge and lowers Knowledge whose latest feedback is a contradiction.
- Standing Knowledge pages: each tracked project gets Architecture and conventions, In-progress work and open items, and Pitfalls pages (plus custom questions) that an Agent rewrites from recorded Sessions with `work_request_knowledge_page_update`, `work_get_knowledge_page_context`, and `work_save_knowledge_page`. Every section cites its source Sessions or says 資料不足; a new Session marks a page as needing an update, `work_get_context` includes bounded page digests, and the Knowledge page has a Pages tab with sources, version history, manual edits, and update requests.
- Session `nextSteps` now create durable, source-linked outstanding items with pending, completed, and not-needed states plus append-only audit history. Schema migration keeps historical items pending; finalize completes only explicitly named items verified in the same tracked project. Context shows a bounded pending summary, MCP provides a read-only five-item page, and the Web UI supports project/status filters and audited status changes. Items and their events follow project export/import, deletion, and redaction.
- `work_get_project_status` and `work_get_context` return the server `clock` (`serverTime`, `timeZone`, `utcOffset`) so Agents stop estimating the current time; finalize and metadata updates return `timestampWarnings` for times that look estimated; the Claude Code save reminder states when the current segment began, read from the transcript.
- Fixed-rule secret masking on Session, Evidence, Knowledge, candidate, report, handoff import, and portable JSON write paths; Session records expose a redaction count, and `pnpm db:redact` provides read-only counts plus backed-up transactional cleanup for existing database content.
- Portable project imports show source and local folder status, can remap projects one at a time without typing the old path, and allow a project root to be reassigned from the project list with a content-free audit record.
- Local-first SQLite work tracking with explicit project opt-in, structured Sessions, handoffs, events, evidence, and Knowledge.
- REST API, stdio MCP server, and Vue web interface for reviewing and managing tracked work.
- Full-text search and ranked Agent recall across Session summaries, raw handoffs, Knowledge, and file paths, plus task-aware context.
- Daily, weekly, monthly, yearly, and custom-range reports with sourced summaries, history, and Markdown export.
- Knowledge candidates, review and staleness signals, Session relationships, and audit history for record changes.
- Database backups and restore, full database export, and portable project data import and export.
- Offline database maintenance with a verified pre-maintenance backup, integrity checks, VACUUM, ANALYZE, and search-index rebuild.
- Production startup that serves the built web app and API from one local port, plus a global web notice for API disconnections.
- Application and schema version details in the API health response, MCP server metadata and instructions, and web sidebar.
- Permanent project deletion from the web UI and REST API, guarded by typing the project name and a verified pre-deletion backup; it removes the project's records, search rows, and cross-project links in one transaction and keeps a content-free audit row. MCP has no deletion tool.
- `pnpm run doctor`, a read-only diagnosis of Node.js, pnpm, build output, database health and schema, backups, maintenance history, API reachability, MCP registration, and global save-reminder hooks.
- User guide, troubleshooting guide, contributing guide, and security policy.
- Quality gates in CI: macOS alongside Ubuntu and Windows, a core Firefox E2E flow, read-path and import performance limits, a synthetic retrieval-quality evaluation (hit@5 and MRR), and axe accessibility checks on the six main pages.

### Changed

- Interface text now lives in per-locale JSON catalogs, `apps/web/src/i18n/locales/zh-TW.json` and `en-US.json`, under semantic keys such as `common.refresh`; the code and the tests no longer contain interface copy. `t()` accepts only known keys, so a missing or mistyped key fails type checking, and tests fail when the catalogs drift apart or Chinese copy is hard-coded in the web source or in browser specs. A few English-only labels (the Local-first badge, the policy-gate note, Default deny) are now translated too.

- English translations moved from `apps/web/src/i18n/en.ts` to the JSON catalog `apps/web/src/i18n/locales/en-US.json`, and the English locale is now `en-US` (a saved `en` preference upgrades automatically).
- The light theme uses cool grey surfaces (about 87% luminance) instead of pure white to reduce glare, with darker text colours that keep WCAG AA contrast.
- `README.md` is now in English, with the Traditional Chinese version in `README.zh-TW.md`; both link to each other.

- The MCP contract resource `work-intelligence://agent/tool-contracts` is now a short operation index (3,954 UTF-16 code units); each operation's complete contract is served by the `work-intelligence://agent/tool-contracts/{operation}` resource template with compact JSON Schema. An Agent that saves a record reads about 18,300 code units (tools/list, index, and the finalize contract) instead of the 109,755-unit full catalog.
- `work_get_knowledge_page_context` has two modes. `full` (an empty page or an explicit update request) gives recent Sessions for a complete rewrite; `review` (a written page) gives only Sessions finished after the page's coverage and cited sources that changed, oldest first. The Session budget dropped from 40,000 to 24,000 characters; on a real project a page review went from about 60,000 to 24,000 characters.
- Finalize accepts `maintainedKnowledgePages`: the Session that saved or checked those pages no longer counts as their new data (`knowledgePagesAcknowledged` in the result). The cursor moves only when no other unreviewed Session came before it.
- All MCP tool results are compact JSON (no indentation). `work_get_context` is capped at 10,000 characters with a task or paths and 16,000 without, measured the same way. Its `omitted` list only counts records already shown in another section (`duplicates`), lists at most 5 budget-omitted ids per section (`ids`, `reasons`, `moreIds`), and keeps full `entries` only for items flagged `possiblyStale` or `needsReview`; relevant items are now dropped only after long excerpts are shortened. On a real project, a task context went from 11,902 to 9,932 characters while its relevant content grew from 3,587 to 7,790 characters.
- Recall confidence is `high` only when a hit matches half the query in structured fields (title, summary, workSummary, Knowledge) or matches a path; a query found only in raw handoff text, such as a test phrase quoted in an old plan, is `low`.
- The timeline changes level of detail with zoom: zoomed out, each project lane shows one column per day colored by verification (one scale for all lanes), and clicking a day zooms in centered on that day's Sessions; single Sessions are drawn only once every lane fits in 10 rows, a zoom found by binary search over a few levels. Zoom is continuous (in, out, show the whole period) and the axis switches between month, Monday, day, and hour ticks.
- Motion across the Web UI (reference: beautifului.dev): shared easing and duration tokens, page fade between routes, a sliding tab indicator and fading tab panels, dialogs that pop in, a smoother side panel, menus and the command palette that drop in, toasts that slide, button press feedback, and staggered dashboard cards; `prefers-reduced-motion` turns it all off.
- The pending Agent decision list has proper row padding and existing color tokens; the source Session sits under the decision text and the actions align right.
- Agents now attach Mermaid diagrams on their own when the work changed a cross-module flow, data path, state machine, architecture, or multi-step process (at most two, only what the work did), and skip small fixes, styling, configuration, and test-only work; the finalize contract, tool descriptions, and work-intelligence skill say so.
- Web dialog and form state (Knowledge and candidate editors, void dialog, Session editor, Session link dialog, confirmation, toasts) moved from module-level refs into Pinia stores with `$reset`; the unused `beginRequest`/`isCurrentRequest`/`finishRequest` helpers are gone, and leaving the app now cancels in-flight queries through Pinia Colada (the old abort helper had nothing registered).
- The REST server's route if-chain is split into one route table per domain (`apps/server/src/routes/`), matched through a hash map for literal paths; behavior is unchanged, and a test pins the complete set of routes.
- The Knowledge page is split into Knowledge, Candidates, and Pending decisions tabs (`/knowledge/:tab`), each showing its count; the Knowledge list fills the window instead of sitting below two empty review boxes.
- Lists on the Projects tabs (projects, handoff import, metadata backfill, deletion audit) fill the window height and scroll inside their box.
- Code placement follows a fixed order in every file type (worklog-code-layout skill). `pnpm lint` now rejects a `const`/`let` used before its declaration, out-of-order Vue macros, unused variables in `.vue` files, and `<script setup>` sections out of order (`scripts/sfc-layout.mjs`, with `--fix`).
- 報告「主要完成事項」與 Agent 報告摘要脈絡的顯示上限由 6 筆增加為最新 10 筆；期間工作總數維持完整統計。

- Save-reminder hooks now count only edit paths within tracked projects: Claude reads `file_path` or `notebook_path` from transcript tool input, and Codex parses `apply_patch` file headers relative to the hook working directory.
- File-backed databases are backed up before schema migrations; databases with a newer schema are refused with a clear update message.
- The Codex save-reminder hook is installed globally in `~/.codex/hooks.json`, like MCP; the repository no longer ships a project-level `.codex/hooks.json`.
- Long lists scroll inside their own panel across the web UI, and the date-range controls keep a stable layout.

### Fixed

- `pnpm setup:agents` only treats an existing MCP entry as equivalent when a Node executable runs this repository's built entry point or pnpm runs `start:mcp` in this repository. Hooks are equivalent only when a Node executable runs the matching reminder script; a command that merely mentions its path (such as `echo <path>`) is preserved as a conflict. Valid hand-written registrations stay unchanged and are not recorded as setup-owned; a legacy Codex PostToolUse matcher is upgraded in place only when its hook actually runs the Node reminder script.
- System Status no longer leaves large gaps between mismatched two-column cards: Agent connections and preferences form the main column and MCP, database, backup, and maintenance details a 340px side column (single column below 1200px). Agent connections are grouped by Codex and Claude Code with each item's location, a summary label, and a copyable `pnpm setup:agents` hint when anything needs setup; the duplicate MCP reconnect row moved into the MCP box.
- A Codex hook installed with the pre-dispatcher PostToolUse matcher is reported as `stale` (需要更新) instead of `missing` (未安裝) in System Status and Doctor, with the setup command as the fix.
- MCP operation calls reject unknown or misspelled argument keys at any nesting level with an `unrecognized_keys` error naming them, instead of silently dropping them (for example `limit` on `work_list_sessions`), matching the advertised `additionalProperties: false`.
- The Claude Code save reminder counts a save only when `work_finalize_session` succeeded, so a rejected, conflicting, or skipped save no longer shifts the next segment's start time. The Codex reminder also states when the segment began, using an optional `UserPromptSubmit` hook; `pnpm run doctor` reports whether it is set up.
- Work record times can no longer be silently wrong: `startedAt`, `completedAt`, and event times later than the server clock are rejected with the server time in the message; times with a UTC offset (for example `+08:00`) are accepted and stored as UTC; `work_update_session_metadata` can correct `completedAt` (recorded as a note event) instead of voiding and recreating the Session, and reports a `startedAt` it cannot apply instead of dropping it silently.
- Work history search (`work_search` and the web search box) no longer takes seconds on large databases: the full-text match now drives the join (about 150× faster at 5,000 Sessions).
- Listing Knowledge computes "possibly stale" markers in one pass per project instead of one query per item (about 15× faster).
- Portable JSON exports now include whether a Session's empty changed-file list was confirmed, so the confirmation survives moving to another computer; older export files still import.
- The MCP server now honors `WORK_INTELLIGENCE_BACKUP_DIR` and `WORK_INTELLIGENCE_BACKUP_KEEP` like the API server and CLI, so pre-migration backups land in the same place whichever process opens the database first. A relative backup directory resolves beside the database.
- The web UI no longer reports the API as unreachable when the API itself answers with a JSON 5xx error; only transport failures and non-API gateway errors show the offline notice.
- `pnpm run doctor` recognizes a Claude Code Stop hook written in exec form, with the script path in `args`.
- `pnpm start` and `pnpm start:server` explain an occupied or forbidden port and exit cleanly instead of crashing with a stack trace, and the daily backup check starts only after the server is listening.

### Security

- Dependency audit found no known vulnerabilities; license review of all 482 resolved lockfile packages found no conflict with the repository's MIT license, including cross-platform optional binaries.
- Local API access checks, restrictive production content security policy, and safe error responses for unsupported database versions.
