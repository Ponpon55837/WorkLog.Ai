#!/usr/bin/env bash
# publish-brief.sh <name> "<commit title>" [name...]: check redesign/prompt-<name>.md, then publish it to claude/exit-gate-scripts.
# The tool's shell ignores `set -e` (12-27: a brief that check-brief refused was pushed all the same), so the order
# check -> outbound -> commit -> push is held here, where a refusal ends the script.
set -euo pipefail
S=$(cd "$(dirname "$0")" && pwd); title=$1; shift
for n in "$@"; do
  bash "$S/check-brief.sh" "$S/redesign/prompt-$n.md" | tee "$S/.pb.$$"
  grep -q '^通過' "$S/.pb.$$" || { rm -f "$S/.pb.$$"; echo "publish-brief: 沒過，不推"; exit 1; }
  rm -f "$S/.pb.$$"
  out=$(python3 "$S/outbound-check.py" text "$S/redesign/prompt-$n.md"); [ -z "$out" ] || { echo "$out"; exit 1; }
done
for n in "$@"; do cp "$S/redesign/prompt-$n.md" "$S/w-gs/tools/session-workflow/briefs/$n.md"; done
git -C "$S/w-gs" add tools
git -C "$S/w-gs" -c user.name=Claude -c user.email=noreply@anthropic.com commit -qm "$title

Co-Authored-By: Claude Code <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE"
bash "$S/push-stream.sh" "$S/w-gs" claude/exit-gate-scripts
