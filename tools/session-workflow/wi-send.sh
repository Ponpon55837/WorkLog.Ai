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
    v=x.get("verification") or {}
    if v.get("gaps") and v.get("status") not in ("passed","failed"): sys.exit("擋：gaps 只能配 passed 或 failed；進行中的把沒驗的寫進 summary 或 nextSteps")
PY
[ -S "$S/real/broker.sock" ] || { echo "broker 沒在跑：cd $S/real && nohup node broker1736.mjs $S/real >> broker1736.log 2>&1 &" >&2; exit 2; }
# v2 (12-20): a socket left by a dead broker passes -S, then fails with ECONNREFUSED; say how to restart instead.
# v5 (12-26): the disk has unreadable blocks. A write goes out only while the database is sound, and a verified backup
# follows each one (two on disk, one in memory). Reads skip both.
N=$S/nodes/node-v26.15.1-linux-x64/bin/node; write=1; grep -qE '"tool": ?"work_read"' "$p" && write=0
bash "$S/broker-up.sh" || exit 2
[ $write = 0 ] || "$N" "$S/wi-guard.mjs" check || { echo "WI 沒有寫入：資料庫檢查沒過，先停下來告訴使用者" >&2; exit 5; }
# v6 (12-26, #737): a finalize answers for the open items it continues, or it is not sent.
# v8 (12-30, the user): a decision of the user is recorded only once decisions.tsv says where it is done on every surface, or who owes it.
! grep -q '"user_requested"' "$p" || python3 "$S/decisions-check.py" payload "$p" || { echo "WI 沒有寫入：$p"; exit 6; }
! grep -q '"work_finalize_session"' "$p" || "$N" --no-warnings "$S/wi-owed.mjs" "$p" || { echo "WI 沒有寫入：$p"; exit 6; }
out=$(node "$S/wi/call.js" "$S/real/broker.sock" < "$p" 2>&1); rc=$?
if echo "$out" | grep -q ECONNREFUSED; then
  echo "broker 已停（socket 殘留）：cd $S/real && rm -f broker.sock broker.ready && nohup node broker1736.mjs $S/real >> broker1736.log 2>&1 & ；等 broker.sock 出現再送" >&2; exit 2
fi
echo "$out"
# v3 (12-22): a refused call answers {"isError":true} with exit 0; that is a failure, not a save.
echo "$out" | tail -1 | grep -qE '"isError": ?true' && { echo "WI 退件，沒有寫入" >&2; exit 4; }
[ $rc != 0 ] || [ $write = 0 ] || "$N" "$S/wi-guard.mjs" keep || echo "寫入成功，但備份沒做成：停止後續寫入並告訴使用者" >&2
# v7 (12-30): a refusal cut off by `head` was taken for a save twice; a save leaves a mark that closeout-add.sh asks for.
[ $rc != 0 ] || [ $write = 0 ] || { date -u +%FT%TZ > "${p%.json}.sent"; echo "WI 已寫入：$p"; }
exit $rc
