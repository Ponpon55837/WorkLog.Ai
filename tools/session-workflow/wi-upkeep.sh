#!/usr/bin/env bash
# wi-upkeep.sh (12-26; the user asked whether WI is used the way it is meant to be: 177 open items were added that day and 1 closed).
#   kept(day) <=> closed(day) >= opened(day), over open items, in Taiwan days; and every pending page or decision count is printed.
#   Exit 1 while the day is behind. closeout-check.sh runs it, so no collection ends without seeing it.
S=$(cd "$(dirname "$0")" && pwd); cd "$S"
nodes/node-v26.15.1-linux-x64/bin/node --no-warnings -e '
const {DatabaseSync}=require("node:sqlite");const d=new DatabaseSync("real/work.sqlite",{readOnly:true});const one=(q,...a)=>Object.values(d.prepare(q).get(...a))[0];
const tw=new Date(Date.now()+8*3600e3);tw.setUTCHours(0,0,0,0);const from=new Date(tw-8*3600e3).toISOString();
const opened=one("SELECT count(*) FROM outstanding_items WHERE created_at>=?",from),closed=one("SELECT count(DISTINCT item_id) FROM outstanding_item_events WHERE created_at>=? AND to_status IN (\x27completed\x27,\x27not_needed\x27)",from);
console.log(`待結項：今天新增 ${opened}、結掉 ${closed}、還開著 ${one("SELECT count(*) FROM outstanding_items WHERE status=\x27pending\x27")}`);process.exit(closed>=opened?0:1)'
r=$?; [ $r = 0 ] || echo "待結項今天越積越多：用 work_list_outstanding_items 逐項讀來源，結掉已驗證的"; exit $r
