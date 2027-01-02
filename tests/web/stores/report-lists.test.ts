// The lists of a report page: read on by cursor, with the total of the whole period (#659).
import { watch } from "vue";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useReportsStore } from "../../../apps/web/src/stores/reports.js";
import { t } from "../../../apps/web/src/i18n/index.js";
import { EMPTY_REPORT_LISTS } from "../helpers/report-page.js";
import { createStoreHarness, jsonResponse, type StoreRequest } from "../helpers/store-harness.js";
import { eventually } from "../../helpers/eventually.js";

const PAGE = 2;
let harness: ReturnType<typeof createStoreHarness>;
/** The Sessions the server holds, newest first, and how often they changed. */
let held: string[];
let revision: number;

const rows = (ids: readonly string[]) => ids.map((id) => ({ id, title: `Work ${id}`, changedFiles: [] }));

/** Pages as the server does: a cursor names the last row and the data it was read from. */
function pageOf(url: URL) {
  const cursor = url.searchParams.get("cursor");
  const [last, read] = cursor?.split("@") ?? [];
  if (cursor && Number(read) !== revision) return { outcome: "invalid_cursor", reason: "data_changed" };
  const start = last ? held.indexOf(last) + 1 : 0;
  const ids = held.slice(start, start + PAGE);
  const more = start + PAGE < held.length;
  return {
    ids,
    ...(cursor ? {} : { total: held.length }),
    completeness: more
      ? { state: "partial", reason: "page_limit", nextCursor: `${ids.at(-1)}@${revision}` }
      : { state: "complete" },
  };
}

function respond({ url }: StoreRequest): unknown {
  const [, list] = /^\/api\/reports\/lists\/(\w+)$/.exec(url.pathname) ?? [];
  const page = pageOf(url);
  if ("outcome" in page) return page;
  const { ids, ...rest } = page;
  if (url.pathname === "/api/reports") {
    const { nextCursor } = rest.completeness;
    return {
      outcome: "report",
      period: "week",
      range: { from: "2026-09-21", to: "2026-09-27" },
      totals: { sessions: held.length },
      ...EMPTY_REPORT_LISTS,
      sessions: rows(ids),
      lists: { ...EMPTY_REPORT_LISTS.lists, sessions: { total: held.length, nextCursor } },
    };
  }
  if (url.pathname === "/api/sessions")
    return { sessions: [], pageInfo: { page: 1, pageSize: 20, total: 0, pageCount: 0 } };
  if (!list) return {};
  const items =
    list === "evidence" ? rows(ids).map((session) => ({ session, evidence: [{ kind: "event" }] })) : rows(ids);
  return { outcome: "report_list", list, items, ...rest };
}

const listCalls = (list: string) => harness.calls.filter(({ url }) => url.pathname === `/api/reports/lists/${list}`);

async function loaded() {
  const store = useReportsStore();
  store.loadReport();
  await eventually(() => expect(store.report).not.toBeNull());
  return {
    store,
    sessions: store.reportLists.sessions,
    ids: () => store.reportLists.sessions.items.map(({ id }) => id),
  };
}

beforeEach(() => {
  held = ["e", "d", "c", "b", "a"];
  revision = 1;
  harness = createStoreHarness(respond);
});

afterEach(async () => {
  useReportsStore().setReportsActive(false);
  await harness.cleanup();
});

