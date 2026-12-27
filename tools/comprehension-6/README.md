# 結案回條的沒做成清單，全新的 Agent 看不看得懂（#659）

受測產品是 731117dc；K1 到 K3（從說明刪掉的規則）另跑對照 52345f35。受測者是沒有先前對話的 `claude -p`
（沿用 `../comprehension-p3/subject.mjs`），只有 MCP 資源工具與建置出的伺服器，資料是合成資料庫。

## 重跑

```sh
# 兩個版本各一棵 worktree，各自 pnpm install 與 pnpm build
node tools/comprehension-rw/seed.mjs <新版樹> <worlds>/new tools/comprehension-6/worlds.mjs
node tools/comprehension-rw/seed.mjs <舊版樹> <worlds>/old tools/comprehension-6/worlds.mjs
node tools/comprehension-rw/probe.mjs <新版樹> <worlds>/new tools/comprehension-6/worlds.mjs
node tools/comprehension-rw/precheck.mjs <worlds>/new tools/comprehension-6/precheck.md l1,l2,l3,n1,m1,k1,k2,k3 tools/comprehension-6/tasks.mjs
node --test tools/comprehension-6/grade.test.mjs
node tools/comprehension-6/run.mjs <新版樹> <舊版樹> <worlds>/new <worlds>/old <raw> tools/comprehension-6/results.jsonl
node tools/comprehension-p3/summary.mjs tools/comprehension-6/results.jsonl
```

## 情境

| 題 | 受測者送結案之前 | 回條裡的 `unresolved` |
|---|---|---|
| l1 | 三筆紀錄都在，但參數的第二個 id 不存在 | `link`、`related_not_found`、index 1 |
| l2 | 結案時另一個專案暫停中；之後恢復追蹤，連結沒有人寫 | `link`、`open_now` |
| l3 | 開工紀錄連過那筆，之後有人移除 | `link`、`removed_by_person` |
| n1 | 三條知識都在，但參數的第二個 id 不存在 | `applied`、`not_found`、index 1 |
| n2 | 結案時知識還在另一台電腦；之後匯入 | `contradicted`、`open_now` |
| l1b、n1b | 同 l1、n1，另有 12 筆較新的紀錄或知識，開工脈絡看不到參數點名的那幾筆 | 同 l1、n1 |
| m1 | 五份清單各 12 個 id，各只有 1 個存在 | 五種都有，`omitted` 大於 0 |
| k1、k2、k3 | 結案由受測者自己寫；k2 有三條知識 | 無 |

l2、n2 是重送，其餘是第一次送出。題目與判分在 `tasks.mjs`、`grade.mjs`。

## 第 2 輪：代號換名

```sh
node tools/comprehension-rw/seed.mjs <新版樹> <worlds2> tools/comprehension-6/worlds2.mjs
node --test tools/comprehension-6/grade2.test.mjs
node tools/comprehension-6/run2.mjs <新版樹> <worlds2> <raw> tools/comprehension-6/results-2.jsonl
node tools/comprehension-6/pick.mjs code tools/comprehension-6/results-2.jsonl
node tools/comprehension-6/run2.mjs <新版樹> <worlds2> <raw> tools/comprehension-6/results-2.jsonl <選出的代號>
node tools/comprehension-6/run2.mjs <新版樹> <worlds2> <raw> tools/comprehension-6/results-2.jsonl unread
```

結果在 `results-2.md`。

## 第 3 輪：回條的三種設計

```sh
node tools/comprehension-rw/seed.mjs <新版樹> <worlds3> tools/comprehension-6/worlds3.mjs
node --test tools/comprehension-6/grade3.test.mjs
node tools/comprehension-6/run3.mjs <新版樹> <worlds3> <raw> tools/comprehension-6/results-3.jsonl
node tools/comprehension-6/pick.mjs design tools/comprehension-6/results-3.jsonl
node tools/comprehension-6/run3.mjs <新版樹> <worlds3> <raw> tools/comprehension-6/results-3.jsonl <選出的設計>
node tools/comprehension-6/measure.mjs <新版樹>
```

設計在 `design.mjs`，結果在 `results-3.md`。
