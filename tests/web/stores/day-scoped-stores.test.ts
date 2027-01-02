import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStoreHarness } from "../helpers/store-harness.js";
import { useActivityStore } from "../../../apps/web/src/stores/activity.js";
import { useHotspotsStore } from "../../../apps/web/src/stores/hotspots.js";
import { useTimelineStore } from "../../../apps/web/src/stores/timeline.js";
import { useTodayStore } from "../../../apps/web/src/stores/today.js";
import { eventually } from "../../helpers/eventually.js";

let harness: ReturnType<typeof createStoreHarness>;

beforeEach(() => {
  harness = createStoreHarness(() => ({ outcome: "skipped", reason: "" }));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 30, 23, 55));
});

afterEach(async () => {
  vi.useRealTimers();
  await harness.cleanup();
});

describe("stores whose range ends today", () => {
  it.each([
    ["timeline", "/api/insights/timeline", "to", "2026-11-30", "2026-12-01", () => useTimelineStore()],
    ["activity", "/api/insights/activity", "to", "2026-11-30", "2026-12-01", () => useActivityStore()],
    ["hotspots", "/api/insights/hotspots", "from", "2026-09-02", "2026-09-03", () => useHotspotsStore()],
  ])("asks again for the %s of the new day", async (_name, path, param, before, after, use) => {
    const asked = () =>
      harness.calls.filter(({ url }) => url.pathname === path).map(({ url }) => url.searchParams.get(param));
    use().setActive(true);
    await eventually(() => expect(asked()).toEqual([before]));

    vi.setSystemTime(new Date(2026, 11, 1, 0, 10));
    useTodayStore().refresh();
    await eventually(() => expect(asked()).toEqual([before, after]));
  });
});
