#!/usr/bin/env bash
# ask-check.sh <question>   (12-26, the user asked again: 「有實測 找前例 問顧問嗎」)
# A choice goes to the user only with its evidence:
#   ready(q) <=> some asks/*.md holds q word for word, and either names three files that exist
#                (實測：, 前例：, 顧問： the last one redesign/advice-*.md), or says 種類：授權 (a go-ahead, not a choice between designs)
S=$(cd "$(dirname "$0")" && pwd); q=$1; [ -n "$q" ] || exit 0
f=$(grep -lxF -- "問題：$q" "$S"/asks/*.md 2>/dev/null | head -1)
[ -n "$f" ] || { echo "這一題還沒整理成 asks/*.md（第一行寫「問題：<原句>」）"; exit 1; }
grep -qE '^種類：授權（.+）$' "$f" && exit 0
bad=0; for k in 實測 前例 顧問; do
  p=$(grep -m1 "^$k：" "$f" | sed "s/^$k：//; s/ .*//"); [ -n "$p" ] && [ -s "$S/$p" ] || { echo "$k：沒有可查的檔案"; bad=1; continue; }
  [ $k != 顧問 ] || [[ "$p" == redesign/advice-*.md ]] || { echo "顧問：要是 redesign/advice-*.md"; bad=1; }
done
# 12-26 (the user: 「這都有實測 查過前例 問過顧問對吧」): one question held two things and the files covered one; the adviser disagreed and it was not said.
#   涵蓋：<n>        how many things the question decides; one line 「第 k 件：實測…｜前例…｜顧問…」 for each, none of them 沒有
#   顧問立場：相同 | 不同（…）   when different, the message to the user must say so
n=$(grep -m1 '^涵蓋：' "$f" | grep -oE '[0-9]+'); [ -n "$n" ] || { echo "缺「涵蓋：<幾件事>」，每件一行「第 k 件：實測…｜前例…｜顧問…」"; bad=1; n=0; }
for ((k=1;k<=n;k++)); do l=$(grep -m1 "^第 $k 件：" "$f"); [[ "$l" == *實測*｜*前例*｜*顧問* ]] && [[ "$l" != *沒有* ]] || { echo "第 $k 件：實測、前例、顧問沒有齊"; bad=1; }; done
v=$(grep -m1 '^顧問立場：' "$f"); case "$v" in 顧問立場：相同*) ;; 顧問立場：不同（?*）*) echo "提醒：顧問的意見不同，給使用者的訊息要寫出來：${v#顧問立場：}";; *) echo "缺「顧問立場：相同」或「顧問立場：不同（差在哪）」"; bad=1;; esac
exit $bad
