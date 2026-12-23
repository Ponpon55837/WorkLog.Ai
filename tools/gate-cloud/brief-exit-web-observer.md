# 實作任務書：畫面查詢的觀察者（雲端）

輪次：查詢觀察者 第 1 輪｜產品改動：有

不變式範圍：全部（apps/web 裡每一個由 store 持有的查詢）

本任務不屬 Phase 2–4，只動網頁與它的測試，不碰 packages/、apps/server、apps/mcp，工作量帳本不變。欄位讀者：不新增欄位，沒有新的 SELECT *。

## 原則與證據
S/redesign/brief-principles.md 的重點：從第一性原理找根因，不疊床架屋；能用資料不變式就用，其次已知演算法，最後才寫一般程式碼。四問：是不是根因、同類有沒有一起找、能不能改成公式、有沒有為了過關動測試。（S 開頭的檔案在主會話的機器，你讀不到，需要的內容都在本檔。）
依據：S/redesign/design-web-observer.md（定案，全文附在下面，優先）、S/redesign/advice-web-observer.md（顧問，已併入）、S/redesign/rt-web-observer-design.md 與 S/redesign/rt-web-observer-design-2.md（設計紅隊兩輪；實作清單與原型差異附在最後，與設計不同時以設計為準）。
前例與盤點：S/redesign/research-web-observer-inventory.md、S/redesign/research-e2e-trace.md。
WI：S/wi-q/s-web-focus.out。
基準：a1efeac8035f38145d1070e11e168f1ff9b5d582

## 先做一個獨立的小提交：清單外層的鍵
`apps/web/src/components/VirtualList.vue:502` 與 `:509` 以位置當 key，雖然元件已有 `itemKey` 參數。上一批只在 `OutstandingItemsBox` 的列補了 `:key`，所以別處關掉前面一項時，焦點會掉到 BODY。
- 不變式：`同一個項目 ⟹ 同一個 DOM 節點`。有 `itemKey` 時外層用它，沒有時維持位置。有了它，`OutstandingItemsBox` 與 `KnowledgeView` 列上的 `:key` 就是重複的，拿掉。
- `AgentDecisionReviewBox` 用了焦點還原卻沒傳 `item-key`，補上；其他會變動又可操作的清單，項目有穩定 id 的也只補這個參數（每處列判斷）。
- 量高度的 ref 是以位置登記的，換鍵後要確認捲動與高度測試不紅；項目重複鍵的可能性要查（同一清單兩項同 id 就不可用）。
- 測試：焦點在第 2 項、別處關掉第 0 項，焦點仍在原項目。錯版：外層改回位置 → 紅。
- 這一項若動到捲動的既有斷言，就還原、只回報，不影響後面的主題。

## 主題：設計全文
### 設計：網頁查詢的觀察者（第 3 版，定案）

根因一：store 活得和 App 一樣久，`useQuery` 卻把觀察者登記給第一個建立 store 的元件；元件卸載後，失效只中止、不重抓。
根因二：一筆快取只有一份選項，同一個鍵有兩處定義時，`enabled` 以最後登記的為準。

不變式：
- I1：`重抓(e) ⟺ 失效(e) ∧ 啟用(e)`（store 活著時觀察者恆 ≥ 1）。
- I2：`啟用(鍵) ⟺ ∃ 看得到它的畫面`；命令式的 refetch 也算啟用，沒有畫面就不可呼叫。
- I3：`一個鍵 ⟹ 一處定義`。

#### 改法
1. 新檔 `composables/useStoreQuery.ts`：`useQuery = (options) => defineQuery(() => useColadaQuery(options))()`。31 個檔（30 個 store 與 useCursorPages）只換匯入行。只在 store 的 setup 裡用。
2. 三組共用鍵的第二處用自己的鍵，都放在原前綴下讓失效涵蓋得到；**不用「或」，也不跨 store 讀**：
   - 總覽的注意清單 `["attention","list","overview"]`、總覽的知識頁計數 `["knowledge","pages","cycle"]`、桌面語言 `["view","system-status","desktop-language"]`。
   - App.vue 因此一律呼叫 `loadStatus()`，拿掉路由判斷。
