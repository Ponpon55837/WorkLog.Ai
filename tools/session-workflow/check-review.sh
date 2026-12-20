#!/usr/bin/env bash
# 2026-12-20 v4：研究與顧問報告（research-*、advice-*）要有「## 主張分級」與「## 反例嘗試」。起因：Zod 中止行為、git ^{commit} 都是把工具行為用推論當成事實。舊版在 check-review.v3.sh。
# 2026-12-19 v3：review-rt-* 必須寫產品風險判定。舊版在 check-review.v2.sh。
# 2026-12-18 v2：只檢查實質，不檢查標題寫法。舊版在 check-review.v1.sh。
# 報告要談到四問（根因、同類、公式、測試），並附可重跑的證據（指令）與同類搜尋指令。
f="$1"; fail=0
for k in "根因" "同類" "公式|數學式|演算法" "測試"; do
  grep -qE "$k" "$f" || { echo "沒談到：$k"; fail=1; }
done
grep -qE '`[^`]*(git|pnpm|node|curl|gh |grep|bash|jq|sqlite3|vitest|python3)[^`]*`' "$f" || { echo "沒有附可重跑的指令（證據）"; fail=1; }
grep -qE 'grep|rg ' "$f" || { echo "同類沒有附搜尋指令"; fail=1; }
case "$(basename "$f")" in review-rt-*) grep -qE "產品風險判定：(會|不會)" "$f" || { echo "缺：紅隊裁決要有「產品風險判定：會/不會」（不會就只開後續卡，不派下一輪）"; fail=1; };; esac
case "$(basename "$f")" in research-*|advice-*)
  grep -qF "## 主張分級" "$f" || { echo "缺：「## 主張分級」，每個關鍵主張標上［實測］［讀碼］［前例］［推論］；凡是關於第三方工具或函式庫行為的主張，要附最小實驗（≤5 秒、不碰 repo 測試），做不到就標［推論］並列進「待實作者驗證」"; fail=1; }
  grep -qF "## 反例嘗試" "$f" || { echo "缺：「## 反例嘗試」，對每個建議的機制至少試一個會打破它的輸入（例如：與 OID 同形的 ref 名、超過上限的輸入、空與邊界值），寫出試了什麼、結果如何"; fail=1; } ;;
esac
# v5（12-20，使用者：「前例讓我們不會像無頭蒼蠅到處踩坑，但一樣要有自己的思考，以第一性原理出發」）
# 顧問報告要寫出前例和本案哪裡不同、哪些不照搬，以及為什麼；不能只把前例套上來。
case "$(basename "$f")" in advice-*)
  grep -qF "## 與前例的差異" "$f" || { echo "缺：「## 與前例的差異」：引用的前例和本案的資料、約束哪裡不同，哪些做法不照搬、為什麼，本案的不變式怎麼從第一性原理推出"; fail=1; } ;;
esac
[ $fail = 0 ] && echo "通過：$f"; exit $fail
