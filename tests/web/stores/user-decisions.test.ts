import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useUserDecisionsStore } from "../../../apps/web/src/stores/user-decisions.js";
import { createStoreHarness, jsonResponse, type StoreRequest } from "../helpers/store-harness.js";
import { letPass } from "../../helpers/waits.js";
import { eventually } from "../../helpers/eventually.js";

const COUNTS = { open: 3, unknown: 1000, done: 2, not_needed: 1, rule: 4, doneSelfReported: 1 };
const UNMARKED = 37;

/** The list route over made-up rows: its counts are not what the rows it gives add up to, as with any longer list. */
function answer({ url }: StoreRequest) {
  const asked = Object.fromEntries(url.searchParams);
  const from = Number(asked.cursor ?? 0);
  const own = asked.origin === "user_requested";
  const state = asked.followUp as keyof typeof COUNTS | undefined;
  const total = !own ? UNMARKED : state ? COUNTS[state] : 1010;
  const to = Math.min(from + Number(asked.limit), total);
  const name = own ? (state ?? "all") : "unmarked";
  return {
    outcome: "session_decisions",
    items: Array.from({ length: to - from }, (_, at) => ({ id: `${name}-${from + at + 1}` })),
    completeness:
      to < total ? { state: "partial", reason: "page_limit", nextCursor: String(to) } : { state: "complete" },
    pendingCount: 0,
    ...(asked.cursor ? {} : { total, unspecifiedOriginCount: UNMARKED, ...(own ? { followUpCounts: COUNTS } : {}) }),
  };
}

describe("the store of the user's decisions", () => {
  let harness: ReturnType<typeof createStoreHarness>;
  const open = () => {
    const store = useUserDecisionsStore();
    store.active = true;
    return store;
  };
  const first = (store: ReturnType<typeof useUserDecisionsStore>) => store.decisions[0]?.id;

  beforeEach(() => {
    harness = createStoreHarness(answer);
  });
  afterEach(() => harness.cleanup());

  it("counts what the server counted, never the rows it gave", async () => {
    const store = open();
    store.state = "unknown";
    await eventually(() => expect(store.foot).toMatchObject({ shown: 50, total: 1000, hasMore: true }));
    const { all, unspecified, doneSelfReported, ...states } = store.counts!;
    expect(states).toEqual({ open: 3, unknown: 1000, done: 2, not_needed: 1, rule: 4 });
    expect([all, unspecified, doneSelfReported]).toEqual([1010, UNMARKED, 1]);
  });

  it("grows to 500 of a thousand with one total, and another state starts at its first batch", async () => {
    const store = open();
    store.state = "unknown";
    await eventually(() => expect(store.foot.shown).toBe(50));
    for (let shown = 100; shown <= 500; shown += 50) {
      await store.loadMore();
      await eventually(() => expect(store.foot).toMatchObject({ shown, total: 1000 }));
    }
    expect(store.foot).toMatchObject({ hasMore: false, capped: true });
    expect(new Set(store.decisions.map(({ id }) => id)).size).toBe(500);
    store.state = "all";
    expect(store.rows).toBe(50);
    await eventually(() => expect(store.foot).toMatchObject({ shown: 50, total: 1010 }));
  });

  it("asks for each choice by its own name, with the project and the days", async () => {
    const store = open();
    store.projectId = "p1";
    store.from = "2030-01-01";
    store.to = "2030-01-31";
    const asked = async (state: typeof store.state) => {
      store.state = state;
      await eventually(() => expect(store.settled).toBe(true));
      const { timeZone, ...rest } = Object.fromEntries(
        harness.calls.filter(({ url }) => url.searchParams.get("limit") !== "1").at(-1)!.url.searchParams,
      );
      expect(timeZone).toBeTruthy();
      return rest;
    };
    const always = { projectId: "p1", from: "2030-01-01", to: "2030-01-31", status: "all", limit: "50" };
    expect(await asked("rule")).toEqual({ ...always, origin: "user_requested", followUp: "rule" });
    expect(await asked("all")).toEqual({ ...always, origin: "user_requested" });
    expect(await asked("unspecified")).toEqual({ ...always, origin: "unspecified" });
  });

  it("counts the states beside the decisions without a source too, which have none", async () => {
    const store = open();
    store.state = "unspecified";
    await eventually(() => expect(store.foot.total).toBe(UNMARKED));
    await eventually(() => expect(store.counts).toMatchObject({ ...COUNTS, all: 1010, unspecified: UNMARKED }));
  });

  it("keeps the counts while another state is read, and drops them with another project", async () => {
    const store = open();
    await eventually(() => expect(store.counts?.open).toBe(3));
    harness.setResponder(() => new Promise(() => undefined));
    store.state = "done";
    expect(store.counts?.done).toBe(2);
    store.projectId = "p1";
    expect(store.counts).toBeUndefined();
  });

  it("does not let an answer that comes late take the place of the state chosen since", async () => {
    const late: Record<string, () => void> = {};
    harness.setResponder(async (request) => {
      const state = request.url.searchParams.get("followUp")!;
      await new Promise<void>((go) => (late[state] = go));
      return answer(request);
    });
    const store = open();
    for (const state of ["open", "done", "rule"] as const) {
      store.state = state;
      await eventually(() => expect(late[state]).toBeTruthy());
    }
    late.rule!();
    await eventually(() => expect(first(store)).toBe("rule-1"));
    late.done!();
    late.open!();
    await letPass(20, "the late answers are applied, and nothing changes");
    expect(first(store)).toBe("rule-1");
    expect(store.foot.total).toBe(4);
  });

  it("says that a read failed and gives no counts, rather than that there is nothing", async () => {
    harness.setResponder(() => jsonResponse({ error: { message: "Down", code: "internal" } }, 500));
    const store = open();
    await eventually(() => expect(store.error).not.toBe(""));
    expect(store.loaded).toBe(false);
    expect(store.counts).toBeUndefined();

    harness.setResponder(answer);
    await store.reload();
    await eventually(() => expect(store.foot.total).toBe(3));
    expect(store.error).toBe("");
  });

  it.each([
    ["skipped", "此專案目前未啟用記錄。"],
    ["invalid_cursor", "無法載入使用者決定。"],
  ])("words a refusal (%s) itself, not with the server's reason", async (outcome, words) => {
    harness.setResponder(() => ({ outcome, reason: "An English reason", projectStatus: "excluded" }));
    const store = open();
    await eventually(() => expect(store.error).toBe(words));
  });
});
