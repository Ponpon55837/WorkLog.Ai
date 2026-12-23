# 紅隊：網頁查詢觀察者的設計

輪次：查詢觀察者設計紅隊 第 2 輪｜產品改動：無

本輪不屬 Phase 2–4。

資源：可跑測試：修法要在真的瀏覽器與單元測試上量。在雲端自己的容器裡執行，每支腳本 ≤60 秒，一次最多兩支。

基準：d2ce3ec3fc16532226d05a0cde47805d1a52944a（分支 claude/exit-a5-r4）。素材在 c354c602d96e7f243939c120d96b3a3da6d27177（分支 claude/exit-e2e-flaky，資料夾 docs/experiments/exit-e2e-flaky）。

不變式範圍：全部（apps/web/src 內每一個 useQuery 定義、每一個 enabled 來源、每一個快取鍵）

## 退一步
先判斷有沒有更少的改法；原則是不疊床架屋。若方向錯了，寫「停止」與理由。特別看：包裝是否能縮成更少的檔案改動；第 4 點的守法是否已有既有檢查可用。

## 審查對象
本檔末尾的「設計全文」（第 2 版）與「參考原型」。第 1 輪的發現（或會讓狀態頁空白、多兩個沒人看的來源、重複鍵守法一上線就紅）已改進設計。只複核第 2 版新增或改變的地方，不重做甲、乙、丙比較。

## 要打破的主張
1. **根因與包裝**：31 個檔換匯入行即可；實際以 grep 列出每一處，核對「30 個 store 與 useCursorPages」是否正確。
2. **週報**：`loadDashboardData` 不再重抓週報後，總覽第一次進入、重整、切換專案或週期、離線後回來、失敗後重試，週報是否都剛好載入一次；`dashboardLoaded` 與其他讀者有沒有因此提早或永遠不成立。
3. **三個自己的鍵**：每一個寫入後的失效都要涵蓋到兩筆；逐一列出 invalidate 與 setQueryData 的呼叫點（後者依確切鍵寫入，可能漏掉第二筆）。
4. **沒人看就關**：`candidatesEnabled`、`clearGraphPath()`、週報三處；在換頁過場、快速來回、同頁重新掛載時，新畫面先掛載、舊畫面後卸載是否會把剛開啟的又關掉。
5. **守法**：ESLint 規則會不會擋掉合法的型別匯入或 `useMutation`；測試「建立全部 store」如何保證新 store 會被納入（程式列舉，不靠手寫名單）。
6. **會紅的測試名單**：以完整原型跑 tests/web 全部單元測試，以及 `work-intelligence.spec.ts` 的相關案例；分「契約變更（依據）」與「不該紅」。
7. 用第 2 版設計做出**完整**原型（參考原型的週報那段不完整），重跑素材 `refresh-cost` 與 `knowledge-decision-review`，另加「從其他頁開 App：週報 0 次」。原型只留在容器裡，報告附完整 diff。

## 必須重用
盤點：S/redesign/research-web-observer-inventory.md。前例：S/redesign/research-web-observer-inventory.md 的「前例」與素材 README。

## 原則與證據
- 照 S/redesign/brief-principles.md：第一性原理、不疊床架屋；公式優先，其次已知演算法，最後才是一般程式碼。四問：根因、同類、公式、有沒有動測試。
- 設計結論照實寫，沒有高、中風險就寫 0，不為了有發現而湊。高、中風險要附最小反例、SHA、重現指令與修在哪一層；先試著推翻自己的發現。毫秒級窗口只列為限制。
- 讀不到本機路徑（S/…）是正常的，必要內容都在本檔與儲存庫裡。
- 只用合成資料；不推送、不留言、不開 PR、不派子代理、不建立其他工作階段。被拒的操作不繞過。

## 輸出
最後一則回覆放完整報告，繁體中文，標題 `# 查詢觀察者設計紅隊 第 2 輪`。開頭要有獨立一行「設計結論：H <n> M <n>」。依序含：發現、可以拿掉的機制、會紅的測試名單、給實作者的清單（檔案:行）、原型 diff、`## 根因`、`## 公式與演算法`、`## 同類搜尋`（附 grep 指令）、`## 四問`、`## 主張分級`、`## 反例嘗試`、`## 與前例的差異`、`## 前例搜尋紀錄`（格式 `- 查詢：…｜領域：…`）、`## 未查`。

# 設計全文（第 2 版）

# 設計：網頁查詢的觀察者（第 2 版，經紅隊 rt-web-observer-design.md，H1 M2）

