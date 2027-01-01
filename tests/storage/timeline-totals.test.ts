// The timeline's first-page totals against a count of every row in JavaScript, over day edges to the millisecond, zones
// with 23- and 25-hour and 30-minute-offset days, several and paused projects, voids, every verification shape, Sessions
// that cross the range's end, and Sessions stored with a start after their completion. Each day bucket's SQL writes only
// the bucket's bounds on `completed_at`, and `completedAfterRange` one lower bound.
import { describe, expect, it } from "vitest";
import {
  calendarRangeDays,
  type ClosedCalendarRange,
  type TimelineQuery,
  type TimelineSessionCounts,
  type TimelineTotals,
} from "../../packages/core/src/index.js";
import { TOP_LENGTH_CLASS } from "../../packages/storage/src/query/session-index-sql.js";
import { STARTED_BEFORE_SQL, effectiveStart } from "../../packages/storage/src/query/validity.js";
import { capture } from "../helpers/query-plan.js";
import { copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

type Row = {
  project_id: string;
  started_at: string | null;
  completed_at: string;
  voided_at: string | null;
  verification_json: string | null;
};

const VERIFICATIONS = [
  null,
  JSON.stringify({ status: "passed" }),
  JSON.stringify({ status: "passed", gaps: [] }),
  JSON.stringify({ status: "passed", gaps: ["a", "b"] }),
  JSON.stringify({ status: "failed", gaps: ["a"] }),
  JSON.stringify({ status: "partial" }),
  JSON.stringify({ status: "not_run" }),
];

const CASES: Array<{ name: string; query: TimelineQuery & { from: string; to: string; timeZone: string } }> = [
  { name: "UTC month", query: { from: "2031-03-01", to: "2031-03-31", timeZone: "UTC" } },
  {
    name: "New York year (23- and 25-hour days)",
    query: { from: "2031-01-01", to: "2031-12-31", timeZone: "America/New_York" },
  },
  {
    name: "Lord Howe (30-minute shift)",
    query: { from: "2031-03-25", to: "2031-04-15", timeZone: "Australia/Lord_Howe" },
  },
  { name: "Apia", query: { from: "2031-01-01", to: "2031-02-15", timeZone: "Pacific/Apia" } },
  {
    name: "London across March and October",
    query: { from: "2031-03-20", to: "2031-11-05", timeZone: "Europe/London" },
  },
  { name: "Kathmandu single day", query: { from: "2031-03-01", to: "2031-03-01", timeZone: "Asia/Kathmandu" } },
];

const shift = (instant: string, ms: number) => new Date(Date.parse(instant) + ms).toISOString();

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Sessions on every day edge (one millisecond either side and on it), at the range's ends, crossing it, reversed. */
function seed(f: Fixture, range: ClosedCalendarRange, root: string, projects: string[], seedValue: number): void {
  const rnd = random(seedValue);
  const pick = <T>(values: readonly T[]) => values[Math.floor(rnd() * values.length)]!;
  const { days, end } = calendarRangeDays(range);
  const template = f.db
    .prepare("SELECT * FROM sessions WHERE id = ?")
    .get(
      f.finalize({ root }, `template-${seedValue}`, { completedAt: "2020-01-01T00:00:00.000Z", files: [] }),
    ) as Record<string, unknown>;
  const add = copyRows(f.db, "sessions", template);
  let count = 0;
  const session = (completed: string, started: string | null) => {
    count += 1;
    const id = `t-${seedValue}-${count}`;
    add({
      id,
      idempotency_key: id,
      project_id: pick(projects),
      completed_at: completed,
      started_at: started,
      voided_at: rnd() < 0.1 ? completed : null,
      verification_json: pick(VERIFICATIONS),
    });
  };
  const edges = [...days.map((day) => day.start), end];
  f.db.exec("BEGIN");
  for (const edge of edges) {
    for (const offset of [-1, 0, 1]) {
      const completed = shift(edge, offset);
      session(completed, null);
      session(completed, shift(completed, -3_600_000));
    }
  }
  const first = days[0]!.start;
  for (let index = 0; index < 40; index += 1) {
    const inside = shift(first, Math.floor(rnd() * (Date.parse(end) - Date.parse(first))));
    // Crossing the end: started in the range, completed after it, or started on the end itself.
    session(shift(end, 1 + Math.floor(rnd() * 5 * 86_400_000)), inside);
    session(shift(end, 60_000), end);
    // Started before the range, completed in it.
    session(inside, shift(first, -86_400_000));
    // Stored with a start after the completion: inside, or past the range's end.
    session(inside, shift(inside, 3_600_000));
    session(inside, shift(end, 3_600_000));
    // After the range, never started in it; and before it.
    session(shift(end, 86_400_000), shift(end, 3_600_000));
    session(shift(first, -1), null);
  }
  f.db.exec("COMMIT");
}

/** The totals from every row: what the timeline must return. */
function counted(
  f: Fixture,
  range: ClosedCalendarRange,
  projectIds: readonly string[],
): Omit<TimelineTotals, "knowledgeEvents"> {
  const { days, end } = calendarRangeDays(range);
  const rows = (
    f.db
      .prepare("SELECT project_id, started_at, completed_at, voided_at, verification_json FROM sessions")
      .all() as Row[]
  ).filter((row) => projectIds.includes(row.project_id) && row.voided_at === null && effectiveStart(row) < end);
  const counts = (selected: Row[]): TimelineSessionCounts => {
    const shape = (row: Row) => {
      const verification =
        row.verification_json === null
          ? {}
          : (JSON.parse(row.verification_json) as { status?: string; gaps?: unknown });
      return {
        status: verification.status ?? "not_supplied",
        gaps: Array.isArray(verification.gaps) ? verification.gaps.length : 0,
      };
    };
    const shapes = selected.map(shape);
    return {
      sessions: selected.length,
      passed: shapes.filter((item) => item.status === "passed").length,
      failed: shapes.filter((item) => item.status === "failed").length,
      partial: shapes.filter((item) => item.status === "passed" && item.gaps > 0).length,
      // `partial` is how a pass with gaps is shown, never a status that is stored.
      ...(shapes.some((item) => item.status === "partial")
        ? { unreadable: shapes.filter((item) => item.status === "partial").length }
        : {}),
    };
  };
  return {
    days: days.flatMap((day, index) => {
      const next = days[index + 1]?.start ?? end;
      const selected = rows.filter((row) => row.completed_at >= day.start && row.completed_at < next);
      return selected.length === 0 ? [] : [{ date: day.date, ...counts(selected) }];
    }),
    completedAfterRange: counts(rows.filter((row) => row.completed_at >= end)),
  };
}

describe("timeline totals (review F3b B2)", () => {
  it.each(CASES)("counts every row once in its day or after the range: $name", ({ query }) => {
    const f = fixture();
    const main = f.project("main");
    const second = f.project("second");
    const paused = f.project("paused");
    const range = query as unknown as ClosedCalendarRange;
    seed(f, range, main.root, [main.id, second.id, paused.id], query.from.length + query.timeZone.length);
    f.store.updateProject(paused.id, { status: "paused" });
    for (const scoped of [undefined, main.id]) {
      const result = f.store.getTimeline({ ...query, limit: 1, ...(scoped ? { projectId: scoped } : {}) });
      if (result.outcome !== "timeline") throw new Error(`Expected a timeline: ${result.outcome}`);
      const { knowledgeEvents: _, ...totals } = result.totals!;
      expect(totals).toEqual(counted(f, range, scoped ? [scoped] : [main.id, second.id]));
      expect(totals.completedAfterRange.sessions).toBeGreaterThan(0);
      expect(totals.days.reduce((sum, day) => sum + day.partial, 0)).toBeGreaterThan(0);
    }
  });

  it("bounds completed_at once per side: the day buckets by the bucket, the Sessions after the range by its end", () => {
    const f = fixture();
    f.project("main");
    const calls = capture(
      f.db,
      /FROM sessions s|CROSS JOIN sessions s/,
      () => void f.store.getTimeline({ ...CASES[0]!.query, limit: 1 }),
    );
    const totals = calls.filter((call) => /COUNT\(\*\) AS sessions/.test(call.sql));
    expect(totals).toHaveLength(2);
    // The Sessions after the range are index walks: those completed within a day of its end, and each long length class.
    const walks = totals.flatMap((call) => call.sql.split("UNION ALL"));
    // The day counts, the walk up to a day after the end, and one walk per length class.
    expect(walks).toHaveLength(2 + TOP_LENGTH_CLASS + 1);
    for (const walk of walks) {
      const bounds = walk.replace(STARTED_BEFORE_SQL("s"), "");
      const lower = bounds.match(/s\.completed_at >=/g) ?? [];
      const upper = bounds.match(/s\.completed_at </g) ?? [];
      expect(lower).toHaveLength(1);
      expect(upper.length).toBeLessThanOrEqual(1);
      expect(walk).not.toMatch(/\?\d/);
    }
  });
});

describe("a Session stored with its start after its completion (review F3b C1)", () => {
  // The repro of review F3b 3.3: completed on 10 March, stored with a start on 12 March (an import or the time repair
  // keeps such a start as read). It counts as started at its completion, so every range holding 10 March lists it, with
  // its link, and the day's count does not depend on the range.
  const RANGES = [
    { from: "2031-03-10", to: "2031-03-10", listed: true },
    { from: "2031-03-11", to: "2031-03-11", listed: false },
    { from: "2031-03-12", to: "2031-03-12", listed: false },
    { from: "2031-03-10", to: "2031-03-11", listed: true },
    { from: "2031-03-10", to: "2031-03-12", listed: true },
    { from: "2031-03-01", to: "2031-03-31", listed: true },
  ];

  it.each(RANGES)(
    "lists it on its completion day from $from to $to, with the same count for that day",
    ({ from, to, listed }) => {
      const f = fixture();
      const main = f.project("main");
      const before = f.finalize(main, "before", { completedAt: "2031-03-10T10:00:00.000Z", files: [] });
      const reversed = f.finalize(main, "reversed", { completedAt: "2031-03-10T12:00:00.000Z", files: [] });
      f.db.prepare("UPDATE sessions SET started_at = ? WHERE id = ?").run("2031-03-12T09:00:00.000Z", reversed);
      f.db
        .prepare(
          `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
         VALUES ('reversed-link', ?, ?, 'related', 'web', '2031-03-10T12:00:00.000Z')`,
        )
        .run(before, reversed);
      const result = f.store.getTimeline({ from, to, timeZone: "UTC", limit: 10 });
      if (result.outcome !== "timeline") throw new Error(`Expected a timeline: ${result.outcome}`);
      const tenth = result.totals!.days.find((day) => day.date === "2031-03-10");
      expect({
        sessions: result.sessions.map((session) => session.id),
        links: result.links.map((link) => [link.sessionId, link.relatedSessionId]),
        tenth: tenth?.sessions,
      }).toEqual(
        listed
          ? { sessions: [reversed, before], links: [[before, reversed]], tenth: 2 }
          : { sessions: [], links: [], tenth: undefined },
      );
      // Shown without a start, as `toSession` already did.
      expect(result.sessions.find((session) => session.id === reversed)?.startedAt).toBeUndefined();
    },
  );
});
