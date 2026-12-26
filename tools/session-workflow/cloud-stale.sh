#!/usr/bin/env bash
# cloud-stale.sh [minutes]   (12-26) Work that was sent but never started: on 12-26 a session waited 90 minutes for a yes
# nobody saw, while the plan said it was running. cloud-branches.tsv has one line per dispatch: session, branch, the
# branch's SHA at dispatch ("-" where it did not exist), dispatch time (epoch).
#   stale(d) <=> its session is still open, SHA(branch) = the SHA at dispatch, and it was sent more than <minutes> ago
# A stale one is not proof of anything: look at its events. add <session> <branch>  records a dispatch.
S=$(cd "$(dirname "$0")" && pwd); cd "$S"; f=cloud-branches.tsv; touch $f
sha() { gh api "repos/Ponpon55837/WorkLog.Ai/git/ref/heads/$1" --jq .object.sha 2>/dev/null | grep -oE '^[0-9a-f]{40}$' || echo -; }
if [ "$1" = add ]; then printf '%s\t%s\t%s\t%s\n' "$2" "$3" "$(sha "$3")" "${4:-$(date +%s)}" >> $f; exit; fi
m=${1:-45}; now=$(date +%s); bad=0
for o in cloud-open/session_*; do s=${o##*/}; l=$(grep "^$s	" $f | tail -1); [ -n "$l" ] || { echo "沒登記分支：$s $(cat "$o")"; continue; }
  IFS=$'\t' read -r _ b was at <<<"$l"; [ "$b" = none ] && continue; age=$(( (now-at)/60 ))
  [ "$(sha "$b")" = "$was" ] && [ $age -ge "$m" ] && { echo "派出 $age 分鐘還沒有推過：$(cat "$o")（$b）"; bad=1; }; done
exit $bad
