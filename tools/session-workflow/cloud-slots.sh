#!/usr/bin/env bash
# cloud-slots.sh check <title> | add <session id> <title> | drop <session id> | list      (12-24)
# 使用者 12-24：「那就限制上限為15個雲端平行 這樣你不會一直被壓縮打斷」
# 使用者 12-25 凌晨：「完成後收掉雲端平行 把數量調整成最多開3個雲端平行 本機一樣維持」⟹ total = 3，到使用者早上用重置卷為止（之後寫回 15）
# 使用者 12-25 早上：「結果沒消耗多少 還剩6% 上限改回15」⟹ total = 15
# 使用者 12-25 23:30：「晚上的話把雲端平行上限調整為8個吧」⟹ total = 8（晚上）；早上他起來後回到 15
# v2 (12-26): by the clock, not by memory. Taiwan 20:00-08:59, when the user sleeps, 8; the rest of the day 15.
# 使用者 12-26 20:1x：「現在已經晚上 可以先把雲端平行上限調到8 避免我休息時你有很多問題需要我馬上處理」⟹ 晚上從 20:00 算起
# 使用者 12-26 21:3x：「先調回上限15 先做好第二階段收尾」、「晚上12點後調回上限8」⟹ 00:00-08:59 是 8，其餘 15；取代上面 20:00 起算
# 使用者 12-27 22:4x：「我怕我明天上班用量稍微不足 晚上開始上限調整成6個好了 白天也先不用調回來 我看狀況跟你說」⟹ 12-28 00:00 起固定 6，到使用者說為止
# 使用者 12-29 15:4x：「今天晚上6點就可以把平行上限調回15」⟹ 12-29 18:00 起 15，到使用者說為止（沒有提半夜要降，所以整天都是 15）
# 使用者 12-31 15:3x：「今天晚上到1/4早上我要開始休假 沒那麼多時間盯著看 … 上限調整為5」、「晚上12點後開始」⟹ 01-01 00:00 到 01-04 08:59 是 5，之後回到 15
t=${NOW:-$(TZ=Asia/Taipei date +%Y%m%d%H)}; TOTAL=$((t < 2026122918 ? 6 : t >= 2027010100 && t < 2027010409 ? 5 : 15))
# open = child sessions created and not archived, one file per id in $CLOUD. An idle one counts: its report is still to be read.
#   |open| < TOTAL for an acceptance session (title 「雲端驗收…」); any other leaves min(2, acceptance briefs waiting in gates/accept-queue.txt) free
# ~/.claude/hooks/cloud.sh calls check before create_session, add after it, drop after archive_session.
S=$(cd "$(dirname "$0")" && pwd); D=${CLOUD:-$S/cloud-open}; mkdir -p "$D"
case "$1" in
check) n=$(find "$D" -type f -name 'session_*' | wc -l); case "$2" in 雲端驗收*) cap=$TOTAL ;; *) q=$(grep -c . "$S/gates/accept-queue.txt" 2>/dev/null); q=${q:-0}; cap=$((TOTAL - (q < 2 ? q : 2))) ;; esac
  [ "$n" -lt "$cap" ] || { echo "雲端工作階段還有 $n 個沒收掉，這一類的上限是 $cap（總上限 $TOTAL）。先收件並 archive，再開新的"; exit 1; } ;;
add) [[ "$2" =~ ^session_[A-Za-z0-9]+$ ]] && echo "$3" > "$D/$2" ;;
drop) [[ "$2" =~ ^session_[A-Za-z0-9]+$ ]] && rm -f "$D/$2" ;;
total) echo "$TOTAL" ;;
idle) # 12-27，使用者：「感覺空閒蠻多的」. More than a third of the slots free is said by a program at every close-out, not left to memory.
  n=$(find "$D" -type f -name 'session_*' | wc -l); [ $(((TOTAL - n) * 3)) -le $TOTAL ] || { echo "雲端空位 $((TOTAL - n))／$TOTAL：找不互撞、前提已成立的工作派出去，或說明為什麼不派"; exit 1; } ;;
list) for f in "$D"/session_*; do [ -e "$f" ] && echo "${f##*/} $(cat "$f")"; done; true ;;
esac
