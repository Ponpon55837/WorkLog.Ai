#!/usr/bin/env bash
# handoff-pack.sh: pack everything another container needs to take over (12-26). Output S/handoff/*, private: never push it.
#   1-workflow  scripts, briefs, rulings, reports, queues, gate records, WI payloads, hooks and agent definitions
#   2-data      Work Intelligence database (online backup, integrity checked), memory notes, the released 1.7.36 build
#   3..5-commits-*  one git bundle per local repository: every branch tip GitHub does not hold
set -eu
S=$(cd "$(dirname "$0")" && pwd); O=$S/handoff; T=$O/tmp; cd "$S"
mkdir -p "$T/data" "$T/claude"; rm -f "$O"/[0-9]-*
NODE=$S/nodes/node-v26.15.1-linux-x64/bin/node
{ find . -maxdepth 1 -type f -size -1500k \( -name '*.sh' -o -name '*.py' -o -name '*.mjs' -o -name '*.md' -o -name '*.sha256' -o -name '*.accepted' -o -name '*.tsv' -o -name 'cleanup-keep.txt' \) -printf '%P\0'
  find redesign collected -maxdepth 1 -type f -size -3M ! -name '*.sqlite*' ! -name '*.db' -printf '%p\0'
  # The approved screens are what the work is judged by, so they go with their pictures (the other pictures stay out).
  [ ! -d redesign/approved-ui ] || find redesign/approved-ui -type f -size -3M -printf '%p\0'
  for d in redesign/cloud redesign/local redesign/*-probes redesign/tw asks tidy for-user comments issue-bodies wi-q gates ci-ready cloud-open agents-running realuse impl-p33 rtrot value-end wi/call.js; do
    [ -e "$d" ] || { echo "沒有 $d" >&2; continue; }
    find "$d" \( -name node_modules -o -name .git \) -prune -o -type f -size -3M ! -name '*.sqlite*' ! -name '*.png' -printf '%p\0'
  done; } | sort -zu > "$T/list"
cp -r ~/.claude/hooks ~/.claude/agents ~/.claude/settings.json "$T/claude/"; rm -f "$T"/claude/hooks/*.v[0-9-]* "$T"/claude/hooks/*pre*
echo "$S" > "$T/claude/old-scratchpad-path"
tar czf "$O/1-workflow.tgz" --null -T "$T/list" -C "$T" claude
"$NODE" bk.mjs real/work.sqlite "$T/data/work.sqlite" | grep -q "'ok'"
cp real/broker1736.mjs rel1736/work-intelligence-1.7.36.tgz safe/notes-*.tgz "$T/data/"
tar czf "$O/2-data.tgz" -C "$T" data
git -C full-clone fetch -q https://github.com/Ponpon55837/WorkLog.Ai '+refs/heads/*:refs/br/now/*'
git -C full-clone for-each-ref --format='%(objectname)' refs/br/now | sort -u > "$T/have"
# Three object stores hold local-only branches; each gets a bundle whose prerequisites are commits GitHub has.
i=3; for r in clone:full-clone main:$(ls -d /home/*/WorkLog.Ai) w675:w-675; do
  # Nothing GitHub lacks: git refuses an empty bundle, so there is none.
  [ "$(git -C "${r#*:}" rev-list --count --branches --not $(git -C "${r#*:}" cat-file --batch-check='%(objectname) %(objecttype)' < "$T/have" | awk '$2=="commit"{print $1}'))" != 0 ] || { i=$((i+1)); continue; }
  { git -C "${r#*:}" for-each-ref --format='%(refname)' refs/heads
    git -C "${r#*:}" cat-file --batch-check='%(objectname) %(objecttype)' < "$T/have" | awk '$2=="commit"{print "^"$1}'; } \
    | git -C "${r#*:}" bundle create -q "$O/$i-commits-${r%%:*}.bundle" --stdin; i=$((i+1)); done
cp handoff-restore.sh handoff-worktrees.sh for-user/交接-2026-12-26.md "$O/"
rm -rf "$T"; chmod 600 "$O"/[0-9]-*; (cd "$O" && sha256sum [0-9]-* 交接-*.md handoff-*.sh > SHA256SUMS); ls -l "$O"
