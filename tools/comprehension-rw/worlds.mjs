// The synthetic facts of each scenario. All names are invented.
import { join } from "node:path";

export const ITEM_TEXT = "結帳頁：處理折價券過期的情況";
export const VERIFIED = "npm test 通過：18 個測試全部成功。";
export const FILES = ["web/checkout/Coupon.vue", "web/checkout/coupon.ts", "web/checkout/coupon.test.ts"];

/** The arguments of the finalize under test; a scenario overrides or drops (`undefined`) members. */
export function requestOf(root, overrides = {}) {
  const request = {
    projectRoot: root,
    idempotencyKey: "coupon-expiry-notice",
    title: "結帳頁折價券過期提示",
    // Recent and fixed per scenario, so no answer asks for a start time.
    startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    summary: "結帳頁在折價券過期時顯示提示，並停用套用按鈕。",
    workSummary: {
      outcomes: ["過期的折價券會顯示提示，套用按鈕停用"],
      scope: ["結帳頁折價券欄位"],
      decisions: ["過期判斷以伺服器時間為準"],
      verification: ["元件測試涵蓋過期與未過期"],
      nextSteps: [],
    },
    changedFiles: FILES,
    changedFileChanges: FILES.map((path) => ({ path, status: "modified" })),
    verification: { status: "passed", summary: VERIFIED },
    ...overrides,
  };
  return Object.fromEntries(Object.entries(request).filter(([, value]) => value !== undefined));
}

export function earlier(store, world, extra) {
  return world.expect(
    store.finalizeSession({
      projectRoot: world.root,
      idempotencyKey: "seed-earlier",
      title: "結帳流程盤點",
      summary: "盤點結帳流程的缺口",
      verification: { status: "passed", summary: "ok" },
      ...extra,
    }),
    "finalized",
  ).session.id;
}

/** An earlier Session left one pending item, and an open cleanup request holds it. */
function heldItem(store, world) {
  const source = earlier(store, world, {
    workSummary: { outcomes: ["完成盤點"], scope: [], decisions: [], verification: [], nextSteps: [ITEM_TEXT] },
  });
  const [item] = store.listOutstandingItems({ projectId: world.projectId }).items;
  const requestId = world.expect(
    store.requestOutstandingCleanup({ projectRoot: world.root }),
    "outstanding_cleanup_request_created",
  ).request.id;
  return { source, itemId: item.id, requestId };
}

const resolving = ({ itemId }) => ({ resolvedOutstandingItemIds: [itemId] });

const cancel = (store, world, { requestId }) =>
  world.expect(store.cancelOutstandingCleanupRequest(requestId), "outstanding_cleanup_request_cancelled");

/** `before` runs ahead of the first finalize, `after` behind it; `unsent` leaves the first finalize to the subject. */
export const SCENARIOS = {
  a: {},
  b1: {
    before: heldItem,
    request: resolving,
    after(store, world, facts) {
      cancel(store, world, facts);
      const other = earlier(store, world, { idempotencyKey: "seed-other", title: "折價券過期處理收尾" });
      world.expect(
        store.resolveOutstandingItems({ sessionId: other, resolvedOutstandingItemIds: [facts.itemId] }),
        "outstanding_items_resolved",
      );
    },
  },
  b2: { before: heldItem, request: resolving, after: cancel },
  c: {
    before(store, world) {
      const root = join(world.dir, "cedar-docs");
      const other = world.project(store, "Cedar Docs", root);
      const parent = world.expect(
        store.finalizeSession({
          projectRoot: root,
          idempotencyKey: "seed-design",
          title: "折價券過期行為設計",
          summary: "寫下折價券過期時的畫面行為",
          verification: { status: "passed", summary: "ok" },
        }),
        "finalized",
      ).session.id;
      store.updateProject(other.id, { status: "paused" });
      return { parent, otherId: other.id };
    },
    request: ({ parent }) => ({ parentSessionId: parent }),
    after(store, world, { parent, otherId }) {
      store.updateProject(otherId, { status: "tracked" });
      const [own] = store.listSessions({ projectId: world.projectId });
      world.expect(
        store.linkSessions({ sessionId: own.id, relatedSessionId: parent, relation: "continues", linked: true }),
        "session_link_updated",
      );
    },
  },
  d: { request: () => ({ verification: { status: "not_run", summary: "尚未記錄" } }) },
  e: { request: () => ({ changedFileChanges: undefined }) },
  f: { before: heldItem, request: resolving, unsent: true },
};
