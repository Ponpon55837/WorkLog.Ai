#!/usr/bin/env bash
# closeout-add.sh <rep-name> <wi-key> <comment-file without .md>: a stream is closed only with its report, its saved record and its comment.
S=$(cd "$(dirname "$0")" && pwd)
[ -s "$S/redesign/cloud/$1.md" ] || { echo "擋：沒有報告 $1"; exit 1; }
[ -s "$S/wi-q/$2.sent" ] || { echo "擋：WI $2 沒有寫入憑證（wi-send.sh 成功才有）"; exit 1; }
[ -s "$S/comments/$3.md" ] || { echo "擋：沒有留言檔 $3"; exit 1; }
b="$S/redesign/prompt-${1#rep-}.md"; [ -s "$b" ] || b="$S/redesign/prompt-impl-${1#rep-}.md"
if [ -s "$b" ]; then bash "$S/check-no-product.sh" "$b" || exit 1; else echo "提醒：找不到 ${1#rep-} 的任務書，沒有核對產品改動"; fi
grep -q "^$1	" "$S/closeout.tsv" || printf '%s\t%s\t%s\n' "$1" "$2" "$3" >> "$S/closeout.tsv"; echo "收尾登記：$1"
