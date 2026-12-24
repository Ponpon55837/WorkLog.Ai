# 第三階段六項接在一起（p30-whole，#659）

設計紅隊用的實驗，不是產品程式。基準 `44a4c76b6e56c7cff0b4747dd83d446219821fb8`，只用合成資料。

它把六項裁定接到同一份產品副本（編譯在系統暫存資料夾，不碰工作目錄的產品檔）：Knowledge 的確認狀態、用過次數、未結項、知識頁與檔案的對應、提醒指紋、時間統計。

## 先備

Node 26.15.1；在儲存庫根目錄先跑 `pnpm install --frozen-lockfile` 與 `pnpm build`。每個指令都用 `timeout 120` 包起來。

## 指令

```
cd docs/experiments/p30-whole
timeout 120 node --no-warnings run-history.mjs 7200 1000          # 裁定原文，隨機歷史
timeout 120 node --no-warnings run-history.mjs 7200 1000 "$ALL"   # 四項修法全開
timeout 120 node --no-warnings run-pairs.mjs                      # 成對歷史，接合版與起點各跑一次
timeout 120 node --no-warnings run-pairs.mjs "seen_json"          # 只列出答案因這個開關而變的歷史
timeout 120 node run-seen.mjs                                     # seen_json 與「最後一次」的窮舉
timeout 120 node fixture.mjs 20000                                # 20,000 筆的資料，重跑到結束碼 0 為止
timeout 120 node --no-warnings run-upgrade.mjs 1000               # 升級前後答案；20000 要先建好上面那份
timeout 120 node --no-warnings run-cost.mjs 1000                  # 讀寫步數，同上；也核對頁 → 檔案的答案
timeout 120 node --no-warnings run-wrong.mjs 0                    # 錯版，第 0、1、2 份
timeout 120 node --no-warnings run-cost.mjs 20000 "the reviewed revision first"  # 任何開關都可以接在筆數後面
timeout 120 node seek.mjs                                         # 同一句的兩種條件順序
```

`ALL="no times in the fingerprint + seen_json + a report's time is its Session's + a Session's version is its content's"`

| 開關 | 內容 |
|---|---|
| `no times in the fingerprint` | 指紋只留整個集合，刪掉 `review.at`、`review.sessionId`、`since` |
| `seen_json` | 本人確認記下看過的反駁，確認時間就是現在 |
| `a report's time is its Session's` | Session 回報的時間讀 Session 的完成時間 |
| `a Session's version is its content's` | 匯入比新舊時，Session 只看 `content_updated_at` |
| `the revision names the answer` | Agent 決定看的 Knowledge 版本加上三個推導答案的雜湊（只影響第 9 段歷史） |
| `the reviewed revision first` | 頁面找遲到紀錄時，索引從已看過的版本開始讀；只影響成本，`seek.mjs` 是單句的對照 |

其他名稱是錯版，列在 `run-wrong.mjs`。

## 檔案

| 檔案 | 內容 |
|---|---|
| `wired.patch` | p27-content-seq 的欄位、共用頁面版本與新指紋，搬到這個基準（migration 78） |
| `feedback.mjs` | 回報規則，取自 p30-feedback-backfill ff497a90，加上裁定 1 與兩個候選修法（migration 79） |
| `whole.mjs` | 頁 → Session 的投影、時間統計的兩個索引（migration 80） |
| `edits.mjs`、`copy.mjs` | 把上面三份放進編譯後的副本；每段文字出現次數不符就停 |
| `model.mjs` | 獨立真值：一般物件，逐筆聽取，不用 SQL |
| `history.mjs` | 兩台電腦的隨機歷史與逐步比對 |
| `pairs.json` | `run-pairs.mjs` 的固定答案 |

## 限制

- 頁面只在寫它的那台比對；頁面引用的那筆 Session 不永久刪除，也只由那台修改。
- 專案永久刪除是另建一個專案再刪，檢查沒有殘留。
- 1.7 匯出檔、`db:redact`、備份還原、報告的來源異動沒有進隨機歷史。
- 指紋的升級換算沒有實作，只量了換算的先後。
- 候選修法只改了編譯後的副本，沒有跑產品測試。
- 成本的時間是單機中位數，判斷以步數為準。
