#!/usr/bin/env bash
# 2026-12-20 v7：研究與顧問任務書要寫明報告須有「## 主張分級」與「## 反例嘗試」（對應 check-review v4）。舊版在 check-brief.v6.sh。
# 2026-12-20 v6：顧問與研究任務書（prompt-adv-*、prompt-research-*）要寫「資源：不安裝依賴、不跑建置與測試」，或「資源：可跑測試：<理由>」（使用者 12-20：派出的任務不能干擾進行中的 agent；機器只有 4 核）。舊版在 check-brief.v5.sh。
# 2026-12-20 v5：實作任務書（prompt-impl-*）引用紅隊報告 rt-*.md 時，研究（第 2 輪起）與顧問（第 3 輪起）必須比最新那份紅隊報告新，舊的研究不算（使用者 12-20：除了重新評估也要派查詢子代理，要用程式擋）。舊版在 check-brief.v4.sh。
# 2026-12-19 v4：第 3 輪起須引用 research-*.md 與 advice-*.md。v3：加輪次上限（使用者 12-19：只改測試的項目最多兩輪；第 3 輪起退一步要把「停止」列為選項）。舊版在 check-brief.v2.sh。
export LC_ALL=C.UTF-8
f="$1"; fail=0
grep -qF "## 原則與證據" "$f" || { echo "缺：原則與證據段落（附上 S/redesign/brief-principles.md）"; fail=1; }
grep -qE "S/redesign/research-[^ ]+\.md|不做前例研究：" "$f" || { echo "缺：前例研究路徑，或「不做前例研究：理由」"; fail=1; }
grep -qE "## (輸出|完成條件|驗收)" "$f" || { echo "缺：完成條件或輸出"; fail=1; }
line=$(grep -oE "輪次：[^｜]+ 第 [0-9]+ 輪｜產品改動：(有|無)" "$f" | head -1)
if [ -z "$line" ]; then echo "缺：「輪次：<項目> 第 N 輪｜產品改動：有/無」"; fail=1
else
  n=$(echo "$line" | grep -oE "第 [0-9]+ 輪" | grep -oE "[0-9]+"); p=$(echo "$line" | grep -oE "(有|無)$")
  [ "$p" = "無" ] && [ "$n" -gt 2 ] && { echo "擋：只改測試的項目已到第 $n 輪（上限 2）。除產品錯外開後續卡並收工"; fail=1; }
  [ "$n" -ge 3 ] && ! grep -qE "退一步：.*停止" "$f" && { echo "缺：第 $n 輪要有「退一步：……」且把「停止」列為選項"; fail=1; }
  # v4（12-19 使用者：不准再鑽牛角尖不問顧問不派查詢）：第 3 輪起必須引用前例研究與顧問意見，且檔案要存在
  if [ "$n" -ge 3 ]; then
    for k in research advice; do
      r=$(grep -oE "redesign/$k-[A-Za-z0-9._-]+\.md" "$f" | head -1)
      if [ -z "$r" ] || [ ! -f "$(dirname "$0")/$r" ]; then echo "擋：第 $n 輪要引用已存在的 redesign/$k-*.md（先查前例、先問顧問）"; fail=1; fi
    done
  fi
fi
# v4（12-19 使用者：顧問要讀完參考資料）：顧問任務書（檔名 prompt-adv-*）要有「## 必讀清單」，並要求報告有「## 參考資料對照」。
case "$(basename "$f")" in prompt-adv-*)
  grep -qF "## 必讀清單" "$f" || { echo "缺：顧問任務書要有「## 必讀清單」"; fail=1; }
  grep -qF "## 參考資料對照" "$f" || { echo "缺：要求顧問報告有「## 參考資料對照」"; fail=1; } ;;
