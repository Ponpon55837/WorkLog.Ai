# Repair and backfill Sessions

Read this guide with the core [Work Intelligence skill](../SKILL.md) before you correct a saved Session or backfill its metadata. The core's privacy rules apply first: inspect nothing of a project that is not confirmed tracked.

## Repair an existing Session in place

Never create a replacement Session just to fix its text or metadata.

- Read the current Session in full before correcting it. The user can also edit `summary` and `workSummary` in the Web UI, so base the correction on the stored text, not on what was finalized earlier, and do not overwrite the user's edits unless asked.
- For the primary `summary`, update the existing `sessionId`. `replace` replaces the full sentence/text; `append` adds a clearly separated follow-up. Give this update its own idempotency key. Repeating the same operation must not append twice.
- For `workSummary`, use `patch` when changing only confirmed sections and preserve every omitted section. Use `replace` only when supplying all five arrays. An explicit `[]` clears that section. Use a distinct idempotency key for this operation.
- Preserve the Session ID, original finalize key, events, raw handoff snapshot, changed files and provenance, verification, Git metadata, evidence, and Knowledge unless the specific update contract says otherwise.
- Evidence is not a substitute for correcting the main summary or structured workSummary.
- Update results are receipts like finalize's: ids, times, counts and codes. `masked` (`true`, or 0-based places by section) and `session.changedFilesDiffer` mean the stored value is not what you sent; `knowledgeWarnings` gives places in your id lists. Read stored text and files with `work_get_session`.

## Records saved at task start

If the user explicitly asks for a record at task start, save the same task as verification.in_progress with a verifiable startedAt from the conversation or hook. Complete that record at closing by calling work_finalize_session again with the same idempotencyKey and the actual verification, outcomes, and observed Git metadata (omit completedAt). Once it is completed, a finalize with the same key and other content is refused (idempotency_conflict): change the record with the update tools. Cause `unconfirmed` means the record was completed before an upgrade or imported and keeps no request to compare: read `sessionId`, add what is missing with the update tools, and keep the key. For each nextStep of the start record: done goes in `resolvedOutstandingItemIds`, not done stays in `nextSteps`, no longer relevant is removed (`not_needed`); the receipt's `counts.notNeeded` counts what removal closed. Do not guess timestamps or create a replacement record merely to change its status. When a Session continued after it was finalized has now finished, call `work_update_session_metadata` with `completedAtNow: true` (server time), not a `completedAt`.

## Verification gaps

`verification.gaps` lists what was not verified, with any status (do not change the status to record it), each item the scope and why. `[]` says there are no gaps; omitting it says nothing. A passed Session with gaps shows as 部分驗證 in the Web UI, and a report keeps naming a gap until its record changes: once a later check covers one, remove it from the record that listed it. To add or correct gaps, call `work_update_session_metadata` with the full `verification` object, repeating the status and summary. The server never turns gaps into outstanding items; put a gap in `nextSteps` only when it needs later action.

## Backfill metadata

For metadata-backfill requests, inspect the tracked project's actual diff/worktree or available handoff evidence before applying changes. Update only confirmed changed files, verification, provenance, or Git metadata. If no files were intentionally changed, explicitly use an empty replacement list; do not infer file changes from a commit or summary. Keep missing verification distinct from `not_run`. When the user asks to fill metadata gaps and no request is pending, create one yourself (same scope rules as the Projects page); if nothing needs backfilling, say so.

When a commit, merge, or push finishes after finalize, call `work_update_session_metadata` with the commit and branch actually observed (for example from `git rev-parse HEAD` and `git branch --show-current`) so the record follows reality. Send them together: a value that differs replaces the pair. Never guess a commit. A finalize receipt's `gitOmitted` (the start answer's `position` has it beforehand) means no HEAD was stored: confirm your own checkout's full HEAD and send it as `git.commitSha` the same way.

To report Knowledge after the save (a finalize receipt's `unreportedKnowledge`, or one you left out), call `work_update_session_metadata` with the `sessionId` and `appliedKnowledgeIds` or `contradictedKnowledgeIds`, only for Knowledge this work actually used. Repeating a report changes nothing; a metadata backfill never reports Knowledge.

## Normalize existing work summaries

When normalizing existing records, update the same finalized Session with `work_update_session_work_summary` (the Web UI Session editor uses the same in-place update); read the current Session first, because the user may already have edited it; do not create replacement Sessions or alter their primary summary, events, evidence, changed files, verification status, Git metadata, or snapshots. Read all available structured and raw source under the tracked-project policy gate. Preserve confirmed facts, remove unsupported or duplicated claims, and replace future-looking `nextSteps` with objective current-state facts or `[]`. If source data is unavailable or a project is not tracked, do not read it or fabricate a replacement.
