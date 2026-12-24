# run-columns.mjs

## A.1 sessions 的 32 欄

| 欄 | 類 | 理由 |
| --- | --- | --- |
| id | 非內容 | 鍵 |
| project_id | 非內容 | 屬於哪個專案；移走時由「專案不在追蹤中」判定，不是這筆說的內容 |
| external_session_id | 非內容 | 外部編號 |
| idempotency_key | 非內容 | 重送用的鍵 |
| title | 內容比值 | 看得到的內容 |
| summary | 內容比值 | 看得到的內容 |
| work_summary_json | 內容比值 | 看得到的內容 |
| status | 非內容 | 只有一個值，作廢另由 voided_at 表示 |
| execution_status | 非內容 | 收尾流程的狀態，不進報告 |
| completed_at | 內容比值 | 何時完成；決定落在哪個報告期間 |
| created_at | 非內容 | 建立後不改 |
| commit_sha | 內容比值 | 看得到的內容 |
| git_branch | 內容比值 | 看得到的內容 |
| changed_files_json | 內容比值 | 看得到的內容 |
| changed_files_provenance_json | 非內容 | 檔案清單怎麼得來，不是清單本身 |
| changed_file_changes_json | 內容比值 | 每個檔的增刪，看得到的內容 |
| verification_json | 內容比值 | 看得到的內容 |
| voided_at | 狀態時間 | 狀態；只比有沒有值，同一狀態的時間重拼不算 |
| void_reason | 非內容 | 作廢時一起寫；狀態已由 voided_at 表示（待裁定） |
| started_at | 內容比值 | 何時開始；用來算工時 |
| updated_at | 非內容 | 任何寫入都動 |
| changed_files_confirmed | 內容比值 | [] 是「沒改檔」還是「不知道」（待裁定；前份原型沒收） |
| redaction_count | 非內容 | 遮了幾處；被遮的文字本身已是內容 |
| agent_client | 非內容 | 誰寫的（待裁定） |
| agent_model | 非內容 | 誰寫的（待裁定） |
| content_updated_at | 非內容 | 內容時間，由寫入端填，不是內容 |
| receipt_revision | 本機戳記 | 這台資料庫的收到序號 |
| walk_seq | 本機戳記 | 戳記 |
| change_seq | 本機戳記 | 戳記 |
| checkout | 本機戳記 | 這台電腦的工作目錄 |
| request_fingerprint | 本機戳記 | 這台資料庫收過的請求 |
| content_seq | 本機戳記 | 戳記 |

ok   每欄恰有一類與一個理由
ok   現在的欄位產得出條件
ok   錯版變紅「加一欄沒分類」：Columns without a class: mood; classes without a column: none
ok   錯版變紅「刪掉一欄的分類」
ok   錯版變紅「分類了不存在的欄」

## A.2 十二種操作（看 s1 這一列）；A.3 計數器與佇列

| 操作 | 預期 | content_seq | change_seq | receipt_revision | 多出（計數器／變更佇列／搜尋標記／相關工作標記）現況 | 欄位版 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 本機改摘要 | 動 | 動 | 動 | 不動 | 4／1／1／1 | 4／1／1／1 |
| 2 只加關聯 | 不動 | 不動 | 動 | 不動 | 3／3／2／2 | 3／3／2／2 |
| 3 只附證據 | 不動 | 不動 | 動 | 不動 | 4／1／1／1 | 4／1／1／1 |
| 4 改另一筆（看 s1） | 不動 | 不動 | 不動 | 不動 | 4／1／1／1 | 4／1／1／1 |
| 5a 作廢 | 動 | 動 | 動 | 不動 | 4／2／1／1 | 4／2／1／1 |
| 5b 還原 | 動 | 動 | 動 | 動 | 4／2／1／1 | 4／2／1／1 |
| 6 匯入相同內容 | 不動 | 不動 | 不動 | 不動 | 0／0／0／0 | 0／0／0／0 |
| 7 匯入對方改摘要 | 動 | 動 | 動 | 不動 | 2／1／0／1 | 2／1／0／1 |
| 8 匯入對方只加關聯 | 不動 | 不動 | 動 | 不動 | 3／3／0／2 | 3／3／0／2 |
| 9 維護指令遮蔽 | 動 | 動 | 動 | 不動 | 2／1／0／1 | 2／1／0／1 |
| 10 同一毫秒再改 | 動 | 動 | 動 | 不動 | 4／1／1／1 | 4／1／1／1 |
| 11 永久刪除後再匯入 | 不動 | 不動 | 不動 | 不動 | 0／0／0／0 | 0／0／0／0 |
| 11b 在沒有這筆的電腦上匯入 | 動 | 動 | 動 | 動 | 4／2／0／1 | 4／2／0／1 |
| 12 還原整個備份 | 回到備份時的值 | 回到備份時的值 | 回到備份時的值 | 回到備份時的值 | 1／3／0／2 | 1／3／0／2 |