esac
# v5：紅隊之後的實作輪，研究與顧問要在該紅隊報告之後才產生（mtime 比較）；「不做前例研究」不能抵。
case "$(basename "$f")" in prompt-impl-*)
  d=$(dirname "$0")
  rts=$(grep -oE "redesign/rt-[A-Za-z0-9._-]+\.md" "$f" | sort -u)
  if [ -n "$rts" ] && [ -n "${n:-}" ] && [ "$n" -ge 2 ]; then
    newest=0; newest_f=
    for r in $rts; do [ -f "$d/$r" ] || { echo "擋：引用的紅隊報告不存在：$r"; fail=1; continue; }
      m=$(stat -c %Y "$d/$r"); [ "$m" -gt "$newest" ] && { newest=$m; newest_f=$r; }; done
    kinds=research; [ "$n" -ge 3 ] && kinds="research advice"
    for k in $kinds; do ok=0
      for r in $(grep -oE "redesign/$k-[A-Za-z0-9._-]+\.md" "$f" | sort -u); do
        [ -f "$d/$r" ] && [ "$(stat -c %Y "$d/$r")" -gt "$newest" ] && ok=1; done
      [ $ok = 1 ] || { echo "擋：第 $n 輪接在紅隊 $newest_f 之後，要引用在它之後產生的 redesign/$k-*.md（紅隊點出的根因或替代案先派查詢子代理$( [ $k = advice ] && echo '、再問顧問')）"; fail=1; }
    done
  fi ;;
esac
# v6：顧問與研究不得搶 CPU，除非明寫理由（主 session 要確認當時沒有在量效能的實作者）。
case "$(basename "$f")" in prompt-adv-*|prompt-research-*)
  grep -qE "資源：(不安裝依賴、不跑建置與測試|可跑測試：.{4,})" "$f" || { echo "缺：「資源：不安裝依賴、不跑建置與測試」或「資源：可跑測試：<理由>」"; fail=1; } ;;
esac
case "$(basename "$f")" in prompt-adv-*|prompt-research-*)
  grep -qF "主張分級" "$f" && grep -qF "反例嘗試" "$f" || { echo "缺：任務書要要求報告有「## 主張分級」（實測／讀碼／前例／推論；第三方工具行為要附 ≤5 秒最小實驗）與「## 反例嘗試」"; fail=1; } ;;
esac

# v9（12-20，使用者：「查前例、盤點、再以第一性原理出發，不要疊床架屋，這樣才有連貫」「不要用記憶，用程式」）
# 守「全部某某都要滿足」的設計，必須照順序串起來，每一步引用上一步的產出：
#   1. WI 工作記錄查詢（S/wi-q/*.out，經 wi-send.sh 的 work_get_context／work_search 輸出）
#   2. 前例研究（redesign/research-*.md，非盤點檔）
#   3. 盤點研究（redesign/research-*-(inventory|exits|writes)*.md）：它的任務書要引用 1 與 2
#   4. 顧問與實作任務書：要引用 1 與 3
# 檔案必須存在；WI 輸出要含 "outcome"（真的查過，不是空檔）。
d0=$(dirname "$0")
# v10：WI 回應若把相關記錄列進 omitted（relevant.*），任務書要再引用至少一份補讀輸出（同樣在 S/wi-q/），否則等於漏讀。
# 首查 = 同名 .json 的 operation 是 work_get_context；補讀 = 其他 work_read 操作（work_search_knowledge、work_get_session…）。
wi_ok() { local w n=0 om=0 fu=0
  for w in $(grep -oE "wi-q/[A-Za-z0-9._-]+\.out" "$f" | sort -u); do
    grep -q outcome "$d0/$w" 2>/dev/null || continue; n=$((n+1))
    if grep -q '"operation":"work_get_context"' "$d0/${w%.out}.json" 2>/dev/null; then grep -q 'relevant\.' "$d0/$w" && om=1; else fu=1; fi; done
  [ $n -ge 1 ] || return 1
  [ $om = 0 ] || [ $fu = 1 ] || { echo "擋（連貫 1b）：WI 輸出有被省略的相關記錄（omitted relevant.*），要照 readWith 補讀並引用補讀輸出 S/wi-q/*.out"; return 1; }; }
prior_ok() { local r; for r in $(grep -oE "redesign/research-[A-Za-z0-9._-]+\.md" "$f"); do
  [[ "$r" =~ (inventory|exits|writes) ]] && continue; [ -f "$d0/$r" ] && return 0; done; return 1; }
