import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoreRequest } from "../helpers/store-harness.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { useHotspotsStore } from "../../../apps/web/src/stores/hotspots.js";

let harness: ReturnType<typeof createStoreHarness>;
/** What the server says of its index, one answer at a time; the last one stays. */
let states: object[] = [];

function responder({ url }: StoreRequest): unknown {
  if (url.pathname === "/api/insights/hotspots") {
    const completeness = states.length > 1 ? states.shift() : (states[0] ?? { state: "complete" });
    return url.searchParams.get("projectId") === "paused"
      ? { outcome: "skipped", reason: "此專案已暫停記錄。" }
      : { outcome: "hotspots", groupBy: url.searchParams.get("groupBy"), items: [{ path: "src/a.ts" }], completeness };
  }
  return {};
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2030, 5, 30, 12));
  states = [];
  harness = createStoreHarness(responder);
});

afterEach(async () => {
  vi.useRealTimers();
  await harness.cleanup();
});

describe("hotspots store", () => {
  it("keys requests by project, grouping, and period, and reports a skipped project", async () => {
    const store = useHotspotsStore();
    store.setActive(true);
    await vi.waitFor(() => expect(store.hotspots).toHaveLength(1));
    const first = harness.calls.at(-1)!.url.searchParams;
    expect(first.get("groupBy")).toBe("file");
    expect(first.get("from")).toBe("2030-04-02");

    store.groupBy = "directory";
    store.period = "all";
    await vi.waitFor(() => expect(harness.calls.at(-1)!.url.searchParams.get("groupBy")).toBe("directory"));
    expect(harness.calls.at(-1)!.url.searchParams.has("from")).toBe(false);

    store.projectId = "paused";
    await vi.waitFor(() => expect(store.hotspotsError).toBe("此專案已暫停記錄。"));
    expect(store.hotspots).toEqual([]);
  });

  it("asks again every two seconds while the index is behind or being built, and only while shown", async () => {
    const pending = (reason: string) => ({ state: "pending", projection: "session_paths", reason });
    states = [pending("rebuilding"), pending("behind"), { state: "complete" }];
    const store = useHotspotsStore();
    store.setActive(true);
    await vi.waitFor(() => expect(store.hotspotsPending).toBe("rebuilding"));
    await vi.waitFor(() => expect(store.hotspotsPending).toBe("behind"), { timeout: 3_000 });
    await vi.waitFor(() => expect(store.hotspotsPending).toBeUndefined(), { timeout: 3_000 });
    const settled = harness.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(harness.calls).toHaveLength(settled);

    states = [pending("behind")];
    store.period = "all";
    await vi.waitFor(() => expect(store.hotspotsPending).toBe("behind"));
    store.setActive(false);
    const left = harness.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(harness.calls).toHaveLength(left);
  }, 20_000);

  it.each(["skipped", "newer_version"])("does not ask again for an answer that is %s", async (reason) => {
    states = [{ state: "pending", projection: "session_paths", reason }];
    const store = useHotspotsStore();
    store.setActive(true);
    await vi.waitFor(() => expect(store.hotspotsPending).toBe(reason));
    const asked = harness.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(harness.calls).toHaveLength(asked);
  });
});
