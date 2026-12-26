#!/usr/bin/env bash
# closeout-check.sh (12-26; the user asked whether WI and the issues were kept up, and one collected report had neither).
#   open(r) <=> r is a cloud report or red-team report saved since 12-26 08:00 UTC and closeout.tsv has no line for it
#               whose WI key is in the database and whose comments exist ("-reason" for none)
# Same rule as handoff-final.sh, which only runs at a handover. Run at the end of every turn that collected something.
S=$(cd "$(dirname "$0")" && pwd); cd "$S"; bad=0
has=$(nodes/node-v26.15.1-linux-x64/bin/node -e 'const {DatabaseSync}=require("node:sqlite");const d=new DatabaseSync("real/work.sqlite",{readOnly:true});for(const r of d.prepare("SELECT idempotency_key k FROM sessions WHERE voided_at IS NULL").all())console.log(r.k)' 2>/dev/null)
for f in $(find redesign/cloud redesign -maxdepth 1 \( -name 'rep-*.md' -o -name 'rt-*.md' \) -newermt '2026-12-26 08:00 UTC' | grep -v disposition | sort -u); do n=$(basename "$f" .md); l=$(grep "^$n	" closeout.tsv | tail -1)
  [ -n "$l" ] || { echo "沒收尾（工作紀錄、issue）：$n"; bad=1; continue; }
  k=$(cut -f2 <<<"$l"); grep -qxF -- "$k" <<<"$has" || { echo "工作紀錄裡沒有 $k（$n）"; bad=1; }
  for c in $(cut -f3 <<<"$l"); do case $c in -*) ;; *) [ -s "comments/$c.md" ] || { echo "沒有留言檔 $c（$n）"; bad=1; } ;; esac; done; done
bash "$S/wi-upkeep.sh" || bad=1
[ $bad = 0 ] && echo "收尾齊全"; exit $bad
