#!/usr/bin/env bash
# 2026-12-20 v7：研究與顧問任務書要寫明報告須有「## 主張分級」與「## 反例嘗試」（對應 check-review v4）。舊版在 check-brief.v6.sh。
# 2026-12-20 v6：顧問與研究任務書（prompt-adv-*、prompt-research-*）要寫「資源：不安裝依賴、不跑建置與測試」，或「資源：可跑測試：<理由>」（使用者 12-20：派出的任務不能干擾進行中的 agent；機器只有 4 核）。舊版在 check-brief.v5.sh。
# 2026-12-20 v5：實作任務書（prompt-impl-*）引用紅隊報告 rt-*.md 時，研究（第 2 輪起）與顧問（第 3 輪起）必須比最新那份紅隊報告新，舊的研究不算（使用者 12-20：除了重新評估也要派查詢子代理，要用程式擋）。舊版在 check-brief.v4.sh。
# 2026-12-19 v4：第 3 輪起須引用 research-*.md 與 advice-*.md。v3：加輪次上限（使用者 12-19：只改測試的項目最多兩輪；第 3 輪起退一步要把「停止」列為選項）。舊版在 check-brief.v2.sh。
export LC_ALL=C.UTF-8
f="$1"; fail=0
grep -qF "## 原則與證據" "$f" || { echo "缺：原則與證據段落（附上 S/redesign/brief-principles.md）"; fail=1; }
grep -qE "S/redesign/research-[^ ]+\.md|不做前例研究：" "$f" || { echo "缺：前例研究路徑，或「不做前例研究：理由」"; fail=1; }
# 12-30 使用者：「查前例啊 不是要按照規則來嗎」。設計（交設計、規格或原型）的任務書，前例與顧問都要有檔案；一句「不做前例研究」不能放行。
if grep -m3 -E '^#|^輪次' "$f" | grep -qE '設計|規格|原型' && ! grep -m1 '^#' "$f" | grep -qE '顧問|前例'; then
  for k in research advice; do r=$(grep -oE "redesign/$k-[A-Za-z0-9_.-]+\.md" "$f" | head -1); [ -n "$r" ] && [ -s "$(dirname "$0")/$r" ] || { echo "缺（設計）：S/redesign/$k-<主題>.md 要存在並寫在任務書裡"; fail=1; }; done
fi
grep -qE "## (輸出|完成條件|驗收)" "$f" || { echo "缺：完成條件或輸出"; fail=1; }
line=$(grep -oE "輪次：[^｜]+ 第 [0-9]+ 輪｜產品改動：(有|無)" "$f" | head -1)
if [ -z "$line" ]; then echo "缺：「輪次：<項目> 第 N 輪｜產品改動：有/無」"; fail=1
else
  n=$(echo "$line" | grep -oE "第 [0-9]+ 輪" | grep -oE "[0-9]+"); p=$(echo "$line" | grep -oE "(有|無)$"); p_item=$p
  # 12-27：使用者可以對一個項目的一輪破例。破例只認問過的那一題：任務書寫「使用者破例：第 N 輪 asks/<檔>.md」，該檔要有使用者的回答，
  # 而且題目裡寫了破例的那一輪；換一個項目或再多一輪都不算。
  exc=$(grep -oE "使用者破例：第 $n 輪 asks/[A-Za-z0-9._-]+\.md" "$f" | head -1 | grep -oE "asks/.*"); exempt=0
  item=$(echo "$line" | sed -E 's/輪次：(.+) 第 [0-9]+ 輪.*/\1/')
  [ -n "$exc" ] && grep -q "^使用者答：" "$(dirname "$0")/$exc" 2>/dev/null && grep -qxF "破例項目：$item 第 $n 輪" "$(dirname "$0")/$exc" && exempt=1
  [ "$p" = "無" ] && [ "$n" -gt 2 ] && [ $exempt = 0 ] && { echo "擋：只改測試的項目已到第 $n 輪（上限 2）。除產品錯外開後續卡並收工"; fail=1; }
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
# v32（12-31 使用者：「不是要經過規則要求嗎 而且也要四問阿 怎麼會沒抓到同類問題」）：以前只看檔名，雲端任務書不叫 prompt-impl-* 就整批繞過。
# 種類改看內容：輪次行寫「產品改動：有」的都是實作任務書，不論檔名。
# v34（12-31 外部審查）：輪次行只解析一次（上面的 p），不再另外掃前幾行；宣告互相矛盾就擋。角色由檔名加查，不能抵掉實作檢查。
decl=$(grep -oE "輪次：[^｜]+ 第 [0-9]+ 輪｜產品改動：(有|無)" "$f" | sort -u)
[ "$(echo "$decl" | grep -oE '產品改動：(有|無)' | sort -u | wc -l)" -le 1 ] || { echo "擋（宣告矛盾）：同一份任務書同時寫了「產品改動：有」與「無」"; fail=1; }
kind=$(basename "$f"); role=$kind
[ "${p:-}" = "有" ] && case "$kind" in prompt-impl-*) : ;; *) kind="prompt-impl-${kind#prompt-}" ;; esac
case "$role" in prompt-adv-*)
  grep -qF "## 必讀清單" "$f" || { echo "缺：顧問任務書要有「## 必讀清單」"; fail=1; }
  grep -qF "## 參考資料對照" "$f" || { echo "缺：要求顧問報告有「## 參考資料對照」"; fail=1; } ;;
