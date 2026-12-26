#!/usr/bin/env bash
# vt.sh <worktree> <test file>...      (12-26, user: 「你會弄錯的 看能不能用程式協助而不是靠記憶」)
# Runs test files under the config their package tests with, so nobody picks it by hand; keeps the proof by commit.
#   config(tests/D/...) = the --config of the "test" script of packages/D or apps/D, none if it has none;
#   redesign -> storage; scripts, stress -> tests/D's own.
#   Node 26 by default: the step ceilings skip themselves on 24, so a pass there said nothing about them.
#   pass <=> clean worktree, every group exits 0, and files run = files asked for (one that did not load is not a pass)
S=$(cd "$(dirname "$0")" && pwd); wt=$(cd "$1" && pwd) || exit 2; shift; cd "$wt" || exit 2
[ $# -gt 0 ] || { echo "vt: 沒有指定測試檔"; exit 2; }
[ -z "$(git status --porcelain)" ] || { echo "vt: 工作目錄不乾淨，結果不能算在這個提交上"; exit 2; }
sha=$(git rev-parse HEAD); mkdir -p "$S/collected"; ev=$S/collected/$sha.tests; export PATH=$S/nodes/node-${NODE:-v26.15.1}-linux-x64/bin:$PATH
declare -A group; for f in "$@"; do
  [ -f "$f" ] || { echo "vt: 沒有這個檔：$f"; exit 2; }
  d=$(cut -d/ -f2 <<<"$f"); case $d in
    scripts|stress) c=tests/$d/vitest.config.ts ;;
    *) p=$d; [ "$d" = redesign ] && p=storage
       j=$(ls packages/$p/package.json apps/$p/package.json 2>/dev/null | head -1); [ -n "$j" ] || { echo "vt: 不知道 $f 用哪個設定"; exit 2; }
       c=$(jq -r '.scripts.test // ""' "$j" | grep -oE -- '--config [^ ]+' | cut -d' ' -f2); [ -n "$c" ] || c=- ;;
  esac; group[$c]+="$f "
done
rc=0; for c in "${!group[@]}"; do
  read -ra fs <<<"${group[$c]}"; o=$(mktemp); a=(); [ "$c" = - ] || a=(--config "$c")
  nice -n 5 node node_modules/vitest/vitest.mjs run --root . "${a[@]}" --disableConsoleIntercept --reporter=default --reporter=json --outputFile="$o" "${fs[@]}" > "$o.log" 2>&1 </dev/null; r=$?
  ran=$(jq '[.testResults[]|select(.assertionResults|length>0)]|length' "$o" 2>/dev/null || echo 0); n=$(jq .numPassedTests "$o" 2>/dev/null || echo 0); bad=$(jq '.numFailedTests+.numPendingTests' "$o" 2>/dev/null || echo '?')
  if [ $r = 0 ] && [ "$ran" = "${#fs[@]}" ]; then v=ok; else v=FAIL; rc=1; tail -30 "$o.log"; fi
  echo "$v node=$(node -v) config=$c files=$ran/${#fs[@]} passed=$n failed_or_skipped=$bad | ${fs[*]}" | tee -a "$ev"; rm -f "$o" "$o.log"
done; exit $rc
