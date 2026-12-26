#!/usr/bin/env bash
# commit-work.sh <worktree> <commit>...   (12-26) Does each commit pass its own work ledger? The per-commit acceptance asks
# exactly this first; batch 9b kept every new value for its last commit, so 5 cloud runs stopped at once.
#   ok(c) <=> build(c) and test:work(c) pass on Node 26.15.1; the proof is collected/<sha>.work, which gate-brief.sh asks for
#   on every commit that touches product or bench code.
S=$(cd "$(dirname "$0")" && pwd); w=$(cd "$1" && pwd) || exit 2; shift; cd "$w" || exit 2; rc=0; export PATH=$S/nodes/node-v26.15.1-linux-x64/bin:$PATH
for c in "$@"; do c=$(git rev-parse "$c^{commit}") || exit 2; l=$S/led9b/${c:0:9}; mkdir -p "$S/led9b"
  [ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "工作目錄不乾淨"; exit 2; }
  git checkout -q --detach "$c" && pnpm install --frozen-lockfile >/dev/null 2>&1; pnpm build > "$l.build" 2>&1 || { echo "${c:0:9} BUILD FAIL"; rc=1; continue; }
  if TMPDIR=/tmp nice -n 5 node packages/storage/bench/read-paths.bench.mjs 5000 --work --check > "$l.work" 2>&1 </dev/null; then echo "ok $c" > "$S/collected/$c.work"; v=ok; else v=RED; rc=1; fi
  echo "${c:0:9} $v FAIL=$(grep -c '^FAIL' "$l.work") $(git log -1 --format=%s | cut -c1-70)"; done; exit $rc
