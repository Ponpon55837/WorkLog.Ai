import { describe, expect, it } from "vitest";
import type { Completeness, TimelineResult } from "../../packages/core/src/index.js";
import { readConnectionDatabaseId } from "../../packages/storage/src/data-revision-cache.js";
import { TOP_LENGTH_CLASS } from "../../packages/storage/src/query/session-index-sql.js";
import { cursorForRow, planKeyset, type KeysetSpec } from "../../packages/storage/src/query/keyset.js";
import {
  KNOWLEDGE_BY_WALK,
  SESSION_LINKS_BY_WALK,
  type WalkKeyRow,
} from "../../packages/storage/src/query/keyset-specs.js";
import { STARTED_BEFORE_SQL } from "../../packages/storage/src/query/validity.js";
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
/** The index walks of the Sessions source: up to a day past the range, and one per length class. */
const SESSION_WALKS = 1 + TOP_LENGTH_CLASS + 1;

/** Two tracked projects with Sessions, created and superseding Knowledge and feedback on every row's instant. */
function seeded() {
  const f = fixture();
  const owners = [f.project("east"), f.project("west")];
  owners.forEach((owner, projectIndex) => {
    const templateId = f.finalize(owner, `template-${projectIndex}`, {
      completedAt: "2025-01-01T00:00:00.000Z",
      files: ["src/a.ts"],
    });
    const recorded = f.store.recordKnowledge(
      {
        projectRoot: owner.root,
        idempotencyKey: `template-knowledge-${projectIndex}`,
        kind: "gotcha",
        title: `Template ${projectIndex}`,
        body: "Template body.",
      },
      "agent",
    );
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
      addFeedback.run(`f${suffix}`, `k${suffix}`, owner.id, null, at);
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
    for (const scope of [{}, { projectId: owners[0]!.id }]) {
      const options = { trackedOnly: true, ...scope, ...NARROW };
      const calls = deepSessionCalls(f, options, 60);
      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) {
        const label = `${JSON.stringify(scope)}:\n${call.sql}`;
        // One condition per side of `completed_at`: the range's end is implied by the cursor and not written.
        expect(upperBounds(call.sql, "s.completed_at"), label).toBe(1);
        expect(call.parameters, label).not.toContain(NARROW_END);
        expect(explain(f.db, call), label).toMatch(/\(completed_at,walk_seq\)<\(\?,\?\)/);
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
      // The Sessions are index walks, merged: those completed within a day of the range's end, and each long length class.
      const walks = call.sql.split("UNION ALL");
      expect(walks, label).toHaveLength(source === "s" ? SESSION_WALKS : 1);
      // The start rule is one disjunction (`STARTED_BEFORE_SQL`), not a bound: its `completed_at < ?` bounds no range.
      for (const walk of walks)
        expect(upperBounds(walk.replace(STARTED_BEFORE_SQL("s"), ""), time[source]!), label).toBe(1);
      // A Session overlaps the range by its start, so only it binds the range's end (both sides of that disjunction).
      expect(
        call.parameters.filter((value) => value === NARROW_END),
        label,
      ).toHaveLength(source === "s" ? 2 * SESSION_WALKS : 0);
      expect(explain(f.db, call), label).not.toMatch(/TEMP B-TREE/);
    }
  });
});

describe("a walk list's one-column cursor condition plans as the one-value row it replaced", () => {
  /** The condition as written before the range and cursor became one bound: a one-value row, `(c) < (?)`. */
  function rowValueForm(sql: string): string {
    const former = sql.replace(/AND (\w+\.walk_seq) ([<>]) \?/, "AND ($1) $2 (?)");
    expect(former, sql).not.toBe(sql);
    return former;
  }

  /** A walk list read straight from its spec, for the walk specs no product statement reads through `planKeyset`. */
  function specCall(
    f: Fixture,
    spec: KeysetSpec<WalkKeyRow>,
    from: string,
    partition: string,
    partitionValue: string,
  ): Captured {
    const scope = { databaseId: readConnectionDatabaseId(f.db) };
    const middle = f.db
      .prepare(`SELECT walk_seq FROM ${from} ORDER BY walk_seq LIMIT 1 OFFSET 10`)
      .get() as unknown as WalkKeyRow;
    const query = { filter: {} };
    const plan = planKeyset(spec, { cursor: cursorForRow(spec, middle, query, scope), ...query }, scope);
    if ("outcome" in plan) throw new Error("Expected a plan.");
    const alias = spec.columns[0].sql.split(".")[0]!;
    return {
      sql: `SELECT ${alias}.id FROM ${from} ${alias} WHERE ${partition} = ? ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
      parameters: [partitionValue, ...plan.whereParameters, plan.fetchLimit],
    };
  }

  it("keeps the plan of each of the four walk lists", () => {
    const { f, owners } = seeded();
    const [east, west] = owners as [{ id: string; root: string }, { id: string; root: string }];
    const sessions: string[] = [];
    for (let index = 0; index < 24; index += 1)
      sessions.push(
        f.finalize(index % 2 === 0 ? east : west, `items-${index}`, {
          completedAt: new Date(START + (ROWS + index) * HOUR).toISOString(),
          files: ["src/a.ts"],
          nextSteps: [`Step ${index}`, `Step ${index} again`],
        }),
      );
    const hub = sessions[0]!;
    for (const other of sessions.filter((_, index) => index % 2 === 0).slice(1))
      expect(
        f.store.linkSessions({ sessionId: hub, relatedSessionId: other, relation: "related", linked: true }, "agent")
          .outcome,
      ).toBe("session_link_updated");

    const calls = (): Array<[string, Captured]> => {
      const out: Array<[string, Captured]> = [];
      const walk = f.store.walkSessionIds({ trackedOnly: true }, { limit: 5 });
      if (walk.outcome !== "session_ids") throw new Error("Expected Session IDs.");
      for (const call of capture(f.db, /FROM sessions s\b/, () =>
        f.store.walkSessionIds({ trackedOnly: true }, { cursor: nextOf(walk.completeness), limit: 5 }),
      ))
        out.push(["SESSIONS_BY_WALK", call]);
      for (const scope of [{}, { projectId: east.id }]) {
        const ids = f.store.listOutstandingItemIds({ ...scope, limit: 5 });
        if (ids.outcome !== "outstanding_item_ids") throw new Error("Expected item IDs.");
        for (const call of capture(f.db, /FROM outstanding_items i\b/, () =>
          f.store.listOutstandingItemIds({ ...scope, cursor: nextOf(ids.completeness), limit: 5 }),
        ))
          out.push([`OUTSTANDING_BY_WALK ${JSON.stringify(scope)}`, call]);
      }
      out.push(["KNOWLEDGE_BY_WALK", specCall(f, KNOWLEDGE_BY_WALK, "knowledge", "k.project_id", east.id)]);
      out.push(["SESSION_LINKS_BY_WALK", specCall(f, SESSION_LINKS_BY_WALK, "session_links", "l.session_id", hub)]);
      return out;
    };

    const read = calls();
    expect(new Set(read.map(([name]) => name.split(" ")[0])).size).toBe(4);
    for (const [name, call] of read) {
      const label = `${name}:\n${call.sql}`;
      expect(explain(f.db, { sql: rowValueForm(call.sql), parameters: call.parameters }), label).toBe(
        explain(f.db, call),
      );
    }
  });
});