esac
# v5：紅隊之後的實作輪，研究與顧問要在該紅隊報告之後才產生（mtime 比較）；「不做前例研究」不能抵。
case "$kind" in prompt-impl-*)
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
case "$role" in prompt-adv-*|prompt-research-*)
  grep -qE "資源：(不安裝依賴、不跑建置與測試|可跑測試：.{4,})" "$f" || { echo "缺：「資源：不安裝依賴、不跑建置與測試」或「資源：可跑測試：<理由>」"; fail=1; } ;;
esac
case "$role" in prompt-adv-*|prompt-research-*)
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
  # v26（12-26，使用者：「wi你有用正常使用者跟agent操作的方式使用嗎」）：任務書都引用同一份舊盤點，不是當次查的。
  #   own(f) ⟺ ∃ 引用的 work_get_context：查詢在 24 小時內 ∧ 它的 task 提到本文標題的某個 issue 編號（標題沒有編號就只看時間）；另要引用至少一份 work_recall。
  local own=0 rec=0 iss; iss=$(grep -m1 '^# ' "$f" | grep -oE '#[0-9]+' | sort -u)
  for w in $(grep -oE "wi-q/[A-Za-z0-9._-]+\.out" "$f" | sort -u); do local j="$d0/${w%.out}.json"; [ -f "$j" ] && [ -f "$d0/$w" ] || continue
    [ $(( $(date +%s) - $(stat -c %Y "$d0/$w") )) -le 86400 ] || continue
    grep -qE '"operation": ?"work_recall"' "$j" && rec=1
    grep -qE '"operation": ?"work_get_context"' "$j" && { [ -z "$iss" ] && own=1; local i; for i in $iss; do grep -qE "$i([^0-9]|\$)" "$j" && own=1; done; }; done
  [ $own = 1 ] && [ $rec = 1 ] || { echo "擋（連貫 1c）：這件工作還沒有當次的 WI 查詢；用 work_get_context（task 寫這幾張 issue）和 work_recall 各查一次並引用輸出"; return 1; }
  [ $om = 0 ] || [ $fu = 1 ] || { echo "擋（連貫 1b）：WI 輸出有被省略的相關記錄（omitted relevant.*），要照 readWith 補讀並引用補讀輸出 S/wi-q/*.out"; return 1; }; }
prior_ok() { local r; for r in $(grep -oE "redesign/research-[A-Za-z0-9._-]+\.md" "$f"); do
  [[ "$r" =~ (inventory|exits|writes) ]] && continue; [ -f "$d0/$r" ] && return 0; done; return 1; }