describe("a list the report holds the first rows of", () => {
  it("goes on to its last row, and names the period's total from the first page on", async () => {
    const { sessions, ids } = await loaded();
    expect([ids(), sessions.total, sessions.paged]).toEqual([["e", "d"], 5, true]);
    await sessions.loadMore();
    await sessions.loadMore();
    expect([ids(), sessions.total, sessions.hasMore, sessions.paged]).toEqual([held, 5, false, true]);
    expect(listCalls("sessions")).toHaveLength(2);
  });

  it("says nothing of pages when the report holds all of it", async () => {
    held = ["a"];
    const { sessions } = await loaded();
    expect([sessions.total, sessions.paged, sessions.hasMore]).toEqual([1, false, false]);
  });

  it.each([
    ["added", () => held.unshift("f"), ["f", "e", "d", "c", "b", "a"]],
    ["voided", () => held.splice(1, 1), ["e", "c", "b", "a"]],
    ["moved", () => held.splice(0, 5, "a", "e", "d", "c", "b"), ["a", "e", "d", "c", "b"]],
  ])("shows the new state, its numbers too, when a Session is %s before the next page", async (_, change, expected) => {
    const { store, sessions, ids } = await loaded();
    await sessions.loadMore();
    change();
    revision += 1;
    await sessions.loadMore();
    await eventually(() => expect(ids()).toEqual(expected.slice(0, ids().length)));
    await eventually(() => expect(sessions.loading).toBe(false));
    while (sessions.hasMore) await sessions.loadMore();
    expect(ids()).toEqual(held);
    expect([sessions.total, store.report?.totals.sessions, sessions.error]).toEqual([held.length, held.length, ""]);
  });

  it("keeps its rows and says so when a page cannot be read, and reads on from there", async () => {
    const { sessions, ids } = await loaded();
    harness.setResponder((request) =>
      request.url.searchParams.has("cursor") ? jsonResponse({ error: "x" }, 500) : respond(request),
    );
    await sessions.loadMore();
    expect([ids(), sessions.error, sessions.hasMore]).toEqual([["e", "d"], t("reports.couldNotLoadTheWork"), true]);
    harness.setResponder(respond);
    await sessions.loadMore();
    expect([ids(), sessions.error]).toEqual([["e", "d", "c", "b"], ""]);
  });
});

describe("a list read on its own", () => {
  it("is asked for by the chapter that shows it, with its total", async () => {
    const { store } = await loaded();
    const { unverified } = store.reportLists;
    expect([listCalls("unverified").length, unverified.loaded, unverified.total]).toEqual([0, false, 0]);
    store.setReportRisksActive(true);
    await eventually(() => expect(unverified.loaded).toBe(true));
    expect([unverified.items.length, unverified.total]).toEqual([2, 5]);
    expect(listCalls("evidence")).toHaveLength(0);
  });

  it("is read again with the report when the data changed before its next page", async () => {
    const { store } = await loaded();
    const { unverified } = store.reportLists;
    store.setReportRisksActive(true);
    await eventually(() => expect(unverified.loaded).toBe(true));
    held.unshift("f");
    revision += 1;
    await unverified.loadMore();
    await eventually(() => expect(unverified.total).toBe(6));
    expect(store.report?.totals.sessions).toBe(6);
  });

  it("says nothing when two lists are refused at once and both read the report again", async () => {
    const { store } = await loaded();
    const { sessions, unverified } = store.reportLists;
    store.setReportRisksActive(true);
    await eventually(() => expect(unverified.loaded).toBe(true));
    const errors: string[] = [];
    const stop = watch(
      () => sessions.error || unverified.error,
      (error) => error && errors.push(error),
      { flush: "sync" },
    );
    held.unshift("f");
    revision += 1;
    harness.setResponder(async (request) => {
      const answer = respond(request);
      const ms = { "/api/reports": 20, "/api/reports/lists/unverified": 10 }[request.url.pathname] ?? 0;
      await new Promise((resolve, reject) => {
        setTimeout(resolve, ms);
        request.signal?.addEventListener("abort", () => reject(request.signal?.reason));
      });
      return answer;
    });

    await Promise.all([sessions.loadMore(), unverified.loadMore()]);

    await eventually(() => expect([sessions.items.length, unverified.items.length]).toEqual([4, 4]));
    stop();
    expect(errors).toEqual([]);
    expect(store.report?.totals.sessions).toBe(6);
  });

  it("sends the evidence filter with the evidence alone", async () => {
    const { store } = await loaded();
    store.reportEvidenceQuery = "build";
    store.applyEvidenceQuery();
    store.setReportRisksActive(true);
    await eventually(() => expect(store.reportLists.evidence.loaded).toBe(true));
    await eventually(() => expect(store.reportLists.unverified.loaded).toBe(true));
    await store.reportLists.unverified.loadMore();
    await store.reportLists.evidence.loadMore();
    const filters = (list: string) => listCalls(list).map(({ url }) => url.searchParams.get("evidenceQuery"));
    expect(filters("evidence")).toEqual(["build", "build"]);
    expect(filters("unverified")).toEqual([null, null]);
  });
});
