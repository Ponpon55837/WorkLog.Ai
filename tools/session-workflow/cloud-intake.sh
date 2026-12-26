#!/usr/bin/env bash
# cloud-intake.sh <claude/ci-reliability|claude/exp-agent-behavior> [repo dir]      (12-22)
# First gate for a branch a cloud session pushed; its own machine has none of these scripts. Read only.
#   accept(B) ⟺ base = merge-base(integration, B) exists on the integration branch ∧ B ≠ base
#             ∧ ∀ path p changed in ANY commit of base..B: allowed(B, p) ∧ ¬frozen(p)
#             ∧ no test file deleted ∧ no line added that skips or focuses a test, or raises a timeout or retry (listed for review)
# Per commit, not only base..B: a forbidden change that a later commit reverts is still in the history to be merged.
# cloud-intake.sh --range <base> <sha>: every commit about to be merged, by content; merge-ff.sh calls it.
# A pass only means "ready to be reviewed"; the merge itself still needs gates/run.sh, CI and merge-ff.sh.
ci='^(tests/|packages/[^/]+/bench/|scripts/)'; ex='^docs/(experiments|decisions)/'
S=$(cd "$(dirname "$0")" && pwd); br=$1; dir=${2:-$S/w-675}; [ "$1" = --range ] && dir=.; INT=${INT:-claude/backend-redesign-1.8}; R=${R:-https://github.com/Ponpon55837/WorkLog.Ai}
case "$br" in
  --range) ;;
  claude/ci-reliability) allow=$ci ;;
  claude/exp-agent-behavior) allow=$ex ;;
  claude/exit-*|claude/p20-*|claude/p21[0-9]-*|claude/p26-*|claude/p27-*|claude/p28-*|claude/p30-*|claude/p40-*|claude/p50-*) # 12-22, user: cloud work follows the same process as local work. A product branch needs, checked here and not
    # left to reading: its brief (check-brief.sh passes: prior art, inventory, design red team), its path scope (one regex
    # line in redesign/cloud/<name>.scope) and the session's report (saved by the main session, check-review.sh passes).
    n=${br#claude/}; b0=$S/redesign/prompt-impl-$n.md; r0=$S/redesign/cloud/review-$n.md; s0=$S/redesign/cloud/$n.scope
    [ -s "$s0" ] || { echo "cloud-intake: 缺範圍檔 $s0" >&2; exit 2; }
    allow=$(head -1 "$s0"); [ -n "$allow" ] || { echo "cloud-intake: 範圍檔第一行是空的" >&2; exit 2; }
    [ -s "$b0" ] && bash "$S/check-brief.sh" "$b0" || { echo "cloud-intake: 擋下：任務書沒有通過 check-brief（$b0）" >&2; exit 6; }
    [ -s "$r0" ] && bash "$S/check-review.sh" "$r0" || { echo "cloud-intake: 擋下：交付報告沒有通過 check-review（$r0）" >&2; exit 6; }
    for h in '## 主張分級' '## 反例嘗試' '## 前例搜尋紀錄'; do grep -qF "$h" "$r0" || { echo "cloud-intake: 擋下：交付報告缺「$h」" >&2; exit 6; }; done ;;
  *) echo "cloud-intake: 沒有登記的分支：$br" >&2; exit 2 ;;
