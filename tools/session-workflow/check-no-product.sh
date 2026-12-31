#!/usr/bin/env bash
# check-no-product.sh <brief.md> [branch-or-sha]   (12-31 使用者問「為什麼任務書會改名」之後)
# 標「產品改動：無」的任務書會少查很多項，所以收件時用差異證明：product(diff(基準, 分支)) = ∅。沒有輸出且 0 = 通過。
S=$(cd "$(dirname "$0")" && pwd); f=$1; R=${REPO:-$S/w-gs}
[ -s "$f" ] || { echo "擋：找不到任務書 $f"; exit 1; }
head -8 "$f" | grep -qE '產品改動：無' || exit 0
b=$(grep -oE '基準：[^0-9a-f]*[0-9a-f]{40}|的 [0-9a-f]{40}' "$f" | head -1 | grep -oE '[0-9a-f]{40}')
t=${2:-$(grep -oE '分支：`?claude/[A-Za-z0-9._-]+' "$f" | head -1 | grep -oE 'claude/.*')}
n=$t
[ -n "$t" ] || exit 0   # 不推分支的唯讀任務
[ -n "$b" ] || { echo "擋（無產品改動）：任務書有分支卻沒有基準，算不出差異"; exit 1; }
case "$t" in claude/*) git -C "$R" fetch -q origin "$t" 2>/dev/null || { echo "擋（無產品改動）：$t 抓不到"; exit 1; }; t=$(git -C "$R" rev-parse FETCH_HEAD) ;; esac
# 只算這條分支自己的提交：別的遠端分支也有的（併進來的），不是這件任務改的。只看產品原始碼。
own=$(git -C "$R" rev-list --no-merges "$t" "^$b" --not $(git -C "$R" for-each-ref --format='%(refname)' refs/remotes/origin/claude refs/remotes/origin/main | grep -vxF "refs/remotes/origin/${2:-$n}"))
d=$(for c in $own; do git -C "$R" diff-tree --no-commit-id --name-only -r "$c" -- apps packages; done | grep -E '^(apps|packages)/[^/]+/(src|bin)/' | sort -u) || true
[ -z "$d" ] || { echo "擋（無產品改動）：任務書寫「產品改動：無」，分支卻改了 $(echo "$d" | wc -l) 個產品檔："; echo "$d" | head -10; exit 1; }
