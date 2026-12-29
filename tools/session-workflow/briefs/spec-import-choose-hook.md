# 接上「兩邊內容不同」的畫面（主幹提交 8，紅隊審完 1–7 之後做）
使用者 12-29 已核准 claude/import-choose 的 d30b0a26f438d176f1826d7cdd423ea4eb0e551c（底下含已核准的 claude/put-back-screen faf93171c8ba6e26015f764d27541934dc6ab772）。做法：先把這個提交併進你的分支，再讓後端提供它要的資料。畫面的版面與行為不可改。
資料形狀以那個提交的 packages/core/src/index.ts 為準：
- 預覽 `differences`：{ digest, preselected, groups[{ projectId, table, origin, newer, count }] }；沒有就不給。這些筆數不算進新增、更新、保留本機、衝突。
- `POST /api/import/staged/:id/differences`：依專案、種類、游標分頁；預覽過期回 409 import_plan_changed。
- 匯入選項 `choices`：{ digest, rules, picks }；每筆先看 picks，沒有才照 rules；digest 不符拒絕；有 differences 卻沒帶 choices 也拒絕。
- 匯入結果 `taken`：{ file, local, undecided }。
規則：
- origin：兩邊向量互不包含＝both_changed；任一邊沒有向量＝order_unknown。newer 只看修改時間，缺一邊或相同就是 null。
- 選定的一邊依主幹的「回答寫題目的每一列」寫入，另一台再匯入時不再列出；undecided 不寫任何東西，下次再列。
- 「只新增」時 preselected＝undecided。
- 命令列匯入也要能處理：沒有給選擇時一律保留本機，並印出有幾筆、怎麼選；不可默默取較新的。
一起改的文字：確認視窗兩段說明要分開；匯入完成那句不可以寫「更新 0 筆」而實際換了檔案的；預覽下方「以時間較新的版本為準」改成和新規則一致；狀態、種類這類欄位的差異用介面文字，不顯示儲存的原值。
量：1,240 筆與 10,000 筆不同時，預覽、翻頁、匯入各多少時間；清單一頁的成本不隨總筆數長。
