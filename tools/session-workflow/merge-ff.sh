#!/usr/bin/env bash
# usage: merge-ff.sh <full sha> [branch]  — fast-forward the integration branch only when every check-run on that
# SHA is success or skipped (rule: read all check-runs, merge only when green). Refuses an abbreviated SHA.
sha=$1; br=${2:-claude/backend-redesign-1.8}; R=https://github.com/Ponpon55837/WorkLog.Ai; S=$(cd "$(dirname "$0")" && pwd)
# v3 (12-20): after the push, the integration branch runs its own CI round on the SHA (Scale L only runs there).
# A marker in S/ci-pending blocks the next merge until `ci-wait.sh <sha> <branch>` has read that round.
p=$(ls "$S/ci-pending" 2>/dev/null); [ -z "$p" ] || { echo "merge-ff: the post-merge CI round of these SHAs was never read; run ci-wait.sh <sha> $br first:"; echo "$p"; exit 7; }
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "merge-ff: need the full 40-hex SHA" >&2; exit 2; }
# v2 (12-20): pushing a SHA from a checkout that lacks the object fails as "non-commit object"; run it from the worktree that holds the commit.
git cat-file -e "$sha^{commit}" 2>/dev/null || { echo "merge-ff: $sha is not in this checkout ($(pwd)); cd to the worktree that has it" >&2; exit 6; }
# v4 (12-21): every commit the push brings in must pass prettier on the files it adds or changes. HEAD-only gates
# missed a format error that an amend left in three commits of #706 A2b; this checks each commit's own blobs.
base=$(git ls-remote "$R" "refs/heads/$br" | cut -f1); { [ -n "$base" ] && git cat-file -e "$base^{commit}" 2>/dev/null && git merge-base --is-ancestor "$base" "$sha"; } || { echo "merge-ff: cannot place $sha on $br (remote head '$base' missing here or not an ancestor)" >&2; exit 8; }
P=$(git rev-parse --show-toplevel)/node_modules/.bin/prettier
[ -x "$P" ] || { echo "merge-ff: prettier not found at $P" >&2; exit 8; }
# v12 (12-25): each commit's own .prettierignore decides (this checkout's is older: it refused three generated files that
# e7e9893b lists), and the files are checked four at a time. The list sits at the root, as its patterns are relative to it.
T=$(git rev-parse --show-toplevel); export P T
one() { git show "$1:$2" | "$P" --check --ignore-path "$T/.prettierignore.$1" --stdin-filepath "$2" >/dev/null 2>&1 || { [ $? = 2 ] || echo "${1:0:8} $2"; }; }; export -f one
trap 'rm -f "$T"/.prettierignore.[0-9a-f]*' EXIT
# v13 (12-27): the same commits check-range.sh asks about, each against its first parent: what a merge brings in is judged by
# the merge's own tree. One commit in the middle of 102 had a file its successor formatted; its history cannot be rewritten.
for c in $(git rev-list --first-parent "$base..$sha"); do git show "$c:.prettierignore" > "$T/.prettierignore.$c"; done
fmtbad=$(for c in $(git rev-list --first-parent --reverse "$base..$sha"); do git diff-tree --name-only -r -z --diff-filter=AM "$c^1" "$c" | sed -z "s/^/$c\n/"; done | tr '\n' '\0' | xargs -0 -n2 -P4 bash -c 'one "$1" "$2"' _)
[ -z "$fmtbad" ] || { echo -e "merge-ff: these commits are not formatted:\n$fmtbad"; exit 9; }
# v5 (12-21, user: re-gate by change impact, but prove it by program): every commit brought in needs a passing gate
# record for its (tree, parent tree), and the tip a head-full record, in S/gates/ledger.jsonl (S/gates/check-range.sh).
bash "$S/gates/check-range.sh" "$base" "$sha" || exit 10
# v14 (12-30, the user): nothing the user decided is left out of a merge without a word (decisions-check.py).
python3 "$S/decisions-check.py" merge "$(git rev-parse --show-toplevel)" "$sha" || exit 13
# v15 (12-30, the user): an open item of Work Intelligence is done, or says when it will be, before a merge.
python3 "$S/open-items-check.py" merge || exit 14
# v8 (12-22): a commit another session wrote may only touch what its task allows (cloud-intake.sh holds the rule).
bash "$S/cloud-intake.sh" --range "$base" "$sha" || exit 12
# v11 (12-24): a workflow run that was cancelled as a whole and has a newer successful run of the same workflow on this SHA
# is superseded; its check-runs say nothing. A run that ended in failure still blocks, whatever came after it.
wr=$(gh api "repos/Ponpon55837/WorkLog.Ai/actions/runs?head_sha=$sha&per_page=100") || exit 3
superseded=$(jq '[.workflow_runs as $a | $a[] | select(.conclusion=="cancelled") | . as $r | select(any($a[]; .name==$r.name and .conclusion=="success" and .created_at>$r.created_at)) | .check_suite_id]' <<<"$wr") || exit 3
runs=""; for page in 1 2 3; do
  part=$(gh api "repos/Ponpon55837/WorkLog.Ai/commits/$sha/check-runs?per_page=100&page=$page") || exit 3
  runs="$runs$(jq -r --argjson old "$superseded" '.check_runs[]|select(.check_suite.id as $i|$old|index($i)|not)|"\(.status) \(.conclusion) \(.name)"' <<<"$part")"$'\n'
  [ "$(jq '.check_runs|length' <<<"$part")" = 100 ] || break; done
runs=$(sed '/^$/d' <<<"$runs")
[ "$superseded" = "[]" ] || echo "merge-ff: superseded check suites left out: $(tr -d ' \n' <<<"$superseded")"
[ -n "$runs" ] || { echo "merge-ff: no check-runs yet" >&2; exit 4; }
bad=$(echo "$runs" | grep -vE '^completed (success|skipped) ')
[ -z "$bad" ] || { echo "merge-ff: not green:"; echo "$bad"; exit 5; }
# v6 (12-22): the head-full gate no longer runs the other Node lines, so these checks must exist, not only "nothing is red".
missing=""; for n in "Quality (ubuntu-latest, storage)" "Quality (ubuntu-latest, rest)" "Storage (Node 26)"; do
  grep -qxF "completed success $n" <<<"$runs" || missing="$missing\n$n"; done
[ -z "$missing" ] || { echo -e "merge-ff: these CI checks replace local runs and are not there as success:$missing"; exit 11; }
echo "$runs" | awk '{print $2}' | sort | uniq -c
# v10 (12-23): branch protection does not count check-runs from workflow_dispatch (GH006 "7 of 7 required status checks are
# expected" on dbd5900e with all seven green). Push the SHA to a claude/backend-redesign-1.8-* branch first.
for w in CI Equivalence "Scale bench"; do gh api "repos/Ponpon55837/WorkLog.Ai/actions/runs?head_sha=$sha&event=push&per_page=50" --jq '.workflow_runs[]|select(.conclusion=="success")|.name' | grep -qxF "$w" || { echo "merge-ff: no successful push-triggered $w run on $sha; push it to claude/backend-redesign-1.8-<name> first" >&2; exit 12; }; done
git push "$R" "$sha:refs/heads/$br" && mkdir -p "$S/ci-pending" && echo "$br" > "$S/ci-pending/$sha" && echo "merge-ff: now run ci-wait.sh $sha $br (in background) and read every check-run"
