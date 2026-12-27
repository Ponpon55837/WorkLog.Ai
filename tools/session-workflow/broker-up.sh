#!/usr/bin/env bash
# broker-up.sh (12-27): starts the local record broker when no process of it is alive. It ended twice in one night and I
# restarted it by hand. It only starts; it never stops or replaces one that runs.
S=$(cd "$(dirname "$0")" && pwd)
pgrep -f 'broker1736\.mjs' >/dev/null && [ -S "$S/real/broker.sock" ] && exit 0
pgrep -f 'broker1736\.mjs' >/dev/null && { echo "broker 還在，但沒有 socket；不重開" >&2; exit 1; }
cd "$S/real" && rm -f broker.sock broker.ready
setsid nohup /opt/node-v24.24.0-linux-x64/bin/node broker1736.mjs "$S/real" >> broker1736.log 2>&1 < /dev/null &
for _ in $(seq 20); do [ -S "$S/real/broker.sock" ] && exit 0; sleep 1; done
echo "broker 20 秒內沒有起來" >&2; exit 1
