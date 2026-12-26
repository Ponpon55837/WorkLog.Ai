#!/usr/bin/env bash
# gate-brief.sh <name> <branch> <full sha>...: writes, checks, commits and pushes the acceptance brief of these commits; prints the brief's commit.
set -eu; cd "$(dirname "$0")"; n=$1 b=$2; shift 2
# 12-25: two batch-5 rounds were stopped hours in by reds that the 20-minute checks on GitHub had already shown. Acceptance
# starts only after the branch tip's storage checks passed there.
tip=$(gh api "repos/Ponpon55837/WorkLog.Ai/branches/$b" --jq .commit.sha)
# 12-26: the third job was dropped from ci.yml (it repeated the Quality legs), so it counts only where the run still has it.
bad=$(gh api "repos/Ponpon55837/WorkLog.Ai/commits/$tip/check-runs?per_page=100" --jq '[.check_runs[]|{name,conclusion}] as $r | ["Storage (Node 26)","Quality (ubuntu-latest, storage)","Storage, server, MCP (Node 24.24.0)"][] as $n | select(($n!="Storage, server, MCP (Node 24.24.0)") or any($r[];.name==$n)) | select(any($r[];.name==$n and .conclusion=="success")|not) | $n')
[ -z "$bad" ] || { echo "gate-brief: $b ($tip) 的儲存層檢查還沒全過（$bad），先不派驗收" >&2; exit 1; }
# 12-26: the preflight judges a whole stack (its ledgers are final only at the tip), so it runs on the branch tip and nowhere else;
# and each commit must pass its own work ledger before anyone is sent to accept it (commit-work.sh leaves the proof).
for c in "$@"; do git -C full-clone diff --quiet "$c^" "$c" -- packages apps || [ -s "collected/$c.work" ] || { echo "gate-brief: ${c:0:9} 還沒有自己的讀取登記檢查，先跑 commit-work.sh" >&2; exit 1; }; done
python3 - "$n" "$b" "$tip" "$@" <<'P'
import sys,re
n,b,tip,*l=sys.argv[1:]; assert l and all(re.fullmatch('[0-9a-f]{40}',s) for s in l)
t=open('redesign/prompt-gate-cloud-p2-r7-2.md').read()
t=t.replace('94a31e48b9512552047929551e035d8a4cb28396',tip)
t=re.sub(r'(## 要驗收的提交（照順序）\n)(- `[0-9a-f]{40}`\n)+',lambda m:m[1]+''.join(f'- `{s}`\n' for s in l),t)
t=t.replace('p2-r7-2',n).replace('claude/exit-p2-r7',b); open(f'redesign/prompt-gate-cloud-{n}.md','w').write(t)
P
bash check-brief.sh "$PWD/redesign/prompt-gate-cloud-$n.md" >&2; cp "redesign/prompt-gate-cloud-$n.md" "w-gs/tools/gate-cloud/brief-$n.md"
cd w-gs; git add tools; git commit -qm "Gate brief $n

Co-Authored-By: Claude Code <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE"
bash ../push-stream.sh "$PWD" claude/exit-gate-scripts "$(git rev-parse HEAD)" </dev/null >&2; git rev-parse HEAD
