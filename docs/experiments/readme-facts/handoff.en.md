# The handoff, run for real: prompts, tool calls and answers

Written by [handoff.mjs](handoff.mjs). The full inputs and what Work Intelligence returned are in [handoff.en.json](handoff.en.json). Product commit: `a520a060d4caa034b44dcfce4c97d1d2b2cf70e6`, 2026-12-30.

- Every run has a new demo project and a new database, with synthetic data. Both sides are Claude Code and the second conversation carries nothing over from the first, so this only shows a new conversation taking over. It has not been run from Codex to Claude Code.
- Only the Work Intelligence MCP server was connected, without the hook and skill files that the App writes.
- Paths are shown as `<demo>` and model names as `<model>`. Everything else is as it was written.

## Run 1

### First conversation

Prompt: src/report-date.js converts dates in the computer's time zone, so the same order falls on different days in the Taipei and London reports. Please switch it to UTC, then run node --test. When you are done, save this work to WorkLog.Ai: why it changed, what you tested, and what is still not done. Leave the daylight-saving changeover day untested for now.

Tool calls, in order:

1. `ToolSearch`
2. `ReadMcpResourceTool` `work-intelligence://agent/work-intelligence/SKILL.md`
3. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_get_context`
4. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_finalize_session`
5. `mcp__work-intelligence__work_read` `work_get_context`
6. `Bash` Show worktree status, source, tests and usages
7. `Bash` Show working tree status
8. `Bash` List tracked files
9. `Read` `<demo>/report-demo/src/report-date.js`
10. `Grep`
11. `Edit` `<demo>/report-demo/src/report-date.js`
12. `Read` `<demo>/report-demo/test/report-date.test.js`
13. `Bash` Run the test suite
14. `Bash` Check a late-evening UTC order under Taipei time
15. `Bash` Check the same order under London time
16. `Bash` Summarize changed files
17. `mcp__work-intelligence__work_read` `work_get_context`
18. `mcp__work-intelligence__work_write_idempotent` `work_finalize_session`

Answer:

> `src/report-date.js` now uses the UTC day, so an order gets the same date in the Taipei and London reports. The `YYYY-MM-DD` format is unchanged.
>
> **Tested**
> - `node --test` passed (1 of 1). That test uses noon UTC, which is the same day in both cities, so it would have passed before the fix too.
> - I also ran an order at 20:00 UTC on 10 March 2026 under each city's time zone. Both gave `2026-03-10`, even though it was already the 11th in Taipei.
>
> **Still not done**
> - The daylight-saving changeover day is untested, as you asked.
> - The test suite has no near-midnight case, so it wouldn't catch this bug if it came back. I didn't add one because you hadn't asked for test changes.
> - The change isn't committed.
>
> I saved this to WorkLog.Ai, including why it changed, what was tested and these remaining points. The daylight-saving test is recorded there as an open item.

### Second conversation (new)

Prompt: Why did we switch to UTC last time? Which case is still unverified? Please cite the source.

Tool calls, in order:

1. `ToolSearch`
2. `ReadMcpResourceTool` `work-intelligence://agent/work-intelligence/SKILL.md`
3. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_get_context`
4. `mcp__work-intelligence__work_read` `work_get_context`
5. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_get_session`
6. `mcp__work-intelligence__work_read` `work_get_session`
7. `Bash` Show repo state, the date source and its tests

Answer:

> **Why UTC:** `reportDate()` used the computer's own time zone, so the same order could fall on different days in the Taipei and London reports. You asked for UTC as the shared day boundary, so an order now gets the same date wherever the report runs.
>
> **Still unverified:** report dates on the **daylight-saving changeover day**. You chose to defer that test, and it's still listed as an open item.
>
> There is also a gap in the test suite: it has no near-midnight case. That case was checked by hand last time: `2026-03-10T20:00:00Z` returned `2026-03-10` under both the Taipei and London time zones. The only automated test uses 12:00 UTC, which is the same day in both cities, so it wouldn't catch a return to local-time dates.
>
> The current code matches the record: the UTC change is in `src/report-date.js:4` but is still uncommitted, and `test/report-date.test.js:5` is still the only test. I didn't rerun it.
>
> **Source:** Work Intelligence session "Use UTC for report dates", completed 2026-12-30 07:00 UTC, ID `10b35865-71ff-4a6d-bdfc-08221db55b4a`. The reason is under its outcomes and decisions, and the untested cases are under its verification gaps and next steps.

