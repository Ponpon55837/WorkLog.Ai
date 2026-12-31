#!/usr/bin/env bash
# agent-slots.sh take <brief> <description> | drop <brief basename> | list      (12-22)
# One file per working agent in $SLOTS, named by its brief. A writer is an agent whose brief is prompt-impl-*.
#   |running| < cap(now)   ∧   (writer(brief) ⇒ no writer running)
#   from 2026-12-30T11:42Z: cap = 8; the briefs beyond the first are for reading only, one writer as before   使用者 12-30：「需要平行就派」
#   cap = 3 from 2026-12-22T10:00Z (18:00 台灣) until 2026-12-25T07:59Z (25 日 15:59，重置券到期), else 1   使用者 12-22：「照方案放寬」
S=$(cd "$(dirname "$0")" && pwd); D=${SLOTS:-$S/agents-running}; mkdir -p "$D"
now=${NOW:-$(date -u +%FT%H:%MZ)}
writer() { case "$(basename "$1")" in prompt-impl-*) true ;; *) false ;; esac; }
case "$1" in
take)
  b=$(basename "$2"); cap=1
  [[ ! "$now" < 2026-12-22T10:00Z && "$now" < 2026-12-25T07:59Z ]] && cap=3
  [[ ! "$now" < 2026-12-30T11:42Z ]] && cap=8
  # 12-31 user's holiday (2027-01-01 00:00 to 01-04 08:59 Taiwan): local agents share the 5 with the open cloud sessions.
  if [[ ! "$now" < 2026-12-31T16:00Z && "$now" < 2027-01-04T01:00Z ]]; then cap=$((5 - $(find "${CLOUD:-$S/cloud-open}" -type f -name 'session_*' | wc -l))); fi
  exec 9>"$D/.lock"; flock -w 5 9 || { echo "agent-slots: 鎖住超過 5 秒"; exit 1; }
  n=$(find "$D" -name '*.md' | wc -l)
  [ -e "$D/$b" ] && { echo "這份任務書已有 agent 在跑：$b"; exit 1; }
  [ "$n" -lt "$cap" ] || { echo "已有 $n 個 agent（目前上限 $cap）：$(ls "$D")。確定沒在跑的，用 agent-slots.sh drop <任務書檔名> 清掉"; exit 1; }
  if writer "$2" && grep -lq '^writer' "$D"/*.md 2>/dev/null; then echo "已有寫程式的 agent：$(grep -l '^writer' "$D"/*.md | xargs -n1 basename)；同時最多一個"; exit 1; fi
  { writer "$2" && echo writer || echo reader; echo "$now $3"; } > "$D/$b" ;;
drop) rm -f "$D/$(basename "$2")" ;;
list) for f in "$D"/*.md; do [ -e "$f" ] && echo "$(basename "$f") $(tr '\n' ' ' < "$f")"; done; true ;;
esac
