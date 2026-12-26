#!/usr/bin/env bash
# gate-when-ready.sh <branch> <base> <tip> <per session>: waits until the storage checks of the tip pass on GitHub, then writes the
# per-commit acceptance briefs in order. Prints one "<name> <brief commit> <n>" line each.
set -u; cd "$(dirname "$0")"; b=$1 base=$2 tip=$3 k=$4; p=${b##*-}
mapfile -t l < <(git -C full-clone rev-list --reverse "$base..$tip"); echo "commits ${#l[@]}"
for t in $(seq 80); do
  r=$(gh api "repos/Ponpon55837/WorkLog.Ai/commits/$tip/check-runs?per_page=100" --jq '[.check_runs[]|select(.name=="Storage (Node 26)" or .name=="Quality (ubuntu-latest, storage)")|.conclusion//"-"]|join(" ")')
  case "$r" in *failure*|*cancelled*) echo "storage red: $r"; exit 1;; "success success") break;; esac; sleep 45; done
[ "$r" = "success success" ] || { echo "timeout: $r"; exit 1; }
for ((i=0,n=1;i<${#l[@]};i+=k,n++)); do c=$(bash gate-brief.sh "$p-$n" "$b" "${l[@]:i:k}" | tail -1); echo "$p-$n $c $(( ${#l[@]}-i<k ? ${#l[@]}-i : k ))"; done
