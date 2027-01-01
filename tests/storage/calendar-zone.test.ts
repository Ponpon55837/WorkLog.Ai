import { describe, expect, it } from "vitest";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { REASON_ZH } from "../../packages/storage/src/result-reason-text.js";
import { LEGACY_OPEN_REQUEST_REASON } from "../../packages/storage/src/report-versions.js";
import { fixture } from "../helpers/repro-fixture.js";
import { applyMigrationsThrough, undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { inRange } from "../helpers/calendar-range.js";
import { builtBeforeReads } from "../helpers/build-projections.js";

/**
 * The server runs in UTC (the test environment). One Session completes at 2026-01-01 17:00 UTC, which is
 * 2026-01-02 01:00 in Taipei: the same calendar date is a different range in each zone.
 */
function seeded() {
  const f = fixture();
  builtBeforeReads(f.store);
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
    const taipei = inRange(f.store.listSessionsPage({ ...TAIPEI, trackedOnly: true }));
    expect(taipei.items.map((item) => item.id)).toEqual([sessionId]);
    expect(taipei.timeZone).toBe("Asia/Taipei");
    const utc = inRange(f.store.listSessionsPage({ ...UTC_DAY, trackedOnly: true }));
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
    const report = f.store.getReport({ language: "zh-TW", period: "day", date: "2026-01-02", timeZone: "Asia/Taipei" });
    if (report.outcome !== "report") throw new Error("Expected a report.");
    expect(report.timezone).toBe("Asia/Taipei");
    expect(report.totals.sessions).toBe(1);
    expect(report.trends).toEqual([{ date: "2026-01-02", sessions: 1, events: expect.any(Number) }]);
    expect(report.timeSlots.find((slot) => slot.sessions > 0)?.startHour).toBe(0);
    const utc = f.store.getReport({ language: "zh-TW", period: "day", date: "2026-01-01" });
    if (utc.outcome !== "report") throw new Error("Expected a report.");
    expect(utc.timezone).toBe("UTC");
    expect(utc.totals.sessions).toBe(1);
    expect(utc.timeSlots.find((slot) => slot.sessions > 0)?.startHour).toBe(16);
    const exported = f.store.exportReport({
      language: "zh-TW",
      period: "day",
      date: "2026-01-02",
      timeZone: "Asia/Taipei",
      format: "markdown",
    });
    if (exported.outcome !== "report_export") throw new Error("Expected an export.");
    expect(exported.content).toContain("2026-01-02");
  });

  it("stores the viewer's zone on a report synthesis request, and the Agent's context reads the same days", () => {
    const { f, sessionId } = seeded();
    const created = f.store.createReportSynthesisRequest({
      period: "day",
      date: "2026-01-02",
      timeZone: "Asia/Taipei",
    });
    if (created.outcome !== "report_synthesis_request") throw new Error("Expected a request.");
    expect(created.request.timeZone).toBe("Asia/Taipei");
    expect(created.request.sourceSessionIds).toEqual([sessionId]);
    const web = f.store.getReport({ language: "zh-TW", period: "day", date: "2026-01-02", timeZone: "Asia/Taipei" });
    if (web.outcome !== "report") throw new Error("Expected a report.");
    // The Agent asks without a zone (MCP takes none); the request's stored zone decides the days.
    const context = f.store.getReportSynthesisContext({ requestId: created.request.id });
    if (context.outcome !== "report_context") throw new Error("Expected a context.");
    // The first page (no cursor) carries the report block, read in the request's zone.
    expect(context.report?.timezone).toBe("Asia/Taipei");
    expect(context.sessions.map((item) => item.id)).toEqual(web.sessions.map((item) => item.id));
    expect(context.sessions.map((item) => item.id)).toEqual([sessionId]);
    // A request without a zone is read in the server's (UTC here), where that Session is on 2026-01-01.
    const serverDay = f.store.createReportSynthesisRequest({ period: "day", date: "2026-01-02" });
    if (serverDay.outcome !== "report_synthesis_request") throw new Error("Expected a request.");
    expect(serverDay.request).toMatchObject({ timeZone: "UTC", sourceSessionIds: [] });
    expect(f.store.cancelReportSynthesisRequest(created.request.id).outcome).toBe("report_synthesis_request_cancelled");
    const retried = f.store.retryReportSynthesisRequest(created.request.id);
    if (retried.outcome !== "report_synthesis_request_retried") throw new Error("Expected a retried request.");
    expect(retried.request.timeZone).toBe("Asia/Taipei");
  });

  it("stores the server's zone on report synthesis requests from before schema 50, moving the revision once per row", () => {
    const { f } = seeded();
    const created = f.store.createReportSynthesisRequest({ period: "day", date: "2026-01-01" });
    if (created.outcome !== "report_synthesis_request") throw new Error("Expected a request.");
    undoMigrationsAfter(f.db, 49);
    const revision = () => f.db.prepare("SELECT data_revision AS value FROM change_revisions").get();
    const before = revision();
    applyMigrationsThrough(f.db, 50);
    expect(f.db.prepare("SELECT time_zone FROM report_synthesis_requests").get()).toEqual({ time_zone: "UTC" });
    // The zone is an exported value: the trigger moves the counter once for the one request.
    expect(revision()).toEqual({ value: (before as { value: number }).value + 1 });
    // Schema 56 stores calendars; a request from before it has none, so its zone is not recorded and, still open, it is
    // closed with the fixed reason: its days cannot be read back as they were computed.
    applyMigrationsThrough(f.db, LATEST_SCHEMA_VERSION);
    expect(f.store.getReportSynthesisRequest(created.request.id)).toMatchObject({
      request: { status: "failed", failureReason: LEGACY_OPEN_REQUEST_REASON },
    });
    const legacy = f.store.getReportSynthesisRequest(created.request.id);
    if (legacy.outcome !== "report_synthesis_request_detail") throw new Error("Expected a request.");
    expect(legacy.request.timeZone).toBeUndefined();
    expect(f.store.getReportSynthesisContext({ requestId: created.request.id }).outcome).not.toBe("report_context");
    // A retry computes the calendar anew, in the zone it is given (the Web's) or the server's.
    const retried = f.store.retryReportSynthesisRequest(created.request.id, { timeZone: "Asia/Taipei" });
    if (retried.outcome !== "report_synthesis_request_retried") throw new Error("Expected a retried request.");
    expect(retried.request.timeZone).toBe("Asia/Taipei");
    const context = f.store.getReportSynthesisContext({ requestId: retried.request.id });
    if (context.outcome !== "report_context") throw new Error("Expected a context.");
    expect(context.report?.timezone).toBe("Asia/Taipei");
  });

  it("says that nobody can read the calendar of a request, and retries it in the zone it was made in", () => {
    const { f } = seeded();
    const created = f.store.createReportSynthesisRequest({
      period: "day",
      date: "2026-01-02",
      timeZone: "Asia/Taipei",
    });
    if (created.outcome !== "report_synthesis_request") throw new Error("Expected a request.");
    const { calendar_json: calendar } = f.db.prepare("SELECT calendar_json FROM report_synthesis_requests").get() as {
      calendar_json: string;
    };
    f.db.prepare("UPDATE report_synthesis_requests SET calendar_json = '[1'").run();
    expect(f.store.getReportSynthesisContext({ requestId: created.request.id })).toMatchObject({
      outcome: "report_synthesis_request_not_ready",
      reason: REASON_ZH.synthesisCalendarUnreadable,
    });
    f.store.cancelReportSynthesisRequest(created.request.id);
    const retried = f.store.retryReportSynthesisRequest(created.request.id, { timeZone: "Europe/Paris" });
    if (retried.outcome !== "report_synthesis_request_retried") throw new Error("Expected a retried request.");
    expect(retried.request.timeZone).toBe("Asia/Taipei");
    expect(
      f.db.prepare("SELECT calendar_json FROM report_synthesis_requests WHERE id = ?").get(retried.request.id),
    ).toEqual({ calendar_json: calendar });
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
