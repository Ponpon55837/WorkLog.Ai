#!/usr/bin/env bash
# closeout-add.sh <rep-name> <wi-key> <comment-file without .md>: a stream is closed only with its report, its saved record and its comment.
S=$(cd "$(dirname "$0")" && pwd)
[ -s "$S/redesign/cloud/$1.md" ] || { echo "擋：沒有報告 $1"; exit 1; }
[ -s "$S/wi-q/$2.sent" ] || { echo "擋：WI $2 沒有寫入憑證（wi-send.sh 成功才有）"; exit 1; }
[ -s "$S/comments/$3.md" ] || { echo "擋：沒有留言檔 $3"; exit 1; }
b="$S/redesign/prompt-${1#rep-}.md"; [ -s "$b" ] || b="$S/redesign/prompt-impl-${1#rep-}.md"
if [ -s "$b" ]; then bash "$S/check-no-product.sh" "$b" || exit 1; else echo "提醒：找不到 ${1#rep-} 的任務書，沒有核對產品改動"; fi
# 12-31: a report must follow the newest version of its brief (seven corrections were never read).
if grep -q "任務書版本：" "$b" 2>/dev/null; then
  want=$(git -C "$S/w-gs" log -1 --format=%H -- "tools/session-workflow/briefs/${1#rep-}.md"); said=$(grep -oE '任務書版本：[^0-9a-f]*[0-9a-f]{40}' "$S/redesign/cloud/$1.md" | grep -oE '[0-9a-f]{40}' | head -1)
  { [ -n "$said" ] && [ "$(git -C "$S/w-gs" log -1 --format=%H "$said" -- "tools/session-workflow/briefs/${1#rep-}.md" 2>/dev/null)" = "$want" ]; } || { echo "擋：報告照的任務書版本是「${said:-沒寫}」，最新是 $want"; exit 1; }
fi
case "$1" in *comprehension*) python3 "$S/comprehension-check.py" report "$S/redesign/cloud/$1.md" || exit 1 ;; esac
grep -q "^$1	" "$S/closeout.tsv" || printf '%s\t%s\t%s\n' "$1" "$2" "$3" >> "$S/closeout.tsv"; echo "收尾登記：$1"