inv_ok() { local r; r=$(grep -oE "redesign/research-[A-Za-z0-9._-]*(inventory|exits|writes)[A-Za-z0-9._-]*\.md" "$f" | head -1); [ -n "$r" ] && [ -f "$d0/$r" ]; }
allx() { grep -vF '四問' "$f" | grep -qE '(所有|全部|每一個|每個)(出口|寫入路徑|寫入|讀取|讀者|呼叫點|入口)|不變式'; }
case "$kind" in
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
# v33（12-31，同上）：範圍寫小了，實作的人只會在範圍裡找同類，照樣過關。所以劃在外面的要逐項寫出來：「範圍外：<哪一類>＝<理由>；…」。
# 單點也要引用盤點。沒有東西在範圍外時寫「範圍外：無（怎麼查的，≥10 字）」。
case "$kind" in prompt-impl-*)
  out=$(grep -oE '^範圍外：.+' "$f" | head -1)
  if [ -z "$out" ]; then echo "擋（同類範圍）：缺「範圍外：<哪一類>＝<理由>；…」；先找同樣的錯還會出現在哪些資料表、入口、畫面，不處理的逐項寫理由"; fail=1
  elif [[ "$out" == 範圍外：無* ]]; then echo "$out" | grep -qE '^範圍外：無（.{10,}）' || { echo "擋（同類範圍）：「範圍外：無」要寫怎麼查的（≥10 字）"; fail=1; }
  elif ! python3 -c 'import sys;b=sys.argv[1][4:].strip("；。").split("；");sys.exit(any("＝" not in x or len(x.split("＝",1)[1].strip())<4 for x in b))' "$out"; then echo "擋（同類範圍）：範圍外每一項都要寫成「哪一類＝理由（≥4 字）」"; fail=1; fi
  inv_ok || { echo "擋（同類範圍）：要引用盤點 redesign/research-*-inventory|exits|writes.md（單點也要）"; fail=1; } ;;
esac
# v12b：盤點研究的任務書（prompt-research-*，寫到「盤點」）要要求報告附 ```inv 查詢區塊與「基準：<SHA>」，讓 inv-refresh.sh 可重算。
case "$role" in prompt-research-*) if grep -qF "盤點" "$f" && ! grep -qF '```inv' "$f"; then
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
# v13（12-21，使用者：「爲啥啊 這樣亂寫又浪費掉很多時間等測試」）
# 起因：A3 r3 的 migration 69 加了 work_events.origin，讀事件的 SELECT e.* 默默把新欄位讀進每一列，
# 到 HEAD 的 Scale 才紅（session.detail VM steps 超過上限），重寫 4 個 commit 再重跑。
# 規則：任務書只要提到新增欄位或 migration，就要有一行「欄位讀者：<表> …」，寫出該表所有 SELECT *／<別名>.* 讀者
# （附查詢指令，例如 git grep -nE "SELECT [a-z]+\.\*|SELECT \*" HEAD -- packages/storage/src）與處置：
# 改成列出欄位，或說明為何該讀者需要新欄位。
# v28（12-26，使用者：「要確保agent真的理解 而不是你認為她能理解」）：會改到 Agent 看得到的回應的實作任務書，要附理解測試的結果或把它列為驗收，或寫明回應形狀不變。
case "$kind" in prompt-impl-*) if grep -qE 'apps/mcp|work_(list|get|search|recall|finalize|describe)' "$f"; then
  grep -qE 'agent-comprehension\.md|Agent 看得到的回應：不變（.{4,}）' "$f" || { echo "擋：這份會碰到給 Agent 的回應；附 redesign/agent-comprehension.md 的理解測試，或寫「Agent 看得到的回應：不變（理由）」"; fail=1; }; fi ;; esac
