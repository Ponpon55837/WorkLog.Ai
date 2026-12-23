# 紅隊：網頁查詢觀察者的設計

輪次：查詢觀察者設計紅隊 第 1 輪｜產品改動：無

本輪不屬 Phase 2–4。

資源：可跑測試：修法要在真的瀏覽器與單元測試上量。在雲端自己的容器裡執行，每支腳本 ≤60 秒，一次最多兩支。

基準：d2ce3ec3fc16532226d05a0cde47805d1a52944a（分支 claude/exit-a5-r4）。素材在 c354c602d96e7f243939c120d96b3a3da6d27177（分支 claude/exit-e2e-flaky，資料夾 docs/experiments/exit-e2e-flaky）。

不變式範圍：全部（apps/web/src 內每一個 useQuery 定義、每一個 enabled 來源、每一個快取鍵）

## 退一步
先判斷有沒有更少的改法；原則是不疊床架屋。若方向錯了，寫「停止」與理由。特別看：包裝是否能縮成更少的檔案改動；第 4 點的守法是否已有既有檢查可用。

## 審查對象
本檔末尾的「設計全文」。素材已比較甲、乙、丙三案（README「三種修法」），不要重做比較，只驗採用的甲與新加的第 2–4 點。

## 要打破的主張
1. **I1**：`defineQuery` 在 store 內第一次呼叫的限制（套件 issue 689）、store 互相引用、測試裡每次重建 pinia、開發時的熱更新，包裝是否都成立；每次呼叫產生的 defineQuery 是否會讓快取或範圍累積。
2. **I2**：逐一列出每個 `enabled` 來源在離開畫面時是否關閉（檔案:行）。包裝後，原本靠卸載才停下的查詢會不會變成一直重抓；量出每一頁離開後的多餘請求。
3. **I3**：三組共用的鍵是不是全部；「讀擁有者的結果」會不會讓總覽、語言同步多載入一次或晚一拍；「或」的條件由誰寫，能不能不必加計數。
4. **注意清單用自己的鍵**：多幾個請求；寫入後的失效是否兩筆都涵蓋；總覽與提醒頁的數字會不會短暫不一致。
5. **會紅的測試名單**（必做）：分「契約變更（依據）」與「不該紅」。
6. 在基準上做出最小原型並跑素材的 `knowledge-decision-review`、`refresh-cost` 與 web 單元測試；原型只留在容器裡，報告附完整 diff。

## 必須重用
盤點：S/redesign/research-web-observer-inventory.md。前例：S/redesign/research-web-observer-inventory.md 的「前例」與素材 README。

## 原則與證據
- 照 S/redesign/brief-principles.md：第一性原理、不疊床架屋；公式優先，其次已知演算法，最後才是一般程式碼。四問：根因、同類、公式、有沒有動測試。
- 高、中風險要附最小反例、SHA、重現指令與修在哪一層；先試著推翻自己的發現。毫秒級窗口只列為限制。
- 讀不到本機路徑（S/…）是正常的，必要內容都在本檔與儲存庫裡。
- 只用合成資料；不推送、不留言、不開 PR、不派子代理、不建立其他工作階段。被拒的操作不繞過。

## 輸出
最後一則回覆放完整報告，繁體中文，標題 `# 查詢觀察者設計紅隊 第 1 輪`。開頭要有獨立一行「設計結論：H <n> M <n>」。依序含：發現、可以拿掉的機制、會紅的測試名單、給實作者的清單（檔案:行）、原型 diff、`## 根因`、`## 公式與演算法`、`## 同類搜尋`（附 grep 指令）、`## 四問`、`## 主張分級`、`## 反例嘗試`、`## 與前例的差異`、`## 前例搜尋紀錄`（格式 `- 查詢：…｜領域：…`）、`## 未查`。

---
# 設計全文

根因：store 活得和 App 一樣久，但 `useQuery` 把觀察者登記給第一個建立 store 的元件。元件卸載後，查詢仍啟用卻沒有觀察者，失效只中止、不重抓。
另一個根因：套件 1.4.9 每筆快取只記最後一個使用者的 `enabled`，兩處定義同一個鍵時，一處停用會停掉另一處。

不變式：
- I1：`啟用 ∧ 失效 ⟹ 有一個取代的請求`。
- I2：`啟用(鍵) ⟺ ∃ 看得到它的畫面`。
- I3：`一個鍵 ⟹ 一處定義`。

改法：
1. 一個包裝 `defineQuery(() => useQuery(options))()`，store 內的 useQuery（含 useCursorPages）都改從它匯入。store 對外介面不變。
2. 三組共用的鍵：
   - 系統狀態、知識頁清單：第二處改讀擁有者 store 的結果，擁有者的啟用條件是各處需求的「或」。
   - 注意清單：總覽的那一筆永遠是預設第一頁，提醒頁的鍵會變；總覽改用自己的鍵。
3. `candidatesEnabled` 離開畫面時關閉。
4. 守法：一個測試列出全部查詢定義，重複的鍵或直接匯入套件的 useQuery 就紅。

---
基準：d2ce3ec3fc16532226d05a0cde47805d1a52944a

# 盤點：網頁查詢的定義、共用的鍵與啟用條件

輪次：查詢觀察者盤點 第 1 輪｜產品改動：無
資源：不安裝依賴、不跑建置與測試，只用 git grep 讀已提交內容。

## 結論
- 30 個 store 加 useCursorPages（共 31 檔）用到 useQuery；觀察者都登記給第一個建立 store 的元件。
- 同一個鍵有兩處定義、而啟用條件不同的有三組：注意清單第一頁（dashboard.ts:21、attention.ts:25，篩選為預設值時相同）、知識頁清單（dashboard.ts:38、knowledge-pages.ts:33，未選專案時相同）、系統狀態（desktop-language.ts:20、system-status.ts:18）。雲端素材只列到前兩組。
- WEB-status-key 共 7 處：2 處是定義，其餘是失效時指定的鍵。
- 其他重複出現的鍵是同一個 store 內讀寫快取，不是第二份定義。

## 前例
沿用素材 docs/experiments/exit-e2e-flaky/README.md（c354c602）「官方說法」與「前例」：Pinia Colada 查詢指南、defineQuery、#689、2.0.1（#697）與 2.0.3（#706）。

```inv
WEB-usequery-import	31	git grep -lE "useQuery\b.*from \"@pinia/colada\"" HEAD -- apps/web/src
WEB-status-key	7	git grep -nE "key: queryKeys\.views\.systemStatus" HEAD -- apps/web/src
WEB-pages-key	2	git grep -nE "\.\.\.queryKeys\.knowledge\.pages," HEAD -- apps/web/src
WEB-attention-key	2	git grep -nE "\.\.\.queryKeys\.attention\.list" HEAD -- apps/web/src
WEB-candidates-enabled	3	git grep -n "candidatesEnabled" HEAD -- apps/web/src
```