3. 沒人看就關：
   - `candidatesEnabled`：KnowledgeView 卸載時關。
   - `graphPathEnds`：GraphView 卸載時 `clearGraphPath()`。不可綁 graphActive（既有測試會紅）。
   - 週報：`enabled` 改 `cycleEnabled`；**`loadDashboardData` 不再重抓週報**，外殼只載入注意清單，週報由總覽頁的啟用載入。DashboardInsights 的重試鈕改呼叫 `reloadWeekReport()`，只重抓週報。
4. 守法改成一支測試，不加 ESLint 規則：在元件裡建立全部 store，卸載元件，`∀ 鍵：觀察者數 = 1`。0 代表忘了用包裝，2 代表一鍵兩處定義。唯一例外是 `["knowledge","page-version","",""]`（兩處都沒選版本）。列舉用 `stores/**/*.ts`。已知限制：只看初始鍵；元件裡直接用 `useQuery` 不在範圍（目前 0 處）。
5. 重試：`重試(e) ⟹ 重抓 { e′ : 同問(e, e′) ∧ 啟用(e′) }`。沒啟用的那筆重新啟用時自己會重讀（I1）。同時啟用的只有兩對，各補一行：
   - `stores/attention.ts:101 reload()`：`query.refetch(true)` 加上讓 `queryKeys.attention.overview` 失效。
   - `stores/system-status.ts:49 refreshSystemStatus()`：`systemStatusQuery.refetch(true)` 加上讓 `queryKeys.views.desktopLanguage` 失效。
   - 知識頁計數不用改：清單與計數不會同時啟用。
   自己那筆一律用 `refetch`，不用前綴失效代替：鍵帶參數時會抓到舊鍵那筆（advice-web-observer.md 實驗 2）。

#### 主會話核對
- H1 已在本機重現（最小單元測試，首次讀取還在路上時進系統狀態頁）：現況 2 次請求、有資料；「或」1 次、沒有資料；各自的鍵 2 次、有資料。首次讀取已完成時，「或」也少一次重讀。
- M1、M2 讀碼成立。
- 紅隊漏掉、主會話補：`dashboard.ts:93 loadDashboardData` 由 App.vue 外殼呼叫，直接 `overviewQuery.refetch(true)`，不受 `enabled` 管。只改啟用條件時，從其他頁開 App 仍會抓一次週報。紅隊的「需要」以新分頁為準，所以量不到。
- 圖譜頁等的 `dashboardLoaded` 在 projects store，不受週報影響。

#### 會改到的既有測試（契約變更，其餘不該紅）
- `tests/web/stores/attention.test.ts:51`：`/api/attention` 1 → 2 次。
- `tests/e2e/work-intelligence.spec.ts:2226`：系統狀態頁讀 2 次；改成由測試切換目前的回應，不數第幾次請求。
- `tests/web/stores/shell-stores.test.ts:152、173`：呼叫 `loadDashboardData`，實作時依新語意核對（外殼不讀週報）。
- 新增：H1 的單元測試（兩種時序）；週報 0／1／0 次（開 App、進總覽、離開後失效）的斷言放進 `shell-stores.test.ts:152` 同一案例，不另寫瀏覽器測試。

#### 已知限制
- 總覽的注意清單每次變更多 1 個請求；側欄數字與清單可能差一個請求的時間。
- `useActiveRequestWatch` 檢查途中離開頁面會再排程，可能重開候選查詢：順手修（卸載後不再排程），一行。
- `openSelectedKnowledge` 等待期間離開：毫秒級，記錄不處理。
- 系統狀態頁每次通知讀 `/api/system/status` 2 次（語言一筆、頁面一筆）。
- 桌面語言鍵被全面失效與狀態頁的「重新整理」涵蓋；三處 `exact` 失效不涵蓋，那些寫入不改語言，無害。
- 只有總覽那筆注意清單失敗、清單成功時，畫面沒有重試鈕；視窗重新取得焦點、下一次通知或頁首重新整理時恢復。
- 第一次進總覽時，週報晚出現的時間＝外殼四筆讀取中最慢的一筆；週報更慢時頁面反而早出現。不加機制。
- 升級 `@pinia/colada` 2.x、熱更新、Firefox／WebKit 未查；後者由 CI 的三個瀏覽器確認。




