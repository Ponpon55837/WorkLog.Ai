import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  BatchUpdateOutstandingItemStatusInput,
  OutstandingItemStatus,
  ShownOutstandingItem,
} from "@work-intelligence/core";
import type { StoreRequest } from "../helpers/store-harness.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";
import { useOutstandingItemsStore } from "../../../apps/web/src/stores/outstanding-items.js";
import { letPass } from "../../helpers/waits.js";
import { eventually } from "../../helpers/eventually.js";

const outstandingItem: ShownOutstandingItem = {
  id: "item-1",
  sourceSessionId: "session-1",
  projectId: "project-1",
  projectName: "Project One",
  sourceSessionTitle: "First Session",
  sourceSessionCompletedAt: "2026-09-29T00:00:00.000Z",
  position: 0,
  text: "Follow up on the migration",
  status: "pending",
  createdAt: "2026-09-29T00:00:00.000Z",
  updatedAt: "2026-09-29T00:00:00.000Z",
  version: "v-item-1",
};

const targetsOf = (ids: string[]) => ids.map((id) => ({ id, version: `v-${id}` }));
const idsOf = (items: Array<{ id: string }>) => items.map(({ id }) => id);

const batchScenarios = [
  { name: "batch update", status: "completed", expectedStatus: "pending" },
  { name: "batch undo", status: "pending", expectedStatus: "completed" },
] as const;

let harness: ReturnType<typeof createStoreHarness>;

function isPendingTotalRead({ url, method }: StoreRequest): boolean {
  return (
    url.pathname === "/api/outstanding-items" &&
    method === "GET" &&
    url.searchParams.get("pageSize") === "1" &&
    !url.searchParams.has("projectId")
  );
}

function responder({ url, method, body }: StoreRequest): unknown {
  if (url.pathname === "/api/outstanding-items" && method === "GET") {
    const page = Number(url.searchParams.get("page") ?? 1);
    const pageSize = Number(url.searchParams.get("pageSize") ?? 10);
    return {
      outcome: "outstanding_items",
      items: [outstandingItem],
      pageInfo: {
        page,
        pageSize,
        total: 1,
        totalPages: 1,
        from: 1,
        to: 1,
        hasPrevious: false,
        hasNext: false,
        truncated: false,
      },
    };
  }
  if (url.pathname === "/api/outstanding-items/batch" && method === "PATCH") {
    const { status, itemIds } = body as { status: OutstandingItemStatus; itemIds: string[] };
    return {
      outcome: "outstanding_items_updated",
      duplicate: false,
      updatedItemIds: itemIds,
      items: itemIds.map((id) => ({ ...outstandingItem, id, status, version: `${status}-${id}` })),
    };
  }
  return {};
}

beforeEach(() => {
  harness = createStoreHarness(responder);
});

afterEach(async () => harness.cleanup());

