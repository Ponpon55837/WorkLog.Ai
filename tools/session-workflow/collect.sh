#!/usr/bin/env bash
# collect.sh <brief file> [done]      (12-26)   One command to take in what a cloud session handed back.
# Everything it needs is read from the brief: 基準 (base), 分支 (branch), 標題 (the report's heading).
#   ready(B) <=> report saved, names tip(B) in full and has the four questions; base is an ancestor of tip; history linear;
#                no registered value, deleted test or outbound rule broken in any commit
#   done(B)  <=> ready(B) and review-<name>.md passes check-review.sh and names tip(B), and vt.sh has a pass on tip(B), no fail last
# Before it: list_events of the session, kinds ["result"], limit 100, in an earlier call.
S=$(cd "$(dirname "$0")" && pwd); cd "$S" || exit 2; export LC_ALL=C.UTF-8
b=$1; [ -s "$b" ] || { echo "collect: 沒有任務書 $b"; exit 2; }
name=$(basename "$b" .md); name=${name#prompt-}; name=${name#impl-}
base=$(grep -m1 '^基準：' "$b" | grep -oE '\b[0-9a-f]{7,40}\b' | head -1); br=$(grep -m1 '^分支：' "$b" | grep -oE 'claude/[A-Za-z0-9._-]+' | head -1)
head=$(grep -oE '# [^「」]*回報' "$b" | tail -1); R=https://github.com/Ponpon55837/WorkLog.Ai; G="git -C full-clone"
[ -n "$base" ] && [ -n "$br" ] && [ -n "$head" ] || { echo "collect: 任務書缺基準、分支或報告標題（base=$base branch=$br title=$head）"; exit 2; }
rep=redesign/cloud/rep-$name.md; bad=0; no() { echo "擋：$*"; bad=1; }
$G fetch -q "$R" "+refs/heads/$br:refs/br/now/$br" || { echo "collect: 抓不到 $br"; exit 3; }
tip=$($G rev-parse "refs/br/now/$br"); b1=$($G rev-parse -q --verify "$base^{commit}") && base=$b1 || { echo "collect: 本地沒有基準 $base"; exit 3; }
rb=$(grep -oE 'claude/[A-Za-z0-9._-]+-report\b' "$b" | grep -m1 -Fx "$br-report"); rf=$(grep -oE '\breport-[A-Za-z0-9._-]+\.md' "$b" | head -1)
if [ -n "$rb" ] && [ -n "$rf" ]; then # the full report is a file on its own branch
  $G fetch -q "$R" "+refs/heads/$rb:refs/br/now/$rb" 2>/dev/null && $G show "refs/br/now/$rb:$rf" > "$rep.new" 2>/dev/null && mv "$rep.new" "$rep" || { rm -f "$rep.new"; no "報告分支 $rb 還沒有 $rf"; }
fi
[ -s "$rep" ] || python3 save-report.py "$head" "$rep" >/dev/null 2>&1 || no "找不到標題「$head」的報告：先 list_events（kinds result、limit 100），再跑一次"
if [ -s "$rep" ]; then
  grep -qF "$tip" "$rep" || no "報告沒有寫出分支現在的完整提交 $tip（報告舊了，或之後又推過）"
  o=$(bash check-review.sh "$rep") || no "報告沒過 check-review：$o"
fi
$G merge-base --is-ancestor "$base" "$tip" || no "基準 ${base:0:9} 不是 $br 的祖先"
[ "$tip" != "$base" ] || no "沒有新提交"
[ -z "$($G rev-list --merges "$base..$tip")" ] || no "有合併提交"
o=$(cd full-clone && bash ../cloud-intake.sh --range "$base" "$tip" 2>&1) || no "$o"
o=$(bash contract-scan.sh "$S/full-clone" "$tip" 2>&1); case $? in 0) ;; 10) echo "查詢契約清單下降，合併前調低：$o" ;; *) no "查詢契約掃描上升或失敗：$o" ;; esac
o=$(python3 outbound-check.py commits "$S/full-clone" "$tip" "$base" 2>&1) || no "外送檢查：$o"
o=$(nodes/node-v26.15.1-linux-x64/bin/node tidy/check.mjs full-clone "$base" "$tip" w-p3s 2>&1); rc=$?; echo "整潔：$o" # 12-26: 「要讓程式碼也配得上這麼乾淨的做法」
[ $rc = 0 ] || ! grep -q '整潔關卡' "$b" || no "有函式變得更複雜（分支超過 15 而且比基準多），先拆開或說明為什麼不能拆"
echo "$name $br ${base:0:9}..${tip:0:9}，$($G rev-list --count "$base..$tip") 個提交，$($G diff --shortstat "$base" "$tip")"
if [ "$2" != done ]; then
  echo "== 要讀的程式差異"; $G diff --stat=120 "$base" "$tip" -- packages apps scripts | tail -25
  echo "== 要人工看：刪改的期望"; $G diff -U0 "$base" "$tip" -- tests | grep -E '^-[^-].*(expect|toBe|toEqual|toMatch|toHave)' | cut -c1-160 | head -40
  echo "== 要人工看：略過、逾時、重試"; $G diff -U0 "$base" "$tip" -- tests packages apps scripts | grep -E '^\+[^+]' | grep -E '\.(skip|only|todo|skipIf|runIf|fails)\b|retry: *[0-9]|[tT]imeout(Ms|MS)?:? *[=:]? *[0-9]' | cut -c1-160 | head
  [ $bad = 0 ] && echo "可以開始審查：$tip"; exit $bad
fi
rv=redesign/review-$name.md; [ -s "$rv" ] || no "缺四問複檢 $rv"
[ -s "$rv" ] && { bash check-review.sh "$rv" >/dev/null || no "複檢沒通過 check-review"; grep -qF "${tip:0:9}" "$rv" || no "複檢寫的不是現在的提交 ${tip:0:9}"; }
ev=collected/$tip.tests; grep -q '^ok ' "$ev" 2>/dev/null || no "沒有在 ${tip:0:9} 重跑過測試（bash vt.sh <工作目錄> <測試檔>）"
[ -s "$ev" ] && tail -1 "$ev" | grep -q '^FAIL' && no "最後一次重跑是失敗的"
[ $bad = 0 ] && echo "收件完成：$name ${tip:0:9}"; exit $bad
