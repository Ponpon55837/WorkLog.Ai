#!/usr/bin/env bash
# st5-impact.sh <worktree> <old commit>: st5.sh of a tree that differs from an accepted run only in test files of single suites
# (12-29: one line of a server test cost the 40 minutes of the storage suite again).
#   valid(step of the old run) <=> rc=0 there  and  the change touches no file the step reads:
#   a change under tests/<suite>/ is read by that suite and by the static steps (typecheck, lint, format), by nothing else;
#   a change of tests/helpers or apps/server/src (12-29) is read by the whole server suite and, in every other suite, by the
#   test files that import it at any depth (`vitest related`) or name its path; those run again ("<suite>+").
# Any other path (package sources, benches, docs) is refused: run st5.sh. Waits for the old run while it is still going.
exec 8>/tmp/worklog/.heavy.lock; flock -n 8 || { echo "heavy: another heavy run is going, waiting for it"; flock 8; } # one at a time on 4 cores (12-29: two at once reached a load of 19)
S=$(cd "$(dirname "$0")" && pwd); wt=$(cd "$1" && pwd) || exit 2; old=$(git -C "$wt" rev-parse "$2^{commit}") || exit 2
[ -z "$(git -C "$wt" status --porcelain)" ] || { echo "st5-impact: worktree not clean"; exit 2; }
files=$(git -C "$wt" diff --name-only "$old" HEAD); [ -n "$files" ] || exit 2
bad=$(grep -vE '^(tests/(server|mcp|storage)/[^/]+\.test\.ts|tests/helpers/[^/]+\.ts|apps/server/src/.+\.ts)$' <<<"$files"); [ -z "$bad" ] || { echo "st5-impact: run st5.sh, the change is read elsewhere: $bad"; exit 1; }
shared=$(grep -vE '^tests/(server|mcp|storage)/' <<<"$files"); suites=$( { grep -E '^tests/(server|mcp|storage)/' <<<"$files" | cut -d/ -f2; [ -z "$shared" ] || echo server; } | sort -u); tree=$(git -C "$wt" rev-parse 'HEAD^{tree}')
log=$S/st5-$(git -C "$wt" rev-parse --short "$old").log; out=$S/st5-$(git -C "$wt" rev-parse --short HEAD).log; : > "$out"
cd "$wt"; export PATH=$S/nodes/node-v26.15.1-linux-x64/bin:/opt/node-v24.24.0-linux-x64/bin:$PATH
r(){ n=$1; shift; nice -n 10 "$@" > "$S/st5i-$n.log" 2>&1 </dev/null; echo "$n rc=$?" >> "$out"; }
r install pnpm install --prefer-offline --frozen-lockfile; r build pnpm build
r typecheck pnpm typecheck; r lint pnpm lint; r format pnpm format:check
r e2etsc pnpm typecheck:e2e; r unused pnpm check:unused-exports
long=/tmp/st5i-$(printf 'x%.0s' $(seq 39)); mkdir -p "$long"
for s in $suites; do p=packages/storage; [ "$s" = storage ] || p=apps/$s
  TMPDIR=$long r "$s" node node_modules/vitest/vitest.mjs run --root . --maxWorkers=2 --config $p/vitest.config.ts; done
if [ -n "$shared" ]; then
  names=$(sed -E 's|.*/||; s/\.ts$//' <<<"$shared" | paste -sd'|')
  for s in storage mcp desktop-core; do grep -qxF "$s" <<<"$suites" && continue
    p=packages/$s; [ "$s" = mcp ] && p=apps/mcp
    named=$(git grep -lE "$names|apps/server/src" -- "tests/$s" | grep '\.test\.ts$')
    v="node node_modules/vitest/vitest.mjs --root . --maxWorkers=2 --config $p/vitest.config.ts"
    TMPDIR=$long r "$s+related" ${v/vitest.mjs/vitest.mjs related} --run --passWithNoTests $shared
    [ -z "$named" ] || TMPDIR=$long r "$s+named" ${v/vitest.mjs/vitest.mjs run} $named; done; fi
while pgrep -f '[s]t5.sh (w-p3s|w-reg)' >/dev/null; do sleep 10; done
rerun=$(cut -d' ' -f1 "$out" | sort -u); grep 'rc=' "$log" | while read -r n rc; do grep -qxF "$n" <<<"$rerun" || echo "$n $rc (tree of ${old:0:9})"; done >> "$out"
[ "$(git rev-parse 'HEAD^{tree}')" = "$tree" ] || { echo moved; exit 2; }
if [ "$(grep -v '+' "$out" | grep -cE 'rc=0( |$)')" = 13 ] && ! grep -qE 'rc=[^0]' "$out"; then cp "$out" "$S/ci-ready/$tree"; echo "END ok $tree"; else echo "END bad"; cat "$out"; exit 1; fi