# v27（12-26，使用者：「派出的平行也要讓他們做好程式碼品質 不是只有寫好數學式 演算法 功能能用就叫做好」）
case "$kind" in prompt-impl-*) grep -q '整潔關卡' "$f" && grep -q '## 程式碼品質' "$f" || { echo "擋：實作任務書要附 redesign/quality-block.md 全文（## 程式碼品質、整潔關卡）"; fail=1; } ;; esac
case "$kind" in prompt-impl-*|prompt-advisor-*|prompt-adv-*)
  if grep -qE 'ADD COLUMN|ALTER TABLE|migration ?[0-9]+|新增欄位|新欄位|加欄位' "$f"; then
    grep -qE '欄位讀者：' "$f" || { echo "缺（欄位讀者）：任務書提到新增欄位或 migration，要有一行「欄位讀者：<表> …」，列出該表的 SELECT *／<別名>.* 讀者（附 git grep 指令）與處置；A3 r3 的 origin 欄就是被 SELECT e.* 讀進才讓 Scale 紅"; fail=1; }
  fi;;
esac
# v14（12-21，使用者：外部專案前例驗收補強，Phase 2–4 的反例要在各階段既有驗收中逐項標覆蓋）
# Phase 2／3／4 的任務書要引用 redesign/ruling-external-prior-art-659.md，避免開工時忘了這批反例。
if grep -qE 'Phase ?[234]|P[234]-[0-9]' "$f" && ! grep -qE '不屬 Phase 2–4' "$f"; then
  grep -qF 'ruling-external-prior-art-659.md' "$f" || { echo "缺（外部前例）：Phase 2–4 的任務書要引用 S/redesign/ruling-external-prior-art-659.md，逐項標「已覆蓋（測試名）／缺」；若只是順帶提到其他階段，寫一行「不屬 Phase 2–4」"; fail=1; }
fi
# v15（12-21）：Phase 2 任務書另要引用 P2-0 補充裁決（微批次雙指標差分、公平性公式的 B 定義、取鎖活性、影子比對、L 級空間與冷重建）。
if grep -qE 'Phase ?2|P2-[0-9]' "$f" && ! grep -qE '不屬 Phase 2–4' "$f"; then
  grep -qF 'ruling-p2-0-supplement.md' "$f" || { echo "缺（P2-0 補充裁決）：Phase 2 的任務書要引用 S/redesign/ruling-p2-0-supplement.md，依其第八節順序並逐項標「已覆蓋（測試名）／缺」"; fail=1; }
fi
# v16（12-22，使用者：「儘量在設計階段就先掃除這些障礙 不然實作時來回很容易歪掉而且測試會消耗非常多時間」）
# 守「全部」且有產品改動的實作任務書，第一輪開工前設計要先過紅隊：引用 redesign/rt-*-design*.md，報告有一行
# 「設計結論：H <n> M <n>」。H>0 要改設計後再審一次；只剩 M 時，要引用比該報告新的 redesign/advice-*.md（處置過才開工），不必再審，避免無限輪。
case "$kind" in prompt-impl-*)
  if [ "${n:-0}" = 1 ] && [ "${p:-}" = "有" ] && grep -qE '不變式範圍：全部' "$f"; then
    v=0; vf=
    for r in $(grep -oE "redesign/rt-[A-Za-z0-9._-]*-design[A-Za-z0-9._-]*\.md" "$f" | sort -u); do
      [ -f "$d0/$r" ] && t=$(stat -c %Y "$d0/$r") && [ "$t" -gt "$v" ] && { v=$t; vf=$r; }; done
    if [ -z "$vf" ]; then echo "擋（設計紅隊）：設計還沒過紅隊；先派 prompt-rt-<項目>-design.md，再引用 redesign/rt-<項目>-design.md"; fail=1
    else c=$(grep -oE "^設計結論：H [0-9]+ M [0-9]+" "$d0/$vf" | tail -1); h=$(echo "$c" | awk '{print $2}'); m=$(echo "$c" | awk '{print $4}')
      if [ -z "$c" ]; then echo "擋（設計紅隊）：$vf 缺「設計結論：H <n> M <n>」一行"; fail=1
      elif [ "$h" -gt 0 ]; then echo "擋（設計紅隊）：$vf 還有 H $h；改完設計要再審一次"; fail=1
      elif [ "$m" -gt 0 ]; then ok=0
        for r in $(grep -oE "redesign/advice-[A-Za-z0-9._-]+\.md" "$f" | sort -u); do [ -f "$d0/$r" ] && [ "$(stat -c %Y "$d0/$r")" -gt "$v" ] && ok=1; done
        [ $ok = 1 ] || { echo "擋（設計紅隊）：$vf 有 M $m，要引用在它之後更新、已逐項處置的 redesign/advice-*.md"; fail=1; }
      fi; fi; fi;;
