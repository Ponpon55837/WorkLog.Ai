# Report synthesis and writing

Read this guide with the core [Work Intelligence skill](../SKILL.md) when the user asks to organize or refine a Work Intelligence report, or when you write or revise Session summaries or reports. The report synthesis contract in the `work_get_report_context` and `work_save_report_summary` operation contracts applies as well.

## Report writing and source pages

When generating or revising Session summaries or reports, read `work-intelligence://agent/worklog-report-writing/SKILL.md`, then only the guide for the output language. Skip these writing resources for retrieval, metadata backfill, and Knowledge maintenance.

MCP report reads give an Agent preview in a 24,000-character answer (`maxCharacters`: 12,000–60,000 for `work_get_report`, at most 24,000 for the context). Read projection omission counts and full source Sessions before relying on previews. Only `work_get_report` has `view: full`, without this budget. A synthesis request saves all eligible source IDs at creation; `work_get_report_context` pages that fixed set by cursor, rather than the current period's latest 200 records: each page holds whole Sessions with their own evidence, and the first page (no cursor) also carries the report block and coverage. Pass `completeness.nextCursor`, in any state, as `cursor` and read again until there is none. Coverage distinguishes saved, currently eligible, unavailable and current-period counts. Budget omissions (`projection.budgetOmitted`) are separate from paging: they count block entries, and the evidence of a Session too heavy for one answer, that a page left out.

## Synthesize a report

When the user asks to organize or refine a Work Intelligence report, handle the pending request end-to-end without exposing internal tool names or request IDs:

1. Find the newest applicable pending report-synthesis request. If there is none, create one yourself for the period and scope the user asked for (default: this week, all tracked projects) — the user does not need to open the Web UI first.
2. Obtain that request's bounded deterministic context. If the request timed out or was interrupted, use the supported retry operation before getting fresh context. Do not retry a still-processing request or work from a stale context. The period report block (totals, comparison, projects, risks, decisions, trends) comes only with the first Session page; later pages carry their Sessions and evidence, so keep the block while paging, or read the first page again after a restart.
3. Read source Sessions directly and synthesize across the entire requested period; do not create weekly reports from daily summaries or annual reports from monthly summaries. Use the period's correct grain from the list below.
4. Write the report as works (below). The product computes state, open items, what came after and the other sources from the records, so leave them out of your text.
5. Keep `passed`, `failed`, `in_progress`, `not_run`, and historical `not_supplied` distinct. Do not estimate metrics, infer commits from changed files, or claim complete coverage when context is truncated. Every number you write must be in a source that block cites. State `資料不足` where sources do not support a conclusion.
6. Every block cites its `sourceSessionIds`; the top-level list includes every Session any block cites. If saving returns `report_summary_sources_incomplete`, nothing was saved and the request is still open: `incompleteBlocks` lists the 0-based block indexes by section and `missingSessionCounts`, in the same order, how many cited Sessions each lacks. Add the ids those blocks cite that the top-level `sourceSessionIds` lacks (or remove them from the block) and resend with the same request. `report_summary_blocks_invalid` is the same kind of refusal: `problems` names the block index or section to fix. Validate source IDs against the request context before saving. Preserve prior report versions as the product contract requires; do not delete them as part of synthesis.

## Report synthesis by period

A report is a period-specific synthesis of source Sessions, events, evidence, and saved metadata. Do not build a weekly report by summarizing daily reports, or a yearly report by summarizing monthly reports, when source Sessions are available.

Report periods are calendar dates in the server's local time zone; the report context states it as `timezone`, so describe the period in that zone. Always read the bounded deterministic report context and its source Sessions directly. Re-cluster related work across the whole requested period, deduplicate repeated facts, and cite `sourceSessionIds` on every material report block. If context is truncated, do not imply that the report covers unseen Sessions. Do not invent metrics or aggregate counts; use only deterministic values or exact source evidence.

A work is what a person would call one job: a task on a day, a feature or workstream in a week, a milestone in a month, an initiative in a quarter, a major contribution in a year.

## Write the report as works

- `title`: the period in words, and the project when the report has one. `executiveSummary`: one or two sentences, outcome first, without counts.
- `highlights`: one block per work, at most 12, the most important first: results a reader will remember and tell others, then what is still stuck, then small things; within one of these, the work with more Sessions first. Being unfinished does not put a work at the top. `title` names the work, never its state. The report keeps the order you write, unfinished works included. `detail` is at most two sentences: what is possible or different now, then why it was done this way when a record says why (give no reason of your own). Say what had not worked only as of writing ("when this was written, …"): the state beside your text is live and may have moved on.
- Every highlights block cites at least one Session, and no Session is cited by two highlights blocks; `decisions` and `risks` may cite any of them. Give a work a block when it has at least 1 (day), 2 (week), 3 (month) or 5 (longer) Sessions, or when it is unfinished: its latest Session failed, or still has an open item (`nextSteps`). Leave small finished ones out: the product lists every Session you did not place, one line each. `continuation` in the context is a group label, not a count: Sessions with the same number are linked as continuing each other, a hint, not a rule. A work of more than 100 Sessions takes two blocks.
- `decisions`: one block per decision, the most important first. `title` is the decision in one sentence; `detail` is the reason the record gives, or that it gives none. Write a reason once: a decision listed here is not repeated in a highlights `detail`.
- `risks`: only what the records leave uncertain, sources you could not read included. A failed or missing verification is not a risk block: the product shows it.
- `themes`, `verification`, `comparison`, `nextSteps`: `[]`. `promptVersion`: `report-synthesis-v5`.

Keep every limitation and citation that affects a conclusion; never drop key evidence to shorten the text. An MCP preview never replaces reading the full source.