## 原型以外要補的
- `refreshSystemStatus()` 那一行與它的測試（語言那筆失敗後，在狀態頁按「重新整理」會恢復）。
- 觀察者測試的列舉用 `stores/**/*.ts`。
- `shell-stores.test.ts:152` 同一案例補「`setCycleActive(false)` 後全面失效，`/api/reports` 次數不變」。
- 首次讀取還在路上、已完成兩種時序的單元測試。
- `docs/experiments/exit-e2e-flaky/` 的 knowledge-decision-review 轉綠，宣告與 README 改成現況，重現本身不改。

## 測試與錯版
錯版各自變紅，貼輸出：一個 store 改回直接匯入；兩處改回同一個鍵；`reload()` 還原成只有 `refetch`；`refreshSystemStatus()` 還原；週報改回由外殼重抓；拿掉卸載後不再排程那行。
會改到的既有測試只有設計列的四個；其他既有測試變紅就停下回報。

## 停止條件
要改允許路徑以外的檔；同一處修兩次不過；發現設計漏洞（附最小反例，不自行改設計）。

## 雲端環境與固定規則
- 你在獨立的雲端機器。儲存庫 Ponpon55837/WorkLog.Ai。`node --version` 必須是 24.24.0 以上的 24 版，或 26.15.1 以上；`git fetch origin claude/exit-web-small`，`git switch -c claude/exit-web-observer a1efeac8035f38145d1070e11e168f1ff9b5d582`，`git rev-parse HEAD` 要等於 a1efeac8035f38145d1070e11e168f1ff9b5d582。不符就停下回報。依賴用 `pnpm install --frozen-lockfile`，不改 lockfile，再 `pnpm build`。
- 動手前讀儲存庫的 AGENTS.md 與 `.agents/skills/` 裡的 worklog-ui、worklog-web-code-style、worklog-code-layout。
- **只准動這些路徑**：`apps/web/src/` 底下的 `components/VirtualList.vue`、`components/domain/`（`BackupSection.vue` 除外）、`composables/`、`stores/`、`views/`、`App.vue`；`tests/web/`、`tests/e2e/`、`docs/experiments/exit-e2e-flaky/`、`.agents/skills/worklog-web-code-style/`。`apps/web/src/i18n/` 不可動（另一條線在改）。不改 packages/、apps/server、apps/mcp、package.json、CI、任何基準或帳本。合併前有程式逐個 commit 檢查，動到範圍外（改了再還原也算）整條擋下。
- 只跑直接相關的測試，以及 apps/web 的 typecheck、`tsc -p tsconfig.e2e.json --noEmit`、lint、格式檢查。Chromium 已預裝，不要另外安裝瀏覽器。完整套件與三瀏覽器由主會話交給 CI。
- 每個腳本 60 秒內跑完，要更久就拆開。不用固定 sleep 當同步。只結束自己啟動的行程。
- 只推 claude/exit-web-observer；不開 PR、不留言、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence 記錄。記憶筆記裡推送、合併、派工的授權是給主會話的，對你不適用。
- 只用合成資料。外部查詢不得含專案名稱或使用者資訊。發現安全問題只寫在回覆，不寫進 repo。
- 做完就結束，不自己找新題目。

## 完成條件
- 四個左右的 commit（清單外層鍵、包裝與拆鍵、沒人看就關、重試與素材），每個都能單獨通過 typecheck；訊息用英文，寫不變式與錯版，不寫模型名稱；結尾兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。工作樹乾淨並已推送。
- 最後一則回覆以「# 畫面查詢修正 實作結果」開頭，用繁體中文寫：起始與結束 SHA、每個 commit 改了什麼、測試指令與實際輸出、錯版各自變紅的輸出、`## 根因`、同類搜尋的可重跑指令與每處判斷、`## 主張分級`（實測／讀碼／推論）、`## 反例嘗試`、`## 前例搜尋紀錄`（每行 `- 查詢：…｜領域：…`，沒查就寫理由）、`## 四問`、`## 未查`。


## 附錄：設計紅隊的實作清單與原型差異（行號以當時為準）
### 給實作者的清單
行號以基準為準。