esac
# v17（12-23，使用者：「下次這種應該先在wi 前例 盤點時就要抓到才對」）
# 起因：知識頁的「哪些紀錄看過」由 14 個入口共同推進，入口對照表與窮舉模型到第 13 版才補齊，之前每輪只補被找到的那一處。
# 規則：有產品改動的實作任務書要寫「共用狀態：有（…）」或「共用狀態：無（理由）」。共用狀態 = 一個存下的進度、游標、狀態或版本，
# 由兩個以上的入口讀寫，漏給或重複取決於操作順序。「有」要引用：
#   (1) 一份 redesign/*.md，含「## 入口對照表」，每個入口一列：判斷用什麼、存下什麼（至少兩列）；
#   (2) 一份窮舉輸出 redesign/**/*.model.out，含「窮舉結果：反例 0｜狀態 <n>」（n ≥ 1000）與「錯版：紅 <k>」（k ≥ 1，證明判準有作用），
#       而且不比同名 .mjs 舊（改了模型就要重跑）。
case "$kind" in prompt-impl-*) if [ "${p:-}" = "有" ]; then
  if grep -qE '共用狀態：無（.{6,}）' "$f"; then
    grep -vF '共用狀態：' "$f" | grep -qE '已審閱|看過的|游標推進|推進(進度|位置|修訂)|水位' && { echo "擋（共用狀態）：任務書提到進度或游標的推進，卻聲明「共用狀態：無」"; fail=1; }
  elif grep -qE '共用狀態：有（.{4,}）' "$f"; then
    ok=0; for r in $(grep -oE "redesign/[A-Za-z0-9._/-]+\.md" "$f" | sort -u); do
      [ -f "$d0/$r" ] && [ "$(awk '/^## /{on=($0=="## 入口對照表")} on&&/^\|/{n++} END{print n+0}' "$d0/$r")" -ge 4 ] && ok=1; done
    [ $ok = 1 ] || { echo "擋（共用狀態）：要引用含「## 入口對照表」（至少兩個入口，每列寫判斷用什麼、存下什麼）的 redesign/*.md"; fail=1; }
    ok=0; for r in $(grep -oE "redesign/[A-Za-z0-9._/-]+\.model\.out" "$f" | sort -u); do o="$d0/$r"; m="${o%.model.out}.mjs"; [ -f "$m" ] || m="${o%.out}.mjs"
      [ -f "$o" ] && [ -f "$m" ] && [ ! "$m" -nt "$o" ] || continue
      c=$(grep -oE '^窮舉結果：反例 0｜狀態 [0-9]+' "$o" | tail -1 | grep -oE '[0-9]+$'); k=$(grep -oE '^錯版：紅 [0-9]+' "$o" | tail -1 | grep -oE '[0-9]+$')
      [ "${c:-0}" -ge 1000 ] && [ "${k:-0}" -ge 1 ] && ok=1; done
    [ $ok = 1 ] || { echo "擋（共用狀態）：要引用窮舉模型的輸出 redesign/**/*.model.out（反例 0、狀態至少 1000、錯版至少一個變紅，且不比模型舊）"; fail=1; }
  else echo "缺（共用狀態）：「共用狀態：有（哪一個存下的狀態、哪些入口）」或「共用狀態：無（理由）」"; fail=1; fi
fi;; esac
# v18（12-25 使用者：「作廢前預覽那個雲端平行怎麼沒做好四問啊」）：實作任務書的 ```sql 要在現在的 schema 上 prepare 得過，提到的檔案要在基準裡
case "$kind" in prompt-impl-*) S0=$(cd "$(dirname "$0")" && pwd); b=$(grep -oE '^基準：[0-9a-f]{40}' "$f" | head -1 | grep -oE '[0-9a-f]{40}')
  grep -q '^```sql' "$f" && { "$S0/nodes/node-v26.15.1-linux-x64/bin/node" --no-warnings "$S0/check-brief-sql.mjs" "$f" || fail=1; }
  # v19（12-25）：標題列出的功能 issue（#659 以外）要在任務書逐條帶入原文的驗收清單
  for i in $(head -1 "$f" | grep -oE '#[0-9]+' | tr -d '#' | sort -u); do [ "$i" = 659 ] && continue
    n=$(gh api "repos/Ponpon55837/WorkLog.Ai/issues/$i" --jq .body </dev/null 2>/dev/null | grep -cE '^- \[[ x]\]'); [ "${n:-0}" = 0 ] && continue
    k=$(awk -v h="### #$i 驗收清單" '$0==h{on=1;next} on&&/^#/{on=0} on&&/^- /{n++} END{print n+0}' "$f")
    [ "$k" -ge "$n" ] || { echo "擋（驗收清單）：#$i 原文有 $n 條驗收，任務書要有「### #$i 驗收清單」並逐條寫對應（目前 $k 條）"; fail=1; }; done
  if [ -n "$b" ] && git -C "$S0/w-ci" cat-file -e "$b" 2>/dev/null; then
    for p in $(grep -oE '`(packages|apps)/[A-Za-z0-9_./-]+\.(ts|mjs|vue|json)`' "$f" | tr -d '`' | sort -u); do
      git -C "$S0/w-ci" cat-file -e "$b:$p" 2>/dev/null || { echo "擋（檔案不在基準）：$p"; fail=1; }; done; fi ;; esac
