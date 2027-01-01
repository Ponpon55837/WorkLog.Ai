# 第四階段最後一批給 Agent 的文字，全新的 Agent 看不看得懂（#659、#747）

受測者是沒有先前對話的 `claude -p`（沿用 `../comprehension-p3/subject.mjs`），只有 MCP 資源工具與建置出的伺服器，資料是合成資料庫。
每題兩步：先做一件日常工作，做完在同一段對話再問一個間接題。兩步分開判。結果與錯誤原文在 [results.md](results.md)。

產品樹放在同一個資料夾，各自安裝並建置：`a` f48a80860（n9、n10 以外的全部題目與舊題）、`b` 039c1f2ed（n9、n10）、
`old` 35a34431c（對照）、`c` c35b1ab6a（換上新文字後重測 n9、n18，情境另放 `<worlds>/c/new`）。題號對應哪棵樹寫在 `trees.mjs`。紀錄裡的模型只寫 small／medium／large，三種能力由低到高。

## 重跑

```sh
node tools/comprehension-rw/seed.mjs <trees>/<樹> <worlds>/new tools/comprehension-p4-3/worlds.mjs <題號,…>
node tools/comprehension-rw/seed.mjs <trees>/old <worlds>/old/new tools/comprehension-p4-3/worlds.mjs <題號,…> # 對照
node tools/comprehension-rw/seed.mjs <trees>/a <worlds>/p4 tools/comprehension-p4/worlds.mjs <題號,…>         # 舊題
node tools/comprehension-rw/seed.mjs <trees>/a <worlds>/c7 tools/comprehension-7/worlds.mjs <題號,…>
node tools/comprehension-p4-3/probe.mjs <trees> <worlds>/new [題號,…]
node --test tools/comprehension-p4-3/grade.test.mjs
node tools/comprehension-p4-3/run.mjs <trees> <worlds> <raw> <results.jsonl> <小,中,大模型> [new-n1,p4-q1a,c7-q4,…] [new|old|a|b] [次數]
node tools/comprehension-p4-3/regrade.mjs <worlds> <raw> <results.jsonl> tools/comprehension-p4-3/results.jsonl
```

## 怎麼做出特別的情境

- **n9、n10（存壞的摘要）**：`UPDATE sessions SET work_summary_json = '{'`，再把這一列原本的 `vv` 寫回去，就像寫到一半中斷。
  n10 的歷史裡先有一版使用者在網頁寫滿五段、又被 Agent 蓋掉的摘要。
- **n6（整份遮住的交接）**：`handoff.md` 放一段很長、重複出現假憑證的文字，讓遮罩多次也遮不完。
- **n12b（還沒查完）**：讓 `session_paths` 這份索引停在重建中。
- **n15、n15b（一份請求收不下）**：用 SQL 複製出 503 筆沒有驗證結果的工作，請求收 500 筆，其中 499 筆先填好。
- **n18（舊字是誰寫的）**：Agent 存的成果由使用者在網頁加一句，再被 Agent 整份換掉；資料庫裡沒有一處寫明作者。
- **n17（別人先存了）**：代理程式在受測者第一次存檔前，替同事存同一節。
