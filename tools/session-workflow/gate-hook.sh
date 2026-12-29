#!/usr/bin/env bash
# PreToolUse gate (2026-12-19). Turns the rules I kept skipping into checks at the tool-call boundary.
# Only string/file checks: no tests, no network, no loops — each run is a few jq/grep calls.
# Exit 0 = allow; exit 2 + stderr = block, and the reason goes back to the model.
export LC_ALL=C.UTF-8
S=/tmp/worklog
in=$(cat)
tool=$(jq -r '.tool_name // empty' <<<"$in")
deny() { echo "gate: $*" >&2; exit 2; }

case "$tool" in
WrapUp|AskUserQuestion)
  # 12-26 使用者再問一次「有實測 找前例 問顧問嗎」：一題要有三份可查的檔案才問得出去。
  while IFS= read -r q; do [ -z "$q" ] || out=$(bash "$S/ask-check.sh" "$q") || deny "這題還不能問使用者（$q）：$out"; done < <(jq -r '(.tool_input.ask // empty), (.tool_input.questions[]?.question)' <<<"$in")
  exit 0 ;;
Agent)
  # Read-only lookup agents cannot change anything; their output is data I judge myself. No brief needed.
  case "$(jq -r '.tool_input.subagent_type // "general-purpose"' <<<"$in")" in
    web-fetch|claude-code-guide|Explore|statusline-setup) exit 0 ;;
  esac
  # 2026-12-22 使用者：「後續opus等切成5.6medium」「sonnet 也改5.6 medium」。實測：開著的工作階段裡 opus／sonnet 別名仍解析成 5.5，
  # settings.json 的 env 不會生效。所以版本寫死在 agent 定義（~/.claude/agents/impl56.md、review56.md），這裡擋掉用別名的派工。
  t=$(jq -r '.tool_input.subagent_type // "general-purpose"' <<<"$in"); m=$(jq -r '.tool_input.model // ""' <<<"$in")
  case "$t" in
    impl56|review56) [ -z "$m" ] || deny "$t 的模型與 effort 由定義檔指定，不要另外寫 model（別名會蓋成 5.5）" ;;
*) case "$m" in
         fable|haiku) ;;
         "") [ "$(jq -r '.tool_input.effort // ""' <<<"$in")" = medium ] || deny "不寫 model 會沿用主會話的模型（Opus 5.6），要寫 effort: medium" ;;
         *) deny "別名 $m 在這個工作階段會跑成 5.5。Opus 5.6：不寫 model、effort: medium（沿用主會話）；Sonnet 5.6：subagent_type: impl56（重新啟動後才載入）" ;;
       esac ;;
  esac
  brief=$(jq -r '.tool_input.prompt // ""' <<<"$in" | grep -oE '(/[^ ]*/scratchpad|/tmp/worklog|S)/redesign/prompt-[^ `"）)]+\.md' | head -1)
  [ -n "$brief" ] || deny "做事的 agent 要引用任務書 S/redesign/prompt-*.md（只讀查詢請用 web-fetch / claude-code-guide / Explore）"
  brief=${brief/#S\//$S/}
  [ -f "$brief" ] || deny "任務書不存在：$brief"
  out=$(timeout 5 bash "$S/check-brief.sh" "$brief" 2>&1) || deny "任務書沒過 check-brief：$out"
  # 2026-12-21「目前仍然保持一次一個agent就好」；12-22「照方案放寬」（到 25 號，最多 3 個、寫程式的最多 1 個）。規則在 agent-slots.sh。
  out=$(bash "$S/agent-slots.sh" take "$brief" "$(jq -r '.tool_input.description // ""' <<<"$in")") || deny "$out"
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
  # Issue and pull request text goes out through a file that outbound-check has read (12-24).
  if grep -qE 'gh[[:space:]]+api' <<<"$cmd" && grep -qE '/(issues|pulls)([/[:space:]"]|$)' <<<"$cmd" && grep -qE -- '(-f|-F|--field|--raw-field)[[:space:]]*(body|title)=' <<<"$cmd"; then
    f=$(grep -oE 'body=@[^[:space:]]+' <<<"$cmd" | head -1 | cut -c7- | tr -d "\"'")
    [ -n "$f" ] || grep -qE -- '[[:space:]]*body=' <<<"$cmd" && [ -z "$f" ] && deny "issue／PR 內文要寫成檔案再用 -F body=@<絕對路徑>，才檢查得到"
    if [ -n "$f" ]; then
      [ -f "$f" ] || deny "body=@ 要用存在的絕對路徑：$f"
      out=$(timeout 10 python3 "$S/outbound-check.py" text "$f" 2>&1) || deny "內文沒過 outbound-check：$out"
    fi
  fi
  grep -qE 'wi/call\.js' <<<"$cmd" && deny "WI 呼叫只能用 S/wi-send.sh <payload>（它檢查完整 OID 與 changedFiles）"
  exit 0 ;;
SendMessage)
  # 2026-12-20：續派既有 agent（SendMessage）以前不經過任務書檢查，B 第 3–5 輪就是這樣繞過的。
  # 交代工作的訊息要引用任務書並通過 check-brief；不引用任務書的只能是短的詢問（≤ 600 字）。
  msg=$(jq -r '.tool_input.message // ""' <<<"$in")
  out=$(bash "$S/rule-check.sh" text - SendMessage <<<"$msg") || deny "$out"
  brief=$(grep -oE '(/[^ ]*/scratchpad|/tmp/worklog|S)/redesign/prompt-[^ `"）)]+\.md' <<<"$msg" | head -1)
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
