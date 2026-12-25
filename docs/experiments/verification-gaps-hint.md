# 結案驗證缺口提醒的判讀（#528）

結論：**維持 v1.7.0 的規則**。候選規則都沒有通過全部採用標準。

重跑（在 repo 根目錄，先取得 `v1.7.0` 標籤）：`node docs/experiments/verification-gaps-hint-eval.mjs`。案例在 `tests/storage/verification-gaps-cases.ts`，全部是合成句子，每句分別放在 `verification.summary` 與 `workSummary.verification`，兩處結果相同。

## 三個候選

- `full`：放寬缺口詞彙、否定不算、有補驗詞時清掉先前缺口（沒寫範圍的補驗清掉全部）。
- `scoped`：同 `full`，但沒寫範圍的補驗不清任何缺口。這是看過保留組結果後才加的比較組，不能當採用依據。
- `ab`：只放寬詞彙與處理否定，不看補驗。

## 合計

格式為「正確提醒／誤報／漏報」。

| 組 | v1.7.0 | full | scoped | ab |
| --- | --- | --- | --- | --- |
| dev | 20/20/23 | 43/6/0 | 43/12/0 | 43/19/0 |
| holdout | 10/19/10 | 12/11/8 | 13/14/7 | 15/15/5 |

## 對照採用標準

| 標準 | full | scoped | ab |
| --- | --- | --- | --- |
| issue 六例全部符合 | 是 | 是 | 否（補跑通過那一句仍提醒） |
| 保留組漏報減少、誤報不增加 | 是 | 是 | 是 |
| 保留組沒有任何語言的類別變差 | 否（英文 partial） | 否（英文 later_verified） | 否（中英 later_verified） |

`full` 的 partial 變差，是因為詞表沒有的範圍（例如 Edge、stress）被當成「沒寫範圍」，把別的缺口一起清掉。`ab` 會把「尚未測試……之後已補測」這類句子變成新的誤報，v1.7.0 原本不提醒。dev 組另有一項退步：三個候選的中英 `mention_only` 都比 v1.7.0 多 1 個誤報（放寬詞彙後碰到「尚未測試」這類狀態名稱）。

## 保留組的限制

保留組在規則之前提交，但和規則是同一位作者寫的，不是盲測。

## 分類明細

格式為「正確提醒／誤報／漏報」。

| 組 | 語言 | 類別 | 句數 | v1.7.0 | full | scoped | ab |
| --- | --- | --- | --- | --- | --- | --- | --- |
| dev | en | counts | 6 | 2/1/0 | 2/0/0 | 2/0/0 | 2/0/0 |
| dev | en | later_verified_same_scope | 7 | 0/5/0 | 0/0/0 | 0/3/0 | 0/7/0 |
| dev | en | mention_only | 6 | 0/2/0 | 0/3/0 | 0/3/0 | 0/3/0 |
| dev | en | no_gap | 6 | 0/1/0 | 0/0/0 | 0/0/0 | 0/0/0 |
| dev | en | partial | 6 | 2/0/4 | 6/0/0 | 6/0/0 | 6/0/0 |
| dev | en | still_unverified | 12 | 4/0/8 | 12/0/0 | 12/0/0 | 12/0/0 |
| dev | zh | counts | 6 | 2/2/0 | 2/0/0 | 2/0/0 | 2/0/0 |
| dev | zh | later_verified_same_scope | 6 | 0/4/0 | 0/0/0 | 0/3/0 | 0/6/0 |
| dev | zh | mention_only | 6 | 0/2/0 | 0/3/0 | 0/3/0 | 0/3/0 |
| dev | zh | no_gap | 6 | 0/3/0 | 0/0/0 | 0/0/0 | 0/0/0 |
| dev | zh | partial | 10 | 4/0/6 | 10/0/0 | 10/0/0 | 10/0/0 |
| dev | zh | still_unverified | 11 | 6/0/5 | 11/0/0 | 11/0/0 | 11/0/0 |
| holdout | en | counts | 4 | 2/2/0 | 2/0/0 | 2/0/0 | 2/0/0 |
| holdout | en | later_verified_same_scope | 4 | 0/3/0 | 0/3/0 | 0/4/0 | 0/4/0 |
| holdout | en | mention_only | 4 | 0/3/0 | 0/3/0 | 0/3/0 | 0/3/0 |
| holdout | en | no_gap | 4 | 0/1/0 | 0/0/0 | 0/0/0 | 0/0/0 |
| holdout | en | partial | 4 | 2/0/2 | 1/0/3 | 2/0/2 | 3/0/1 |
| holdout | en | still_unverified | 4 | 0/0/4 | 1/0/3 | 1/0/3 | 1/0/3 |
| holdout | zh | counts | 4 | 2/2/0 | 2/1/0 | 2/1/0 | 2/1/0 |
| holdout | zh | later_verified_same_scope | 4 | 0/3/0 | 0/1/0 | 0/3/0 | 0/4/0 |
| holdout | zh | mention_only | 4 | 0/2/0 | 0/2/0 | 0/2/0 | 0/2/0 |
| holdout | zh | no_gap | 4 | 0/3/0 | 0/1/0 | 0/1/0 | 0/1/0 |
| holdout | zh | partial | 4 | 3/0/1 | 3/0/1 | 3/0/1 | 4/0/0 |
| holdout | zh | still_unverified | 4 | 1/0/3 | 3/0/1 | 3/0/1 | 3/0/1 |
