#!/usr/bin/env bash
# handoff-final.sh: the last pack before another session takes over. Packs only when the records are closed out (user, 12-26).
# closeout.tsv: one line per report collected since 12-26 02:50 UTC: report, WI idempotency key, comment files or "-reason".
#   refused ⟺ a report without a line ∨ a key not in the WI database ∨ a comment file missing ∨ a payload never saved
#             ∨ the broker still answers ∨ progress doc older than the newest report or gate result
S=$(cd "$(dirname "$0")" && pwd); cd "$S"; bad=0; no(){ echo "擋：$*" >&2; bad=1; }
has=$(nodes/node-v26.15.1-linux-x64/bin/node -e 'const {DatabaseSync}=require("node:sqlite");const d=new DatabaseSync("real/work.sqlite",{readOnly:true});for(const r of d.prepare("SELECT idempotency_key k FROM sessions WHERE voided_at IS NULL").all())console.log(r.k)')
[ -n "$has" ] || no "讀不到工作紀錄資料庫"
known(){ grep -qxF -- "$1" <<<"$has"; }
while IFS= read -r f; do n=$(basename "$f" .md); grep -q "^$n	" closeout.tsv || no "$n 沒有收尾（工作紀錄、issue）"; done < <(find redesign/cloud -name 'rep-*.md' -newermt '2026-12-26 02:50 UTC')
# Each report taken in needs the coordinator's own review with the four questions (12-26).
while IFS= read -r f; do n=$(basename "$f" .md); bash check-review.sh "redesign/review-${n#rep-}.md" >/dev/null 2>&1 || no "$n 沒有寫好四問的複檢（redesign/review-${n#rep-}.md）"; done < <(find redesign/cloud -name 'rep-*.md' -newermt '2026-12-26 08:00 UTC')
while IFS=$'\t' read -r n key c; do
  known "$key" || no "$n：工作紀錄沒有 $key"
  case $c in -?*) ;; ''|-) no "$n：沒寫 issue 留言或理由";; *) for x in $c; do [ -s "comments/$x.md" ] || no "$n：沒有 comments/$x.md"; done;; esac
done < <(tail -n +2 closeout.tsv)
while IFS= read -r f; do k=$(python3 -c 'import json,sys;d=json.load(open(sys.argv[1]));a=d.get("arguments",{});print(a.get("arguments",a).get("idempotencyKey") or "") if a.get("operation")=="work_finalize_session" else None' "$f" 2>/dev/null); case $k in ''|None) ;; *) known "$k" || no "$f 沒有寫進工作紀錄";; esac; done < <(find wi-q -name '*1226*.json')
doc=for-user/交接-2026-12-26.md
new=$(find redesign/cloud gates/cloud for-user/待裁決-2026-12-21.md -type f -newer "$doc" ! -name '*.mjs' | head -3); [ -z "$new" ] || no "交接文件比這些舊：$new"
pgrep -f broker1736.mjs >/dev/null && no "工作紀錄服務還在跑"
echo "人工確認：① 兩個排程已刪 ② issue 進度與標籤已更新 ③ 雲端名額：$(ls cloud-open | wc -l) 個未收，名單已寫進交接文件"
[ "$bad" = 0 ] || exit 1
[ "${1:-}" = --check ] || bash handoff-pack.sh
