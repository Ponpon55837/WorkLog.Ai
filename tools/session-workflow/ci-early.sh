#!/usr/bin/env bash
# ci-early.sh <branch>: runs the four GitHub checks on a branch as it is, before it is collected (12-28: phase 3 met Windows,
# macOS, browser and large-tier failures only when somebody thought of starting them). Records the SHA; closeout-check.sh
# asks for that record of every stack. One start per SHA.
S=$(cd "$(dirname "$0")" && pwd); cd "$S"; b=$1; R=repos/ponpon55837/WorkLog.Ai
sha=$(gh api "$R/git/ref/heads/$b" --jq .object.sha 2>/dev/null | grep -oE '^[0-9a-f]{40}$') || { echo "ci-early: no branch $b" >&2; exit 2; }
grep -q "^$sha" ci-early.tsv 2>/dev/null && { echo "ci-early: already started on $sha"; exit 0; }
# A new start cancels the round before it (12-30: a round lost its Windows storage that way): wait, or say why in FORCE.
run=$(gh api "$R/actions/runs?branch=$b&status=in_progress&per_page=20" --jq '[.workflow_runs[]|select(.event=="workflow_dispatch")|.name]|unique|join(", ")')
[ -z "$run" ] || [ -n "${FORCE:-}" ] || { echo "ci-early: still running on $b: $run; a new start cancels it" >&2; exit 4; }
for w in ci.yml scale-bench.yml scale-bench-l.yml equivalence.yml; do gh api -X POST "$R/actions/workflows/$w/dispatches" -f "ref=$b" >/dev/null || { echo "ci-early: $w not started" >&2; exit 3; }; done
printf '%s\t%s\t%s\n' "$sha" "$b" "$(TZ=Asia/Taipei date '+%m-%d %H:%M')" >> ci-early.tsv; echo "ci-early: started on $sha"
