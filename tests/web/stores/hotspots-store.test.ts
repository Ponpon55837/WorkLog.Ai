import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoreRequest } from "../helpers/store-harness.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";
import { useHotspotsStore } from "../../../apps/web/src/stores/hotspots.js";
import { letPass } from "../../helpers/waits.js";
import { eventually } from "../../helpers/eventually.js";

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

const pending = (reason: string) => ({ state: "pending", projection: "session_paths", reason });

/** Longer than any timer the store could ask by. */
async function noFurtherCall(): Promise<void> {
  const asked = harness.calls.length;
  await letPass(2_500, "longer than any timer the store could ask by");
  expect(harness.calls).toHaveLength(asked);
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
    await eventually(() => expect(store.hotspots).toHaveLength(1));
    const first = harness.calls.at(-1)!.url.searchParams;
    expect(first.get("groupBy")).toBe("file");
    expect(first.get("from")).toBe("2030-04-02");

    store.groupBy = "directory";
    store.period = "all";
    await eventually(() => expect(harness.calls.at(-1)!.url.searchParams.get("groupBy")).toBe("directory"));
    expect(harness.calls.at(-1)!.url.searchParams.has("from")).toBe(false);

    store.projectId = "paused";
    await eventually(() => expect(store.hotspotsError).toBe("此專案已暫停記錄。"));
    expect(store.hotspots).toEqual([]);
  });

  it("asks for the typed file name only beside a start date", async () => {
    const store = useHotspotsStore();
    store.setActive(true);
    await eventually(() => expect(store.hotspots).toHaveLength(1));
    store.setSearch(" shelf ");
    await eventually(() => expect(harness.calls.at(-1)!.url.searchParams.get("q")).toBe("shelf"));

    store.period = "all";
    await eventually(() => expect(harness.calls.at(-1)!.url.searchParams.has("from")).toBe(false));
    const unbounded = harness.calls.filter(({ url }) => !url.searchParams.has("from"));
    expect(unbounded.filter(({ url }) => url.searchParams.has("q"))).toEqual([]);

    store.period = "30";
    await eventually(() => expect(harness.calls.at(-1)!.url.searchParams.has("from")).toBe(true));
    expect(harness.calls.at(-1)!.url.searchParams.has("q")).toBe(false);
  });

  it("asks again on the server's change event only, whatever the reason, and only while shown", async () => {
    states = [pending("rebuilding"), pending("behind"), { state: "complete" }];
    const store = useHotspotsStore();
    store.setActive(true);
    await eventually(() => expect(store.hotspotsPending).toBe("rebuilding"));
    await noFurtherCall();
    await harness.invalidateAll();
    await eventually(() => expect(store.hotspotsPending).toBe("behind"));
    await harness.invalidateAll();
    await eventually(() => expect(store.hotspotsPending).toBeUndefined());

    states = [pending("behind")];
    store.period = "all";
    await eventually(() => expect(store.hotspotsPending).toBe("behind"));
    store.setActive(false);
    const left = harness.calls.length;
    await harness.invalidateAll();
    expect(harness.calls).toHaveLength(left);
  }, 10_000);

  it("shows only the failure when the repeated read fails", async () => {
    states = [pending("behind")];
    const store = useHotspotsStore();
    store.setActive(true);
    await eventually(() => expect(store.hotspotsPending).toBe("behind"));
    harness.setResponder(() => jsonResponse({ error: "Fictional outage" }, 503));
    await harness.invalidateAll();
    await eventually(() => expect(store.hotspotsError).not.toBe(""));
    expect(store.hotspotsPending).toBeUndefined();
    harness.setResponder(responder);
    await harness.invalidateAll();
    await eventually(() => expect(store.hotspotsPending).toBe("behind"));
    expect(store.hotspotsError).toBe("");
  });
});
