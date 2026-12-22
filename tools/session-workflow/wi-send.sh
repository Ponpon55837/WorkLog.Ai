#!/usr/bin/env bash
# usage: wi-send.sh <payload.json> — sends a WI call through the local broker, refusing a finalize whose
# git.commitSha is not a full OID or that lacks changedFiles (both happened by hand on 12-19).
p=$1; S=$(dirname "$0")
python3 - "$p" <<'PY' || exit 1
import json,re,sys
d=json.load(open(sys.argv[1])); a=d.get("arguments",{}); op=a.get("operation"); x=a.get("arguments",{})
if op=="work_finalize_session":
    sha=(x.get("git") or {}).get("commitSha")
    if sha is not None and not re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}",sha): sys.exit(f"擋：git.commitSha 不是完整 OID：{sha}")
    if "changedFiles" not in x: sys.exit("擋：缺 changedFiles")
PY
[ -S "$S/real/broker.sock" ] || { echo "broker 沒在跑：cd $S/real && nohup node broker.mjs $S/real >> broker.log 2>&1 &" >&2; exit 2; }
# v2 (12-20): a socket left by a dead broker passes -S, then fails with ECONNREFUSED; say how to restart instead.
out=$(node "$S/wi/call.js" "$S/real/broker.sock" < "$p" 2>&1); rc=$?
if echo "$out" | grep -q ECONNREFUSED; then
  echo "broker 已停（socket 殘留）：cd $S/real && rm -f broker.sock && nohup node broker.mjs $S/real >> broker.log 2>&1 & ；等 broker.sock 出現再送" >&2; exit 2
fi
echo "$out"; exit $rc
