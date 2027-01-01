#!/usr/bin/env bash
# closeout-check.sh (12-26; the user asked whether WI and the issues were kept up, and one collected report had neither).
#   open(r) <=> r is a cloud report or red-team report saved since 12-26 08:00 UTC and closeout.tsv has no line for it
#               whose WI key is in the database and whose comments exist ("-reason" for none)
# Same rule as handoff-final.sh, which only runs at a handover. Run at the end of every turn that collected something.
S=$(cd "$(dirname "$0")" && pwd); cd "$S"; bad=0
has=$(nodes/node-v26.15.1-linux-x64/bin/node -e 'const {DatabaseSync}=require("node:sqlite");const d=new DatabaseSync("real/work.sqlite",{readOnly:true});for(const r of d.prepare("SELECT idempotency_key k FROM sessions WHERE voided_at IS NULL").all())console.log(r.k)' 2>/dev/null)
for f in $(find redesign/cloud redesign -maxdepth 1 \( -name 'rep-*.md' -o -name 'rt-*.md' \) -newermt '2026-12-26 08:00 UTC' | grep -v disposition | sort -u); do n=$(basename "$f" .md); l=$(grep "^$n	" closeout.tsv | tail -1)
  # 01-01: a design red team is closed by the brief or the disposition that cites it: it has no record or comment of its own.
  case $n in rt-*) [ -n "$l" ] || ! grep -qlF "$n.md" redesign/prompt-*.md redesign/*disposition*.md 2>/dev/null || continue ;; esac
  [ -n "$l" ] || { echo "沒收尾（工作紀錄、issue）：$n"; bad=1; continue; }
  k=$(cut -f2 <<<"$l"); grep -qxF -- "$k" <<<"$has" || { echo "工作紀錄裡沒有 $k（$n）"; bad=1; }
  for c in $(cut -f3 <<<"$l" | tr ',' ' '); do case $c in -*) ;; *) [ -s "comments/$c.md" ] || { echo "沒有留言檔 $c（$n）"; bad=1; } ;; esac; done; done
# 12-27: six acceptance reports were read but their records never adopted, and the merge gate found it only at the merge.
#   adopted(r) <=> every ledger key in the report stands in gates/ledger.jsonl
for f in $(find redesign/cloud -maxdepth 1 -name 'rep-*.md' -newermt '2026-12-26 08:00 UTC'); do
  m=0; for k in $(grep -oE '"key":"[0-9a-f]{40}:[0-9a-f]{40}"' "$f" | sort -u); do grep -qF -- "$k" gates/ledger.jsonl || m=$((m+1)); done
  [ $m = 0 ] || { echo "驗收紀錄沒匯入（$m 筆）：$(basename "$f" .md)，跑 adopt-gate.py"; bad=1; }; done
bash "$S/wi-upkeep.sh" || bad=1
bash "$S/cloud-slots.sh" idle || bad=1
# phase-due.at: "<ref> <phase>" of the newest stack; an entry that ends there and has no card is work nobody planned.
[ ! -s "$S/phase-due.at" ] || bash "$S/phase-due.sh" $(cat "$S/phase-due.at") || bad=1
# 12-28: a stack is collected only once the four GitHub checks were started on it (ci-early.sh): from the eighth stack on.
# 01-01: only the newest stack report: an older stack stands inside it, and a red line nobody can act on hides the ones that count.
f=$(ls -t redesign/cloud/rep-phase[3-9]-stack-*.md 2>/dev/null | head -1); n=$(basename "${f:-none}" .md)
[ -z "$f" ] || grep -q "claude/${n#rep-}	" ci-early.tsv 2>/dev/null || [ -s phase-due.at ] || { echo "沒跑 GitHub 檢查：$n，跑 ci-early.sh claude/${n#rep-}"; bad=1; }
# 01-01: the checks had last run two days and a hundred commits before, and a coverage gate that only GitHub runs was red all that time.
#   due(stack) <=> the newest start of its branch in ci-early.tsv is more than 24 h old and its head has moved since
b=$(cut -d' ' -f1 phase-due.at | sed 's,^origin/,,'); l=$(awk -F'\t' -v b="$b" '$2==b{x=$1" "$3}END{print x}' ci-early.tsv)
if [ -n "$b" ]; then h=$(gh api "repos/Ponpon55837/WorkLog.Ai/git/ref/heads/$b" --jq .object.sha 2>/dev/null); at=$(TZ=Asia/Taipei date -d "${CI_EARLY_YEAR:-$(date +%Y)}-$(cut -d' ' -f2- <<<"$l")" +%s 2>/dev/null || echo 0); [ "$at" -le "$(date +%s)" ] || at=$((at - 31536000))
  [ "${l%% *}" = "$h" ] || [ $(( $(date +%s) - at )) -lt 86400 ] || { echo "GitHub 檢查超過一天沒跑：$b，跑 ci-early.sh $b"; bad=1; }; fi
# 12-28 (the user's four backend questions): a report whose brief carries them is collected only once it answers them.
for f in redesign/cloud/rep-*.md; do n=$(basename "$f" .md); n=${n#rep-}
  grep -qs '^## 後端四問' redesign/prompt-impl-"$n".md redesign/prompt-"$n".md || continue
  # 01-01: judged once, when it is taken in. A rule made later does not turn a closed report red.
  grep -q "^rep-$n	" closeout.tsv && continue
  # A line "純網頁：<base sha>..<sha>" in the review is believed only when git shows no backend source in that range.
  r=$(grep -ohE '^純網頁：[0-9a-f]{40}\.\.[0-9a-f]{40}$' redesign/cloud/review-"$n".md 2>/dev/null | sed 's,^純網頁：,,')
  [ -n "$r" ] && p=$(git -C full-clone diff --name-only "$r" 2>/dev/null) && [ -n "$p" ] && ! grep -qE '^(packages|apps/(server|mcp|desktop))/' <<< "$p" && continue
  out=$(bash check-backend.sh report "$f") || { echo "$out" | sed "s/^/$n：/"; bad=1; }; done
# 12-29: ninety-six reviewed commits stood on branches no stack held, and nobody had listed them.
#   collected work ⊆ (code of the stacks in stack-lines.txt) ∪ (orphan-ok.tsv: subject, why it is not wanted)
(cd full-clone && python3 ../orphan-commits.py $(cat ../stack-lines.txt)) > .orphans || { echo "漏件核對沒跑成"; bad=1; }
while IFS=$'\t' read -r subject rest; do [ -z "$subject" ] || cut -f1 orphan-ok.tsv | grep -qxF -- "$subject" || { echo "做完沒疊：$subject（$rest）"; bad=1; }; done < .orphans
# 12-30: how often a text said "no new rule" to pass rule-check.sh, so the way round is seen and not only remembered.
[ ! -s rules/no-new-rule.tsv ] || echo "說「無新規則」放行 $(wc -l < rules/no-new-rule.tsv) 次：rules/no-new-rule.tsv"
[ $bad = 0 ] && echo "收尾齊全"; exit $bad
