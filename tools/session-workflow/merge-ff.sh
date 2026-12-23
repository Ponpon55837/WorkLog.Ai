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
fmtbad=""; for c in $(git rev-list --reverse "$base..$sha"); do for f in $(git diff-tree --no-commit-id --name-only -r --diff-filter=AM "$c"); do
  git show "$c:$f" | "$P" --check --stdin-filepath "$f" >/dev/null 2>&1 || { [ $? = 2 ] || fmtbad="$fmtbad\n${c:0:8} $f"; }; done; done
[ -z "$fmtbad" ] || { echo -e "merge-ff: these commits are not formatted:$fmtbad"; exit 9; }
runs=$(gh api "repos/Ponpon55837/WorkLog.Ai/commits/$sha/check-runs?per_page=100" --jq '.check_runs[]|"\(.status) \(.conclusion) \(.name)"') || exit 3
[ -n "$runs" ] || { echo "merge-ff: no check-runs yet" >&2; exit 4; }
bad=$(echo "$runs" | grep -vE '^completed (success|skipped) ')
[ -z "$bad" ] || { echo "merge-ff: not green:"; echo "$bad"; exit 5; }
echo "$runs" | awk '{print $2}' | sort | uniq -c
git push "$R" "$sha:refs/heads/$br" && mkdir -p "$S/ci-pending" && echo "$br" > "$S/ci-pending/$sha" && echo "merge-ff: now run ci-wait.sh $sha $br (in background) and read every check-run"
