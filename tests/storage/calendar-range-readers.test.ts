import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CALENDAR_RANGE_RULES, isCalendarRangeIssue, resolveCalendarRange } from "../../packages/core/src/index.js";
import { ActivityRepository } from "../../packages/storage/src/activity-repository.js";
import { HotspotRepository } from "../../packages/storage/src/hotspot-repository.js";
import { SessionRepository } from "../../packages/storage/src/session-repository.js";
import { TimelineRepository } from "../../packages/storage/src/timeline-repository.js";
import { fixture } from "../helpers/repro-fixture.js";

/**
 * A storage reader takes a resolved `CalendarRange`, never calendar dates: `resolveCalendarRange` is its only maker, so
 * a reader cannot be handed an unchecked date, a date of no zone or a range past its rule. The type checker enforces
 * it; the function below is never called and fails `pnpm typecheck` if a reader accepts strings again.
 */
export function readersRefuseUncheckedDates(db: DatabaseSync): void {
  const dates = { timeZone: "UTC", from: "2026-01-01", to: "2026-01-31" };
  // @ts-expect-error A timeline reads a resolved range, not dates.
  new TimelineRepository(db).timeline({ projectIds: [], scope: "", range: dates });
  // @ts-expect-error The activity heatmap reads a resolved range, not dates.
  new ActivityRepository(db).dailySessions({ projectIds: [], range: dates });
  // @ts-expect-error Hotspots read a resolved range, not dates.
  new HotspotRepository(db).hotspots({ range: dates, limit: 10, groupBy: "file" });
  // @ts-expect-error A Sessions list filters by a resolved range, not dates.
  new SessionRepository(db).listPage({ completedIn: dates });
  // @ts-expect-error A report's sources need a closed range: an open one would list every Session.
  new SessionRepository(db).listReportIds({ completedIn: resolveOpen() });
}

function resolveOpen() {
  const range = resolveCalendarRange({ from: "2026-01-01" }, "UTC", CALENDAR_RANGE_RULES.open);
  if (isCalendarRangeIssue(range)) throw new Error(range.reason);
  return range;
}

describe("a continued page reads the range its first page resolved", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps a timeline walk on its first page's days after midnight passes, and refuses a cursor sent alone", () => {
    vi.useFakeTimers({ now: Date.parse("2031-03-10T23:59:30.000Z"), toFake: ["Date"] });
    const f = fixture();
    const owner = f.project("continuation");
    const late = f.finalize(owner, "late", { completedAt: "2031-03-10T23:00:00.000Z", files: ["src/late.ts"] });
    const early = f.finalize(owner, "early", { completedAt: "2031-02-09T12:00:00.000Z", files: ["src/early.ts"] });
    const first = f.store.getTimeline({ projectId: owner.id, timeZone: "UTC", limit: 1 });
    if (first.outcome !== "timeline") throw new Error("Expected a timeline.");
    // The default is the 30 days ending today: 2031-02-09 to 2031-03-10.
    expect(first).toMatchObject({ from: "2031-02-09", to: "2031-03-10" });
    expect(first.sessions.map((session) => session.id)).toEqual([late]);
    if (!("nextCursor" in first.completeness)) throw new Error("Expected a second page.");
    const cursor = first.completeness.nextCursor;

    vi.setSystemTime(Date.parse("2031-03-11T00:00:30.000Z"));
    // Today's default would now start on 2031-02-10 and lose `early`; the cursor's own range keeps it.
    const second = f.store.getTimeline({
      projectId: owner.id,
      timeZone: "UTC",
      from: first.from,
      to: first.to,
      limit: 1,
      cursor,
    });
    if (second.outcome !== "timeline") throw new Error("Expected the next page.");
    expect(second.sessions.map((session) => session.id)).toEqual([early]);
    expect(f.store.getTimeline({ projectId: owner.id, timeZone: "UTC", limit: 1, cursor })).toMatchObject({
      outcome: "invalid_range",
      issue: "missing",
      field: "from",
    });
  });
});
