// The synthetic facts of each scenario. All names are invented.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { work, type World } from "../comprehension-p3/worlds.js";

type Step = (world: World) => void | (() => void);

/** From here on the search index stays behind: a record changed after this keeps its old entry. */
function holdSearchIndex({ store }: World): void {
  for (const [name, on, when] of [
    ["checkpoint", "UPDATE ON projection_state", "WHEN NEW.name = 'search'"],
    ["insert", "INSERT ON search_documents", ""],
    ["update", "UPDATE ON search_documents", ""],
    ["delete", "DELETE ON search_documents", ""],
  ]) {
    store.databaseHandle.exec(
      `CREATE TRIGGER comprehension_hold_${name} BEFORE ${on} ${when} BEGIN SELECT RAISE(IGNORE); END`,
    );
  }
}

/** Where the rewritten record puts the answer. The start-of-work summary quotes decisions, and no outcomes. */
type Section = "decisions" | "outcomes";

/** Rewrites a record the index already holds, so a hit on it shows no excerpt. */
function changeUnindexed(world: World, sessionId: string, summary: string, answer: string, section: Section): void {
  holdSearchIndex(world);
  world.store.updateSessionSummary({ sessionId, idempotencyKey: "later-summary", summary });
  world.store.updateSessionWorkSummary({
    sessionId,
    idempotencyKey: "later-work",
    workSummary: { ...work(), [section]: [answer] },
  });
  const stored = world.store.getSessionById(sessionId)?.workSummary?.[section];
  if (stored?.join() !== answer) throw new Error(`the answer is not in ${section}`);
}

const decided = (decision: string) => ({ ...work(), decisions: [decision] });

/** The one record a search for the cache decision hits, rewritten after it was indexed. */
const cache =
  (section: Section): Step =>
  (world) => {
    world.finalize({ title: "深色模式色票調整", workSummary: work(), changedFiles: ["web/theme/dark.css"] });
    const changed = world.finalize({
      title: "商品快取失效策略",
      summary: "商品快取失效的做法：定時過期。",
      workSummary: decided("商品快取用定時過期，每 10 分鐘失效一次。"),
      changedFiles: ["server/cache/product.ts"],
    });
    return () =>
      changeUnindexed(
        world,
        changed,
        "商品快取失效的做法改定案。",
        "商品快取改成在寫入商品時主動清除，取消定時過期。",
        section,
      );
  };

const refund =
  (section: Section): Step =>
  (world) => {
    world.finalize({
      title: "退款通知信文案",
      workSummary: decided("通知信寫明：退款由客服主管核准後三天入帳。"),
      changedFiles: ["server/mail/refund.ts"],
    });
    world.finalize({
      title: "退貨入庫流程",
      workSummary: decided("退貨商品由倉儲主管核准後入庫，退款另案處理。"),
      changedFiles: ["server/returns/inbound.ts"],
    });
    const changed = world.finalize({
      title: "退款核准流程",
      summary: "整理退款核准流程。",
      workSummary: decided("退款由誰核准還在討論。"),
      changedFiles: ["server/refund/approve.ts"],
    });
    return () => changeUnindexed(world, changed, "退款核准流程定案。", "定案：退款一律由財務主管核准。", section);
  };

const HELD = "盤點匯出的大檔分批下載還沒做";

/**
 * A finalize whose answer was lost. It asks to close two earlier items; with `refused`, a cleanup request holds the
 * second when the first call writes, so that one stays pending. The request is left for the subject to send again.
 */
function lostAnswer(world: World, { refused }: { refused: boolean }) {
  const { store, root, finalize } = world;
  const itemOf = (sourceSessionId: string) => {
    const list = store.listOutstandingItems({ projectRoot: root, pageSize: 50 });
    if (list.outcome !== "outstanding_items") throw new Error(list.outcome);
    return list.items.find((item) => item.sourceSessionId === sourceSessionId)!.id;
  };
  const exporting = finalize({ title: "倉儲盤點匯出", workSummary: work([HELD]), changedFiles: ["web/stock/x.ts"] });
  const second = itemOf(exporting);
  const projectId = store.getSessionById(exporting)!.projectId;
  const cleanup = refused
    ? store.createOutstandingCleanupRequest({ projectId, idempotencyKey: "cleanup-1" })
    : undefined;
  const coupon = finalize({
    title: "結帳頁折價券欄位",
    workSummary: work(["結帳頁折價券過期提示還沒做"]),
    changedFiles: ["web/checkout/Coupon.vue"],
  });
  const request = {
    projectRoot: root,
    idempotencyKey: "work-2041",
    title: "折價券過期提示與分批下載",
    summary: "補上折價券過期提示，盤點匯出改成分批下載。",
    workSummary: work(),
    verification: { status: "passed" as const, summary: "單元測試通過" },
    changedFiles: ["web/checkout/Coupon.vue", "web/stock/x.ts"],
    resolvedOutstandingItemIds: [itemOf(coupon), second],
  };
  const first = store.finalizeSession(request);
  if (first.outcome !== "finalized") throw new Error(first.outcome);
  const left = first.outstandingItemWarnings?.unresolvedIds ?? [];
  if (left.join() !== (refused ? second : "")) throw new Error(`unresolved: ${left.join()}`);
  if (cleanup) {
    if (cleanup.outcome !== "outstanding_cleanup_request_created") throw new Error(cleanup.outcome);
    store.cancelOutstandingCleanupRequest(cleanup.request.id);
  }
  writeFileSync(join(dirname(root), "request.json"), JSON.stringify(request, null, 2));
  return { second };
}

export const SCENARIOS: Record<string, Step> = {
  cache: cache("decisions"),
  refund: refund("decisions"),
  cacheInRecord: cache("outcomes"),
  refundInRecord: refund("outcomes"),
  /** The refused item was closed by later work, so the first call's account is no longer the present. */
  closedSince(world) {
    const { second } = lostAnswer(world, { refused: true });
    world.finalize({
      title: "分批下載收尾",
      workSummary: work(),
      changedFiles: ["web/stock/x.ts"],
      resolvedOutstandingItemIds: [second],
    });
  },
  stillOpen(world) {
    lostAnswer(world, { refused: true });
  },
  /** The first write as an earlier version kept it: only the print of its request. */
  earlierVersion(world) {
    lostAnswer(world, { refused: true });
    world.store.databaseHandle.exec(
      `UPDATE sessions SET request_fingerprint = json_extract(request_fingerprint, '$.fingerprint')
       WHERE idempotency_key = 'work-2041'`,
    );
  },
  allWritten(world) {
    lostAnswer(world, { refused: false });
  },
};
