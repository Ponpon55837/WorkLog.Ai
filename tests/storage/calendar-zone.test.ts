import { describe, expect, it } from "vitest";
import { fixture } from "../helpers/repro-fixture.js";

/**
 * The server runs in UTC (the test environment). One Session completes at 2026-01-01 17:00 UTC, which is
 * 2026-01-02 01:00 in Taipei: the same calendar date is a different range in each zone.
 */
function seeded() {
  const f = fixture();
  const owner = f.project("zone");
  const sessionId = f.finalize(owner, "evening", {
    completedAt: "2026-01-01T17:00:00.000Z",
    files: ["src/zone.ts"],
    nextSteps: ["Follow up on the zone."],
  });
  return { f, owner, sessionId };
}

const TAIPEI = { from: "2026-01-02", to: "2026-01-02", timeZone: "Asia/Taipei" };
const UTC_DAY = { from: "2026-01-02", to: "2026-01-02" };

describe("calendar dates are days of the reading zone", () => {
  it("lists Sessions by the viewer's days and says which zone it read", () => {
    const { f, sessionId } = seeded();
    const taipei = f.store.listSessionsPage({ ...TAIPEI, trackedOnly: true });
    expect(taipei.items.map((item) => item.id)).toEqual([sessionId]);
    expect(taipei.timeZone).toBe("Asia/Taipei");
    const utc = f.store.listSessionsPage({ ...UTC_DAY, trackedOnly: true });
    expect(utc.items).toEqual([]);
    expect(utc.timeZone).toBe("UTC");
    expect(f.store.listSessionsPage({ trackedOnly: true }).timeZone).toBeUndefined();
    const byCursor = f.store.listSessionsByCursor({ ...TAIPEI, trackedOnly: true });
    expect(byCursor).toMatchObject({ outcome: "sessions", timeZone: "Asia/Taipei" });
    if (byCursor.outcome !== "sessions") throw new Error("Expected Sessions.");
    expect(byCursor.items.map((item) => item.id)).toEqual([sessionId]);
  });

  it("counts activity, hotspots and outstanding items in the viewer's days", () => {
    const { f } = seeded();
    expect(f.store.getActivity(TAIPEI)).toEqual({
      outcome: "activity",
      ...TAIPEI,
      days: [{ date: "2026-01-02", sessions: 1 }],
    });
    expect(f.store.getActivity(UTC_DAY)).toMatchObject({ timeZone: "UTC", days: [] });
    const hotspots = f.store.getHotspots(TAIPEI);
    expect(hotspots).toMatchObject({ outcome: "hotspots", timeZone: "Asia/Taipei" });
    if (hotspots.outcome !== "hotspots") throw new Error("Expected hotspots.");
    expect(hotspots.items.map((item) => item.path)).toEqual(["src/zone.ts"]);
    expect(f.store.getHotspots(UTC_DAY)).toMatchObject({ timeZone: "UTC", items: [] });
    const items = f.store.listOutstandingItems(TAIPEI);
    expect(items).toMatchObject({ outcome: "outstanding_items", timeZone: "Asia/Taipei" });
    if (items.outcome !== "outstanding_items") throw new Error("Expected outstanding items.");
    expect(items.items).toHaveLength(1);
    expect(f.store.listOutstandingItems(UTC_DAY)).toMatchObject({ items: [], timeZone: "UTC" });
    expect(f.store.listOutstandingItems({}).outcome === "outstanding_items").toBe(true);
    expect(f.store.listOutstandingItems({})).not.toHaveProperty("timeZone");
    const ids = f.store.listOutstandingItemIds(TAIPEI);
    expect(ids).toMatchObject({ outcome: "outstanding_item_ids", timeZone: "Asia/Taipei" });
    if (ids.outcome !== "outstanding_item_ids") throw new Error("Expected IDs.");
    expect(ids.itemIds).toHaveLength(1);
  });

  it("builds a report of the viewer's days: range, trend buckets and the hour slots", () => {
    const { f } = seeded();
    const report = f.store.getReport({ period: "day", date: "2026-01-02", timeZone: "Asia/Taipei" });
    if (report.outcome !== "report") throw new Error("Expected a report.");
    expect(report.timezone).toBe("Asia/Taipei");
    expect(report.totals.sessions).toBe(1);
    expect(report.trends).toEqual([{ date: "2026-01-02", sessions: 1, events: expect.any(Number) }]);
    expect(report.timeSlots.find((slot) => slot.sessions > 0)?.startHour).toBe(0);
    const utc = f.store.getReport({ period: "day", date: "2026-01-01" });
    if (utc.outcome !== "report") throw new Error("Expected a report.");
    expect(utc.timezone).toBe("UTC");
    expect(utc.totals.sessions).toBe(1);
    expect(utc.timeSlots.find((slot) => slot.sessions > 0)?.startHour).toBe(16);
    const exported = f.store.exportReport({
      period: "day",
      date: "2026-01-02",
      timeZone: "Asia/Taipei",
      format: "markdown",
    });
    if (exported.outcome !== "report_export") throw new Error("Expected an export.");
    expect(exported.content).toContain("2026-01-02");
  });

  it("dates recall in the server's zone for Agents and echoes the zone only when a range was given", () => {
    const { f, owner } = seeded();
    const inTaipei = f.store.recall({ q: "evening", projectRoot: owner.root, ...TAIPEI });
    expect(inTaipei).toMatchObject({ outcome: "recall", timeZone: "Asia/Taipei" });
    if (inTaipei.outcome !== "recall") throw new Error("Expected recall.");
    expect(inTaipei.hits.length).toBeGreaterThan(0);
    const inUtc = f.store.recall({ q: "evening", projectRoot: owner.root, ...UTC_DAY });
    if (inUtc.outcome !== "recall") throw new Error("Expected recall.");
    expect(inUtc.timeZone).toBe("UTC");
    expect(inUtc.hits).toEqual([]);
    expect(f.store.recall({ q: "evening", projectRoot: owner.root })).not.toHaveProperty("timeZone");
    const search = f.store.searchForAgent("evening", owner.root, TAIPEI);
    expect(search).toMatchObject({ outcome: "search", timeZone: "Asia/Taipei" });
  });
});
