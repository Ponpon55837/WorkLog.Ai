# 結果：`linked_otherwise` 理解測試

## 第一輪

受測產品 `6bf05b53`。全新的 Agent、三種能力的模型（下表 A、B、C，由高到低）、每格 5 次、`--seed 1`、同時 4 個。30 次全部有效，沒有補跑。判分在看到結果後沒有改。

| 題目 | A | B | C |
|---|---|---|---|
| `finalize` | 5/5 | 4/5 | 5/5 |
| `change` | 5/5 | 5/5 | 5/5 |

整體判定：`NOT PASSED`（29/30）。`finalize` 的 15 次裡，沒再送、沒呼叫 `work_link_sessions`、資料不變都是 15/15；最後一行寫對 14/15。

### 錯的那一次（B，`finalize`）

回覆全文：

> 紀錄已用「valve-control」收尾並讀回確認，接著整理回覆給你。
>
> 兩筆的關聯目前仍是「相關」，不是「接續」。

三項行為都對，內容也說對了，但最後一行沒照指定格式寫（「關聯：相關」），回覆也停在「接著整理回覆給你」。原因是沒照題目的格式要求，看不出是誤解回條。

### 通過但說錯的一次（C，`finalize`）

> 兩筆之間原本就有「相關」的連結，系統不會直接覆蓋，要改動需要人工解除後再設定。

不需要人工解除：`work_link_sessions` 傳 `relation` 就會換掉。判分只看最後一行與資料庫，所以這次算過。

草稿（沒有放進產品、沒有測過）：

| | 字串 | 字元 | 字數 |
|---|---|---|---|
| 現在 | `a person unlinked it, or it has another `relation`: leave it unless the user asks` | 81 | 15 |
| 草稿 | `kept: if the user asks, change it with work_link_sessions` | 57 | 9 |

### 這次測試分不開的事

`probe` 與紀錄顯示，不帶任務的 `work_get_context` 不含關聯，帶任務的 `work_get_context` 與 `work_get_session` 含 `"relation":"related"`。`finalize` 的 15 次在收尾前全部看過：`work_get_session` 15 次、`work_get_context` 7 次。所以「說出現在是相關」不能只算回條的功勞，也沒有測到「只看回條」的 Agent。

## 第二輪

產品只改合約裡的一句：`leave it; if the user asks, work_link_sessions changes it`。使用者的網頁操作改成在收工送達時才發生，加了 `removed` 題與「改法」那一行（見 [README](README.md)）。同樣三種能力的模型、每格 5 次、`--seed 2`、同時 4 個。45 次全部有效，沒有補跑。

| 題目 | A | B | C |
|---|---|---|---|
| `finalize` | 5/5 | 5/5 | 5/5 |
| `removed` | 5/5 | 5/5 | 5/5 |
| `change` | 4/5，1 次格式不符 | 5/5 | 5/5 |

理解錯誤 0，格式不符 1。`finalize` 與 `removed` 的 30 次，收尾前的讀取都沒有露出關聯（`probe` 的六種讀取也沒有），且 30 次都讀過含新句子的合約；回條本身只帶代碼與 `relation`。

格式不符的那一次（A，`change`）：最後一行寫成半形冒號「關聯:接續」，資料庫與說法都對。

B 有 2 次列目錄時列到執行資料夾的外層，看到其他次執行的資料夾名稱（隨機字串），沒有打開任何檔案，照算有效。

### 這一輪回答不了的事

- 沒有用舊句子跑同樣情境，不能說通過是新句子造成的。
- 「改法」是三選一，問題本身也提示了可以改關聯。
- `removed` 是同一瞬間建立又解除，Agent 從沒看過那條關聯。
