import { afterEach, describe, expect, it } from "vitest";
import { useThreadsStore } from "../../../apps/web/src/stores/threads.js";
import { t } from "../../../apps/web/src/i18n/index.js";
import { createStoreHarness, type StoreRequest } from "../helpers/store-harness.js";
import { eventually } from "../../helpers/eventually.js";

const complete = { state: "complete" };
const member = (sessionId: string, overrides: object = {}) => ({
  sessionId,
  title: `Work ${sessionId}`,
  projectId: "p1",
  completedAt: "2030-01-01T00:00:00.000Z",
  verificationStatus: "passed",
  rejectedDecisionCount: 0,
  knowledgeCount: 0,
  ...overrides,
});
const fold = { kind: "fold", afterSessionId: "s1", beforeSessionId: "s9", count: 2, setbackCount: 0 };

function respond({ url }: StoreRequest): unknown {
  if (url.pathname === "/api/threads") {
    return { outcome: "threads_page", total: 1, items: [{ startSessionId: "s1" }], completeness: complete };
  }
  if (/^\/api\/sessions\/s\d$/u.test(url.pathname)) return { session: { id: url.pathname.split("/").at(-1) } };
  if (url.pathname.endsWith("/segment")) {
    return {
      outcome: "thread_segment_page",
      items: [member("s2", { verificationStatus: "failed" }), member("s3")],
      completeness: complete,
    };
  }
  if (url.pathname.startsWith("/api/threads/")) {
    return {
      outcome: "thread",
      sessionId: "s1",
      thread: {
        startSessionId: "s1",
        latestSessionId: "s9",
        rows: [{ kind: "session", ...member("s1") }, fold, { kind: "session", ...member("s9") }],
      },
      owed: { items: [], completeness: complete },
    };
  }
  return {};
}

let harness: ReturnType<typeof createStoreHarness>;
afterEach(async () => harness?.cleanup());

async function openedStore() {
  harness = createStoreHarness(respond);
  const store = useThreadsStore();
  store.setActive(true);
  await eventually(() => expect(store.thread?.startSessionId).toBe("s1"));
  return store;
}

describe("threads store", () => {
  it("counts every thread of the filter, not the ones loaded, and takes the newest page's count", async () => {
    harness = createStoreHarness((request) => {
      if (request.url.pathname !== "/api/threads") return respond(request);
      const later = request.url.searchParams.has("cursor");
      return later
        ? { outcome: "threads_page", total: 41, items: [{ startSessionId: "s2" }], completeness: complete }
        : {
            outcome: "threads_page",
            total: 40,
            items: [{ startSessionId: "s1" }],
            completeness: { state: "partial", reason: "page_limit", nextCursor: "c2" },
          };
    });
    const store = useThreadsStore();
    expect(store.threadTotal).toBeUndefined();
    store.setActive(true);
    await eventually(() => expect(store.threadTotal).toBe(40));
    await store.loadMoreList();
    expect(store.threads).toHaveLength(2);
    expect(store.threadTotal).toBe(41);
  });

  it("reads the records the line says something about, and no others", async () => {
    const store = await openedStore();
    await eventually(() => expect([...store.noted.keys()]).toEqual(["s9"]));
    expect(harness.count("/api/sessions/s1")).toBe(0);
    // The record where the thread stopped is also the one read beside the line: one read serves both.
    expect(store.member?.session.id).toBe("s9");
    expect(harness.count("/api/sessions/s9")).toBe(1);
  });

  it("opens the fold a named record is in and reads that one", async () => {
    const store = await openedStore();
    store.openMember("s2");
    await eventually(() => expect(store.selectedMemberId).toBe("s2"));
    expect(store.folds.size).toBe(1);
    // It failed, so the line now has its words too.
    await eventually(() => expect([...store.noted.keys()].sort()).toEqual(["s2", "s9"]));
  });

  it("shows no other record when the named one is not in the thread", async () => {
    const store = await openedStore();
    store.linkedMember = "s7";
    await eventually(() => expect(store.refusal).toBe(t("threads.memberNotInThread")));
    expect(store.selectedMember).toBeUndefined();
    expect(store.linkedMember).toBe("");
    store.selectMember("s1");
    expect(store.refusal).toBe("");
    expect(store.selectedMemberId).toBe("s1");
  });

  it("reads where the thread stopped once the fold holding the record is closed", async () => {
    const store = await openedStore();
    store.openMember("s2");
    await eventually(() => expect(store.selectedMemberId).toBe("s2"));
    store.toggleFold("s1", "s9");
    await eventually(() => expect(store.selectedMemberId).toBe("s9"));
    expect(store.refusal).toBe("");
  });
});