esac
frozen='(^|/)(work-baseline[^/]*|read-budget[^/]*|scale-known-violations|query-contract-allowlist|knip-baseline)\.json$'
bad=""
# A sync branch may carry a deletion main already made: main_deleted(p) ⟺ base has p ∧ main does not.
MAIN_OLD=880bcb6e MAIN_NEW=a96398a6fab0eda13c982a5a11953897db9b0d07
main_deleted() { [[ "$br" = claude/exit-main-sync || "$br" = --range ]] && git cat-file -e "$MAIN_OLD:$1" 2>/dev/null && ! git cat-file -e "$MAIN_NEW:$1" 2>/dev/null; }
# v8 (12-25): a frozen file's change that the user approved, known by its content and not by a commit id (a rebase keeps it).
approved() { local h; h=$(git show "$1" -- "$2" | git patch-id --stable | cut -d' ' -f1); [ -n "$h" ] && grep -qF "$h"$'\t'"$2"$'\t' "$S/${3:-frozen-approved.tsv}"; }
paths() { # <commit>...
for c in "$@"; do
  while IFS=$'\t' read -r st p; do
    [ -n "$p" ] || continue
    [[ "$p" =~ $allow ]] || bad="$bad\n${c:0:8} 超出範圍：$p"
    [[ "$p" =~ $frozen ]] && ! approved "$c" "$p" && bad="$bad\n${c:0:8} 動到基準檔：$p"
    [[ "$st" = D && "$p" =~ \.(test|spec)\.[cm]?[jt]sx?$ ]] && ! main_deleted "$p" && bad="$bad\n${c:0:8} 刪掉測試檔：$p"
  done < <(git -c core.quotePath=false diff-tree --no-commit-id --no-renames --name-status -r "$c")
done
}
if [ "$br" = --range ]; then
  # v9 (12-26): decided by content, for every commit, whoever wrote it. Until now a commit passed unread when it carried the
  # coordinator's session line, which every cloud commit does, and the union of 106 scope files let any other path through.
  #   accept(range) <=> for all commits c not on main, paths p of c:  frozen(p) => approved(c,p)  and  deletedTest(c,p) => read(c,p)
  # approved: frozen-approved.tsv, the user's yes to a registered value. read: deleted-tests-read.tsv, the coordinator read why.
  # Both name the change by patch-id, so a rebase keeps them and an edit does not. Cost: one diff per changed path.
  main=$(git ls-remote "$R" refs/heads/main | cut -f1); [ -z "$main" ] || git cat-file -e "$main^{commit}" 2>/dev/null || { echo "cloud-intake: 本地沒有 main $main，先抓取" >&2; exit 3; }
  n=0; for c in $(git rev-list --reverse "$2..$3"); do
    [ -n "$main" ] && git merge-base --is-ancestor "$c" "$main" && continue; n=$((n+1))
    while IFS=$'\t' read -r st p; do
      [[ "$p" =~ $frozen ]] && ! approved "$c" "$p" && bad="$bad\n${c:0:8} 登記值沒有核准紀錄：$p"
      [[ "$st" = D && "$p" =~ \.(test|spec)\.[cm]?[jt]sx?$ ]] && ! main_deleted "$p" && ! approved "$c" "$p" deleted-tests-read.tsv && bad="$bad\n${c:0:8} 刪掉測試檔，沒有讀過的紀錄：$p"
    done < <(git -c core.quotePath=false diff-tree --no-commit-id --no-renames --name-status -r "$c")
  done
  [ -z "$bad" ] || { echo -e "cloud-intake: 擋下：$bad"; exit 5; }
  echo "cloud-intake: $n 個 commit，登記值與刪測試都有紀錄或沒有動到"; exit 0
fi
cd "$dir" || exit 2
git fetch -q "$R" "refs/heads/$INT" && i=$(git rev-parse FETCH_HEAD) && git fetch -q "$R" "refs/heads/$br" && b=$(git rev-parse FETCH_HEAD) || { echo "cloud-intake: 抓不到分支"; exit 3; }
base=$(git merge-base "$i" "$b") || { echo "cloud-intake: 和整合線沒有共同祖先"; exit 4; }
[ "$b" != "$base" ] || { echo "cloud-intake: 沒有新的 commit"; exit 4; }
[ -z "$(git rev-list --merges "$base..$b")" ] || bad="$bad\n有合併 commit"
paths $(git rev-list --reverse "$base..$b")
skips=$(git diff -U0 "$base" "$b" -- tests packages scripts | grep -E '^\+[^+]' | grep -E '\.(skip|only|todo|skipIf|runIf|fails)\b|retry: *[0-9]|[tT]imeout(Ms|MS)?:? *[=:]? *[0-9]' | head -20)
echo "cloud-intake: $br ${b:0:8}，$(git rev-list --count "$base..$b") 個 commit，基底 ${base:0:8}（整合線現在 ${i:0:8}）"
[ -z "$skips" ] || { echo "要人工確認（略過、逾時或重試）："; echo "$skips"; }
scan=$(bash "$S/contract-scan.sh" "$PWD" "$b" 2>&1); case $? in
  0) ;; 10) echo "主會話要補（查詢契約清單下降，合併前調低 allowlist）："; echo "$scan" ;;
  *) bad="$bad\n查詢契約掃描上升或掃描失敗：$scan" ;;
esac
# v7 (12-24): cloud sessions push by themselves, past push-stream.sh; the outbound rules are applied here instead.
out=$(python3 "$S/outbound-check.py" commits "$PWD" "$b" "$base" 2>&1) || bad="$bad\n外送檢查：$out"
[ -z "$bad" ] || { echo -e "cloud-intake: 擋下：$bad"; exit 5; }
echo "cloud-intake: 範圍通過，可以開始審查"
