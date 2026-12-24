# 人再確認後離開待複查：紅隊與原型

#659 第四階段匯入的一條式子。起始 SHA `6f248b0220b4aa86e06314fb8d86e7c735d68b9a`；產品現況 `b686a49c1ea0260a1c576c7d708ef3d63b00e8a3`；起點對照 main `0c4533f3`（1.7.36）。沒有產品改動，資料全是合成的，暫存檔在結束時刪除。Node 26.15.1。

## 重跑

先 `pnpm install --frozen-lockfile && pnpm build`。`WL_ROOT=<另一個已建好的工作區>` 可以換產品版本。

| 指令 | 題目 |
| --- | --- |
| `node run-product.mjs` | 1：未改的產品，任務書的三段歷史與旁邊的幾段 |
| `node run-model.mjs seen 3,3`、`2,2,1` | 2：按狀態窮舉；數字是每台的操作數 |
| `node run-model.mjs seen 3,3,3 random 1 25000` | 2：三台各三步，隨機 |
| `node run-model.mjs "first pointer and later" 3,1` | 4：不加欄位的寫法；另有 `time`、`pointer`、`latest pointer`、`delta`、`audit sequence` |
| `node run-walk.mjs <seed> <步數> <台數>`、`./run-walks.sh` | 3：真的資料庫，隨機歷史；後者是全部 24,000 步加錯版 |
| `node run-gaps.mjs` | 原型上的直接情境：反例、修法、欄位證明 |
| `node run-upgrade.mjs` | 升級後第一次重算改了什麼 |
| `node run-size.mjs 200`、`2000` | 5：大小 |
| `node run-wrong.mjs` | 6：隨機歷史看不到的錯版 |

## 做法

- `proto.mjs` 在載入時替換建置後檔案的幾行，磁碟上不變；每段原文必須剛好出現一次。欄位用 `ALTER TABLE` 加，CHECK 照任務書。確認三欄不比較、不選定，照已定的裁定。
- `formula.mjs` 是產品會跑的式子。模型與隨機歷史的真值都不讀 `seen_json`：模型從每一個事件當時「那台已知的事件集合」折算；隨機歷史另外記每台見過的事實。Session 有沒有作廢、還在不在，隨機歷史讀資料庫，所以它不驗 Session 自己的合併。
- 舊確認的真值就是裁定的時間規則。

## 限制

- 三台各三步沒有窮舉；做到哪裡看 `run-model.mjs` 輸出的 `exhaustive`。
- 模型有兩筆 Session、一條規則，確認都晚於兩筆 Session 的完成時間；舊確認、時鐘偏差、刪除只在隨機歷史裡。
- 隨機歷史結束時，各台的 Session 作廢或刪除狀態不一定相同（`inputsApart`，產品今天的行為）。那些歷史仍逐步比對真值，只是不要求各台答案相同。
- `run-walk.mjs` 對「記列 ID」「記入作廢中的反駁」「刪除時改寫」三個錯版都是綠的，要靠 `run-wrong.mjs`。
- 沒有建產品的 migration，也沒有跑產品自己的測試；任務書的 41,370 串不在素材裡，沒有重跑。