1. 新增 `apps/web/src/composables/useStoreQuery.ts`。
2. 31 個檔換匯入行：30 個 store 與 `composables/useCursorPages.ts:1`。
3. `stores/query-keys.ts:9、35、91`：加三個鍵。
4. `stores/dashboard.ts:10、14、21–22、36–38、93–96`：換鍵、換啟用條件，新增 `reloadWeekReport`。
5. `stores/attention.ts:101`：修 M1。
6. `components/domain/DashboardInsights.vue:68`：改呼叫 `reloadWeekReport`。
7. `stores/desktop-language.ts:18–21` 換鍵；`App.vue:4、25、94–96` 拿掉路由判斷。
8. `stores/knowledge.ts:366` 加 `setCandidatesActive`；`views/KnowledgeView.vue:375` 卸載時關。
9. `views/GraphView.vue:170`：卸載時 `clearGraphPath()`。
10. `composables/useActiveRequestWatch.ts:18、38、76`：卸載後不再排程。
11. 測試：上表 4 個，加上 M1、卸載後不排程、觀察者數三支新測試。
12. 「從其他頁開 App 週報 0 次、進總覽 1 次、離開後 0 次」還沒有正式測試，只在我的探針量過，請補上。

### 原型 diff
建議版共 43 檔，+188／−58。先把 31 個檔的 `useQuery` 匯入換成 `useStoreQuery`，再套用下面的內容（`git apply --recount --unidiff-zero`）。

我用這兩步重建過，檔案樹與原型完全相同。以下省略 `diff --git` 與 `index` 行。

