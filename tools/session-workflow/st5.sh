#!/usr/bin/env bash
# st5.sh <worktree>: what CI runs on a stack, before it is pushed for full CI. st4 plus the whole storage, server and MCP
# suites under a temporary folder as long as macOS's (12-26: two fixtures ran out of answer room only there, and a storage
# suite nobody had run here turned Storage (Node 26) red). All green => ci-ready/<tree>, which push-stream.sh asks for.
exec 8>/tmp/worklog/.heavy.lock; flock -n 8 || { echo "heavy: another heavy run is going, waiting for it"; flock 8; } # one at a time on 4 cores (12-29: two at once reached a load of 19)
S=$(cd "$(dirname "$0")" && pwd); wt=$(cd "$1" && pwd) || exit 2
bash "$S/wt-busy.sh" "$wt" || { echo "st5: another run is using this worktree"; exit 2; }
[ -z "$(git -C "$wt" status --porcelain)" ] || { echo "st5: worktree not clean"; exit 2; }
tree=$(git -C "$wt" rev-parse 'HEAD^{tree}'); out=$S/st5-$(git -C "$wt" rev-parse --short HEAD).log
long=/tmp/st5-$(printf 'x%.0s' $(seq 40)); mkdir -p "$long" "$S/ci-ready"
bash "$S/st4.sh" "$wt" > "$out" 2>&1
cd "$wt"; export PATH=$PWD/../nodes/node-v26.15.1-linux-x64/bin:/opt/node-v24.24.0-linux-x64/bin:$PATH
t(){ n=$1; shift; TMPDIR=$long nice -n 10 "$@" > "$S/st5-$n.log" 2>&1 </dev/null; echo "$n rc=$?" >> "$out"; }
v="node node_modules/vitest/vitest.mjs run --root . --maxWorkers=2 --config"
# sqlite-timing.test.ts cannot find tsx/esm in these linked worktrees; CI runs it.
t storage $v packages/storage/vitest.config.ts --exclude tests/storage/sqlite-timing.test.ts & t mcp $v apps/mcp/vitest.config.ts; t server $v apps/server/vitest.config.ts; wait
rm -rf /tmp/st5-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
[ "$(git rev-parse 'HEAD^{tree}')" = "$tree" ] || { echo "st5: worktree moved" | tee -a "$out"; exit 2; }
if [ "$(grep -c 'rc=0$' "$out")" = 13 ] && ! grep -q 'rc=[^0]' "$out"; then cp "$out" "$S/ci-ready/$tree"; echo "END ok $tree"; else echo "END bad"; grep 'rc=[^0]' "$out"; exit 1; fi
