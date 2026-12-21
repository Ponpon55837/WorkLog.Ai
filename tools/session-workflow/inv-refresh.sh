#!/usr/bin/env bash
# inv-refresh.sh <inventory.md> <worktree>: re-run an inventory's queries at the worktree's HEAD.
# An inventory is a query, not a snapshot (12-21): it names its base SHA in a line `基準：<40-hex>` and keeps its rows in a
# fenced block opened by ```inv, one row per line: `<ID>\t<expected count>\t<shell command run at the worktree root>`.
# For each row the output count (lines of stdout) is compared with the expected one; the files the inventory names that
# changed between base and HEAD are listed. Writes <inventory>.refresh.out, which check-brief v12 reads: it must name the
# worktree and a HEAD equal to that worktree's HEAD at dispatch, and every row marked CHANGED must be answered in the brief.
set -u
inv=$1; wt=$(cd "$2" && pwd) || exit 2
base=$(grep -oE "基準：[0-9a-f]{40}" "$inv" | head -1 | grep -oE "[0-9a-f]{40}")
[ -n "$base" ] || { echo "inv-refresh: $inv has no 基準：<40-hex SHA> line" >&2; exit 2; }
head=$(git -C "$wt" rev-parse HEAD)
git -C "$wt" cat-file -e "$base^{commit}" 2>/dev/null || { echo "inv-refresh: base $base is not in $wt" >&2; exit 2; }
rows=$(awk '/^```inv/{f=1;next} /^```/{f=0} f && NF' "$inv")
# v2 (12-21): a row that names a fixed commit reads the past and stays SAME forever; it must read HEAD (or the work tree).
pinned=$(printf '%s\n' "$rows" | while IFS=$'\t' read -r pid pw pc; do printf '%s' "$pc" | grep -qE '(^|[^0-9a-zA-Z])[0-9a-f]{7,40}([^0-9a-zA-Z]|$)' && echo "$pid"; done)
[ -z "$pinned" ] || { echo "inv-refresh: rows pin a commit instead of HEAD, so they can never change: $(echo $pinned)" >&2; exit 3; }
[ -n "$rows" ] || { echo "inv-refresh: $inv has no \`\`\`inv rows" >&2; exit 2; }
out="${inv%.md}.refresh.out"; changed=0; total=0
{
  echo "worktree: $wt"; echo "base: $base"; echo "head: $head"; echo "at: $(date -u +%FT%TZ)"
  while IFS=$'\t' read -r id want cmd; do
    total=$((total+1))
    got=$(cd "$wt" && bash -c "$cmd" 2>/dev/null | wc -l | tr -d ' ')
    if [ "$got" = "$want" ]; then echo "SAME    $id $got"; else echo "CHANGED $id $want -> $got"; changed=$((changed+1)); fi
  done <<< "$rows"
  echo "files changed base..head that the inventory names:"
  names=$(grep -oE "[A-Za-z0-9_./-]+\.(ts|mts|mjs|js|json|sql|vue|sh|md)" "$inv" | sort -u)
  for f in $(git -C "$wt" diff --name-only "$base" "$head"); do
    for n in $names; do case "$f" in *"$n") echo "  $f"; break;; esac; done
  done
  echo "rows: $total, changed: $changed"
} > "$out"
cat "$out"
