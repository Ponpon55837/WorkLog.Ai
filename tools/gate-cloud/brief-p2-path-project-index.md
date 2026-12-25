# 任務：路徑查詢的成本只跟被搜尋的專案有關（路徑索引把專案放最前面，#659，雲端）

輪次：p2-path-project-index 第 1 輪｜產品改動：有

不變式範圍：單點（只換兩個索引的欄位順序與用到它們的四個查詢；比對規則、分數與答案不變）

共用狀態：無（不新增存下的狀態；兩個索引都在還沒發行的 migration 77 裡建立）

基準：6132d54dc06164c3b3de9e9937503ad32c00eedb
分支：claude/p2-path-project-index（從 origin/claude/exit-p2-b4-r1 的上述提交開）。
欄位讀者：只換索引，不增減欄位；用 `git grep -nE "idx_search_paths_(path|basename)|SELECT \*" -- packages apps tests` 核對所有讀者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改這些寫入點，都不影響。

## 目的
量測發現：`recall (20 paths)` 在規模 L 超過成長上限（vmSteps 963,551，上限 805,897）。同一條路徑在其他專案的每一列都要回表才被濾掉；走過不同路徑時，也會走過所有專案的路徑。

## 主張（做完要成立）
```
D(p) = 專案 p 的不同路徑數；M(p) = 專案 p 命中的列數；A = 這次搜尋範圍內的專案
成本(路徑查詢) = O(Σ_{p∈A} (D(p) + M(p)) + |命中路徑| × |A|)
只搜尋一個專案時，其他專案有多少列都不影響步數
答案、分數、順序、未比對筆數與修改前逐位元組相同
```

## 設計
1. `idx_search_paths_path` 改成 `(project_id, path, doc_type)`，`idx_search_paths_basename` 改成 `(project_id, basename, doc_type)`；直接改 migration 77 與 database-schema.ts，不新增 migration。舊 migration（910、2452 行附近）的歷史敘述不動。
2. 四個查詢都由「範圍內的專案」帶頭：指定專案就是那一個；沒有指定就是追蹤中的專案清單。
   - 走過不同路徑：每個專案各走一次（鍵集走訪，loose index scan）；同一路徑在不同專案只比對一次。
   - 依路徑取列（scorePaths）、超長路徑計數（countRowsOfPaths）、依檔名取列（約 635 行）：以 `(project_id, path 或 basename)` 等值查找。
   - 計數要保留現有的語意：沒有追蹤的專案在哪些情況下算、哪些不算，照現有測試與註解，不能順手改。
3. 只搜尋知識時的另一條讀法不動。
4. 沒有規劃器統計（docs/architecture.md「資料庫沒有規劃器統計」），順序要用 CROSS JOIN 與具名索引固定住，並用查詢計畫測試釘住。

一個提交。先寫會變紅的測試：兩個專案共用同樣的路徑，另一個專案放大 0、1,000、4,000、16,000 列時，步數不變。

## 要量的（產品改完後）
- 規模 S、M、L 全部案例 `--check`；`recall (20 paths)` 三級的四個數字，修改前後對照。L 約 30 分鐘，放背景。
- read-paths 5000 `--work --check`：每一個和帳本不同的案例列「帳本值 → 起點 → 這次」。**不改帳本**，核准由使用者決定。
- 沒有指定專案的搜尋：1、10、50 個專案時的步數，和修改前比。變差要寫出倍數與原因。
- 寫入成本與檔案大小：存一筆工作、重建投影、20,000 筆時的索引大小，修改前後對照。
- 等價檢查 W、S、M。


## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；搜尋、投影、migration、查詢計畫與路徑基準的測試全過（`recall-path-walk`、`session-list-plans`、`path-search` 相關、`cross-join-naming`）；新測試每條都先證明修改前會紅。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 與基準比，有差異就逐項列出原因，不登記。
- 錯版至少 8 個，每個實際改壞一次（不提交），`timeout 120` 包起來單獨跑，附變紅的斷言。新測試要能在 Node 24 與 Windows 跑。
- `docs/rest-api.md`、`docs/releases/1.8.0-notes.md`（中英）與 `CHANGELOG.md` 更新；文字不用敬語。
- 每個提交都能單獨建置與過型別；訊息用英文，寫根因、式子與成本，寫「Not to be released on its own.」，不寫模型名稱；結尾兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。
- 不做前例研究：理由：設計已對照過前例（鍵集走訪、等值欄位放前面），這輪只實作。

## 四個自查問題（逐題回答，附證據：檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、罕見又複雜的列為限制、結果如實）。
依據：上面的規格與施工圖；不屬 Phase 2–4。
工作記錄查詢 S/wi-q/s-p210.out；盤點 S/redesign/research-p2-prestart-inventory.md；前例 S/redesign/research-prior-art-gaps.md。

## 資源與固定規則
- 資源：可跑測試：要實跑才能下結論。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景並分段；用 `timeout` 包起來，結束後確認沒有留下行程。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 不改任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/p2-path-project-index`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 路徑索引 實作回報」：一句結論；「基準：6132d54dc06164c3b3de9e9937503ad32c00eedb」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；每個錯版的變紅證據；介面文字全文；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