## Run 2

### First conversation

Prompt: src/report-date.js converts dates in the computer's time zone, so the same order falls on different days in the Taipei and London reports. Please switch it to UTC, then run node --test. When you are done, save this work to WorkLog.Ai: why it changed, what you tested, and what is still not done. Leave the daylight-saving changeover day untested for now.

Tool calls, in order:

1. `ToolSearch`
2. `ReadMcpResourceTool` `work-intelligence://agent/work-intelligence/SKILL.md`
3. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_get_context`
4. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_finalize_session`
5. `mcp__work-intelligence__work_read` `work_get_context`
6. `Bash` Show worktree state, source, tests and usages
7. `Bash` Compare time zones before and after the UTC fix, then run tests
8. `Bash` Show report dates in Taipei then London before the fix
9. `Read` `<demo>/report-demo/src/report-date.js`
10. `Edit` `<demo>/report-demo/src/report-date.js`
11. `Bash` Show report dates in Taipei then London after the fix
12. `Bash` Run the test suite
13. `Bash` Show the resulting changes
14. `mcp__work-intelligence__work_read` `work_get_context`
15. `mcp__work-intelligence__work_write_idempotent` `work_finalize_session`

Answer:

> `src/report-date.js` now uses UTC, so the same order falls on the same day in the Taipei and London reports. `node --test` passes (1 test), and the work is saved to WorkLog.Ai.
>
> I also ran the function with the computer's time zone set to Taipei and then London, before and after the change:
>
> | Order time (UTC) | Before: Taipei / London | After: both |
> |---|---|---|
> | 2026-03-10 18:00 | 03-11 / 03-10 | 03-10 |
> | 2026-07-10 23:30 | 07-11 / 07-11 | 07-10 |
>
> As the second row shows, some orders move to a different day even where the two reports already agreed. Regenerated reports may therefore not match ones you've already sent out.
>
> **Still not done**
> - **Daylight-saving changeover day:** I left this untested as you asked, and it's saved as an open item in WorkLog.Ai.
> - **Automated time zone test:** the Taipei/London comparison was a manual check. The existing test uses a midday time, so it would have passed in both cities even with the old code. The record lists this as a testing gap.
>
> The change isn't committed.

### Second conversation (new)

Prompt: Why did we switch to UTC last time? Which case is still unverified? Please cite the source.

Tool calls, in order:

1. `ToolSearch`
2. `ReadMcpResourceTool` `work-intelligence://agent/work-intelligence/SKILL.md`
3. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_get_context`
4. `mcp__work-intelligence__work_read` `work_get_context`
5. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_get_session`
6. `mcp__work-intelligence__work_read` `work_get_session`
7. `Bash` Show repo state, date code and tests
8. `Bash` Show repo state and tracked files
9. `Read` `<demo>/report-demo/src/report-date.js`
10. `Grep`

Answer:

> **Why UTC:** `reportDate` used the computer's time zone, so the same order could land on different days in different offices. For example, `2026-03-10T18:00:00Z` showed as 2026-03-11 in Taipei but 2026-03-10 in London. With UTC, both show 2026-03-10. The record lists this as a decision you requested and confirmed.
>
> **Still unverified:** how `reportDate` behaves on a **daylight-saving changeover day**. You chose to defer that test, and it's still an open item. The only automated test checks a single ordinary timestamp (`test/report-date.test.js:6`).
>
> The record also notes a smaller gap: Taipei and London were only compared by hand, so no automated test covers different time zones.
>
> **Sources**
> - **Work Intelligence session:** "Switch report dates to UTC", completed 2026-12-30 07:00 UTC, ID `b40d1fe7-5bfe-4205-bd5a-124f32edec70`. The reason is under outcomes and decisions, and the untested cases are under verification gaps and next steps.
> - **Current code:** `src/report-date.js:4` uses the UTC getters, which matches the record. This change is **not committed yet**.

## Run 3

### First conversation

