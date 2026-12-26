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
done; exit $bad
