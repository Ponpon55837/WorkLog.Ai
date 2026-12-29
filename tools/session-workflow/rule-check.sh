#!/usr/bin/env bash
# rule-check.sh (12-30, the user: 「訂規則沒用阿 你會忘記」). A rule of import, merge or order leaves this machine only with
# the receipt of a model run here. 12-29: a rule I had accepted without a run still brought an old text back in 1.4% of cases.
#   run <model.mjs>        runs it, and writes rules/<sha256>.ok when it proves the rule
#   text <file|-> <where>  refuses a text that decides such a rule without naming a model that has a receipt
# What a model must print:
#   隨機 <n>            n >= 10000 random histories, judged by a truth of its own (what each writer had read)
#   遺失 0              nothing goes, or comes back, without a question
#   基準 <name> 紅      the rule in use today, run beside it: it must be caught, or the model cannot see the defect
#   錯版 <name> 紅      at least two wrong versions; every exception of the rule has one that takes it out
set -u; export LC_ALL=C.UTF-8
S=$(cd "$(dirname "$0")" && pwd); no() { echo "rule-check: $*"; exit 1; }
receipt() { echo "$S/rules/$(sha256sum "$1" | cut -c1-64).ok"; }
case ${1:-} in
run)
  m=$2; [ -s "$m" ] || no "沒有這個模型：$m"
  out=$(timeout 90 "$S/nodes/node-v26.15.1-linux-x64/bin/node" "$m" 2>&1) || no "模型沒跑完或自己判定失敗：$(tail -3 <<<"$out")"
  n=$(grep -oE '^隨機 [0-9]+' <<<"$out" | grep -oE '[0-9]+' | head -1); [ "${n:-0}" -ge 10000 ] || no "隨機案例不到 10000（${n:-0}）"
  grep -qxE '遺失 0' <<<"$out" || no "會無聲遺失：$(grep -m1 '^遺失' <<<"$out")"
  grep -qE '^基準 .+ 紅$' <<<"$out" || no "現行規則沒有一起跑出紅，模型看不到這個缺陷"
  ! grep -qE '^錯版 .+ 綠$' <<<"$out" || no "有錯版沒抓到：$(grep -E '^錯版 .+ 綠$' <<<"$out" | head -3)"
  [ "$(grep -cE '^錯版 .+ 紅$' <<<"$out")" -ge 2 ] || no "錯版至少兩個"
  printf '%s\n' "$out" > "$(receipt "$m")"; echo "通過：$(basename "$m")（隨機 $n，遺失 0）" ;;
text)
  t=$(cat "${2/#-//dev/stdin}")
  # A decision, not a report: a verb of deciding near a word of these rules.
  D='(改採|採用|改用|換成|改成|規則是|定為|不變式|公式)'; W='(合併規則|匯入規則|版本順序|目前版本|先後|計次|版本碼|第一碼|vv|正文與歷史|歷史裡最晚|（時間, ?id）|\(時間, ?id\))'
  grep -qE "$D.{0,80}$W|$W.{0,80}$D" <<<"$t" || exit 0
  # 規則模型：<file> | 規則模型：沿用 <file> | 規則模型：無新規則（理由）
  l=$(grep -oE '規則模型：[^[:space:]，。]+(（[^）]{6,}）)?' <<<"$t" | head -1); [ -n "$l" ] || no "這段在定匯入或合併規則，要寫「規則模型：models/<檔>.mjs」（先 rule-check.sh run），或「規則模型：無新規則（理由）」"
  if [[ $l == 規則模型：無新規則（* ]]; then printf '%s\t%s\t%s\n' "$(date -u +%FT%TZ)" "${3:-}" "$l" >> "$S/rules/no-new-rule.tsv"; exit 0; fi
  m=$(grep -oE '[A-Za-z0-9._/-]+\.mjs' <<<"$l"); [ -s "$S/$m" ] || no "沒有這個模型：$m"
  r=$(receipt "$S/$m"); [ -s "$r" ] || no "$m 還沒跑過，或跑過之後又改了：bash rule-check.sh run $m"
  # An exception names what the base formula lacks and the wrong version that proves it is needed.
  x=$(grep -oE '例外：.*' <<<"$t" | head -1); [ -n "$x" ] || no "要有一行「例外：無」，或「例外：<內容>｜基本式子缺了：<條件>｜錯版：<模型裡拿掉它的名字>」"
  [[ $x == 例外：無* ]] || { v=$(sed -nE 's,.*錯版：([^｜]+).*,\1,p' <<<"$x"); [ -n "$v" ] && [[ $x == *基本式子缺了：* ]] && grep -qxF "錯版 $v 紅" "$r" || no "例外沒有證據：要寫基本式子缺了什麼，且模型裡拿掉它會紅"; } ;;
*) no "用法：run <model> | text <file|-> [where]" ;;
esac
