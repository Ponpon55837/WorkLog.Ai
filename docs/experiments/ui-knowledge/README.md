# 知識頁面（1.8.0 新介面）

截圖在 `shots/`（390、1024、1440、1800；條目、知識頁、待確認），資料全部是合成的。定案畫面是 `claude/exit-gate-scripts` 的 `tools/ui-preview/workbench.html`。

## 功能對照（features.md「知識」各列）

測試檔的路徑省略 `tests/e2e/` 與 `tests/web/`。

| 功能 | 在哪裡、怎麼操作 | 測試 |
| --- | --- | --- |
| 搜尋、類型、慣例、狀態、專案篩選 | 條目分頁清單上方：搜尋框、三個下拉、標題旁的專案；清除是 × 圖示 | `work-intelligence.spec.ts`（Worklog／Knowledge 每頁筆數、手機與英文不水平溢出）、`stores/work-stores.test.ts` |
| 各類型筆數 | 類型下拉選項後面，清單最下面另有一行摘要 | `work-intelligence.spec.ts`、`components/knowledge-reader.test.ts` |
| 可能過時、沒有回報篩選 | 狀態下拉 | `stores/work-stores.test.ts`、`api/domains.test.ts` |
| 編輯、仍然成立 | 閱讀區工具列圖示（鉛筆、印章） | `work-intelligence.spec.ts`「flags Knowledge whose files changed…」 |
| 設為慣例、取消 | 工具列三個點 | `components/knowledge-reader.test.ts` |
| 變更紀錄、是哪些工作回報的 | 閱讀區右欄資訊卡下的收合段（窄畫面接在內文後）；三個點、可信度的次數可直接跳到 | `work-intelligence.spec.ts`「shows how often Sessions confirmed or contradicted…」 |
| 來源、看造成過時的 Session、封存／恢復 | 閱讀區「來源」連結與三個點 | `components/knowledge-reader.test.ts`「KnowledgeReader menu」、`attention.spec.ts` |
| 決策：確認、拒絕 | 待確認分頁選一筆，閱讀區工具列的文字按鈕 | `knowledge-decision-review.spec.ts` |
| 決策：批次 | 清單上方的多選圖示打開勾選框與批次列 | `knowledge-decision-review.spec.ts`、`components/knowledge-pending.test.ts` |
| 決策：轉成知識、開來源 | 工具列三個點；內文的來源按鈕 | `knowledge-decision-review.spec.ts`、`work-intelligence.spec.ts`「reviews Agent decisions…」 |
| 候選：接受、修改後接受、拒絕、來源、重複提醒 | 待確認分頁選一筆；重複提醒在內文 | `work-intelligence.spec.ts`（四個 candidate 題目） |
| 請 Agent 整理候選、停止 | 清單下方「從還沒整理的工作找候選」 | `components/knowledge-candidate-requests.test.ts`、`work-intelligence.spec.ts`、`keyboard-layers.spec.ts` |
| 請 Agent 處理審查、取消、看進度 | 清單下方「請 Agent 先看一遍」 | `work-intelligence.spec.ts`「asks an Agent to review a project…」 |
| Agent 處理過的、推翻 | 待確認分頁的「由 Agent 處理」分段 | `work-intelligence.spec.ts` 同上、`components/knowledge-pending.test.ts` |
| 知識頁：查看、編輯、衝突合併、比較、舊版本 | 知識頁分頁：清單選頁，工具列鉛筆與比較圖示，右欄版本紀錄 | `work-intelligence.spec.ts`（知識頁各題）、`components/knowledge-page-editor-conflict.test.ts`、`save-again.spec.ts` |
| 知識頁：下載、要求更新、刪除、自訂頁 | 工具列下載圖示、文字按鈕、三個點；清單最下面「新增一頁」 | `knowledge-reading.spec.ts`、`components/knowledge-page-reader.test.ts`、`components/knowledge-pages-list.test.ts` |
| 未儲存的草稿 | 換頁前會詢問 | `knowledge-reading.spec.ts`「asks before a navigation drops…」 |
| `/knowledge/decisions`、`/knowledge/candidates` | 都開「待確認」 | `knowledge-decision-review.spec.ts`、`work-intelligence.spec.ts`「supports direct page routes」 |
| J／K、Esc | 清單與閱讀區換筆；Esc 回到原本那一列 | `composables/useSelectedRecord.test.ts`、`keyboard-layers.spec.ts` |

## 量測（chromium，1440×900，合成資料）

- 條目 205 筆、每頁「全部」載入 200 筆：清單上方按鈕的座標前後相同；捲動中欄 11 格，右欄上緣只有一個值。
- 待確認載入 200 筆決策：同上。
- 停在第 3 頁（每頁 50）時另一個分頁寫入一筆：列數 50 不變、選中的那一筆不變、那一列在畫面上的位置不變（瀏覽器的捲動錨定讓 `scrollTop` 增加一列的高度）。
- 四種寬度都沒有水平捲動；axe 對三個分頁沒有違規。

## 和定案畫面不同的地方

| 不同 | 原因 |
| --- | --- |
| 右欄在閱讀區 900px 起分出來，不是 1100px | 分欄寬度在共用版面 `Workbench` 裡，不在這一頁改 |
| 待確認的決策沒有「當時的理由」「還沒驗的」 | 決策資料沒有理由欄；要另外讀來源工作，屬於請求的改變 |
| 右欄的版本紀錄可能被右下角的提示訊息蓋住 | 提示是共用元件，關掉或等它消失即可 |
| 閱讀區工具列只跨主欄 | 版面骨架 `Workbench` 的 reader 是單一欄，不改骨架 |
| 沒有整頁按鈕與 `F`，沒有底部快捷鍵列，沒有列表上方的全域搜尋框與膠囊分頁 | 由歷程頁做成共用外框（`claude/ui-history-2`），這一頁等它推上再接 |
| 條目清單保留搜尋框，類型筆數另有摘要行 | 現有功能全部保留 |
| 來源是按鈕或連結，不是樹狀卡片 | 沿用現有的來源入口 |
| 清單用 `content-visibility`，不用虛擬清單 | 重抓時要保留捲動位置 |
| 知識頁清單沒有「快寫滿了」，沒有「在關聯圖裡看」 | 清單資料沒有字數比例；關聯圖入口是新功能 |
| 知識頁多一個下載圖示，「要求更新」只在閱讀區 | 下載是現有功能 |
| 知識頁群組沒有頁數 | 清單分組只列名稱 |
| 待確認分頁數字不含「可能過時」 | 和導覽列「知識」的數字一致 |
| 按鈕文字是「確認／拒絕」「接受／拒絕」「推翻」 | 沿用現有用字，依資料意義分開 |

## 限制

- 草稿詢問只涵蓋 App 內換頁；瀏覽器重新整理、關閉分頁不在內，編輯對話框自己的取消與 Esc 行為不變。
