#!/usr/bin/env bash
# push-stream.sh <worktree> <branch> [full sha]: push a stream worktree's HEAD all the way to GitHub and prove it arrived.
# Worktrees under S/ have the local full-clone as origin, so `git push origin` there stops at full-clone (12-20: 9922d4f1
# looked pushed by ls-remote while GitHub still held 87e4e2ea). This pushes both hops and checks GitHub's branch head.
set -u
S=$(cd "$(dirname "$0")" && pwd); wt=$1; br=$2
sha=$(git -C "$wt" rev-parse HEAD) || exit 2
# v2 (12-22): an accepted commit can be pushed while later ones are still being written; it must be an ancestor of HEAD.
if [ -n "${3:-}" ]; then
  [[ "$3" =~ ^[0-9a-f]{40}$ ]] && git -C "$wt" merge-base --is-ancestor "$3" "$sha" || { echo "push-stream: $3 is not a full SHA behind HEAD" >&2; exit 2; }
  sha=$3
fi
# v3 (12-24): what must stay local, model names and other projects' names are stopped here, before either hop.
python3 "$S/outbound-check.py" commits "$wt" "$sha" || { echo "push-stream: outbound-check refused" >&2; exit 5; }
# v7 (12-30): a spec or a brief that decides a rule of import or order names a model that was run here.
if [ "$br" = claude/exit-gate-scripts ]; then
  for f in $(git -C "$wt" diff --name-only --diff-filter=AM "origin/$br" "$sha" -- tools/session-workflow/briefs 2>/dev/null); do
    # v8 (12-30): the whole text of each file, data files too; the check by commit let model names in a .jsonl through.
    t=$(mktemp); git -C "$wt" show "$sha:$f" > "$t"; bad=$(python3 "$S/outbound-check.py" text "$t" 2>&1); rc=$?; rm -f "$t"
    [ $rc = 0 ] && [ -z "$bad" ] || { echo "push-stream: $f：$(printf %s "$bad" | cut -d' ' -f2- | sort -u | head -3)" >&2; exit 5; }
    case $f in *.png|*.jpg|*.webp) continue ;; esac
    out=$(git -C "$wt" show "$sha:$f" | bash "$S/rule-check.sh" text - "$f") || { echo "push-stream: $f：$out" >&2; exit 8; }; done
fi
# v9 (12-31): a picture in any pushed commit of ours passes only once I looked at it (images-seen.tsv); no crash passes as a yes.
for c in $(git -C "$wt" rev-list "$sha" --not --remotes 2>/dev/null); do for f in $(git -C "$wt" diff-tree --no-commit-id --name-only -r --diff-filter=AM "$c" -- '*.png' '*.jpg' '*.webp' '*.gif' '*.pdf'); do
  t=$(mktemp); git -C "$wt" show "$c:$f" > "$t"; python3 "$S/outbound-check.py" text "$t" >/dev/null 2>&1; rc=$?; rm -f "$t"; [ $rc = 0 ] || { echo "push-stream: $f 還沒看過（images-seen.tsv）" >&2; exit 5; }; done; done
# v4 (12-26): a branch that starts full CI needs st5.sh green on the same tree.
case $br in claude/backend-redesign-1.8-*)
  [ -s "$S/ci-ready/$(git -C "$wt" rev-parse "$sha^{tree}")" ] || { echo "push-stream: run st5.sh on this tree first" >&2; exit 6; };;
esac
git -C "$wt" push -q origin "$sha:refs/heads/$br" || { echo "push-stream: hop 1 (worktree -> full-clone) failed" >&2; exit 3; }
for i in 1 2 3 4; do git -C "$S/full-clone" push -q origin "$sha:refs/heads/$br" && break; sleep $((i*5)); done
for i in 1 2 3; do
  got=$(gh api "repos/ponpon55837/worklog.ai/branches/$(printf %s "$br" | sed 's|/|%2F|g')" --jq .commit.sha 2>/dev/null)
  [ "$got" = "$sha" ] && { echo "push-stream: GitHub $br = $sha"; ok=1; break; }; sleep 5; done
# v5 (12-26): a batch branch's push skips tier L (only the integration branch or a [scale-l] title runs it), and the
# approval table needs those numbers, so it is dispatched here.
if [ -n "${ok:-}" ]; then
  # v6 (12-26): the push runs tier L itself when the head commit's title holds [scale-l] (scale-bench-l.yml, job switch);
  # dispatching it again ran two 70-minute jobs side by side, and one was cut off at its time limit.
  title=$(git -C "$wt" log -1 --format=%s "$sha")
  case $br:$title in *"[scale-l]"*) echo "push-stream: the push itself runs tier L" ;; claude/backend-redesign-1.8-*)
    gh api -X POST repos/Ponpon55837/WorkLog.Ai/actions/workflows/scale-bench-l.yml/dispatches -f "ref=$br" && echo "push-stream: tier L dispatched on $br" || { echo "push-stream: pushed, but tier L was NOT dispatched" >&2; exit 7; };;
  esac
  exit 0
fi
echo "push-stream: GitHub $br is ${got:-unreadable}, not $sha" >&2; exit 4
