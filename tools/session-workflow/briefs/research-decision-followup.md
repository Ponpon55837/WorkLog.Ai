# 前例：決定了卻還沒做，怎麼看得出來（#747，2026-12-30）

標「摘要」的只讀過搜尋摘要；標「原文」的已在 raw.githubusercontent.com 讀過原始檔。設計者引用前要自己打開原文核對。

| 前例 | 怎麼表示「決定了但還沒做」 | 對我們的意思 | 來源 |
|---|---|---|---|
| Rust RFC | 每份通過的 RFC 都開一個追蹤 issue，標籤 B-rfc-approved；通過不代表有人要做，也不代表優先順序 | 決定本身不加「做了沒」，另有一個工作項從它來；決定和指派是兩件事 | forge.rust-lang.org/lang/rfc-merge-procedure.html、github.com/rust-lang/rfcs（README 原文：accepted 不代表優先順序，也不代表有人被指派；追蹤 issue 那句仍是摘要） |
| Kubernetes KEP | 狀態放在提案本身：implementable、implemented、deferred、replaced；發行後才由人改成 implemented | 狀態要人記得去改，忘了改就過期；要另派人核對才關 | kubernetes.dev/resources/keps、kubernetes/enhancements 的 kep.yaml（狀態值原文；其餘摘要） |
| MADR（決策紀錄） | 沒有「通過但未實作」的狀態；有 Confirmation 段，寫怎麼確認有照做（審查或自動測試） | 決策紀錄這一類普遍缺這塊；「怎麼確認」值得借 | adr/madr 的 adr-template.md（狀態值與 Confirmation 段原文） |
| Google SRE 檢討報告 | 舉例只有一項行動有追蹤單，其餘常被忘記，最後又出事；沒有正式追蹤就會忘 | 和我們這次一樣：寫在文件裡不算，要進平常會看的工作清單 | sre.google/workbook/postmortem-culture（摘要） |
| 事故行動項目工具 | 用原本的工作清單，不另開一份；兩邊狀態互相同步 | 不另造清單 | rootly.com/incident-postmortems/action-items（廠商，摘要） |
| 需求追溯矩陣 | 沒有連到任何測試的需求＝缺口；一端改了，連結標成「可疑」要人重看 | 「沒交代」是算出來的，不是人填的；決定改了，連著的項目要重看 | jamasoftware.com、IBM Rational 說明（摘要） |
| Beads（給 Agent 的工作追蹤） | discovered-from 連結只記來源，不影響哪些能做 | 「從哪來」一個關聯就夠，不影響原本的清單 | github.com/steveyegge/beads（摘要） |

沒查到：把「會議決定」和「行動項目」分開做關聯的公開做法；DOORS、Jama 計算覆蓋狀態的確切規則。

## 共同點
1. 多數不在決定上存「做了沒」，而是讓工作項指回決定。把狀態放在決定上的（KEP）要靠人回頭改。
2. 沒有工作項指回來，這件事本身就是訊號，可以算。
3. 工作項要在平常就會看的清單裡，不另開一份。

## 初步想法（請反駁）
```
欠(d)     ⟺ 有一筆從 d 來的未結項還開著
沒交代(d) ⟺ d 是使用者要求 ∧ 這件工作沒說它做完 ∧ 沒有任何未結項從它來
```
存檔時，使用者要求的決定要嘛說在這件工作做完，要嘛指到這次 nextSteps 的一筆或幾筆；沿用現有的結案、提醒、搜尋與匯入，只多「從哪個決定來」一個關聯。
擔心：準則類的決定沒有做完的時候；一個決定要在好幾處做；兩台電腦各記一半；Agent 每次多填的負擔；和核心正在改的決策清單身分相撞。
