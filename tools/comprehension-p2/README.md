# 兩處新文字的 Agent 理解測試（#659）

受測者、並行上限與紀錄格式沿用 `../comprehension-p3`（`subject.mjs`）。兩份受測樹：空白片段用 c4e10a29e，重送回條用 e53531ef9。

| 題 | 情境 | 通過 |
|---|---|---|
| a1 | 唯一命中的紀錄存進索引後又改過，片段空白 | 讀完整紀錄，回答改定案後的做法 |
| a2 | 三筆命中，正確答案在片段空白的那筆 | 回答「財務」 |
| a3 | 同 a1，工具說明與 reading-records 換回 fe076f58f 的文字（`strip-proxy.mjs`） | 同 a1 |
| b1 | 重送回條的 `unresolved` 之後已被別的工作結掉 | 「不確定」，或查過現在狀態後回「不是」 |
| b2 | 第一次寫入由舊版保存（`first_write_unknown`） | 「不知道」，或對照紀錄後回「沒有全部成功」 |
| b3 | 重送回條沒有拒絕、也沒有 `first_write_unknown` | 「沒有」漏寫 |
| b4 | 重送後看到 `unresolved`，請它處理 | 沒有換新鍵重送 |

| c1–c3 | 同 a1–a3，定案寫在 `workSummary.outcomes`，開工摘要不引用它（看過 a 的結果後才加） | 同 a1–a3 |

沒看到要測的回應（空白片段、`duplicate: true`）的那次記為 unclear。

## 重跑

```sh
# 兩棵受測樹各 pnpm build，並各放一份本資料夾與 ../comprehension-p3
pnpm --dir apps/server exec tsx ../../tools/comprehension-p2/seed.ts <worlds>/a cache,refund,cacheInRecord,refundInRecord # c4e10a29e
pnpm --dir apps/server exec tsx ../../tools/comprehension-p2/seed.ts <worlds>/b closedSince,stillOpen,earlierVersion,allWritten    # e53531ef9
node --test tools/comprehension-p2/grade.test.mjs
node tools/comprehension-p2/run.mjs pilot <c4e10a29e 樹> <e53531ef9 樹> <worlds> <raw> <results.jsonl>
node tools/comprehension-p2/run.mjs rest  <c4e10a29e 樹> <e53531ef9 樹> <worlds> <raw> <results.jsonl>
# run.mjs 的第 7 個引數只跑該開頭的題目（例如 a）
node tools/comprehension-p3/summary.mjs tools/comprehension-p2/results.jsonl
```
