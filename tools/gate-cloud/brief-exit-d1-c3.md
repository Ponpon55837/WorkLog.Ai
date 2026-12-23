# D1 commit 3：代碼由產生句子的地方給（審過 aadae50f 之後）

commit 1、2 接受，不改寫。這份取代 brief-exit-d1-c2.md，以這裡為準，只加一個 commit。

規則：儲存層寫出一個句子時，同時給出它的代碼（封閉型別，放 packages/core/src/index.ts）；apps/mcp 只搬代碼，不比對句子、不從狀態反推。句子本身與 REST 既有欄位不變，只多欄位。

1. `invalid_link` 多 `code`：same_session｜related_not_found｜related_not_tracked（linkProblem 回代碼加句子）。刪除 invalidLinkCode。
2. 兩個 `*_idempotency_conflict` 多 `cause`：content_differs｜unconfirmed（句子在 session-text-writes.ts）。`session_edits_idempotency_conflict` 是同一類，一起改。
3. 時間警告多代碼：completed_before_started｜started_after_completed｜long_segment，在 push 句子的同一處記下。刪除 timestampCodes。先寫一個反例測試：送帶時區的 startedAt（例如 +08:00）又超過一週，現在會不會多報 started_after_completed；把結果寫進回報（會或不會都寫）。
4. 知識警告：找不到的 id 由儲存層以資料給出（id 與所在清單），apps/mcp 不再剝句尾。O(n) 的位置對照保留。
5. `RefusalCause` 加 `session_voided`，由儲存層在拒絕已作廢 Session 的文字修改時給；刪除 textRefusal。先 `git grep -n "RefusalCause\|\.cause"` 列出所有讀者並逐一確認。
6. work_link_sessions 的回條不要 `session`，寫入後也不呼叫 getSessionById：多讀一次會讓「已寫成功卻回錯誤」變成可能，Agent 也不需要。

可以改的儲存層檔案：session-record-service.ts、session-text-writes.ts、knowledge-service.ts、store.ts，以及拒絕結果的共用型別所在檔。REST 新欄位寫進 docs/rest-api.md。

驗收：每一項一支「把代碼弄錯就紅」的測試；tests/mcp 全部、tests/server 與 tests/storage 直接相關的檔；型別、eslint、prettier、`node scripts/check-unused-exports.mjs`；`node packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M`（TMPDIR=/tmp），需要登記的新欄位照 body-differences.json 的規則在同一 commit 登記；工作量帳本 `pnpm test:work`。帳本有任何數字改變就停下來回報，不要更新帳本。

完成後以一則訊息回報 commit 3 的 SHA，並在最後一則回覆寫：逐項結果、時區反例的結論、讀者清單、錯版。
