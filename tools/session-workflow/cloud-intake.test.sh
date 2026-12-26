#!/usr/bin/env bash
S=$(cd "$(dirname "$0")" && pwd); T=$(mktemp -d); trap 'rm -rf "$T"' EXIT; export R=$T/r INT=int; n=0
git init -q -b int $T/r; cd $T/r; git config user.email t@t; git config user.name t; mkdir -p tests packages/storage/src packages/storage/bench docs/decisions; echo 1 > tests/a.test.ts; echo 1 > packages/storage/src/a.ts; echo 1 > packages/storage/bench/work-baseline.json
mkdir -p tests/helpers tests/storage/fixtures; git -C "${SRC:-$S/full-clone}" show 4d9dc2cf:tests/helpers/query-contract-scan.ts > tests/helpers/query-contract-scan.ts; echo '{"type":"module"}' > package.json
echo 'const q = "SELECT * FROM a";' > packages/storage/src/a.ts; echo '{"packages/storage/src/a.ts":{"selectStar":{"count":2,"reason":"x"}}}' > tests/storage/fixtures/query-contract-allowlist.json
git add -A; git commit -qm b
git clone -q $T/r $T/c; echo "${SRC:-$S/full-clone}/.git/objects" > $T/c/.git/objects/info/alternates # outbound-check wants the public base
t() { want=$1; name=$2; br=$3; shift 3; git checkout -q -B "$br" int; for cmd in "$@"; do eval "$cmd"; git add -A; git commit -qm x; done; git checkout -q int; out=$(bash $S/cloud-intake.sh "$br" $T/c 2>&1); rc=$?; if [ $rc = $want ] && { [ -z "$see" ] || grep -q "$see" <<<"$out"; }; then echo "ok   $name"; else echo "FAIL $name rc=$rc"; echo "$out"; n=$((n+1)); fi; }
C=claude/ci-reliability; E=claude/exp-agent-behavior
t 0 "測試檔可改" $C 'echo 2 > tests/a.test.ts'
t 5 "產品程式擋下" $C 'echo 2 > packages/storage/src/a.ts'
t 5 "改了又還原也擋下" $C 'echo 2 > packages/storage/src/a.ts' 'echo 1 > packages/storage/src/a.ts'
t 5 "基準檔擋下" $C 'echo 2 > packages/storage/bench/work-baseline.json'
t 5 "刪測試擋下" $C 'rm tests/a.test.ts'
t 5 "把測試改名成非測試擋下" $C 'git mv tests/a.test.ts tests/a.ts'
see=人工確認 t 0 "新增 skip 會列出" $C 'echo "it.skip(1)" > tests/a.test.ts'
t 0 "實驗文件可改" $E 'echo 2 > docs/decisions/x.md'
t 5 "實驗分支動測試擋下" $E 'echo 2 > tests/a.test.ts'
see=主會話要補 t 0 "清單數字下降只提醒" $C 'echo 2 > tests/a.test.ts'
t 4 "沒有新 commit" $E
t 2 "未登記分支" other 'echo 2 > tests/a.test.ts'
git checkout -q int; echo 'const q = "SELECT * FROM a", r = "SELECT * FROM b", u = "SELECT * FROM c";' > packages/storage/src/a.ts; git add -A; git commit -qm up
see=上升 t 5 "清單數字上升擋下" $C 'echo 2 > tests/a.test.ts'
r() { want=$1; name=$2; shift 2; git checkout -q -B rg int; eval "$1"; git add -A; git commit -qm x; (cd $T/r && bash $S/cloud-intake.sh --range int rg >/dev/null 2>&1); rc=$?; git checkout -q int; [ $rc = $want ] && echo "ok   $name" || { echo "FAIL $name rc=$rc"; n=$((n+1)); }; }
r 0 "範圍：改產品不靠這裡擋（由驗收與人讀）" 'echo 9 > packages/storage/src/a.ts'
r 5 "範圍：改登記值沒核准擋下" 'echo 9 > packages/storage/bench/work-baseline.json'
r 5 "範圍：掛統籌編號改登記值一樣擋下" 'echo 8 > packages/storage/bench/work-baseline.json; git commit -qam "x

Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE"; echo 1 > note.md'
r 5 "範圍：刪測試沒讀過擋下" 'git rm -q tests/a.test.ts'
r 0 "範圍：改測試可以" 'echo 9 > tests/a.test.ts'
echo "$n failure(s)"; exit $n