# v24（12-29）：page-requests 撞到 12-26 同名的舊分支，新會話推不上去。第 1 輪的任務書，分支名在遠端必須還沒有。
case "$kind" in prompt-impl-*) if grep -qE '^輪次：.*第 1 輪' "$f"; then
  nb=$(grep -oE '分支：claude/[A-Za-z0-9._-]+' "$f" | head -1 | sed 's/分支：//')
  # v33：登記在 cloud-branches.tsv 的分支，是同一個會話在補充自己的任務書，不算撞名。
  if [ -n "$nb" ] && ! awk -F'\t' -v b="$nb" '$2==b{x=1} END{exit !x}' "$d0/cloud-branches.tsv" 2>/dev/null && [ -n "$(git -C "$(dirname "$0")/full-clone" ls-remote origin "refs/heads/$nb" 2>/dev/null)" ]; then echo "擋（分支撞名）：$nb 在遠端已經有了，第 1 輪要換一個名字"; fail=1; fi; fi;; esac
# v20（12-25 使用者：「UI也做錯太多次了吧」）：改頁面的介面任務書要以使用者核准的畫面為準，不能只寫換版面；並要求去處對照表與並排截圖
case "$kind" in prompt-impl-ui-*) if ! grep -q '^畫面改動：無（' "$f"; then
  grep -qE '以(定案|核准)畫面為準' "$f" && grep -qE '內容順序' "$f" && grep -qE '標題' "$f" || { echo "擋（介面）：要寫「版面、內容順序、標題與文字都以定案畫面為準」（真的不動畫面才寫「畫面改動：無（理由）」）"; fail=1; }
  grep -qE 'workbench\.html|preview\.html' "$f" || { echo "擋（介面）：要寫出定案畫面的檔案"; fail=1; }
  grep -qE '對照表|列一張表' "$f" || { echo "擋（介面）：要求開工先列「現有欄位、按鈕、提示各到新畫面哪裡」的表"; fail=1; }
  grep -qE '並排截圖' "$f" || { echo "擋（介面）：要求交回和定案畫面的並排截圖，並逐條列差異"; fail=1; }
