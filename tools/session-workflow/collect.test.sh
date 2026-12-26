#!/usr/bin/env bash
# collect.test.sh: each tool blocks what it is there to block. Synthetic input, real tools.
S=$(cd "$(dirname "$0")" && pwd); cd "$S"; f=0
t() { local w=$1 n=$2; shift 2; "$@" >/tmp/ct.out 2>&1; r=$?; [ $r = "$w" ] && echo "ok $n" || { echo "FAIL $n rc=$r want=$w"; tail -3 /tmp/ct.out; f=1; }; }
send() { python3 -c 'import json,sys;print(json.dumps({"tool_input":{"message":open(sys.argv[1]).read()}}))' "$1" | python3 sent-brief.py; }
B=redesign/prompt-impl-verdict-delivered-2.md; T=$(mktemp -d)
t 0 "原文照送放行" send $B
sed 's/3,000 段/300 段/' $B > $T/a.md; t 2 "改過一個字的任務書擋下" send $T/a.md
(sed "s/^# 任務/# 工作/" $B) > $T/d.md; t 2 "換個標題也繞不過" send $T/d.md
echo "進度如何？" > $T/b.md; t 0 "一般訊息放行" send $T/b.md
printf '\xe6\x82\xa8\n' > $T/c.md; t 2 "一般訊息也過外送檢查" send $T/c.md
t 2 "檢查自己壞掉時擋下" bash -c "echo not-json | python3 sent-brief.py"
t 2 "沒有任務書" bash collect.sh $T/none.md
grep -v '^基準：' $B > $T/prompt-x.md; t 2 "任務書缺基準" bash collect.sh $T/prompt-x.md
W=w-vd; t 2 "測試檔不存在" bash vt.sh $W tests/mcp/none.test.ts
touch $W/zz; t 2 "工作目錄不乾淨" bash vt.sh $W tests/mcp/agent-verdict-read.test.ts; rm $W/zz
t 0 "MCP 與 storage 混跑各用各的設定" bash vt.sh $W tests/mcp/agent-verdict-read.test.ts tests/storage/agent-verdict-read.test.ts
rm -rf $T; exit $f
