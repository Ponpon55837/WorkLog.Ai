#!/usr/bin/env bash
# PreToolUse gate (2026-12-19). Turns the rules I kept skipping into checks at the tool-call boundary.
# Only string/file checks: no tests, no network, no loops — each run is a few jq/grep calls.
# Exit 0 = allow; exit 2 + stderr = block, and the reason goes back to the model.
export LC_ALL=C.UTF-8
S=/tmp/claude-0/-home-user-WorkLog-Ai/37d804dd-3511-54e1-ae60-d3e3aaa6f8aa/scratchpad
in=$(cat)
tool=$(jq -r '.tool_name // empty' <<<"$in")
deny() { echo "gate: $*" >&2; exit 2; }

case "$tool" in
Agent)
  # Read-only lookup agents cannot change anything; their output is data I judge myself. No brief needed.
  case "$(jq -r '.tool_input.subagent_type // "general-purpose"' <<<"$in")" in
    web-fetch|claude-code-guide|Explore|statusline-setup) exit 0 ;;
  esac
  brief=$(jq -r '.tool_input.prompt // ""' <<<"$in" | grep -oE '(/[^ ]*/scratchpad|S)/redesign/prompt-[^ `"）)]+\.md' | head -1)
  [ -n "$brief" ] || deny "做事的 agent 要引用任務書 S/redesign/prompt-*.md（只讀查詢請用 web-fetch / claude-code-guide / Explore）"
  brief=${brief/#S\//$S/}
  [ -f "$brief" ] || deny "任務書不存在：$brief"
  out=$(timeout 5 bash "$S/check-brief.sh" "$brief" 2>&1) || deny "任務書沒過 check-brief：$out"
  exit 0 ;;
Bash)
  cmd=$(jq -r '.tool_input.command // ""' <<<"$in")
  if grep -qE 'git[[:space:]]+push' <<<"$cmd" &&
     grep -qE '([[:space:]:]|refs/heads/)(main|claude/backend-redesign-1\.8)([[:space:]"'"'"']|$)' <<<"$cmd"; then
    deny "推整合線或 main 只能用 S/merge-ff.sh <完整 SHA>（它先確認所有 check-run 綠燈）"
  fi
  if grep -qE 'gh[[:space:]]+api' <<<"$cmd" && grep -qE '/comments' <<<"$cmd" && grep -qE '(-f|-F|--field|--raw-field)[[:space:]]*body' <<<"$cmd"; then
    deny "發 GitHub 留言只能用 S/gh-comment.sh <issue> <檔案>（它檢查頁尾、email、本機路徑）"
  fi
  grep -qE 'wi/call\.js' <<<"$cmd" && deny "WI 呼叫只能用 S/wi-send.sh <payload>（它檢查完整 OID 與 changedFiles）"
  exit 0 ;;
SendMessage)
  # 2026-12-20：續派既有 agent（SendMessage）以前不經過任務書檢查，B 第 3–5 輪就是這樣繞過的。
  # 交代工作的訊息要引用任務書並通過 check-brief；不引用任務書的只能是短的詢問（≤ 600 字）。
  msg=$(jq -r '.tool_input.message // ""' <<<"$in")
  brief=$(grep -oE '(/[^ ]*/scratchpad|S)/redesign/prompt-[^ `"）)]+\.md' <<<"$msg" | head -1)
  if [ -n "$brief" ]; then
    brief=${brief/#S\//$S/}
    [ -f "$brief" ] || deny "任務書不存在：$brief"
    out=$(timeout 5 bash "$S/check-brief.sh" "$brief" 2>&1) || deny "任務書沒過 check-brief：$out"
  elif [ "${#msg}" -gt 600 ]; then
    deny "續派工作要寫任務書 S/redesign/prompt-*.md 並在訊息裡引用（不引用任務書的訊息限 600 字內的詢問）"
  fi
  exit 0 ;;
SendUserFile)
  while IFS= read -r f; do
    case "$(basename "$f")" in 決策-*)
      [ -f "$f" ] || deny "檔案不存在：$f"
      grep -qE 'research-[^ ]+\.md' "$f" || deny "決策檔要引用前例研究 research-*.md：$f" ;;
    esac
  done < <(jq -r '.tool_input.files[]? // empty' <<<"$in")
  exit 0 ;;
esac
exit 0
