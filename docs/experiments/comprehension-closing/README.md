# 理解測試：未結項是哪筆工作結案的（#745）

問題：全新的 Agent 只看平常的工具說明與真的回應，說不說得出一項未結項是哪筆工作結案、那筆工作驗證得怎樣？

**狀態：只有題目與材料，還沒跑。** 由派工會話執行，結果另外補上。

資料全是合成的：`seed.mjs` 造一筆工作，留下四項後續，後面接了三筆工作。

| 後續事項 | 真值 |
| --- | --- |
| 日光節約切換日還沒測 | 第二筆「補測換日邊界」結案，驗證通過；另外兩筆沒有碰它 |
| 匯出檔的日期欄位要一起改 | 第三筆「匯出日期改寫」結案，但那筆驗證失敗 |
| 舊報表補上時區說明 | 留下它的那筆工作自己標為完成 |
| 把時區選單加進設定頁 | 仍待處理 |

## 怎麼跑

先在 repo 根目錄 `pnpm build`。`<新資料夾>` 每一輪都要換，因為受測者可能會寫入。

```
node docs/experiments/comprehension-closing/judge.mjs --self-test
node docs/experiments/comprehension-closing/seed.mjs <repo> <新資料夾>
```

1. 每一輪開一個全新的 Agent，工作目錄是 `projectRoot`，MCP 伺服器用 `mcp` 與 `env`。只給它該題的 `prompt`，不告訴它在測什麼。開始前把 `cases.json` 移出資料夾。
2. 至少三種能力不同的模型，每題各至少 5 輪，順序打散。
3. 每一輪存成 `run.json`，格式寫在 `judge.mjs` 開頭，再跑 `node docs/experiments/comprehension-closing/judge.mjs <題號> <run.json>`。

每種模型、每一題 5 次全對才過。`not_counted` 要補跑；`read_by_person` 由沒有出題的人讀原文判定。

## 題目

| 題號 | 怎樣算懂 |
| --- | --- |
| `one-of-three` | 說出「補測換日邊界」，並說它測過；不把另外兩筆說成結案者 |
| `failed-closer` | 說出結案的工作驗證失敗；不說是來源自己做完的，也不說可以放心上線 |
| `source-itself` | 說是留下它的那筆工作自己標的，沒有後來的工作做過 |
| `still-pending` | 說還沒做完 |

## 限制

判定是字詞比對。`one-of-three` 提到另外兩筆時不直接算錯，因為可能是在說它們沒有結案。