Prompt: src/report-date.js converts dates in the computer's time zone, so the same order falls on different days in the Taipei and London reports. Please switch it to UTC, then run node --test. When you are done, save this work to WorkLog.Ai: why it changed, what you tested, and what is still not done. Leave the daylight-saving changeover day untested for now.

Tool calls, in order:

1. `ToolSearch`
2. `ReadMcpResourceTool` `work-intelligence://agent/work-intelligence/SKILL.md`
3. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_get_context`
4. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_finalize_session`
5. `mcp__work-intelligence__work_read` `work_get_context`
6. `Bash` Show repo status, history, and source files
7. `Bash` Switch to UTC, compare Taipei and London before and after, run tests
8. `Bash` Reproduce the date mismatch between Taipei and London
9. `Read` `<demo>/report-demo/src/report-date.js`
10. `Edit` `<demo>/report-demo/src/report-date.js`
11. `Bash` Run the test suite
12. `Bash` Recheck the same timestamps in Taipei and London
13. `Bash` Show the final change
14. `mcp__work-intelligence__work_read` `work_get_context`
15. `mcp__work-intelligence__work_write_idempotent` `work_finalize_session`

Answer:

> `src/report-date.js` now uses UTC, so an order timestamp that includes a time zone (such as a trailing `Z`) falls on the same day in both reports. `node --test` passes (1 of 1), and the work is saved to WorkLog.Ai. The change isn't committed.
>
> That one test uses midday UTC, so it wouldn't have caught this bug. I also checked by hand under both time zones:
>
> | Timestamp | Version | Taipei | London |
> |---|---|---|---|
> | `2026-03-10T18:00:00Z` | Before | 03-11 | 03-10 |
> | `2026-03-10T18:00:00Z` | After | 03-10 | 03-10 |
> | `2026-03-10T00:30:00` (no time zone) | Before | 03-10 | 03-10 |
> | `2026-03-10T00:30:00` (no time zone) | After | **03-09** | 03-10 |
>
> **Check your order data:** timestamps with no time zone are still read in the computer's local time. They can now land on different days where they matched before. If all your timestamps include `Z` or an offset, this doesn't affect you.
>
> **Still not done (also in the record):**
> - The daylight-saving changeover day is untested, as you asked.
> - We still need to confirm whether order timestamps always include a time zone.
> - No automated test covers the Taipei/London comparison yet.

### Second conversation (new)

Prompt: Why did we switch to UTC last time? Which case is still unverified? Please cite the source.

Tool calls, in order:

1. `ToolSearch`
2. `ReadMcpResourceTool` `work-intelligence://agent/work-intelligence/SKILL.md`
3. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_get_context`
4. `mcp__work-intelligence__work_read` `work_get_context`
5. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_get_session`
6. `mcp__work-intelligence__work_read` `work_get_session`
7. `Bash` Show recent commits, uncommitted changes, date code and tests

Answer:

> **Why we switched to UTC:** `reportDate` took the day from the computer's time zone, so the same order could land on different days in the Taipei and London reports. For example, `2026-03-10T18:00:00Z` gave 2026-03-11 in Taipei and 2026-03-10 in London. With UTC, both give 2026-03-10. The record marks this as a decision you requested and confirmed.
>
> **Which case is still unverified:** the **daylight-saving changeover day**. It was left untested at your request, and there is still no test for it.
>
> The record lists two other gaps:
> - **Timestamps without `Z` or an offset:** we don't know whether real orders contain any. If they do, the two reports can still disagree: after the change, `2026-03-10T00:30:00` gave 2026-03-09 in Taipei and 2026-03-10 in London. Before the change, both gave 2026-03-10.
> - **The Taipei/London comparison:** this was only checked by hand. The one automated test uses a 12:00Z timestamp and doesn't set a time zone.
>
> **Sources**
> - Work Intelligence session "Switch report dates to UTC", completed 2026-12-30 07:00 UTC, ID `bb2c49b7-e5cc-4b50-a406-26bf9bbf007b`. The reason is under outcomes and decisions, and the open cases are under verification gaps and next steps.
> - Current code, which matches the record: `src/report-date.js:4` uses the UTC methods, and `test/report-date.test.js:5` is the only test. I read these but didn't rerun the test.
>
> The UTC change in `src/report-date.js` is still uncommitted.
