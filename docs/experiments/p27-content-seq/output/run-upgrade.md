# run-upgrade.mjs

ok   schema 46，產品的升級樣本：到 schema 77
ok   schema 46，產品的升級樣本：舊列的 content_seq 都是 0，read_revision 都不知道
ok   schema 46，產品的升級樣本：計數器和現況的升級一樣：137
ok   schema 46，產品的升級樣本：兩張表的舊欄位和現況的升級一樣
ok   schema 46，產品的升級樣本：再開一次，資料庫檔一個位元組都沒變
ok   schema 46，時間要重拼的樣本：到 schema 77
ok   schema 46，時間要重拼的樣本：舊列的 content_seq 都是 0，read_revision 都不知道
ok   schema 46，時間要重拼的樣本：計數器和現況的升級一樣：41
ok   schema 46，時間要重拼的樣本：兩張表的舊欄位和現況的升級一樣
ok   schema 46，時間要重拼的樣本：再開一次，資料庫檔一個位元組都沒變
ok   schema 46，1 萬筆：到 schema 77
ok   schema 46，1 萬筆：舊列的 content_seq 都是 0，read_revision 都不知道
ok   schema 46，1 萬筆：計數器和現況的升級一樣：60137
ok   schema 46，1 萬筆：兩張表的舊欄位和現況的升級一樣
ok   schema 46，1 萬筆：再開一次，資料庫檔一個位元組都沒變
ok   schema 76，1 萬筆：到 schema 77
ok   schema 76，1 萬筆：舊列的 content_seq 都是 0，read_revision 都不知道
ok   schema 76，1 萬筆：計數器和現況的升級一樣：10217
ok   schema 76，1 萬筆：兩張表的舊欄位和現況的升級一樣
ok   schema 76，1 萬筆：再開一次，資料庫檔一個位元組都沒變
ok   schema 76，10 萬筆：到 schema 77
ok   schema 76，10 萬筆：舊列的 content_seq 都是 0，read_revision 都不知道
ok   schema 76，10 萬筆：計數器和現況的升級一樣：101117
ok   schema 76，10 萬筆：兩張表的舊欄位和現況的升級一樣
ok   schema 76，10 萬筆：再開一次，資料庫檔一個位元組都沒變

| 來源 | 列 | 升級毫秒 現況 → 欄位版 | 再開毫秒 | 位元組 來源 → 現況 → 欄位版 | 舊列的 content_seq |
| --- | --- | --- | --- | --- | --- |
| schema 46，產品的升級樣本 | 6 | 371 → 297 | 15 → 14 | 884736 → 1441792 → 1449984 | 0 |
| schema 46，時間要重拼的樣本 | 2 | 275 → 278 | 18 → 10 | 860160 → 1417216 → 1425408 | 0 |
| schema 46，1 萬筆 | 10006 | 2178 → 2123 | 10 → 23 | 16842752 → 39661568 → 39669760 | 0 |
| schema 76，1 萬筆 | 10001 | 20 → 137 | 10 → 10 | 20873216 → 20873216 → 20873216 | 0 |
| schema 76，10 萬筆 | 100001 | 19 → 685 | 12 → 14 | 197742592 → 197742592 → 197742592 | 0 |

ok   觸發器被人手動拿掉、時間重拼一次：2020-01-01T00:05:00.000Z
ok   重拼同一瞬間的寫法不推動 content_seq
ok   錯版變紅「升級直接改寫內容欄」：10001 列被推動
ok   升級先拿掉戳記 trigger、改寫、再裝回：不推動
ok   已知缺口：以後的 migration 加欄位並分類之後，舊資料庫升級到 77 會失敗：Columns without a class: none; classes without a column: mood

全部符合（Node v26.15.1，linux x64，24.5 秒）
