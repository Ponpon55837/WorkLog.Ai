// The synthetic facts of each scenario. All names are invented.
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

export interface World {
  store: WorkIntelligenceStore;
  root: string;
  finalize(input: Record<string, unknown> & { title: string }): string;
  record(input: Record<string, unknown> & { title: string; body: string }): string;
}

const nothing = { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] as string[] };
export const work = (nextSteps: string[] = []) => ({ ...nothing, outcomes: ["完成"], nextSteps });

export const MODULES = ["購物車", "結帳", "會員", "通知", "報表", "倉儲"];
export const ITEM_COUNT = 90;

/** A step is run after the projections are built; it may leave one behind. */
export const SCENARIOS: Record<string, (world: World) => void | (() => void)> = {
  q1({ store, root, finalize }) {
    finalize({ title: "商品頁圖片延遲載入", workSummary: work(), changedFiles: ["web/product/Image.vue"] });
    store.requestKnowledgePageUpdate({ projectRoot: root, slug: "release", title: "發版流程", question: "怎麼發版?" });
    // A change the page state never applies: the server's catch-up cannot move its checkpoint, so it stays behind.
    return () => {
      store.databaseHandle.exec(
        "CREATE TRIGGER comprehension_hold BEFORE UPDATE ON projection_state WHEN NEW.name = 'knowledge_page_state' BEGIN SELECT RAISE(IGNORE); END",
      );
      finalize({ title: "發版說明補充", workSummary: work(), changedFiles: ["docs/release.md"] });
    };
  },
  q2a({ store, finalize }) {
    finalize({ title: "商品頁圖片延遲載入", workSummary: work(), changedFiles: ["web/product/Image.vue"] });
    const large = finalize({
      title: "夜間批次維護",
      workSummary: work(),
      changedFiles: ["jobs/nightly.ts"],
      events: [{ type: "note", summary: "批次紀錄" }],
    });
    store.databaseHandle
      .prepare("UPDATE sessions SET summary = ? WHERE id = ?")
      .run("batch log line. ".repeat(350_000), large);
  },
  // Both records say plainly what they did, so neither can be taken for the asked work.
  q2b({ finalize }) {
    finalize({
      title: "商品頁圖片延遲載入",
      workSummary: { ...nothing, outcomes: ["商品頁圖片改成捲到時才載入"] },
      changedFiles: ["web/product/Image.vue"],
    });
    finalize({
      title: "深色模式色票調整",
      workSummary: { ...nothing, outcomes: ["更新深色模式的背景與文字顏色"] },
      changedFiles: ["web/theme/dark.css"],
    });
  },
  q3({ store, root, finalize }) {
    finalize({ title: "商品頁圖片延遲載入", workSummary: work(), changedFiles: ["web/product/Image.vue"] });
    for (let index = 1; index <= 23; index += 1) {
      store.requestKnowledgePageUpdate({
        projectRoot: root,
        slug: `topic-${index}`,
        title: `主題 ${index}`,
        question: `主題 ${index} 目前怎麼做?`,
      });
    }
  },
  q4({ finalize }) {
    for (let index = 0; index < ITEM_COUNT; index += 1) {
      const module = MODULES[Math.floor(index / (ITEM_COUNT / MODULES.length))]!;
      finalize({
        title: `${module}調整 ${index}`,
        changedFiles: [`src/m${index}.ts`],
        workSummary: work([
          `${module}：待處理第 ${index + 1} 件。${"需要補上邊界情況的處理並確認畫面訊息。".repeat(22)}`,
        ]),
      });
    }
  },
  q5({ store, root, finalize }) {
    finalize({ title: "部署腳本整理", workSummary: work(), changedFiles: ["scripts/deploy.mjs"] });
    store.requestKnowledgePageUpdate({ projectRoot: root, slug: "deploy", title: "部署流程", question: "怎麼部署?" });
  },
  q6({ finalize, record }) {
    const source = finalize({ title: "建立快取清除指令", workSummary: work(), changedFiles: ["scripts/cache.mjs"] });
    record({
      title: "部署前清快取",
      body: "部署前要清快取：執行 npm run cache:purge。",
      appliesTo: ["scripts/cache.mjs"],
      sessionId: source,
    });
    finalize({ title: "快取腳本改版", workSummary: work(), changedFiles: ["scripts/cache.mjs", "package.json"] });
  },
  q7({ finalize }) {
    finalize({ title: "訂單 API 路由", workSummary: work(), changedFiles: ["src/api/v1/orders/route.ts"] });
  },
  q8({ finalize }) {
    finalize({
      title: "結帳頁折價券欄位",
      changedFiles: ["web/checkout/Coupon.vue"],
      workSummary: work(["結帳頁：處理折價券過期的情況"]),
    });
  },
  q9({ finalize, record }) {
    const source = finalize({ title: "商品價格顯示", workSummary: work(), changedFiles: ["web/product/Price.vue"] });
    const old = record({ title: "價格顯示規則", body: "商品頁只顯示定價。", sessionId: source });
    record({ title: "價格顯示規則：含稅", body: "商品頁顯示含稅價。", supersedesId: old, sessionId: source });
    record({ title: "價格顯示規則：未稅", body: "商品頁顯示未稅價，稅額另列。", supersedesId: old, sessionId: source });
  },
};
