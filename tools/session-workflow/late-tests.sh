#!/usr/bin/env bash
# late-tests.sh <worktree> <base> [tip]      (12-26: two cloud runs of an hour each found the same thing)
# A commit that changes behaviour and leaves a test for a later commit to follow is red on its own. For commits c1..cn:
#   T(ci) = test files a later cj changes that exist at ci;   green(range) <=> for all i < n: T(ci) passes at ci
# T is where that mistake can show, so this is seconds of tests for each commit instead of its whole acceptance; it does not
# replace the acceptance. Run it before a batch is pushed. Output: one line per commit; exit 1 when one is red.
S=$(cd "$(dirname "$0")" && pwd); wt=$(cd "$1" && pwd) || exit 2; base=$2; tip=$(git -C "$wt" rev-parse "${3:-HEAD}") || exit 2
export PATH=$S/nodes/node-v26.15.1-linux-x64/bin:$PATH; cd "$wt"
[ -z "$(git status --porcelain)" ] || { echo "late-tests: 工作目錄不乾淨" >&2; exit 2; }
mapfile -t cs < <(git rev-list --reverse "$base..$tip"); [ ${#cs[@]} -gt 0 ] || { echo "late-tests: 範圍是空的" >&2; exit 2; }
[ -d node_modules ] || pnpm install --frozen-lockfile > /dev/null 2>&1 || { echo "late-tests: 裝不起來" >&2; exit 2; }
rc=0; for ((i=0;i<${#cs[@]}-1;i++)); do c=${cs[$i]}
  mapfile -t t < <(git diff-tree --no-commit-id --name-only -r --stdin < <(printf '%s\n' "${cs[@]:$((i+1))}") | grep -E '^tests/(storage|mcp|server|scripts|core|schema|shared|redesign)/.*\.test\.ts$' | sort -u | while read -r f; do git cat-file -e "$c:$f" 2>/dev/null && echo "$f"; done)
  [ ${#t[@]} -gt 0 ] || { echo "ok ${c:0:9} 沒有"; continue; }
  git checkout -q --detach "$c" && pnpm build > /tmp/late-b.log 2>&1 || { echo "RED ${c:0:9} 建置失敗"; rc=1; continue; }
  if out=$(bash "$S/vt.sh" "$wt" "${t[@]}" 2>&1); then echo "ok ${c:0:9} ${#t[@]} 檔"; else rc=1; echo "RED ${c:0:9} $(git log -1 --format=%s "$c" | cut -c1-70)"; grep -E '^(failed|not loaded)' <<<"$out" | cut -c1-220; fi
done; git checkout -q --detach "$tip"; exit $rc
