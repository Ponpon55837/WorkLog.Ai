# 工具：儲存層的領域邊界掃描與只減不增的清單（雲端，先開發、第四階段後才合併）

輪次：p50-boundary-scan 第 1 輪｜產品改動：無

不變式範圍：單點（一支掃描腳本、一份清單與它們的測試；不改任何產品檔）

共用狀態：無（唯讀掃描）
欄位讀者：不改欄位；掃描本身就是在列出每個欄位的跨領域讀者，含 SELECT *。

本任務是第五階段的準備，不屬 Phase 2–4。
F2 處置：研究清單的這一列需要環境變數 P5，刷新時沒帶所以印 0，實際仍是 165，不影響本任務。

基準：30d3c955d59b61ec116296dbfa428c51a5af3133
分支：claude/p50-boundary-scan。只新增 `scripts/storage-boundaries/`、`tests/scripts/storage-boundaries*.test.ts`；必要時改 `package.json` 的 scripts 一行。清單內容會隨第二到第四階段改變，所以**這一輪交付的是工具，清單可一鍵重產**，不接進 CI。

## 起點材料
承載分支有研究階段的試作，逐檔讀完再決定留什麼、刪什麼：`git show origin/claude/exit-gate-scripts:tools/gate-cloud/p50/<檔名>`，檔名 boundaries.mjs（掃描）、oracle.mjs（用 SQLite authorizer 取得真值）、fk.mjs、ratchet.mjs（清單公式的 8 個情境）、mkdb.mjs。試作有已知缺陷，見下。不要整支照搬，能縮就縮。

## 式子
```
rank：基礎層 0 ｜ 領域 1（work-record < knowledge < follow-up < reporting < insight）｜ app 2、platform 2 ｜ 組裝 3（store.ts、index.ts）
基礎層 = 不碰業務表而且只匯入彼此的最大集合（由腳本算，不靠檔名）
匯入 f → g 合法 ⟺ 同一領域 ∨ (rank(g) < rank(f) ∧ (g 在基礎層 ∨ g 是該領域的 queries 或 commands))；app 與 platform 互不匯入

public(T, c) ⟺ ¬(c 以 _json 結尾 ∨ BLOB) ∧ (主鍵 ∨ 外鍵 ∨ 數字 ∨ 有 CHECK 列舉 ∨ 以 _at 結尾 ∨ 名為 id 或以 _id 結尾)
     由全新資料庫的 PRAGMA table_xinfo、foreign_key_list 與 sqlite_schema 算出，不解析原始碼的 CREATE TABLE
跨領域讀取可直接讀 ⟺ 沒有 SELECT * ∧ 欄位已知 ∧ 每一欄 public
具名例外（各附理由，不補 CHECK，因為舊版匯入的值可能不在列舉內）：sessions.status、evidence.kind、sessions.agent_client、knowledge_pages.slug

uses(語句) = authorizer(語句)      語句是沒有洞的字面值、能在真實 schema 上編譯；觸發器與外鍵連動內的存取不算呼叫者的
           = 保守超集(語句)        其餘：每一張跨領域的表，凡欄名以獨立字出現在語句裡就算讀到，不論有沒有別名
表名位置只能是字面表名或洞；洞解析得到就照表判定，解析不到就入帳一筆 dynamic

清單的鍵 = import <檔名> -> <檔名> ｜ sql <檔名> write <表> ｜ sql <檔名> read <表>.<內容欄> ｜ sql <檔名> read <表>.* ｜ dynamic <檔名> <洞名> ｜ wiring <檔名> -> <檔名>（store.ts 用回呼接起來的關係）
A(h) = V(h) ∧ ∀ 含清單的祖先 a：A(h) ⊆ A(a)      只減不增；檔名重複就直接失敗；淺層複製要失敗，不可略過
```
試作的已知缺陷：鍵不含內容欄，所以已入帳的（檔案，表）加讀一個內容欄不會被發現；多表語句裡沒加別名的欄位會漏判；字串相加、join、加引號的表名、逗號 join 看不到（現在程式裡是 0，用「表名位置」那條禁令守住，不要教掃描器認）；`attention-service.ts` 裡名為 knowledge 的標籤被誤判成讀表。

## 要做
1. 掃描、真值、清單產生與比對（歷史讀法參考 `scripts/check-work-baseline.mjs`，能共用就共用）。
2. 對每一個能編譯的語句，掃描結果必須包含 authorizer 的結果；差異逐條列出，不可以靜默。
3. 五個植入各自變紅並還原：新增跨領域匯入不改清單；同上並寫進清單（grown）；修掉一條不刪清單（stale）；已入帳的（檔案，表）加讀一個內容欄；領域檔案新增解析不到的表名。ratchet 的 8 個情境收成測試。
4. 每個檔案印出歸屬與用到的規則；歸不了類的列出來，不硬分。
5. 基準上的結果：每一類清單的筆數；要真正解掉的匯入有幾條；內容讀取依「讀取方領域、擁有方領域」的矩陣，讓之後可以分卡。
6. 成本：掃描總時間與語句數。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/ruling-p5-inputs.md、S/redesign/advice-p5-inputs.md；前例 S/redesign/research-p5-boundaries.md 的結論（packwerk 的 package_todo、dependency-cruiser 的 shrink-only）；工作記錄查詢 S/wi-q/s-p345-6.out、S/wi-q/s-p345-7.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-feedback claude/exit-gate-scripts`，`git switch -c claude/p50-boundary-scan 30d3c955d59b61ec116296dbfa428c51a5af3133`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 單一指令兩分鐘內，更久的放背景。只用合成資料。
- 要過：`pnpm lint`、`pnpm format:check`、`pnpm typecheck`、`node scripts/check-unused-exports.mjs`。commit 英文訊息，寫 `#659`；推送的內容不寫模型名稱。
- 只推 claude/p50-boundary-scan；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 3 小時內。

## 輸出
最後一則回覆，繁體中文，標題「# 邊界掃描工具結果」：起始與結束 SHA；檔案與行數；第 1 到 6 點逐項結果；植入變紅的實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`）；`## 同類`（附 git grep 指令；路徑寫資料夾本身）；`## 公式`；`## 測試`；`## 四問`（是不是根因、同類有沒有一起找、能不能改成公式、有沒有為過關動測試）；`## 未查`。