fi ;; esac
# v21（12-26 使用者：「擴大先看五行」）：一般實作任務交回五行＋報告檔；介面與資料安全的任務讀全文，要寫明是哪一種
case "$kind" in prompt-impl-ui-*) : ;; prompt-impl-*) grep -qE '^## 交回方式（(五行|全文：(資料安全|介面))' "$f" || { echo "擋（交回方式）：附上 five-lines.md，或寫「## 交回方式（全文：資料安全）」"; fail=1; } ;; esac
# v22（12-26 使用者：「以第一性原理出發思考 不要疊床架屋 能用數學式就用數學式 再來才是演算法 然後才是一般程式碼」「審查四問」）：
# 雲端會話讀不到 S/，只寫「照 brief-principles.md」等於沒給。原則的優先順序與四問都要寫在任務書本文裡。
for k in "第一性原理" "疊床架屋" "數學式.*演算法.*一般程式碼" "從根因處理" "同類的地方" "資料不變式" "為了過關"; do
  grep -qE "$k" "$f" || { echo "缺（原則全文）：任務書本文要有「$k」；附上 redesign/principles-block.md"; fail=1; }; done
# 12-31: seven corrections waited unread through one long turn, and the first version of a brief was built.
grep -q "任務書版本：" "$f" && grep -q "ReadNotifications" "$f" || { echo "缺（中途更正）：雲端任務書要有 principles-block.md 的「中途更正」段（每次提交後先讀通知、報告寫任務書版本）"; fail=1; }
# v23（12-26 使用者：「不過你這畫面跟新版介面風格是不是有落差阿」）：會畫畫面的任務（原型也算）要從新版介面開。
# 判斷：任務書提到截圖且基準不含新版介面的提交，就擋；真的不看風格要寫明「畫面基準：不適用（原因）」。
S0=${S0:-$(cd "$(dirname "$0")" && pwd)}; UI=3a9ea585ed088b613574f871d44f6ce516bb0d00; ub=$(grep -oE '^(畫面)?基準：[0-9a-f]{40}' "$f" | tail -1 | grep -oE '[0-9a-f]{40}')
if grep -qE '截圖|螢幕畫面' "$f" && ! grep -qE '^畫面基準：不適用（.+）' "$f"; then
  git -C "$S0/w-ui" merge-base --is-ancestor $UI "${ub:-0}" 2>/dev/null || { echo "擋（畫面基準）：任務會產生畫面，基準要包含新版介面 ${UI:0:9}，或另寫「畫面基準：<SHA>」"; fail=1; }; fi
# v29（12-27，第二階段預跑：storage 全套在 Node 24 有 4 個紅，開發時只跑 Node 26 沒人看到，CI 的 storage 腿會擋合併）
if [[ "$kind" == prompt-impl-* ]] && grep -qE 'storage.{0,40}全套' "$f"; then
  grep -qF '24.24.0' "$f" && grep -qF '26.15.1' "$f" || { echo "擋（Node 版本）：storage 全套要在 24.24.0 與 26.15.1 各跑一次（24 沒有 VM 步數，只略過步數斷言）"; fail=1; }; fi
# v30（12-28 使用者：後端系統的四問，補上規則）：有產品改動、而且會碰後端的實作任務書，要先寫不變式並附後端四問全文；純介面的不用。
case "$kind" in prompt-impl-ui-*) : ;; prompt-impl-*) if [ "${p_item:-}" = "有" ]; then bash "$d0/check-backend.sh" brief "$f" || fail=1; fi ;; esac
# v31（01-01 使用者：「所以應用在我們的工作流嗎」）：理解測試的任務書要重考舊題、有間接題、逐題看。
case "$(basename "$f")" in prompt-*comprehension*) python3 "$(dirname "$0")/comprehension-check.py" brief "$f" || fail=1 ;; esac
[ $fail = 0 ] && echo "通過：$f"; exit $fail
