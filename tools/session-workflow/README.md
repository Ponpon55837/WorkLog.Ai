# Session workflow scripts (#659 redesign work)

Copies of the scripts the lead Claude session uses to enforce the redesign workflow. They are not part of the
product and CI does not run them. To use them in a new session, copy them into the session's scratchpad (the
directory the scripts call `S`), with briefs and reports under `S/redesign/` and WI query output under `S/wi-q/`.

| Script | Enforces |
|---|---|
| `check-brief.sh <brief>` | Before an agent is dispatched: principles, prior art, resources, report sections. Implementer and advisor briefs declare `不變式範圍：全部（…）` or `不變式範圍：單點（reason）`; every one cites a WI query, and for 全部 the chain WI query (with follow-up reads when relevant records were omitted) → prior-art research → inventory research → advisor or implementer brief. A cited inventory that carries an ` ```inv ` block must have been refreshed at the worktree's current HEAD, and every row that changed must be answered in the brief |
| `inv-refresh.sh <inventory> <worktree>` | An inventory is a query, not a snapshot: re-runs its ` ```inv ` rows at the worktree's HEAD, marks each SAME or CHANGED against its expected count (a row that names a fixed commit is refused, since it could never change), lists the files it names that changed since its base SHA, and writes `<inventory>.refresh.out` for `check-brief.sh` |
| `check-review.sh <report>` | Before a report is accepted: the four questions, rerunnable evidence, claim grading, counterexample attempts, and for advisor reports how the design differs from the prior art |
| `merge-ff.sh <sha> [branch]` | Fast-forward merge only when CI is green, no earlier merge still waits for its CI round, and every commit it brings in passes prettier on the files it adds or changes |
| `ci-wait.sh <sha> [branch]` | Waits for every check-run and every push workflow round on that branch, then clears the pending marker; stops at once when the SHA is not on GitHub |
| `push-stream.sh <worktree> <branch>` | Pushes a stream worktree's HEAD through the local full-clone to GitHub and checks GitHub's branch head is that SHA (a worktree's `origin` is the full-clone, so a plain push stops there) |
| `wi-send.sh <payload.json>` | Every Work Intelligence call goes through the local broker; refuses a finalize without a full OID or changed files |
| `gh-comment.sh <n> <file>` | Posts an issue comment; refuses one that contains an email address |
| `cloud-intake.sh --range <base> <sha>` | Every commit about to be merged, by content and whoever wrote it: a registered value changes only with the user's recorded approval of that exact change, a test file is deleted only after the coordinator read why |
| `principles-block.md` | The principles and the four review questions in full. `check-brief.sh` refuses a brief that only points to them, because a cloud session cannot read the coordinator's folder |
| `handoff-final.sh` | Refuses the last pack while a report has no Work Intelligence record, no issue comment or no four-question review |
| `gate-hook.sh` | The PreToolUse hook (installed at `~/.claude/hooks/gate.sh`) that routes WI calls, merges and issue comments through the scripts above and requires a checked brief for long agent messages |

`brief-principles.md` is the user's principles text that every brief cites.
