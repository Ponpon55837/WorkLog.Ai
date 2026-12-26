#!/usr/bin/env bash
S=$(cd "$(dirname "$0")" && pwd); T=$(mktemp -d); trap 'rm -rf "$T"' EXIT; export R=$T/r INT=int; n=0
git init -q -b int $T/r; cd $T/r; git config user.email t@t; git config user.name t; mkdir -p tests packages/storage/src packages/storage/bench docs/decisions; echo 1 > tests/a.test.ts; echo 1 > packages/storage/src/a.ts; echo 1 > packages/storage/bench/work-baseline.json
git add -A; git commit -qm b
r() { want=$1; name=$2; shift 2; git checkout -q -B rg int; eval "$1"; git add -A; git commit -qm x; (cd $T/r && bash $S/cloud-intake.sh --range int rg >/dev/null 2>&1); rc=$?; git checkout -q int; [ $rc = $want ] && echo "ok   $name" || { echo "FAIL $name rc=$rc"; n=$((n+1)); }; }
r 0 "範圍：改產品不靠這裡擋（由驗收與人讀）" 'echo 9 > packages/storage/src/a.ts'
r 5 "範圍：改登記值沒核准擋下" 'echo 9 > packages/storage/bench/work-baseline.json'
r 5 "範圍：掛統籌編號改登記值一樣擋下" 'echo 8 > packages/storage/bench/work-baseline.json; git commit -qam "x

Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE"; echo 1 > note.md'
r 5 "範圍：刪測試沒讀過擋下" 'git rm -q tests/a.test.ts'
r 0 "範圍：改測試可以" 'echo 9 > tests/a.test.ts'
(cd $T/r && bash $S/cloud-intake.sh --range int nosuch >/dev/null 2>&1); [ $? = 4 ] && echo "ok   範圍：讀不到提交時擋下" || { echo "FAIL 讀不到提交"; n=$((n+1)); }
echo "$n failure(s)"; exit $n
