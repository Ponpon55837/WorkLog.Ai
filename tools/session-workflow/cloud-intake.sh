#!/usr/bin/env bash
# cloud-intake.sh --range <base> <sha>, run inside the repo: every commit of a range, by content. merge-ff.sh and collect.sh call it.
# v10 (12-26): only this rule is left. The mode by branch (two finished tasks, 106 hand-written path scopes) is gone: collect.sh
# reads base and branch from the brief and the coordinator reads every changed program file.
S=$(cd "$(dirname "$0")" && pwd); R=${R:-https://github.com/Ponpon55837/WorkLog.Ai}; [ "$1" = --range ] || { echo "用法：cloud-intake.sh --range <base> <sha>" >&2; exit 2; }
frozen='(^|/)(work-baseline[^/]*|read-budget[^/]*|scale-known-violations|query-contract-allowlist|knip-baseline)\.json$'
bad=""
# A deletion main already made: main_deleted(p) ⟺ base has p ∧ main does not.
MAIN_OLD=880bcb6e MAIN_NEW=a96398a6fab0eda13c982a5a11953897db9b0d07
main_deleted() { git cat-file -e "$MAIN_OLD:$1" 2>/dev/null && ! git cat-file -e "$MAIN_NEW:$1" 2>/dev/null; }
# v8 (12-25): a frozen file's change that the user approved, known by its content and not by a commit id (a rebase keeps it).
approved() { local h; h=$(git show "$1" -- "$2" | git patch-id --stable | cut -d' ' -f1); [ -n "$h" ] && grep -qF "$h"$'\t'"$2"$'\t' "$S/${3:-frozen-approved.tsv}"; }
# v9 (12-26): decided by content, for every commit, whoever wrote it. Until now a commit passed unread when it carried the
# coordinator's session line, which every cloud commit does, and the union of 106 scope files let any other path through.
#   accept(range) <=> for all commits c not on main, paths p of c:  frozen(p) => approved(c,p)  and  deletedTest(c,p) => read(c,p)
# approved: frozen-approved.tsv, the user's yes to a registered value. read: deleted-tests-read.tsv, the coordinator read why.
# Both name the change by patch-id, so a rebase keeps them and an edit does not. Cost: one diff per changed path.
main=$(git ls-remote "$R" refs/heads/main | cut -f1); [ -z "$main" ] || git cat-file -e "$main^{commit}" 2>/dev/null || { echo "cloud-intake: 本地沒有 main $main，先抓取" >&2; exit 3; }
list=$(git rev-list --reverse "$2..$3") && [ -n "$list" ] || { echo "cloud-intake: 讀不到提交範圍，或範圍是空的：$2..$3" >&2; exit 4; }
n=0; for c in $list; do
  [ -n "$main" ] && git merge-base --is-ancestor "$c" "$main" && continue; n=$((n+1))
  while IFS=$'\t' read -r st p; do
    [[ "$p" =~ $frozen ]] && ! approved "$c" "$p" && bad="$bad\n${c:0:8} 登記值沒有核准紀錄：$p"
    [[ "$st" = D && "$p" =~ \.(test|spec)\.[cm]?[jt]sx?$ ]] && ! main_deleted "$p" && ! approved "$c" "$p" deleted-tests-read.tsv && bad="$bad\n${c:0:8} 刪掉測試檔，沒有讀過的紀錄：$p"
  done < <(git -c core.quotePath=false diff-tree --no-commit-id --no-renames --name-status -r "$c")
done
[ -z "$bad" ] || { echo -e "cloud-intake: 擋下：$bad"; exit 5; }
echo "cloud-intake: $n 個 commit，登記值與刪測試都有紀錄或沒有動到"; exit 0
