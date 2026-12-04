import { describe, expect, it } from "vitest";
import type { Completeness, TimelineResult } from "../../packages/core/src/index.js";
import { capture, explain, type Captured } from "../helpers/query-plan.js";
import { copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

type Timeline = Extract<TimelineResult, { outcome: "timeline" }>;

const HOUR = 3_600_000;
const START = Date.UTC(2026, 0, 1);
/** Every third row shares the instant of the one before it, so pages and bounds fall inside groups of one time. */
const stampOf = (index: number) => new Date(START + (index - (index % 3 === 2 ? 1 : 0)) * HOUR).toISOString();
/** Ten days of history; the ranges below end inside it, so a range's end is above rows the reader must not list. */
const ROWS = 240;
const NARROW = { from: "2026-01-03", to: "2026-01-07", timeZone: "UTC" };
const NARROW_END = "2026-01-08T00:00:00.000Z";

/** Two tracked projects with Sessions, created and superseding Knowledge and feedback on every row's instant. */
function seeded() {
  const f = fixture();
  const owners = [f.project("east"), f.project("west")];
  owners.forEach((owner, projectIndex) => {
    const templateId = f.finalize(owner, `template-${projectIndex}`, {
      completedAt: "2025-01-01T00:00:00.000Z",
      files: ["src/a.ts"],
    });
    const recorded = f.store.recordKnowledge({
      projectRoot: owner.root,
      idempotencyKey: `template-knowledge-${projectIndex}`,
      kind: "gotcha",
      title: `Template ${projectIndex}`,
      body: "Template body.",
    });
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    const session = f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(templateId) as Record<string, unknown>;
    const knowledge = f.db.prepare("SELECT * FROM knowledge WHERE id = ?").get(recorded.knowledge.id) as Record<
      string,
      unknown
    >;
    const addSession = copyRows(f.db, "sessions", session);
    const addKnowledge = copyRows(f.db, "knowledge", knowledge);
    const addFeedback = f.db.prepare(
      `INSERT INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at, reversed_at)
       VALUES (?, ?, ?, ?, 'manual_confirm', ?, NULL)`,
    );
    f.db.exec("BEGIN");
    for (let index = 0; index < ROWS; index += 1) {
      const at = new Date(Date.parse(stampOf(index)) + projectIndex * 1000).toISOString();
      const suffix = `${projectIndex}-${String(index).padStart(4, "0")}`;
      addSession({ id: `s${suffix}`, idempotency_key: `s${suffix}`, completed_at: at, started_at: null });
      addKnowledge({
        id: `k${suffix}`,
        idempotency_key: `k${suffix}`,
        created_at: at,
        updated_at: at,
        session_id: null,
        supersedes_id: index % 2 === 0 ? recorded.knowledge.id : null,
      });
      addFeedback.run(`f${suffix}`, recorded.knowledge.id, owner.id, null, at);
    }
    f.db.exec("COMMIT");
  });
  return { f, owners };
}

function nextOf(completeness: Completeness): string | undefined {
  return completeness.state === "partial" && "nextCursor" in completeness ? completeness.nextCursor : undefined;
}

function sessionPages(f: Fixture, options: Record<string, unknown>, limit: number): string[][] {
  const pages: string[][] = [];
  let cursor: string | undefined;
  do {
    const result = f.store.listSessionsByCursor(options, { cursor, limit });
    if (result.outcome !== "sessions") throw new Error(`Unexpected ${result.outcome}.`);
    pages.push(result.items.map((item) => item.id));
    cursor = nextOf(result.completeness);
  } while (cursor);
  return pages;
}

function pageNumberOrder(f: Fixture, options: Record<string, unknown>): string[] {
  const ids: string[] = [];
  for (let page = 1; ; page += 1) {
    const result = f.store.listSessionsPage({ ...options, page, pageSize: 50 });
    ids.push(...result.items.map((item) => item.id));
    if (!result.pageInfo.hasNext) return ids;
  }
}

function timelinePages(f: Fixture, query: Record<string, unknown>, limit: number): Timeline[] {
  const pages: Timeline[] = [];
  let cursor: string | undefined;
  do {
    const page = f.store.getTimeline({ ...query, cursor, limit });
    if (page.outcome !== "timeline") throw new Error(`Expected a timeline: ${page.outcome}`);
    pages.push(page);
    cursor = nextOf(page.completeness);
  } while (cursor);
  return pages;
}

function streamOf(page: Timeline): string[] {
  return [
    ...page.sessions.map((session) => `${session.completedAt} s:${session.id}`),
    ...page.knowledgeEvents.map(
      (event) => `${event.at} ${event.kind}:${event.knowledgeId}:${event.supersededById ?? ""}`,
    ),
  ].sort();
}

/** The upper bounds a statement puts on `column` (scalar or as the head of a row value). */
function upperBounds(sql: string, column: string): number {
  const escaped = column.replace(".", "\\.");
  return [...sql.matchAll(new RegExp(`(?:\\(${escaped},[^)]*\\)|${escaped}) <=? \\(?\\?`, "g"))].length;
}

/** Each Sessions statement of `read`, after the action has paged to its `depth`-th row. */
function deepSessionCalls(f: Fixture, options: Record<string, unknown>, depth: number): Captured[] {
  const first = f.store.listSessionsByCursor(options, { limit: depth });
  if (first.outcome !== "sessions") throw new Error("Expected Sessions.");
  const cursor = nextOf(first.completeness)!;
  return capture(f.db, /FROM sessions s\b/, () => f.store.listSessionsByCursor(options, { cursor, limit: 5 }));
}

describe("a range and a cursor on one key column are one bound", () => {
  it("pages Sessions by cursor with the rows of the page read, for every range shape with and without a project", () => {
    const { f, owners } = seeded();
    for (const scope of [{}, { projectId: owners[0]!.id }])
      for (const range of [
        NARROW,
        { to: "2026-01-07", timeZone: "UTC" },
        { from: "2026-01-03", timeZone: "UTC" },
        // A range that holds no row; an inverted range is refused before it reaches the list.
        { from: "2027-01-01", to: "2027-01-02", timeZone: "UTC" },
      ]) {
        const options = { trackedOnly: true, ...scope, ...range };
        const expected = pageNumberOrder(f, options);
        for (const limit of [1, 7, 200])
          expect(sessionPages(f, options, limit).flat(), JSON.stringify(options)).toEqual(expected);
      }
  });

  it("bounds the Sessions index by the cursor alone when it lies inside the range, with or without a project", () => {
    const { f, owners } = seeded();
    for (const stats of ["store", "analyze"]) {
      if (stats === "analyze") f.db.exec("ANALYZE");
      for (const scope of [{}, { projectId: owners[0]!.id }]) {
        const options = { trackedOnly: true, ...scope, ...NARROW };
        const calls = deepSessionCalls(f, options, 60);
        expect(calls.length).toBeGreaterThan(0);
        for (const call of calls) {
          const label = `${stats} ${JSON.stringify(scope)}:\n${call.sql}`;
          // One condition per side of `completed_at`: the range's end is implied by the cursor and not written.
          expect(upperBounds(call.sql, "s.completed_at"), label).toBe(1);
          expect(call.parameters, label).not.toContain(NARROW_END);
          expect(explain(f.db, call), label).toMatch(/\(completed_at,walk_seq\)<\(\?,\?\)/);
        }
      }
    }
  });

  it("walks the timeline of a range inside history page by page with the rows of one large page", () => {
    const { f, owners } = seeded();
    for (const scope of [{}, { projectId: owners[1]!.id }]) {
      const query = { ...scope, ...NARROW };
      const whole = timelinePages(f, query, 2000);
      expect(whole).toHaveLength(1);
      for (const limit of [1, 4, 37]) {
        const pages = timelinePages(f, query, limit);
        expect(pages.flatMap(streamOf).sort(), `${JSON.stringify(scope)} ${limit}`).toEqual(streamOf(whole[0]!));
      }
    }
  });

  it("bounds each timeline source by the cursor alone when it lies inside the range", () => {
    const { f } = seeded();
    f.db.exec("ANALYZE");
    const first = f.store.getTimeline({ ...NARROW, limit: 150 });
    if (first.outcome !== "timeline") throw new Error("Expected a timeline.");
    const calls = capture(f.db, /^SELECT '[srfc]' AS source/, () =>
      f.store.getTimeline({ ...NARROW, limit: 5, cursor: nextOf(first.completeness) }),
    );
    expect(calls).toHaveLength(8);
    const time: Record<string, string> = {
      s: "s.completed_at",
      c: "k.created_at",
      f: "f.occurred_at",
      r: "replacement.created_at",
    };
    for (const call of calls) {
      const source = /^SELECT '([srfc])'/.exec(call.sql)![1]!;
      const label = `${source}:\n${call.sql}\n${explain(f.db, call)}`;
      expect(upperBounds(call.sql, time[source]!), label).toBe(1);
      // A Session overlaps the range by its start, so only it binds the range's end, and not on its time column.
      expect(
        call.parameters.filter((value) => value === NARROW_END),
        label,
      ).toHaveLength(source === "s" ? 1 : 0);
      expect(explain(f.db, call), label).not.toMatch(/TEMP B-TREE/);
    }
  });
});