ok   1 本機改摘要：content_seq 動
ok   1 本機改摘要：計數器與佇列和現況一樣
ok   1 本機改摘要：change_seq 和現況一樣動
ok   1 本機改摘要：receipt_revision 和現況一樣動
ok   2 只加關聯：content_seq 不動
ok   2 只加關聯：計數器與佇列和現況一樣
ok   2 只加關聯：change_seq 和現況一樣動
ok   2 只加關聯：receipt_revision 和現況一樣動
ok   3 只附證據：content_seq 不動
ok   3 只附證據：計數器與佇列和現況一樣
ok   3 只附證據：change_seq 和現況一樣動
ok   3 只附證據：receipt_revision 和現況一樣動
ok   4 改另一筆（看 s1）：content_seq 不動
ok   4 改另一筆（看 s1）：計數器與佇列和現況一樣
ok   4 改另一筆（看 s1）：change_seq 和現況一樣動
ok   4 改另一筆（看 s1）：receipt_revision 和現況一樣動
ok   5a 作廢：content_seq 動
ok   5a 作廢：計數器與佇列和現況一樣
ok   5a 作廢：change_seq 和現況一樣動
ok   5a 作廢：receipt_revision 和現況一樣動
ok   5b 還原：content_seq 動
ok   5b 還原：計數器與佇列和現況一樣
ok   5b 還原：change_seq 和現況一樣動
ok   5b 還原：receipt_revision 和現況一樣動
ok   6 匯入相同內容：content_seq 不動
ok   6 匯入相同內容：計數器與佇列和現況一樣
ok   6 匯入相同內容：change_seq 和現況一樣動
ok   6 匯入相同內容：receipt_revision 和現況一樣動
ok   7 匯入對方改摘要：content_seq 動
ok   7 匯入對方改摘要：計數器與佇列和現況一樣
ok   7 匯入對方改摘要：change_seq 和現況一樣動
ok   7 匯入對方改摘要：receipt_revision 和現況一樣動
ok   8 匯入對方只加關聯：content_seq 不動
ok   8 匯入對方只加關聯：計數器與佇列和現況一樣
ok   8 匯入對方只加關聯：change_seq 和現況一樣動
ok   8 匯入對方只加關聯：receipt_revision 和現況一樣動
ok   9 維護指令遮蔽：content_seq 動
ok   9 維護指令遮蔽：計數器與佇列和現況一樣
ok   9 維護指令遮蔽：change_seq 和現況一樣動
ok   9 維護指令遮蔽：receipt_revision 和現況一樣動
ok   10 同一毫秒再改：content_seq 動
ok   10 同一毫秒再改：計數器與佇列和現況一樣
ok   10 同一毫秒再改：change_seq 和現況一樣動
ok   10 同一毫秒再改：receipt_revision 和現況一樣動
ok   11 永久刪除後再匯入：content_seq 不動
ok   11 永久刪除後再匯入：計數器與佇列和現況一樣
ok   11 永久刪除後再匯入：change_seq 和現況一樣動
ok   11 永久刪除後再匯入：receipt_revision 和現況一樣動
ok   11b 在沒有這筆的電腦上匯入：content_seq 動
ok   11b 在沒有這筆的電腦上匯入：計數器與佇列和現況一樣
ok   11b 在沒有這筆的電腦上匯入：change_seq 和現況一樣動
ok   11b 在沒有這筆的電腦上匯入：receipt_revision 和現況一樣動
ok   12 還原整個備份：content_seq 回到備份時的值
ok   12 還原整個備份：計數器與佇列和現況一樣
ok   12 還原整個備份：change_seq 和現況一樣動
ok   12 還原整個備份：receipt_revision 和現況一樣動
ok   錯版變紅「忘了 summary」：1 本機改摘要；7 匯入對方改摘要；9 維護指令遮蔽；10 同一毫秒再改
ok   錯版變紅「忘了 voided_at」：5a 作廢；5b 還原
ok   錯版變紅「收 updated_at」：2 只加關聯；3 只附證據；8 匯入對方只加關聯
ok   錯版變紅「每次寫入都動」：2 只加關聯；3 只附證據；8 匯入對方只加關聯

## A.3 一次寫入多做多少

| 寫入 | VM 步數 現況 | 欄位版 | 多出 | 頁 現況 | 欄位版 |
| --- | --- | --- | --- | --- | --- |
| 改摘要 | 1166 | 1264 | 98 | 5 | 5 |
| 只動 updated_at | 1788 | 1910 | 122 | 5 | 5 |
| 作廢 | 1050 | 1129 | 79 | 9 | 9 |

ok   改摘要：不多寫頁
ok   只動 updated_at：不多寫頁
ok   作廢：不多寫頁

全部符合（Node v26.15.1，linux x64，14.4 秒）
