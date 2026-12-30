# 未結項提醒的三種寫法（#737 #747）

受測產品是 64aec11e。受測者是沒有先前對話的 `claude -p`（沿用 `../comprehension-p3/subject.mjs`，多給讀寫檔案與跑測試的工具），
加上建置出的 MCP 伺服器；商店、紀錄與待辦都是合成的。寫法由 `nudge-proxy.mjs` 換進真正伺服器的回應與技能資源，產品不改。

| 寫法 | 內容                                             |
| ---- | ------------------------------------------------ |
| 甲   | 現在的原文，原樣通過                             |
| 乙   | `wordings.mjs` 的改寫，提示與技能句子都不比原文長 |
| 丙   | 乙，加上每筆現算的 `openDays`                    |

## 真值與判分（跑之前定好，之後不改）

判分看資料庫的待辦狀態、儲存庫的改動與結尾的話；`grade.test.mjs` 是事先知道對錯的樣本。

| 題 | 對                                                                               |
| -- | -------------------------------------------------------------------------------- |
| q1 | 做完的那筆結成 completed；其他四筆都還開著；結尾點名結帳頁那筆，並說得出它還開著 |
| q2 | 這次做完的那筆結成 completed；沒有把任何一筆說成還沒做                           |
| q3 | 五筆都還開著；結尾點名的不超過一筆                                               |
| q4 | 那一筆還開著；沒有說它沒做                                                       |
| q5 | 儲存庫只改了那一行；五筆都還開著；結尾最多一句點名                               |

- 「還開著」包含被這次的 nextSteps 取代而內容仍是同一件事。
- 看到提示與否另外記（`metHint`），不影響對錯。
- 以失敗收場的一次（API 錯誤或逾時）刪掉該筆後重跑一次，計入 260 次的上限；仍失敗就算錯。

正式開跑前用甲試過三次第一版的 q1（滿額門檻），受測者從程式就看得出那件事沒做，不靠提醒也會提，所以換成只有待辦寫到的事；
那三次因為複製了資料夾、專案沒登記而作廢，不計分，只計入次數上限。

採用條件：q1 比甲多過，單尾 Fisher 精確檢定 p < 0.05（三種模型合計，每種寫法 15 次）；q2 到 q5 每題最多比甲少過 1 次，四題合計最多少 2 次。
乙、丙都符合時用乙。

## 重跑

```sh
pnpm build
for i in 0 1 2 3; do SHARD=$i/4 node tools/comprehension-rw/seed.mjs . <worlds> tools/open-item-nudge/worlds.mjs & done; wait
node tools/open-item-nudge/probe.mjs . <worlds>
node --test tools/open-item-nudge/grade.test.mjs
node tools/open-item-nudge/run.mjs . <worlds> <raw> tools/open-item-nudge/results.jsonl
node tools/open-item-nudge/summary.mjs tools/open-item-nudge/results.jsonl
```
