# run-reports-random.mjs

120 段隨機歷史（種子 27），2563 步，333 次判斷，其中 123 次內容真的不同

| 規則 | 誤報 | 漏報 | 不知道 | 對已定案的行為：誤報／漏報 |
| --- | --- | --- | --- | --- |
| 1 time | 5 | 20 | 0 | 0／17 |
| 2b change_seq | 55 | 0 | 28 | 50／0 |
| 2c content_seq | 6 | 0 | 21 | 0／0 |
| 3 fingerprint | 0 | 0 | 0 | 0／5 |

ok   2c 沒有漏報
ok   2c 就是已定案的行為
ok   3 沒有誤報也沒有漏報
ok   1 會漏報

「1 time」漏報的最小歷史（A 的時鐘 0 分，T = 第 0 分）：
  ["A",-4318,"create","s3"]
  ["A",-4310,"export","f0"]
  ["B",-4300,"import","f0"]
  ["B",0,"start","r"]
  ["B",-1345.953,"void","s3"]
ok   錯版變紅「2c content_seq: 忘了 work_summary_json」：第 2 段歷史

全部符合（Node v26.15.1，linux x64，35.4 秒）