根因一：store 活得和 App 一樣久，`useQuery` 卻把觀察者登記給第一個建立 store 的元件；元件卸載後，失效只中止、不重抓。
根因二：一筆快取只有一份選項，同一個鍵有兩處定義時，`enabled` 以最後登記的為準。

不變式：
- I1：`重抓(e) ⟺ 失效(e) ∧ 啟用(e)`（store 活著時觀察者恆 ≥ 1）。
- I2：`啟用(鍵) ⟺ ∃ 看得到它的畫面`；命令式的 refetch 也算啟用，沒有畫面就不可呼叫。
- I3：`一個鍵 ⟹ 一處定義`。

## 改法
1. 新檔 `composables/useStoreQuery.ts`：`useQuery = (options) => defineQuery(() => useColadaQuery(options))()`。31 個檔（30 個 store 與 useCursorPages）只換匯入行。只在 store 的 setup 裡用。
2. 三組共用鍵的第二處用自己的鍵，都放在原前綴下讓失效涵蓋得到；**不用「或」，也不跨 store 讀**：
   - 總覽的注意清單 `["attention","list","overview"]`、總覽的知識頁計數 `["knowledge","pages","cycle"]`、桌面語言 `["view","system-status","desktop-language"]`。
   - App.vue 因此一律呼叫 `loadStatus()`，拿掉路由判斷。
3. 沒人看就關：
   - `candidatesEnabled`：KnowledgeView 卸載時關。
   - `graphPathEnds`：GraphView 卸載時 `clearGraphPath()`。不可綁 graphActive（既有測試會紅）。
   - 週報：`enabled` 改 `cycleEnabled`；**`loadDashboardData` 不再重抓週報**，外殼只載入注意清單，週報由總覽頁的啟用載入。DashboardInsights 的重試鈕改成重抓週報與注意清單各自的入口。
4. 守法：ESLint `no-restricted-imports` 禁止直接匯入套件的 `useQuery`／`useInfiniteQuery`；一支測試建立全部 store，`entry.deps.size > 1` 的鍵只准是 `["knowledge","page-version","",""]`（兩處都沒選版本、都沒啟用時才相遇）。

## 主會話核對
- H1 已在本機重現（最小單元測試，首次讀取還在路上時進系統狀態頁）：現況 2 次請求、有資料；「或」1 次、沒有資料；各自的鍵 2 次、有資料。首次讀取已完成時，「或」也少一次重讀。
- M1、M2 讀碼成立。
- 紅隊漏掉、主會話補：`dashboard.ts:93 loadDashboardData` 由 App.vue 外殼呼叫，直接 `overviewQuery.refetch(true)`，不受 `enabled` 管。只改啟用條件時，從其他頁開 App 仍會抓一次週報。紅隊的「需要」以新分頁為準，所以量不到。
- 圖譜頁等的 `dashboardLoaded` 在 projects store，不受週報影響。

## 會改到的既有測試（契約變更，其餘不該紅）
- `tests/web/stores/attention.test.ts:51`：`/api/attention` 1 → 2 次。
- `tests/e2e/work-intelligence.spec.ts:2226`：系統狀態頁讀 2 次；改成由測試切換目前的回應，不數第幾次請求。
- `tests/web/stores/shell-stores.test.ts:152、173`：呼叫 `loadDashboardData`，實作時依新語意核對（外殼不讀週報）。
- 新增：H1 的單元測試（兩種時序）；從其他頁開 App 時週報 0 次；進總覽剛好 1 次；離開後變更 0 次。

## 已知限制
- 總覽的注意清單每次變更多 1 個請求；側欄數字與清單可能差一個請求的時間。
- `useActiveRequestWatch` 檢查途中離開頁面會再排程，可能重開候選查詢：順手修（卸載後不再排程），一行。
- `openSelectedKnowledge` 等待期間離開：毫秒級，記錄不處理。
- 升級 `@pinia/colada` 2.x、熱更新、Firefox／WebKit 未查；後者由 CI 的三個瀏覽器確認。

原型差異：web-observer-proto.md（只當參考；其中週報那段不完整，見上）。

# 參考原型

## 原型 diff

共 38 檔，+127/−43。分兩段：31 檔的匯入行由指令產生，其餘是逐行 diff。兩段依序套用就等於原型。完整單一 diff 也在 `/tmp/claude-0/s/550133966149/scratchpad/proto.diff`，容器回收後會消失。

**第一段：匯入行（31 檔，+51/−31），在儲存庫根目錄執行**