describe("outstanding items store", () => {
  it("keys the list by each URL filter and its length, then invalidates it after a status update", async () => {
    const store = useOutstandingItemsStore();
    store.setListActive(true);
    await eventually(() => expect(harness.count("/api/outstanding-items")).toBe(1));

    store.projectId = "project-1";
    store.status = "not_needed";
    store.from = "2026-09-01";
    store.to = "2026-09-30";
    store.rows = 100;

    const latestListRequest = () =>
      [...harness.calls].reverse().find((request) => request.url.pathname === "/api/outstanding-items");
    await eventually(() => expect(latestListRequest()?.url.searchParams.get("pageSize")).toBe("100"));
    expect(latestListRequest()?.url.searchParams.get("projectId")).toBe("project-1");
    expect(latestListRequest()?.url.searchParams.get("status")).toBe("not_needed");
    expect(latestListRequest()?.url.searchParams.get("page")).toBe("1");
    expect(latestListRequest()?.url.searchParams.get("from")).toBe("2026-09-01");
    expect(latestListRequest()?.url.searchParams.get("to")).toBe("2026-09-30");

    store.from = "2026-09-02";
    await eventually(() => expect(latestListRequest()?.url.searchParams.get("from")).toBe("2026-09-02"));
    store.to = "2026-09-29";
    await eventually(() => expect(latestListRequest()?.url.searchParams.get("to")).toBe("2026-09-29"));

    const listCountBeforeUpdate = harness.count("/api/outstanding-items");
    const batch = await store.batchUpdateStatusInChunks({
      items: [outstandingItem],
      status: "completed",
      expectedStatus: "pending",
    });
    expect(idsOf(batch.updated)).toEqual(["item-1"]);
    await eventually(() => expect(harness.count("/api/outstanding-items")).toBeGreaterThan(listCountBeforeUpdate));
    await store.batchUpdateStatusInChunks({
      items: batch.updated,
      status: "pending",
      expectedStatus: "completed",
    });
    const undo = [...harness.calls]
      .reverse()
      .find((request) => request.url.pathname === "/api/outstanding-items/batch");
    expect(undo?.body).toEqual({
      itemIds: ["item-1"],
      status: "pending",
      expectedStatus: "completed",
      versions: { "item-1": "completed-item-1" },
    });
  });

  it("searches the list and the ids of select-all by the same words, once the search is applied", async () => {
    harness.cleanup();
    harness = createStoreHarness((request) =>
      request.url.pathname === "/api/outstanding-items/ids"
        ? {
            outcome: "outstanding_item_ids",
            itemIds: ["item-1"],
            versions: { "item-1": "v-item-1" },
            completeness: { state: "complete" },
          }
        : responder(request),
    );
    const store = useOutstandingItemsStore();
    store.setListActive(true);
    const last = (path: string) => [...harness.calls].reverse().find((request) => request.url.pathname === path);
    await eventually(() => expect(last("/api/outstanding-items")).toBeDefined());
    store.rows = 100;
    await eventually(() => expect(last("/api/outstanding-items")?.url.searchParams.get("pageSize")).toBe("100"));

    store.searchTerm = "  mig ration ";
    await store.listAllPending();
    expect(last("/api/outstanding-items/ids")?.url.searchParams.has("q")).toBe(false);

    store.applySearch();
    await eventually(() => expect(last("/api/outstanding-items")?.url.searchParams.get("q")).toBe("mig ration"));
    expect(last("/api/outstanding-items")?.url.searchParams.get("pageSize")).toBe("50");
    await store.listAllPending();
    expect(last("/api/outstanding-items/ids")?.url.searchParams.get("q")).toBe("mig ration");
  });

  it("sends the non-source closers only while source-Session removals are hidden for a closed status", async () => {
    const store = useOutstandingItemsStore();
    store.setListActive(true);
    const latestListRequest = () =>
      [...harness.calls].reverse().find((request) => request.url.pathname === "/api/outstanding-items");
    await eventually(() => expect(latestListRequest()).toBeDefined());
    expect(latestListRequest()?.url.searchParams.has("closedBy")).toBe(false);

    store.status = "not_needed";
    store.closedFilter = "hide_source_session";
    await eventually(() =>
      expect(latestListRequest()?.url.searchParams.get("closedBy")).toBe(
        "self_reported,later_session,user,cleanup_review,migration,unknown",
      ),
    );

    store.closedFilter = "all";
    await eventually(() => expect(latestListRequest()?.url.searchParams.has("closedBy")).toBe(false));
  });

  it.each(batchScenarios)(
    "preserves a successful $name when its list refetch is aborted",
    async ({ status, expectedStatus }) => {
      let listReadCount = 0;
      let invalidationReadAborted = false;
      let notifyInvalidationReadStarted: () => void = () => undefined;
      const invalidationReadStarted = new Promise<void>((resolve) => {
        notifyInvalidationReadStarted = resolve;
      });

      harness.setResponder((request) => {
        if (
          request.url.pathname === "/api/outstanding-items" &&
          request.method === "GET" &&
          !isPendingTotalRead(request)
        ) {
          listReadCount += 1;
          if (listReadCount === 2) {
            notifyInvalidationReadStarted();
            return new Promise<never>((_resolve, reject) => {
              const signal = request.signal;
              if (!signal) {
                reject(new Error("The list refetch should receive an abort signal."));
                return;
              }
              const onAbort = () => {
                invalidationReadAborted = true;
                reject(new DOMException("Aborted", "AbortError"));
              };
              if (signal.aborted) onAbort();
              else signal.addEventListener("abort", onAbort, { once: true });
            });
          }
        }

        if (request.url.pathname === "/api/outstanding-items/batch" && request.method === "PATCH") {
          const { itemIds, status } = request.body as BatchUpdateOutstandingItemStatusInput;
          return {
            outcome: "outstanding_items_updated",
            duplicate: false,
            updatedItemIds: itemIds,
            items: itemIds.map((id) => ({ ...outstandingItem, id, status })),
          };
        }

        return responder(request);
      });

      const store = useOutstandingItemsStore();
      store.setListActive(true);
      await eventually(() => expect(listReadCount).toBe(1));
      await eventually(() => expect(store.loaded).toBe(true));

      const mutation = store.batchUpdateStatusInChunks({ items: [outstandingItem], status, expectedStatus });
      await invalidationReadStarted;

      const refresh = store.reload();
      await expect(mutation).resolves.toMatchObject({ updated: [{ id: "item-1" }], skippedItemIds: [] });
      await refresh;

      expect(invalidationReadAborted).toBe(true);
      expect(listReadCount).toBe(3);
    },
  );

  it("reads the pending total only while it is shown, without activating the list", async () => {
    const store = useOutstandingItemsStore();
    await letPass(20, "nothing signals that a request was not made");
    expect(harness.calls).toHaveLength(0);

    store.setPendingTotalActive(true);
    expect(store.pendingTotal).toBeUndefined();
    await eventually(() => expect(store.pendingTotal).toBe(1));
    const read = harness.calls.find(isPendingTotalRead);
    expect(read?.url.searchParams.get("status")).toBe("pending");
    expect(store.loaded).toBe(false);
  });

  it("splits a large status change into batches of at most 100 and keeps what earlier batches changed", async () => {
    const itemIds = Array.from({ length: 250 }, (_, index) => `item-${index}`);
    const store = useOutstandingItemsStore();

    const done = await store.batchUpdateStatusInChunks({
      items: targetsOf(itemIds),
      status: "completed",
      expectedStatus: "pending",
    });
    const sizes = harness.calls
      .filter((call) => call.url.pathname === "/api/outstanding-items/batch")
      .map((call) => (call.body as { itemIds: string[] }).itemIds.length);
    expect(sizes).toEqual([100, 100, 50]);
    expect(idsOf(done.updated)).toEqual(itemIds);
    expect(done.failure).toBeUndefined();

    let batchCount = 0;
    harness.setResponder((request) => {
      if (request.url.pathname === "/api/outstanding-items/batch") {
        batchCount += 1;
        if (batchCount === 2) return jsonResponse({ error: "Server error.", code: "internal_error" }, 500);
      }
      return responder(request);
    });
    const partial = await store.batchUpdateStatusInChunks({
      items: targetsOf(itemIds),
      status: "not_needed",
      expectedStatus: "pending",
    });
    expect(idsOf(partial.updated)).toEqual(itemIds.slice(0, 100));
    expect(partial.failure?.message).toBe("Server error.");
    expect(batchCount).toBe(2);
  });

  it("retries a chunk once without the ids the API names, then carries on with the next chunk", async () => {
    const itemIds = Array.from({ length: 150 }, (_, index) => `item-${index}`);
    const stale = new Set(["item-3", "item-120"]);
    harness.setResponder((request) => {
      if (request.url.pathname !== "/api/outstanding-items/batch") return responder(request);
      const ids = (request.body as { itemIds: string[] }).itemIds;
      const invalidItemIds = ids.filter((id) => stale.has(id));
      if (invalidItemIds.length > 0) {
        const items = targetsOf(invalidItemIds);
        const details = { reason: "status_conflict", invalidItemIds, items };
        return jsonResponse({ error: "Outstanding item status changed.", code: "conflict", details }, 409);
      }
      return { outcome: "outstanding_items_updated", duplicate: false, updatedItemIds: ids, items: targetsOf(ids) };
    });
    const store = useOutstandingItemsStore();

    const result = await store.batchUpdateStatusInChunks({
      items: targetsOf(itemIds),
      status: "completed",
      expectedStatus: "pending",
    });

    expect(result.failure).toBeUndefined();
    expect(result.skippedItemIds).toEqual(["item-3", "item-120"]);
    expect(idsOf(result.changedItems)).toEqual(["item-3", "item-120"]);
    expect(idsOf(result.updated)).toEqual(itemIds.filter((id) => !stale.has(id)));
    const sizes = harness.calls
      .filter((call) => call.url.pathname === "/api/outstanding-items/batch")
      .map((call) => (call.body as { itemIds: string[] }).itemIds.length);
    expect(sizes).toEqual([100, 99, 50, 49]);
  });

  it("reports a failure when the retried chunk is rejected again", async () => {
    harness.setResponder((request) => {
      if (request.url.pathname !== "/api/outstanding-items/batch") return responder(request);
      const details = { reason: "status_conflict", invalidItemIds: ["item-1"] };
      return jsonResponse({ error: "Outstanding item status changed.", code: "conflict", details }, 409);
    });
    const store = useOutstandingItemsStore();

    const result = await store.batchUpdateStatusInChunks({
      items: targetsOf(["item-1", "item-2"]),
      status: "completed",
      expectedStatus: "pending",
    });

    expect(idsOf(result.updated)).toEqual([]);
    expect(result.skippedItemIds).toEqual(["item-1"]);
    expect(result.failure?.message).toBe("Outstanding item status changed.");
  });

  it("refreshes once after a whole run instead of once per chunk", async () => {
    const itemIds = Array.from({ length: 250 }, (_, index) => `item-${index}`);
    const store = useOutstandingItemsStore();
    store.setListActive(true);
    await eventually(() => expect(store.loaded).toBe(true));
    const listReads = () => harness.count("/api/outstanding-items");
    const before = listReads();

    await store.batchUpdateStatusInChunks({
      items: targetsOf(itemIds),
      status: "completed",
      expectedStatus: "pending",
    });

    // The list and the pending total are the only two active reads under the list prefix.
    expect(listReads() - before).toBeLessThanOrEqual(2);
  });

  it("walks the ID cursor to list every pending id for the current filters", async () => {
    const pageOf = (cursor: string | null) => {
      const page = cursor === null ? 1 : Number(cursor.replace("c", ""));
      const itemIds = Array.from({ length: page === 3 ? 20 : 100 }, (_, index) => `item-${page}-${index}`);
      return {
        outcome: "outstanding_item_ids",
        itemIds,
        versions: Object.fromEntries(targetsOf(itemIds).map(({ id, version }) => [id, version])),
        completeness:
          page === 3 ? { state: "complete" } : { state: "partial", reason: "limit", nextCursor: `c${page + 1}` },
      };
    };
    harness.setResponder((request) =>
      request.url.pathname === "/api/outstanding-items/ids"
        ? pageOf(request.url.searchParams.get("cursor"))
        : responder(request),
    );
    const store = useOutstandingItemsStore();
    store.projectId = "project-1";
    store.from = "2026-09-01";

    const controller = new AbortController();
    const found = await store.listAllPending(controller.signal);

    expect(found).toHaveLength(220);
    expect(found).toEqual(targetsOf(idsOf(found)));
    const reads = harness.calls.filter((call) => call.url.pathname === "/api/outstanding-items/ids");
    expect(reads.map((call) => call.url.searchParams.get("cursor"))).toEqual([null, "c2", "c3"]);
    expect(reads.every((call) => call.signal === controller.signal)).toBe(true);
    expect(reads.every((call) => call.url.searchParams.get("projectId") === "project-1")).toBe(true);
    expect(reads.every((call) => call.url.searchParams.get("status") === "pending")).toBe(true);
    expect(reads.every((call) => call.url.searchParams.get("from") === "2026-09-01")).toBe(true);
    expect(harness.calls.some((call) => call.url.searchParams.get("pageSize") === "100")).toBe(false);
  });

  it("fails the select-all when the walk ends without being complete", async () => {
    harness.setResponder((request) =>
      request.url.pathname === "/api/outstanding-items/ids"
        ? {
            outcome: "outstanding_item_ids",
            itemIds: ["a"],
            versions: { a: "v-a" },
            completeness: { state: "partial", reason: "limit" },
          }
        : responder(request),
    );
    await expect(useOutstandingItemsStore().listAllPending()).rejects.toThrow();
  });
});