inv_ok() { local r; r=$(grep -oE "redesign/research-[A-Za-z0-9._-]*(inventory|exits|writes)[A-Za-z0-9._-]*\.md" "$f" | head -1); [ -n "$r" ] && [ -f "$d0/$r" ]; }
allx() { grep -vF '四問' "$f" | grep -qE '(所有|全部|每一個|每個)(出口|寫入路徑|寫入|讀取|讀者|呼叫點|入口)|不變式'; }
case "$(basename "$f")" in
  prompt-research-*inventory*|prompt-research-*exits*|prompt-research-*writes*)
    wi_ok || { echo "擋（連貫 1）：盤點任務書要引用 WI 查詢輸出 S/wi-q/*.out（先用 wi-send.sh 跑 work_get_context）"; fail=1; }
    prior_ok || { echo "擋（連貫 2）：盤點任務書要引用一份存在的前例研究 redesign/research-*.md"; fail=1; } ;;
  # v11（12-20）：關鍵字猜測漏掉了 A（守全部 Git 入口，卻沒寫「所有出口」等字）。改成明示聲明：
  # 實作與顧問任務書都要寫「不變式範圍：全部（…）」或「不變式範圍：單點（理由）」。
  # WI 查詢每份都要（使用者的每 issue 規則：先查 WI）；「全部」再要前例與盤點；聲明「單點」卻命中關鍵字也擋。
  prompt-impl-*|prompt-adv-*)
    scope=$(grep -oE "不變式範圍：(全部|單點)" "$f" | head -1)
    [ -n "$scope" ] || { echo "缺：「不變式範圍：全部（守的是哪一類的全部）」或「不變式範圍：單點（理由）」"; fail=1; }
    if [ "$scope" = "不變式範圍：單點" ] && ! grep -qE "不變式範圍：單點（.{6,}）" "$f"; then
      echo "擋：「不變式範圍：單點」要在括號寫明為什麼只有一處（≥6 字）"; fail=1; fi
    wi_ok || { echo "擋（連貫 1）：實作與顧問任務書要引用 WI 查詢輸出 S/wi-q/*.out（work_get_context，有省略要補讀）"; fail=1; }
    if [ "$scope" = "不變式範圍：全部" ]; then
      prior_ok || { echo "擋（連貫 2）：守全部的任務書要直接引用前例研究 redesign/research-*.md"; fail=1; }
      inv_ok || { echo "擋（連貫 3）：守全部的任務書要先派盤點研究（redesign/research-*-inventory|exits|writes.md）並引用"; fail=1; }
    fi ;;
esac
# v12b：盤點研究的任務書（prompt-research-*，寫到「盤點」）要要求報告附 ```inv 查詢區塊與「基準：<SHA>」，讓 inv-refresh.sh 可重算。
case "$(basename "$f")" in prompt-research-*) if grep -qF "盤點" "$f" && ! grep -qF '```inv' "$f"; then
  echo "缺（盤點刷新）：盤點研究要要求報告附「基準：<40 位 SHA>」與 \`\`\`inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令），格式見 S/inv-refresh.sh 開頭"; fail=1; fi;; esac
# v12（12-21）：盤點是查詢，不是快照。引用的研究檔若含 ```inv 區塊（基準 SHA＋查詢列），就要有 inv-refresh.sh 的輸出
# <檔名>.refresh.out：它記的 head 必須等於該 worktree 現在的 HEAD（派工前剛刷新），且每個 CHANGED 列的 ID 都要在任務書裡出現（寫明處置）。
for r in $(grep -oE "redesign/research-[A-Za-z0-9._-]+\.md" "$f" | sort -u); do
  [ -f "$d0/$r" ] && grep -q '^```inv' "$d0/$r" || continue
  o="$d0/${r%.md}.refresh.out"
  if [ ! -f "$o" ]; then echo "擋（盤點刷新）：$r 是可重算的盤點，派工前先跑 bash S/inv-refresh.sh S/$r <worktree>"; fail=1; continue; fi
  wt=$(sed -n 's/^worktree: //p' "$o"); hd=$(sed -n 's/^head: //p' "$o")
  now=$(git -C "$wt" rev-parse HEAD 2>/dev/null)
  [ -n "$now" ] && [ "$now" = "$hd" ] || { echo "擋（盤點刷新）：$o 是在 ${hd:0:8} 刷新的，$wt 現在是 ${now:0:8}；重跑 inv-refresh.sh"; fail=1; continue; }
  for id in $(awk '$1=="CHANGED"{print $2}' "$o"); do
    grep -qF "$id" "$f" || { echo "擋（盤點刷新）：$r 的 $id 在現況變了（$o），任務書要寫明處置"; fail=1; }
  done
done
[ $fail = 0 ] && echo "通過：$f"; exit $fail
