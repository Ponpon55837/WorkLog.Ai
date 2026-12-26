// The timeline's read of a period's Sessions in parts (those completed within a day of its end, and the long ones
// completed later, one walk per length class) against every row in JavaScript: the edges of every part to the
// millisecond, lengths around a day and around each class boundary, starts that are missing or not before the
// completion, days of 23, 23.5 and 25 hours, a skipped day, the last year, and pages of 1, 3 and 500 that resume across
// the parts.
import { describe, expect, it } from "vitest";
import { calendarRangeDays, type ClosedCalendarRange } from "../../packages/core/src/index.js";
import { TOP_LENGTH_CLASS } from "../../packages/storage/src/query/session-index-sql.js";
import { effectiveStart } from "../../packages/storage/src/query/validity.js";
import { capture, explain } from "../helpers/query-plan.js";
import { copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

type Query = { from: string; to: string; timeZone: string };

const DAY = 86_400_000;
const LAST = Date.parse("9999-12-31T23:59:59.999Z");
const at = (ms: number) => new Date(Math.min(ms, LAST)).toISOString();

const VERIFICATIONS = [
  null,
  '{"status":"passed"}',
  '{"status":"passed","gaps":["a"]}',
  '{"status":"failed"}',
  '{"status":"in_progress"}',
  "{broken",
];

const CASES: Array<Query & { name: string }> = [
  { name: "UTC month", from: "2031-03-01", to: "2031-03-31", timeZone: "UTC" },
  { name: "New York, a 23-hour last day", from: "2031-03-01", to: "2031-03-09", timeZone: "America/New_York" },
  { name: "New York, a 25-hour day after it", from: "2031-10-01", to: "2031-11-01", timeZone: "America/New_York" },
  { name: "Lord Howe, a 30-minute shift", from: "2031-03-01", to: "2031-04-05", timeZone: "Australia/Lord_Howe" },
  { name: "São Paulo, no midnight", from: "2018-10-01", to: "2018-11-03", timeZone: "America/Sao_Paulo" },
  { name: "Apia, the skipped day", from: "2011-12-01", to: "2011-12-29", timeZone: "Pacific/Apia" },
  { name: "Kathmandu single day", from: "2031-03-01", to: "2031-03-01", timeZone: "Asia/Kathmandu" },
  { name: "late 9999, classes without an upper bound", from: "9999-10-01", to: "9999-10-31", timeZone: "UTC" },
  { name: "the last year, no second part", from: "9999-12-01", to: "9999-12-30", timeZone: "UTC" },
];

interface Row {
  id: string;
  project_id: string;
  started_at: string | null;
  completed_at: string;
  voided_at: string | null;
  verification_json: string | null;
  walk_seq: number;
}

function adder(f: Fixture, root: string) {
  const id = f.finalize({ root }, "template", { completedAt: "2000-01-01T00:00:00.000Z", files: [] });
  const template = f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Record<string, unknown>;
  const add = copyRows(f.db, "sessions", template);
  let count = 0;
  return (change: Record<string, unknown>) => {
    count += 1;
    const next = `s-${String(count).padStart(4, "0")}`;
    add({ ...template, id: next, idempotency_key: next, voided_at: null, ...change });
    return next;
  };
}

/** Every Session of the stream in its order, and the states of those completed after the range. */
function truth(f: Fixture, query: Query, projectId: string) {
  const { days, end } = calendarRangeDays(query as unknown as ClosedCalendarRange);
  const rows = (f.db.prepare("SELECT * FROM sessions").all() as unknown as Row[])
    .filter((row) => row.project_id === projectId && row.voided_at === null)
    .filter((row) => row.completed_at >= days[0]!.start && effectiveStart(row) < end)
    .sort((a, b) => b.completed_at.localeCompare(a.completed_at) || b.walk_seq - a.walk_seq);
  const state = (row: Row) => {
    try {
      const value = JSON.parse(row.verification_json ?? "null") as { status?: string; gaps?: unknown[] } | null;
      return value?.status === "passed" && value.gaps?.length ? "partial" : (value?.status ?? "not_supplied");
    } catch {
      return "not_supplied";
    }
  };
  const after = rows.filter((row) => row.completed_at >= end).map(state);
  return {
    ids: rows.map((row) => row.id),
    completedAfterRange: {
      sessions: after.length,
      passed: after.filter((item) => item === "passed" || item === "partial").length,
      failed: after.filter((item) => item === "failed").length,
      partial: after.filter((item) => item === "partial").length,
    },
  };
}

/** All pages of the timeline: the Sessions' ids in order, and the first page's totals. */
function walked(f: Fixture, query: Query, projectId: string, limit: number) {
  const ids: string[] = [];
  let cursor: string | undefined;
  let completedAfterRange;
  do {
    const page = f.store.getTimeline({ ...query, projectId, limit, ...(cursor ? { cursor } : {}) });
    if (page.outcome !== "timeline") throw new Error(`Expected a timeline: ${page.outcome}`);
    ids.push(...page.sessions.map((session) => session.id));
    completedAfterRange ??= page.totals!.completedAfterRange;
    cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
  } while (cursor !== undefined);
  return { ids, completedAfterRange };
}

describe("the Sessions of a period, read in parts", () => {
  it.each(CASES)("are every row that overlaps it, in pages of 1, 3 and 500: $name", (query) => {
    const f = fixture();
    const main = f.project("main");
    const add = adder(f, main.root);
    const { days, end } = calendarRangeDays(query as unknown as ClosedCalendarRange);
    const start = Date.parse(days[0]!.start);
    const E = Date.parse(end);
    let count = 0;
    const session = (completed: number, started: number | null) => {
      count += 1;
      add({
        project_id: main.id,
        completed_at: at(completed),
        started_at: started === null ? null : at(started),
        verification_json: VERIFICATIONS[count % VERIFICATIONS.length]!,
        voided_at: count % 11 === 0 ? at(completed) : null,
      });
    };
    f.db.exec("BEGIN");
    // Completions on and around the range's edges, the split and far after it; starts on and around the range's edges,
    // one day either side of the completion, missing, and not before the completion.
    const completions = [start, E, E + DAY, E + 40 * DAY].flatMap((edge) => [edge - 1, edge, edge + 1]);
    for (const completed of completions) {
      const starts = [start - 40 * DAY, E - DAY, E - 1, E, E + 1, completed - DAY - 1, completed - DAY];
      for (const started of [...starts, completed - DAY + 1, completed - 1, completed, completed + 1, null])
        session(completed, started);
    }
    // The longest one voided.
    add({ project_id: main.id, completed_at: at(E + 400 * DAY), started_at: at(start), voided_at: at(E) });
    f.db.exec("COMMIT");

    const expected = truth(f, query, main.id);
    expect(expected.ids.length).toBeGreaterThan(20);
    for (const limit of [1, 3, 500]) expect(walked(f, query, main.id, limit), `limit ${limit}`).toEqual(expected);

    // A voided long Session that is restored is one again.
    f.db.exec("UPDATE sessions SET voided_at = NULL");
    expect(walked(f, query, main.id, 3)).toEqual(truth(f, query, main.id));
  });

  // A class is decided by whole seconds and bounds its completions by `E + 2^(k+1) T`: lengths on each boundary and a
  // millisecond either side, from starts on and just before the period's end.
  it("are every row when a length is on a class boundary or a millisecond either side", () => {
    const f = fixture();
    const main = f.project("main");
    const add = adder(f, main.root);
    const query = { from: "2031-03-01", to: "2031-03-31", timeZone: "UTC" };
    const E = Date.parse("2031-04-01T00:00:00.000Z");
    f.db.exec("BEGIN");
    for (let k = 0; k <= TOP_LENGTH_CLASS + 1; k += 1)
      for (const length of [-1, 0, 1].map((ms) => 2 ** k * DAY + ms))
        for (const started of [E - 1, E - 999, E - 1000, E - 1001, E, E - length + DAY, E - length + DAY - 1])
          add({ project_id: main.id, completed_at: at(started + length), started_at: at(started) });
    f.db.exec("COMMIT");

    const expected = truth(f, query, main.id);
    expect(expected.completedAfterRange.sessions).toBeGreaterThan(100);
    for (const limit of [1, 7, 500]) expect(walked(f, query, main.id, limit), `limit ${limit}`).toEqual(expected);
  });

  it.each([
    { name: "3 to 4 days", length: (random: number) => 3 * DAY + Math.floor(random * DAY) },
    { name: "exactly 7 days", length: () => 7 * DAY },
    { name: "mixed", length: (random: number) => Math.floor(2 ** (random * 34)) },
  ])("are every row of a history where lengths are $name", ({ length }) => {
    const f = fixture();
    const main = f.project("main");
    const add = adder(f, main.root);
    let state = 20261226;
    const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
    const first = Date.parse("2031-01-01T00:00:00.000Z");
    f.db.exec("BEGIN");
    for (let index = 0; index < 600; index += 1) {
      const completed = first + Math.floor(random() * 200 * DAY);
      add({ project_id: main.id, completed_at: at(completed), started_at: at(completed - length(random())) });
    }
    f.db.exec("COMMIT");

    for (const to of ["2031-02-03", "2031-03-31"]) {
      const query = { from: "2031-02-01", to, timeZone: "UTC" };
      const expected = truth(f, query, main.id);
      expect(expected.completedAfterRange.sessions).toBeGreaterThan(0);
      for (const limit of [3, 100]) expect(walked(f, query, main.id, limit), `limit ${limit}`).toEqual(expected);
    }
  });

  // Every walk seeks its own class and its completion window in the index, and the merge needs no sort.
  it("merges the walks in index order, each long one a seek of one class", () => {
    const f = fixture();
    f.project("main");
    const [stream] = capture(f.db, /^SELECT 's' AS source/, () => {
      f.store.getTimeline({ from: "2031-03-01", to: "2031-03-31", timeZone: "UTC" });
    });
    const plan = explain(f.db, stream!);
    expect(plan).not.toMatch(/TEMP B-TREE|SCAN s\b/);
    expect(plan.match(/idx_sessions_long_completed \(project_id=\? AND <expr>=\? AND completed_at>\?/g)).toHaveLength(
      TOP_LENGTH_CLASS + 1,
    );
  });

  it("resumes between rows of one millisecond on both sides of the split, without a loss or a repeat", () => {
    const f = fixture();
    const main = f.project("main");
    const add = adder(f, main.root);
    const query = { from: "2031-03-01", to: "2031-03-31", timeZone: "UTC" };
    const E = Date.parse("2031-04-01T00:00:00.000Z");
    f.db.exec("BEGIN");
    // Three rows on each of: the last instant of the first part, the split, and the instant after it.
    const expected: string[] = [];
    for (const completed of [E + DAY - 1, E + DAY, E + DAY + 1])
      for (let index = 0; index < 3; index += 1)
        expected.unshift(add({ project_id: main.id, completed_at: at(completed), started_at: at(E - 1) }));
    f.db.exec("COMMIT");

    for (let limit = 1; limit <= expected.length; limit += 1)
      expect(walked(f, query, main.id, limit).ids, `limit ${limit}`).toEqual(expected);
  });
});