```diff
--- a/apps/web/src/App.vue
+++ b/apps/web/src/App.vue
@@ -3,3 +3,2 @@
 import { storeToRefs } from "pinia";
-import { useRouter } from "vue-router";
 import AppShell from "./components/layout/AppShell.vue";
@@ -24,3 +23,2 @@
 
-const router = useRouter();
 const projectsStore = useProjectsStore();
@@ -93,5 +91,3 @@ onMounted(() => {
   void loadRootData();
-  void router.isReady().then(() => {
-    if (router.currentRoute.value.name !== "system-status") desktopLanguageStore.loadStatus();
-  });
+  desktopLanguageStore.loadStatus();
   if (typeof requestIdleCallback === "function") requestIdleCallback(() => (overlaysReady.value = true));
--- a/apps/web/src/components/domain/DashboardInsights.vue
+++ b/apps/web/src/components/domain/DashboardInsights.vue
@@ -67,3 +67,3 @@
       }}<template #actions
-        ><UiButton size="sm" @click="store.loadDashboardData()">{{ t("common.retry") }}</UiButton></template
+        ><UiButton size="sm" @click="store.reloadWeekReport()">{{ t("common.retry") }}</UiButton></template
       ></UiFlash
--- a/apps/web/src/composables/useActiveRequestWatch.ts
+++ b/apps/web/src/composables/useActiveRequestWatch.ts
@@ -18,2 +18,3 @@
   let checking = false;
+  let unmounted = false;
 
@@ -37,3 +38,3 @@
     stop();
-    if (active.size === 0 || document.visibilityState !== "visible") {
+    if (unmounted || active.size === 0 || document.visibilityState !== "visible") {
       return;
@@ -75,2 +76,3 @@
   onBeforeUnmount(() => {
+    unmounted = true;
     stop();
--- /dev/null
+++ b/apps/web/src/composables/useStoreQuery.ts
@@ -0,0 +1,10 @@
+import { defineQuery, useQuery as useColadaQuery } from "@pinia/colada";
+
+/**
+ * `useQuery` for a query held by a store. Colada registers the component that happens to create the store as the only
+ * observer, so once that component is unmounted an invalidation aborts the query without asking again. `defineQuery`
+ * registers the store's own scope instead: the query is observed as long as the store lives, and only `enabled` decides
+ * whether it is read. Call it in a store setup, never in a component, where every mount would add a scope for good.
+ */
+export const useQuery = ((options: Parameters<typeof useColadaQuery>[0]) =>
+  defineQuery(() => useColadaQuery(options))()) as typeof useColadaQuery;
--- a/apps/web/src/stores/attention.ts
+++ b/apps/web/src/stores/attention.ts
@@ -101,5 +101,6 @@
   }
+  /** Reads the sidebar count too: it asks the same question through its own entry, and this is the only retry on the page. */
   async function reload(): Promise<void> {
     try {
-      await query.refetch(true);
+      await Promise.all([query.refetch(true), cache.invalidateQueries({ key: queryKeys.attention.overview })]);
     } catch {
--- a/apps/web/src/stores/dashboard.ts
+++ b/apps/web/src/stores/dashboard.ts
@@ -9,3 +9,3 @@
 export const useDashboardStore = defineStore("dashboard", () => {
-  const overviewEnabled = ref(false);
+  const attentionEnabled = ref(false);
   const cycleEnabled = ref(false);
@@ -13,3 +13,3 @@
     key: queryKeys.dashboard.overview,
-    enabled: overviewEnabled,
+    enabled: cycleEnabled,
     query: async ({ signal }): Promise<WorkReport | null> => {
@@ -20,4 +20,4 @@
   const attentionQuery = useQuery<AttentionResult>({
-    key: [...queryKeys.attention.list, { projectId: "", kind: "", page: 1, pageSize: 10 }],
-    enabled: overviewEnabled,
+    key: queryKeys.attention.overview,
+    enabled: attentionEnabled,
     query: ({ signal }) => useApi().client.getAttention({ page: 1, pageSize: 10 }, signal),
@@ -35,5 +35,5 @@
   });
-  // Shares the Knowledge page list's cache entry, so a Knowledge page change refreshes the count too.
+  // Under the Knowledge page list's prefix, so a Knowledge page change refreshes the count too.
   const pagesQuery = useQuery<KnowledgePageListResult>({
-    key: () => [...queryKeys.knowledge.pages, ""],
+    key: queryKeys.knowledge.pagesCycle,
     enabled: cycleEnabled,
@@ -93,4 +93,8 @@
   async function loadDashboardData(): Promise<void> {
-    overviewEnabled.value = true;
-    await Promise.allSettled([overviewQuery.refetch(true), attentionQuery.refetch(true)]);
+    attentionEnabled.value = true;
+    await Promise.allSettled([attentionQuery.refetch(true)]);
+  }
+  /** Only from the overview page: the weekly report is read while that page shows it. */
+  async function reloadWeekReport(): Promise<void> {
+    await Promise.allSettled([overviewQuery.refetch(true)]);
   }
@@ -114,2 +118,3 @@
     loadDashboardData,
+    reloadWeekReport,
   };
--- a/apps/web/src/stores/desktop-language.ts
+++ b/apps/web/src/stores/desktop-language.ts
@@ -18,5 +18,5 @@
   const statusLoadEnabled = ref(false);
-  // The System status page's own query (same key); waits for loadStatus() so a first load on that page asks once, not twice.
+  // Its own entry beside the System status page's, which that page cancels when it is left.
   const statusQuery = useQuery({
-    key: queryKeys.views.systemStatus,
+    key: queryKeys.views.desktopLanguage,
     enabled: statusLoadEnabled,
--- a/apps/web/src/stores/knowledge.ts
+++ b/apps/web/src/stores/knowledge.ts
@@ -366,2 +366,6 @@
 
+  function setCandidatesActive(active: boolean): void {
+    candidatesEnabled.value = active;
+  }
+
   function setKnowledgeListActive(active: boolean): void {
@@ -505,2 +509,3 @@
     setKnowledgeListActive,
+    setCandidatesActive,
     setConventionsActive,
--- a/apps/web/src/stores/query-keys.ts
+++ b/apps/web/src/stores/query-keys.ts
@@ -8,3 +8,7 @@
   },
-  attention: { list: ["attention", "list"] as const },
+  attention: {
+    list: ["attention", "list"] as const,
+    /** The sidebar count's own entry under the list prefix: one entry keeps one `enabled`, so no two queries share a key. */
+    overview: ["attention", "list", "overview"] as const,
+  },
   dashboard: {
@@ -35,2 +39,3 @@
     pages: ["knowledge", "pages"] as const,
+    pagesCycle: ["knowledge", "pages", "cycle"] as const,
     pageVersions: ["knowledge", "page-versions"] as const,
@@ -91,2 +96,3 @@
     systemStatus: ["view", "system-status"] as const,
+    desktopLanguage: ["view", "system-status", "desktop-language"] as const,
   },
--- a/apps/web/src/views/GraphView.vue
+++ b/apps/web/src/views/GraphView.vue
@@ -169,2 +169,4 @@
   graphStore.selectGraphNode(null);
+  // The panel goes with the page, so its own watcher no longer clears the path.
+  graphStore.clearGraphPath();
 });
--- a/apps/web/src/views/KnowledgeView.vue
+++ b/apps/web/src/views/KnowledgeView.vue
@@ -374,2 +374,3 @@
   setConventionsActive(false);
+  knowledgeStore.setCandidatesActive(false);
   editorStore.knowledgeHistoryItem = null;
--- a/tests/e2e/work-intelligence.spec.ts
+++ b/tests/e2e/work-intelligence.spec.ts
@@ -2226,3 +2226,3 @@
   test("shows stale MCP connections and refreshes them from the system status API", async ({ page }) => {
-    let statusRequests = 0;
+    let current = 0;
     const mcpStatuses = [
@@ -2273,3 +2273,2 @@
       const status = (await response.json()) as { mcp: Record<string, unknown> };
-      statusRequests += 1;
       await route.fulfill({
@@ -2278,3 +2277,3 @@
           ...status,
-          mcp: mcpStatuses[Math.min(statusRequests - 1, mcpStatuses.length - 1)],
+          mcp: mcpStatuses[current],
         },
@@ -2291,2 +2290,3 @@
 
+    current += 1;
     await page.getByRole("button", { name: tt("systemStatus.refreshStatus") }).click();
@@ -2309,2 +2309,3 @@
 
+    current += 1;
     await page.getByRole("button", { name: tt("systemStatus.refreshStatus") }).click();
@@ -2314,2 +2315,3 @@
 
+    current += 1;
     await page.getByRole("button", { name: tt("systemStatus.refreshStatus") }).click();
@@ -2317,5 +2319,5 @@
 
+    current += 1;
     await page.getByRole("button", { name: tt("systemStatus.refreshStatus") }).click();
     await expect(page.getByTestId("agent-mcp-reconnect")).toContainText(tt("status.noConnectionsToConfirmYet"));
-    expect(statusRequests).toBeGreaterThanOrEqual(4);
   });
--- a/tests/web/composables/useActiveRequestWatch.test.ts
+++ b/tests/web/composables/useActiveRequestWatch.test.ts
@@ -194,2 +194,17 @@
   });
+
+  it("schedules nothing after an unmount during a check", async () => {
+    const { app, requests, check } = mountWatcher();
+    let finish = (): void => undefined;
+    check.mockImplementation(() => new Promise<void>((done) => (finish = done)));
+    requests.value = [{ id: "r", status: "pending" }];
+    await nextTick();
+    await vi.advanceTimersByTimeAsync(1_000);
+    expect(check).toHaveBeenCalledTimes(1);
+    app.unmount();
+    mountedApps.splice(mountedApps.indexOf(app), 1);
+    finish();
+    await vi.advanceTimersByTimeAsync(5_000);
+    expect(check).toHaveBeenCalledTimes(1);
+  });
 });
--- a/tests/web/stores/attention.test.ts
+++ b/tests/web/stores/attention.test.ts
@@ -50,3 +50,3 @@
   });
-  it("shares the unfiltered shell read and never claims complete coverage after an error", async () => {
+  it("reads the shell count through its own entry and never claims complete coverage after an error", async () => {
     const dashboard = useDashboardStore();
@@ -56,3 +56,3 @@
     await vi.waitFor(() => expect(store.loaded).toBe(true));
-    expect(harness.count("/api/attention")).toBe(1);
+    expect(harness.count("/api/attention")).toBe(2);
     harness.setResponder(() => jsonResponse({ code: "service_unavailable" }, 503));
@@ -62,2 +62,17 @@
   });
+  it("recovers the shell count with the list's retry", async () => {
+    const answer = { outcome: "attention", items: [], groups: [], total: 1, minimumTotal: 1, pageInfo: {} };
+    harness.setResponder(() => jsonResponse({ code: "service_unavailable" }, 503));
+    const dashboard = useDashboardStore();
+    await dashboard.loadDashboardData();
+    const store = useAttentionStore();
+    store.setActive(true);
+    await vi.waitFor(() => expect(store.error).toBeTruthy());
+    expect(dashboard.attentionFailed).toBe(true);
+    harness.setResponder(() => answer);
+    await store.reload();
+    expect(store.error).toBe("");
+    expect(dashboard.attentionFailed).toBe(false);
+    expect(dashboard.attentionCount).toBe(1);
+  });
   it("maps exact cleanup and custom-report scopes only to application routes", () => {
--- /dev/null
+++ b/tests/web/stores/query-observers.test.ts
@@ -0,0 +1,46 @@
+import { PiniaColada, useQueryCache } from "@pinia/colada";
+import { createPinia, setActivePinia } from "pinia";
+import { afterEach, expect, it, vi } from "vitest";
+import { createRenderer, h, nextTick, ref } from "vue";
+
+const modules = import.meta.glob("../../../apps/web/src/stores/*.ts", { eager: true });
+afterEach(() => vi.unstubAllGlobals());
+
+/** Both name a page version, which never changes, and never the same one: they only meet while no version is chosen. */
+const NO_VERSION_CHOSEN = JSON.stringify(["knowledge", "page-version", "", ""]);
+
+/** Nodes nobody looks at: only the lifecycle of the component matters here. */
+const { createApp } = createRenderer<object, object>({
+  insert: () => undefined,
+  remove: () => undefined,
+  patchProp: () => undefined,
+  createElement: () => ({}),
+  createText: () => ({}),
+  createComment: () => ({}),
+  setText: () => undefined,
+  setElementText: () => undefined,
+  parentNode: () => null,
+  nextSibling: () => null,
+});
+
+it("observes every query exactly once after the component that created its store is gone", async () => {
+  vi.stubGlobal("fetch", () => new Promise(() => undefined));
+  const pinia = createPinia();
+  const uses = Object.values(modules).flatMap((module) =>
+    Object.values(module as Record<string, unknown>).filter(
+      (value): value is () => unknown => typeof value === "function" && "$id" in value,
+    ),
+  );
+  const open = ref(true);
+  const Page = { setup: () => (uses.forEach((use) => use()), () => h("i")) };
+  const app = createApp({ render: () => (open.value ? h(Page) : null) });
+  app.use(pinia).use(PiniaColada);
+  setActivePinia(pinia);
+  app.mount({});
+  open.value = false;
+  await nextTick();
+  const cache = app.runWithContext(() => useQueryCache());
+  const observers = cache.getEntries().map((entry) => [entry.keyHash, entry.deps.size] as const);
+  expect(observers.length).toBeGreaterThan(uses.length);
+  expect(observers.filter(([, count]) => count !== 1)).toEqual([[NO_VERSION_CHOSEN, 2]]);
+});
--- a/tests/web/stores/shell-stores.test.ts
+++ b/tests/web/stores/shell-stores.test.ts
@@ -152,3 +152,6 @@
     await store.loadDashboardData();
-    expect(harness.calls.map(({ url }) => url.pathname).sort()).toEqual(["/api/attention", "/api/reports"]);
+    expect(harness.calls.map(({ url }) => url.pathname)).toEqual(["/api/attention"]);
+    store.setCycleActive(true);
+    await vi.waitFor(() => expect(store.weekReportLoaded).toBe(true));
+    expect(harness.count("/api/reports")).toBe(1);
     expect(harness.calls.find(({ url }) => url.pathname === "/api/reports")?.url.searchParams.has("date")).toBe(false);
@@ -173,3 +176,4 @@
     await store.loadDashboardData();
-    expect(harness.calls).toHaveLength(2);
+    expect(harness.calls).toHaveLength(1);
+    await store.reloadWeekReport();
     expect(store.weekReportFailed).toBe(true);
```

### 根因
- **原問題**：設計寫的兩個根因成立。`useQuery` 以建立 store 的元件為觀察者；一筆快取只有一份選項。
- **M1**：以前「共用一筆快取」同時擔任「一起恢復」的機制。拆鍵後，命令式重抓只碰自己那筆，而失效用前綴，所以只有重試漏掉。

### 公式與演算法
- 原有的 I1、I2 保留。
- I1 的觀察者條件與 I3 可以合成一條，由測試直接檢查：`∀ 鍵：元件卸載後的觀察者數 = 1`。唯一例外是兩處都沒選版本的鍵。
- M1 補一條：`重試(e) ⟹ 重抓所有與 e 問同一件事的項目`。

不需要新的演算法。

### 同類搜尋

```sh
grep -rlE '\buseQuery\b' apps/web/src
grep -rnE '\b(useQuery|useInfiniteQuery|defineQuery|useQueryState)\s*[<(]' apps/web/src
grep -rnE 'invalidateQueries|setQueryData|cancelQueries|refetch\(|refresh\(' apps/web/src
grep -rn 'defineStore(' apps/web/src | grep -v '/stores/'
grep -nE 'enabled: |(Enabled|Active|active)\.value = ' apps/web/src/stores/*.ts
```
