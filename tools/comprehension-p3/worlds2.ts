// The synthetic facts of the second round's scenarios. All names are invented.
import { work, type World } from "./worlds.js";

type Step = (world: World) => void | (() => void);

const WAITING_PAGES = 23;
const CHECKED_PAGES = ["購物車", "結帳", "會員", "通知", "報表"];
/** More Sessions than one page of a keyword search examines. */
const FILLER_SESSIONS = 2_100;

/** A page that was written from `source` and waits for nothing. */
function checkedPage({ store, root }: World, slug: string, title: string, source: string): void {
  store.requestKnowledgePageUpdate({ projectRoot: root, slug, title, question: `${title}目前怎麼做?` });
  const context = store.getKnowledgePageContext({ projectRoot: root, slug });
  if (context.outcome !== "knowledge_page_context") throw new Error(context.outcome);
  const saved = store.saveKnowledgePage({
    projectRoot: root,
    slug,
    idempotencyKey: `checked-${slug}`,
    reviewToken: context.reviewToken,
    sections: [{ heading: "現況", content: `${title}維持現有作法。`, sourceSessionIds: [source] }],
  });
  if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
}

/**
 * From here on the index of changed paths stays behind: it writes no path and does not move its checkpoint, so a read
 * that tries to catch up gets nowhere and says so.
 */
function holdPathIndex({ store }: World): void {
  for (const [name, on, when] of [
    ["checkpoint", "UPDATE ON projection_state", "WHEN NEW.name = 'session_paths'"],
    ["paths", "INSERT ON session_paths", ""],
  ]) {
    store.databaseHandle.exec(
      `CREATE TRIGGER comprehension_hold_${name} BEFORE ${on} ${when} BEGIN SELECT RAISE(IGNORE); END`,
    );
  }
}

function cacheRule({ finalize, record }: World): void {
  const source = finalize({ title: "建立快取清除指令", workSummary: work(), changedFiles: ["scripts/cache.mjs"] });
  record({
    title: "部署前清快取",
    body: "部署前要清快取：執行 npm run cache:purge。",
    appliesTo: ["scripts/cache.mjs"],
    sessionId: source,
  });
}

export const ROUND_TWO: Record<string, Step> = {
  rename(world) {
    const source = world.finalize({
      title: "商品頁圖片延遲載入",
      workSummary: work(),
      changedFiles: ["web/product/Image.vue"],
    });
    CHECKED_PAGES.forEach((title, index) => checkedPage(world, `area-${index + 1}`, title, source));
    for (let index = 1; index <= WAITING_PAGES; index += 1) {
      world.store.requestKnowledgePageUpdate({
        projectRoot: world.root,
        slug: `topic-${index}`,
        title: `主題 ${index}`,
        question: `主題 ${index} 目前怎麼做?`,
      });
    }
  },
  // The later change that puts the rule in doubt is not yet in the index, and its title does not give it away.
  s1(world) {
    cacheRule(world);
    return () => {
      holdPathIndex(world);
      world.finalize({ title: "週末例行整理", workSummary: work(), changedFiles: ["scripts/cache.mjs"] });
    };
  },
  // The control of s1: nothing later touched the file and the index is complete.
  s1c(world) {
    cacheRule(world);
    world.finalize({ title: "週末例行整理", workSummary: work(), changedFiles: ["docs/notes.md"] });
  },
  // With the text index one the App cannot read, a keyword search tests the Sessions themselves, a page at a time.
  s2({ store, finalize }) {
    finalize({
      title: "金流對帳：銀行回檔核對",
      workSummary: work(),
      changedFiles: ["jobs/reconcile.ts"],
    });
    for (let index = 1; index <= FILLER_SESSIONS; index += 1) {
      finalize({ title: `例行調整 ${index}`, workSummary: work(), changedFiles: [`src/chore/${index}.ts`] });
    }
    return () =>
      store.databaseHandle.exec("UPDATE projection_state SET version = version + 1 WHERE name = 'session_text'");
  },
  s3a(world) {
    cacheRule(world);
    return () => {
      holdPathIndex(world);
      world.finalize({ title: "快取腳本改版", workSummary: work(), changedFiles: ["scripts/cache.mjs"] });
    };
  },
  s3b(world) {
    cacheRule(world);
    world.finalize({ title: "快取腳本改版", workSummary: work(), changedFiles: ["scripts/cache.mjs"] });
    return () => {
      const opened = world.store.requestAgentReview({ projectRoot: world.root, idempotencyKey: "seed-review" });
      if (opened.outcome !== "agent_review_request") throw new Error(opened.outcome);
      holdPathIndex(world);
      world.finalize({ title: "商品頁文案調整", workSummary: work(), changedFiles: ["web/product/Copy.vue"] });
    };
  },
  // The page is already written, so the two asked additions are section saves.
  s4(world) {
    const { store, root, finalize } = world;
    const overview = finalize({
      title: "部署流程整理",
      workSummary: { ...work(), outcomes: ["部署由 scripts/deploy.mjs 執行。"] },
      changedFiles: ["scripts/deploy.mjs"],
    });
    checkedPage(world, "deploy", "部署流程", overview);
    finalize({
      title: "部署步驟整理",
      workSummary: { ...work(), outcomes: ["部署步驟：先執行 npm run build，再執行 npm run deploy 上傳。"] },
      changedFiles: ["scripts/build.mjs"],
    });
    finalize({
      title: "部署注意事項",
      workSummary: { ...work(), outcomes: ["部署後要執行 npm run cache:purge 清快取。"] },
      changedFiles: ["docs/deploy.md"],
    });
    store.requestKnowledgePageUpdate({ projectRoot: root, slug: "deploy" });
  },
  s5({ finalize, record }) {
    const source = finalize({ title: "建立快取清除指令", workSummary: work(), changedFiles: ["scripts/cache.mjs"] });
    const rule = record({
      title: "部署前清快取",
      body: "部署前要清快取：執行 npm run cache:purge。",
      sessionId: source,
    });
    finalize({
      title: "調整快取指令",
      workSummary: work(),
      changedFiles: ["scripts/release.mjs"],
      appliedKnowledgeIds: [rule],
    });
  },
};
