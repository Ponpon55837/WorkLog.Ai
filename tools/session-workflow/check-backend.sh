#!/usr/bin/env bash
# 後端四問（使用者 12-28）。用法：check-backend.sh brief <任務書>｜report <報告>。沒有輸出且結束碼 0 = 通過。
export LC_ALL=C.UTF-8; mode="$1"; f="$2"; fail=0; no() { echo "擋（後端四問）：$1"; fail=1; }
if [ "$mode" = brief ]; then
  grep -qE '^不變式：適用對象＝.{4,}｜時間點＝.{4,}｜正確答案＝.{4,}' "$f" || no "任務書要有一行「不變式：適用對象＝…｜時間點＝…｜正確答案＝…」"
  for k in '^## 後端四問' '掃多少' '誰來算' '重來會怎樣' '呼叫端知道多少'; do grep -qE "$k" "$f" || no "任務書要附 redesign/backend-questions.md 全文（少「$k」）"; done
else
  sec=$(awk '/^## 後端四問/{x=1;next} /^## /{x=0} x' "$f")
  [ -n "$sec" ] || { no "報告缺「## 後端四問」"; exit 1; }
  for k in '不變式' '正確性' '成本'; do grep -q "$k" <<< "$sec" || no "「## 後端四問」沒寫$k"; done
  i=0; for q in 掃多少 誰來算 重來會怎樣 呼叫端知道多少; do i=$((i+1))
    part=$(awk -v h="^### $i" '$0~h{x=1;next} /^### /{x=0} x' <<< "$sec")
    [ -n "$part" ] || { no "缺第 $i 問（### $i $q）"; continue; }
    grep -qE '反例：.{6,}' <<< "$part" || no "第 $i 問（$q）沒有最小反例"
    grep -qE '證據(（[^）]*）)?：|^```|`[^`]+`' <<< "$part" || no "第 $i 問（$q）沒有證據"; done
  need() { local part; part=$(awk -v h="^### $1" '$0~h{x=1;next} /^### /{x=0} x' <<< "$sec"); shift; for w in "$@"; do grep -qE "$w" <<< "$part" || no "沒有談到「$w」"; done; }
  need 1 子查詢 排序 回表 JSON 迴圈; need 3 同時 重送 '晚完成|晚到|舊工作' '終止|重啟'; need 4 空 '未查詢|沒查' '追平|落後' 部分 失敗
fi
exit $fail
