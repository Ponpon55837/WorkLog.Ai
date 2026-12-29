#!/usr/bin/env bash
# Pre/PostToolUse for the cloud session tools (12-24): the cap of 15 lives in S/cloud-slots.sh.
export LC_ALL=C.UTF-8
S=/tmp/worklog
in=$(cat); g() { jq -r "$1 // empty" <<<"$in"; }
title=$(g .tool_input.title)
case "$(g .hook_event_name) $(g .tool_name)" in
  "PreToolUse mcp__claude-code-remote__send_message") python3 "$S/sent-brief.py" <<<"$in" || exit 2
    # 12-30: a rule of import or order goes out only with a model that was run (rule-check.sh).
    out=$(g ".tool_input.message" | bash "$S/rule-check.sh" text - send_message) || { echo "gate: $out" >&2; exit 2; } ;;
  "PreToolUse mcp__claude-code-remote__create_session") python3 "$S/sent-brief.py" <<<"$in" || exit 2; out=$(g ".tool_input.prompt" | bash "$S/rule-check.sh" text - create_session) || { echo "gate: $out" >&2; exit 2; }; out=$(bash "$S/cloud-slots.sh" check "$title") || { echo "gate: $out" >&2; exit 2; } ;;
  "PostToolUse mcp__claude-code-remote__create_session")
    id=$(jq -r '.tool_response|tostring' <<<"$in" | grep -oE 'session_[A-Za-z0-9]+' | head -1); bash "$S/cloud-slots.sh" add "$id" "$title" ;;
  "PostToolUse mcp__claude-code-remote__archive_session") bash "$S/cloud-slots.sh" drop "$(g .tool_input.session_id)" ;;
esac
exit 0
