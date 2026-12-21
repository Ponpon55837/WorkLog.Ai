#!/usr/bin/env bash
# usage: ci-wait.sh <full 40-hex sha> [branch]
# Waits until all check-runs on the SHA complete (at least one exists), then prints a summary.
# v2 (12-19): the check-runs API rejects an abbreviated SHA (422), and v1 then looped forever. Require the full OID
#   and stop on any API error instead of treating it as "still running".
# v4 (12-20): with a branch, also wait until that branch's push workflow runs for the SHA exist and are complete.
#   A SHA pushed to two branches gets two rounds of CI; v3 finished on the first round and missed the
#   integration-branch round (Scale L, red). On completion it clears S/ci-pending/<sha>, which merge-ff.sh v3 requires.
sha=$1; br=$2; S=$(cd "$(dirname "$0")" && pwd)
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "ci-wait: need the full 40-hex SHA (git rev-parse <ref>), got '$sha'" >&2; exit 2; }
# v5 (12-20): a SHA pushed only to the local full-clone is not on GitHub; say so and how to push, instead of 3 API errors.
gh api "repos/Ponpon55837/WorkLog.Ai/commits/$sha" --jq .sha >/dev/null 2>&1 || { echo "ci-wait: $sha is not on GitHub; push with: bash $S/push-stream.sh <worktree> <branch>" >&2; exit 5; }
api() { gh api "repos/Ponpon55837/WorkLog.Ai/commits/$sha/check-runs?per_page=100" "$@"; }
runs() { gh api "repos/Ponpon55837/WorkLog.Ai/actions/runs?head_sha=$sha&event=push&per_page=50" --jq "[.workflow_runs[]|select(.head_branch==\"$br\")]|(length),([.[]|select(.status!=\"completed\")]|length)"; }
sleep 90
while :; do
  for try in 1 2 3; do n=$(api --jq '([.check_runs[]|select(.status!="completed")]|length), (.check_runs|length)') && break; n=; sleep 30; done
  [ -n "$n" ] || { echo "ci-wait: API error 3 times in a row" >&2; exit 3; }
  pending=$(echo "$n" | head -1); total=$(echo "$n" | tail -1)
  ok=1; [ "$total" -gt 0 ] && [ "$pending" = "0" ] || ok=0
  if [ -n "$br" ] && [ $ok = 1 ]; then
    m=$(runs) || { sleep 60; continue; }
    [ "$(echo "$m" | head -1)" -gt 0 ] && [ "$(echo "$m" | tail -1)" = "0" ] || ok=0
  fi
  [ $ok = 1 ] && break
  sleep 120
done
out=$(api --jq '.check_runs[] | "\(.conclusion) \(.name) \(.id)"' | sort)
echo "$out"
echo "--- counts:"; echo "$out" | awk '{print $1}' | sort | uniq -c
[ -n "$br" ] && rm -f "$S/ci-pending/$sha" && echo "ci-wait: cleared pending marker for $br round"
exit 0
