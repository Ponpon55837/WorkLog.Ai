#!/bin/bash
# Measures the named registers on HEAD, writes ../register-draft.md and prints what moved. Needs Node 26 and python3.
#   remeasure.sh all | [build] [work] [scale] [cs] [eq] [bytes]
# The logs stay in $REMEASURE_OUT, so later runs measure only the named parts; a new directory needs "all" once (about 7 minutes).
here=$(cd "$(dirname "$0")" && pwd); cd "$here/../../../.." || exit 1
out=${REMEASURE_OUT:-${TMPDIR:-/tmp}/wi-remeasure}; draft=docs/experiments/p4-stack-3/register-draft.md
sha=$(git rev-parse HEAD); [ -z "$(git status --porcelain -- packages apps tests)" ] || { echo "product tree not clean"; exit 1; }
parts=" $* "; [ "$parts" = " all " ] && parts=" build work scale cs eq bytes "
has() { [[ $parts == *" $1 "* ]]; }
mkdir -p "$out"; before=$(mktemp); cp $draft "$before" 2>/dev/null
mark() { python3 -c 'import json,os,sys
f,k,v=sys.argv[1:]; d=json.load(open(f)) if os.path.exists(f) else {}
d[k]=v; json.dump(d,open(f,"w"))' "$out/measured-at.json" "$1" "$2"; }
run() { local t=$SECONDS; "${@:2}" > "$out/$1.log" 2>&1; echo "$1 rc=$? $((SECONDS-t))s"; mark "$1" "$sha"; }
has build && { pnpm run build > "$out/build.log" 2>&1 || { echo "build failed, see $out/build.log"; exit 1; }; echo built; }
has work && run work pnpm exec node packages/storage/bench/read-paths.bench.mjs 5000 --work --check
has scale && run scale env WI_REQUIRE_VM_STEPS=1 timeout 1500 pnpm run test:performance:scale --tier=S,M
# The sizes at L need only the seeded database, so one case is enough; --check wants S beside it.
has scale && run scale-l env WI_REQUIRE_VM_STEPS=1 timeout 1500 pnpm run test:performance:scale --tier=S,L --case=session.detail
has cs && { run cs node packages/storage/bench/call-sites.mjs; node "$here/site-origins.mjs" 036b0724c > "$out/origins.tsv" || exit 1; }
has eq && run eq node packages/storage/bench/equivalence/run.mjs --check --tier=S
if has bytes; then n=$(node "$here/bytes.mjs") || exit 1; mark bytesNow "$n"; mark room $((4450000-n)); echo "bytes $n"; fi
mark last "$sha"; python3 "$here/table.py" "$out" || exit 1
cp "$out/register-draft.md" $draft; pnpm exec prettier --write $draft > /dev/null
diff "$before" $draft > "$out/moved.txt"; echo "moved lines: $(wc -l < "$out/moved.txt") (see $out/moved.txt)"; rm "$before"
