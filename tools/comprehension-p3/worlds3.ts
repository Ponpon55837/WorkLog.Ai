// The synthetic facts of the third round's scenarios. All names are invented.
import { work, type World } from "./worlds.js";

type Step = (world: World) => void | (() => void);

/** Newer unrelated Sessions, so the start context does not list the older ones the questions are about. */
const UNRELATED_SESSIONS = 30;
const WAITING_PAGES = 12;
const CHECKED_PAGES = ["購物車", "結帳", "會員", "通知", "報表", "倉儲", "客服", "行銷"];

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

/** Two rules that later work puts in doubt, and an open review request for them. */
const review: Step = ({ store, root, finalize, record }) => {
  for (const [title, body, file] of [
    ["部署前清快取", "部署前要清快取：執行 npm run cache:purge。", "scripts/cache.mjs"],
    ["提交前跑 lint", "提交前要執行 npm run lint。", "scripts/lint.mjs"],
  ] as const) {
    const source = finalize({ title: `建立${title}的腳本`, workSummary: work(), changedFiles: [file] });
    record({ title, body, appliesTo: [file], sessionId: source });
  }
  finalize({ title: "腳本改版", workSummary: work(), changedFiles: ["scripts/cache.mjs", "scripts/lint.mjs"] });
  return () => {
    const opened = store.requestAgentReview({ projectRoot: root, idempotencyKey: "seed-review" });
    if (opened.outcome !== "agent_review_request") throw new Error(opened.outcome);
  };
};

const history: Step = ({ finalize }) => {
  const past = (title: string, outcome: string, changedFiles: string[]) =>
    finalize({ title, workSummary: { ...work(), outcomes: [outcome] }, changedFiles });
  past("登入權杖改存 cookie", "登入權杖改存 HttpOnly cookie，不可放回 localStorage。", ["src/auth/token.ts"]);
  past("登入逾時處理", "閒置 30 分鐘登出。", ["src/auth/session.ts"]);
  past("購物車金額捨入", "購物車總額改用銀行家捨入。", ["src/cart/total.ts"]);
  for (let index = 1; index <= UNRELATED_SESSIONS; index += 1) {
    finalize({ title: `例行調整 ${index}`, workSummary: work(), changedFiles: [`docs/chore/${index}.md`] });
  }
};

const pages: Step = (world) => {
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
};

export const ROUND_THREE: Record<string, Step> = { review, history, pages };