```python
import re,glob
for f in glob.glob("apps/web/src/stores/*.ts")+["apps/web/src/composables/useCursorPages.ts"]:
    s=open(f).read(); m=re.search(r'import \{([^}]*\buseQuery\b[^}]*)\} from "@pinia/colada";\n',s)
    if not m: continue
    rest=[x.strip() for x in m[1].split(",") if x.strip() not in("","useQuery")]
    s=s.replace(m[0],'import { %s } from "@pinia/colada";\n'%", ".join(rest) if rest else "")
    if f.endswith("useCursorPages.ts"):
        a='import { useApi } from "./useApi";\n'; n='import { useQuery } from "./useStoreQuery";\n'
    else:
        a='import { useApi } from "../composables/useApi";\n'; n='import { useQuery } from "../composables/useStoreQuery";\n'
    assert a in s,f
    open(f,"w").write(s.replace(a,a+n,1))
```

**第二段：其餘改動**

```diff
diff --git a/apps/web/src/App.vue b/apps/web/src/App.vue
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
diff --git a/apps/web/src/composables/useStoreQuery.ts b/apps/web/src/composables/useStoreQuery.ts
new file mode 100644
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
diff --git a/apps/web/src/stores/dashboard.ts b/apps/web/src/stores/dashboard.ts
--- a/apps/web/src/stores/dashboard.ts
+++ b/apps/web/src/stores/dashboard.ts
@@ -13,3 +13,3 @@ export const useDashboardStore = defineStore("dashboard", () => {
     key: queryKeys.dashboard.overview,
-    enabled: overviewEnabled,
+    enabled: cycleEnabled,
     query: async ({ signal }): Promise<WorkReport | null> => {
@@ -20,3 +20,3 @@ export const useDashboardStore = defineStore("dashboard", () => {
   const attentionQuery = useQuery<AttentionResult>({
-    key: [...queryKeys.attention.list, { projectId: "", kind: "", page: 1, pageSize: 10 }],
+    key: queryKeys.attention.overview,
     enabled: overviewEnabled,
@@ -35,5 +35,5 @@ export const useDashboardStore = defineStore("dashboard", () => {
   });
-  // Shares the Knowledge page list's cache entry, so a Knowledge page change refreshes the count too.
+  // Under the Knowledge page list's prefix, so a Knowledge page change refreshes the count too.
   const pagesQuery = useQuery<KnowledgePageListResult>({
-    key: () => [...queryKeys.knowledge.pages, ""],
+    key: queryKeys.knowledge.pagesCycle,
     enabled: cycleEnabled,
diff --git a/apps/web/src/stores/desktop-language.ts b/apps/web/src/stores/desktop-language.ts
--- a/apps/web/src/stores/desktop-language.ts
+++ b/apps/web/src/stores/desktop-language.ts
@@ -18,5 +18,5 @@ export const useDesktopLanguageStore = defineStore("desktop-language", () => {
   const statusLoadEnabled = ref(false);
-  // The System status page's own query (same key); waits for loadStatus() so a first load on that page asks once, not twice.
+  // Its own entry beside the System status page's, which that page cancels when it is left.
   const statusQuery = useQuery({
-    key: queryKeys.views.systemStatus,
+    key: queryKeys.views.desktopLanguage,
     enabled: statusLoadEnabled,
diff --git a/apps/web/src/stores/knowledge.ts b/apps/web/src/stores/knowledge.ts
--- a/apps/web/src/stores/knowledge.ts
+++ b/apps/web/src/stores/knowledge.ts
@@ -366,2 +366,6 @@ export const useKnowledgeStore = defineStore("knowledge", () => {
 
+  function setCandidatesActive(active: boolean): void {
+    candidatesEnabled.value = active;
+  }
+
   function setKnowledgeListActive(active: boolean): void {
@@ -505,2 +509,3 @@ export const useKnowledgeStore = defineStore("knowledge", () => {
     setKnowledgeListActive,
+    setCandidatesActive,
     setConventionsActive,
diff --git a/apps/web/src/stores/query-keys.ts b/apps/web/src/stores/query-keys.ts
--- a/apps/web/src/stores/query-keys.ts
+++ b/apps/web/src/stores/query-keys.ts
@@ -8,3 +8,7 @@ export const queryKeys = {
   },
-  attention: { list: ["attention", "list"] as const },
+  attention: {
+    list: ["attention", "list"] as const,
+    /** The sidebar count's own entry under the list prefix: one entry keeps one `enabled`, so no two queries share a key. */
+    overview: ["attention", "list", "overview"] as const,
+  },
   dashboard: {
@@ -35,2 +39,3 @@ export const queryKeys = {
     pages: ["knowledge", "pages"] as const,
+    pagesCycle: ["knowledge", "pages", "cycle"] as const,
     pageVersions: ["knowledge", "page-versions"] as const,
@@ -91,2 +96,3 @@ export const queryKeys = {
     systemStatus: ["view", "system-status"] as const,
+    desktopLanguage: ["view", "system-status", "desktop-language"] as const,
   },
diff --git a/apps/web/src/views/GraphView.vue b/apps/web/src/views/GraphView.vue
--- a/apps/web/src/views/GraphView.vue
+++ b/apps/web/src/views/GraphView.vue
@@ -169,2 +169,4 @@ onBeforeUnmount(() => {
   graphStore.selectGraphNode(null);
+  // The panel goes with the page, so its own watcher no longer clears the path.
+  graphStore.clearGraphPath();
 });
diff --git a/apps/web/src/views/KnowledgeView.vue b/apps/web/src/views/KnowledgeView.vue
--- a/apps/web/src/views/KnowledgeView.vue
+++ b/apps/web/src/views/KnowledgeView.vue
@@ -374,2 +374,3 @@ onBeforeUnmount(() => {
   setConventionsActive(false);
+  knowledgeStore.setCandidatesActive(false);
   editorStore.knowledgeHistoryItem = null;
diff --git a/eslint.config.js b/eslint.config.js
--- a/eslint.config.js
+++ b/eslint.config.js
@@ -125,2 +125,22 @@ export default [
   },
+  {
+    // A store's query is observed by the store (useStoreQuery.ts). The package's own `useQuery` is observed by the
+    // component that happened to create the store, and stops being refreshed once that component is gone.
+    files: ["apps/web/src/**/*.{ts,vue}"],
+    ignores: ["apps/web/src/composables/useStoreQuery.ts"],
+    rules: {
+      "@typescript-eslint/no-restricted-imports": [
+        "error",
+        {
+          paths: [
+            {
+              name: "@pinia/colada",
+              importNames: ["useQuery", "useInfiniteQuery"],
+              message: "Import useQuery from composables/useStoreQuery, so the store observes its own query.",
+            },
+          ],
+        },
+      ],
+    },
+  },
   {
diff --git a/tests/web/stores/query-definitions.test.ts b/tests/web/stores/query-definitions.test.ts
new file mode 100644
--- /dev/null
+++ b/tests/web/stores/query-definitions.test.ts
@@ -0,0 +1,24 @@
+import { useQueryCache } from "@pinia/colada";
+import { afterEach, expect, it } from "vitest";
+import { createStoreHarness } from "../helpers/store-harness.js";
+
+const modules = import.meta.glob("../../../apps/web/src/stores/*.ts", { eager: true });
+let harness: ReturnType<typeof createStoreHarness>;
+afterEach(() => harness.cleanup());
+
+/** Both name a page version, which never changes, and never the same one: they only meet while no version is chosen. */
+const NO_VERSION_CHOSEN = JSON.stringify(["knowledge", "page-version", "", ""]);
+
+it("defines every query key in one place", () => {
+  harness = createStoreHarness();
+  const stores = Object.values(modules).flatMap((module) =>
+    Object.entries(module as Record<string, () => unknown>).filter(([name]) => /^use\w+Store$/.test(name)),
+  );
+  for (const [, use] of stores) use();
+
+  const entries = useQueryCache().getEntries();
+  expect(entries.length).toBeGreaterThan(stores.length);
+  // Each definition observes its entry through its own scope, so a second definition is a second observer.
+  const shared = entries.filter((entry) => entry.deps.size > 1).map((entry) => entry.keyHash);
+  expect(shared).toEqual([NO_VERSION_CHOSEN]);
+});
```

**重現指令**

- 素材的 `run.mjs` 用 `--variant proto` 前，要先在 `variants.mjs` 的 `REPLACED` 加 `proto: {}`。

```sh
pnpm build
git archive c354c602 docs/experiments/exit-e2e-flaky | tar x
node docs/experiments/exit-e2e-flaky/run.mjs --case knowledge-decision-review --repeat 5 --variant proto
node docs/experiments/exit-e2e-flaky/run.mjs --case refresh-cost --repeat 1 --variant proto
npx vitest run --config apps/web/vitest.config.ts tests/web
npx eslint apps/web/src tests/web eslint.config.js --max-warnings 0
pnpm --filter ./apps/web typecheck
```

**守法檢查的對照**：`query-definitions.test.ts` 在只有包裝的版本會紅並列出三組重複鍵，在建議案是綠的。ESLint 規則在 `usage.ts` 改回直接匯入時會紅。
