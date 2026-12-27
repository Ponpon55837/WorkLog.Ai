#!/usr/bin/env bash
# mkq.sh <key> <task> <recall words> <knowledge words> [path]...: the three WI lookups a brief needs, saved as wi-q/q-<key>-{ctx,rec,kn}.out
cd "$(dirname "$0")"; python3 -I - "$@" <<'E'
import json,sys
k,task,q,kw,*paths=sys.argv[1:]; R="/home/user/WorkLog.Ai"
for n,op,a in ((f"q-{k}-ctx","work_get_context",{"projectRoot":R,"task":task,"paths":paths}),(f"q-{k}-rec","work_recall",{"projectRoot":R,"q":q}),(f"q-{k}-kn","work_search_knowledge",{"projectRoot":R,"q":kw,"limit":8})):
    json.dump({"cmd":"call","tool":"work_read","arguments":{"operation":op,"arguments":a}},open(f"wi-q/{n}.json","w"),ensure_ascii=False)
E
for t in ctx rec kn; do bash wi-send.sh wi-q/q-$1-$t.json > wi-q/q-$1-$t.out 2>&1; done; wc -c wi-q/q-$1-*.out | head -3
