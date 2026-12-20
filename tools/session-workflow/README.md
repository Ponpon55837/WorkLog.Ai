# Session workflow scripts (#659 redesign work)

Copies of the scripts the lead Claude session uses to enforce the redesign workflow. They are not part of the
product and CI does not run them. To use them in a new session, copy them into the session's scratchpad (the
directory the scripts call `S`), with briefs and reports under `S/redesign/` and WI query output under `S/wi-q/`.

| Script | Enforces |
|---|---|
| `check-brief.sh <brief>` | Before an agent is dispatched: principles, prior art, resources, report sections. For a design that guards an "all X" invariant, the chain WI query (with follow-up reads when relevant records were omitted) → prior-art research → inventory research → advisor or implementer brief |
| `check-review.sh <report>` | Before a report is accepted: the four questions, rerunnable evidence, claim grading, counterexample attempts, and for advisor reports how the design differs from the prior art |
| `merge-ff.sh <sha> [branch]` | Fast-forward merge only when CI is green and no earlier merge still waits for its CI round |
| `ci-wait.sh <sha> [branch]` | Waits for every check-run and every push workflow round on that branch, then clears the pending marker |
| `wi-send.sh <payload.json>` | Every Work Intelligence call goes through the local broker; refuses a finalize without a full OID or changed files |
| `gh-comment.sh <n> <file>` | Posts an issue comment; refuses one that contains an email address |
| `gate-hook.sh` | The PreToolUse hook (installed at `~/.claude/hooks/gate.sh`) that routes WI calls, merges and issue comments through the scripts above and requires a checked brief for long agent messages |

`brief-principles.md` is the user's principles text that every brief cites.
