#!/usr/bin/env bash
# vt.sh <worktree> <test file>...      (12-26, user: 「你會弄錯的 看能不能用程式協助而不是靠記憶」)
# Runs test files under the config their package tests with, so nobody picks it by hand; keeps the proof by commit.
#   config(tests/D/...) = the --config of the "test" script of packages/D or apps/D, none if it has none;
#   redesign -> storage; scripts, stress -> tests/D's own.
#   Node 26 by default: the step ceilings skip themselves on 24, so a pass there said nothing about them.
#   pass <=> clean worktree, every group exits 0, and files run = files asked for (one that did not load is not a pass)
S=$(cd "$(dirname "$0")" && pwd); wt=$(cd "$1" && pwd) || exit 2; shift; cd "$wt" || exit 2
[ $# -gt 0 ] || { echo "vt: 沒有指定測試檔"; exit 2; }
mapfile -t uniq < <(printf '%s\n' "$@" | sort -u); set -- "${uniq[@]}"   # 12-27: overlapping globs named 4 files twice and an all-green run read as FAIL
[ -z "$(git status --porcelain)" ] || { echo "vt: 工作目錄不乾淨，結果不能算在這個提交上"; exit 2; }
# 12-26: four large runs at once on 4 cores turned 15 tests red by their time limits; alone the first of them passed whole.
#   |files| > 20 => one at a time (each run already uses every core). A small run does not wait.
[ $# -le 20 ] || { exec 9> "$S/.vt-large.lock"; flock -n 9 || { echo "vt: 等另一份大測試跑完" >&2; flock 9; }; }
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
# 12-26: started through pnpm's launcher, as CI does: it sets NODE_PATH, and without it a test that resolves an undeclared package fails here only.
rc=0; for c in "${!group[@]}"; do
  read -ra fs <<<"${group[$c]}"; o=$(mktemp); a=(); [ "$c" = - ] || a=(--config "$c")
  nice -n 5 node_modules/.bin/vitest run --root . "${a[@]}" --disableConsoleIntercept --reporter=default --reporter=json --outputFile="$o" "${fs[@]}" > "$o.log" 2>&1 </dev/null; r=$?
  ran=$(jq '[.testResults[]|select(.assertionResults|length>0)]|length' "$o" 2>/dev/null || echo 0); n=$(jq .numPassedTests "$o" 2>/dev/null || echo 0); bad=$(jq '.numFailedTests+.numPendingTests' "$o" 2>/dev/null || echo '?')
  if [ $r = 0 ] && [ "$ran" = "${#fs[@]}" ]; then v=ok; else v=FAIL; rc=1; tail -30 "$o.log"
    # 12-26: four files failed and the kept 30 lines named one; every failed test is named, with the first line of why.
    jq -r '.testResults[]|.name as $f|(.assertionResults[]|select(.status=="failed")|"failed: \($f|sub(".*/tests/";"tests/")) > \(.title) | \(.failureMessages[0]//""|split("\n")[0])"), (select((.assertionResults|length)==0)|"not loaded: \(.name)")' "$o"; fi
  echo "$v node=$(node -v) config=$c files=$ran/${#fs[@]} passed=$n failed_or_skipped=$bad | ${fs[*]}" | tee -a "$ev"; rm -f "$o" "$o.log"
done
# 12-27: Node 24 has no VM step count, so a step assertion without vmStepsAvailable() is red there only; four of them
# reached the last run of phase 2 and a fifth the next branch. A file that reads vmSteps also runs on Node 24.
if [ -z "${NODE:-}" ]; then mapfile -t steps < <(grep -lE 'vmSteps|withReadProbe' "$@")
  [ ${#steps[@]} = 0 ] || { exec 9>&-; NODE=v24.24.0 bash "$S/vt.sh" "$wt" "${steps[@]}" || rc=1; }; fi
exit $rc
