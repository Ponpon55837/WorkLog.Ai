#!/bin/sh
# 等價比對與錯版，分片同時跑（四核心約一分半）。用法：sh run-all.sh <工作資料夾>；量測另見 README。
here=$(dirname "$0")
out=$1
mkdir -p "$out/logs"
pids=""
run() {
  log=$1
  shift
  timeout 280 node --no-warnings "$here/equivalence.mjs" "$out" "$@" > "$out/logs/$log.txt" 2>&1 &
  pids="$pids $!"
}
finish() {
  for pid in $pids; do wait "$pid" || status=1; done
  pids=""
}
status=0
for seed in 1 2 3 4; do run "plain-$seed" --kind=plain --seed="$seed"; done
finish
for seed in 1 2 3 4; do run "odd-$seed" --kind=odd --seed="$seed"; done
finish
for seed in 1 2; do run "mutants-$seed" --part=mutants --seed="$seed" --queries=200; done
finish
cat "$out"/logs/*.txt
exit $status
