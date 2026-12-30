import { describe, expect, it } from "vitest";
import type { Completeness, TimelineQuery, TimelineResult, TimelineTotals } from "../../packages/core/src/index.js";
import { calendarDateIn, dayStartIn } from "../../packages/core/src/index.js";
import { capture, expectBoundedPlan } from "../helpers/query-plan.js";
import { copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

type Timeline = Extract<TimelineResult, { outcome: "timeline" }>;

const DAY = 86_400_000;
const START = Date.UTC(2031, 2, 1);
const FROM = "2031-03-02";
const TO = "2031-03-28";

/** A stamp inside March 2031; `slot` steps 37 minutes, so many stamps cross a day edge in either zone. */
const stamp = (slot: number) => new Date(START + DAY + slot * 37 * 60_000).toISOString();

/**
 * Two projects, each with copied Sessions, created Knowledge, feedback and superseding Knowledge. Rows come in pairs
 * of one time, and the Knowledge times reuse the Session times, so ties inside one source and across sources both occur.
 */
function seeded(perProject: number) {
  const f = fixture();
  const owners = [f.project("north"), f.project("south")];
  const sessionIds: string[][] = [];
  owners.forEach((owner, projectIndex) => {
    const templateId = f.finalize(owner, `template-${projectIndex}`, {
      completedAt: "2030-01-01T00:00:00.000Z",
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
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const ids: string[] = [];
    f.db.exec("BEGIN");
    for (let index = 0; index < perProject; index += 1) {
      const id = `s${projectIndex}-${String(index).padStart(4, "0")}`;
      const at = stamp(Math.floor(index / 2) + projectIndex);
      const status = index % 5 === 0 ? "failed" : "passed";
      addSession({
        id,
        idempotency_key: id,
        title: `Session ${id}`,
        completed_at: at,
        started_at: null,
        voided_at: index % 11 === 0 ? at : null,
        verification_json: JSON.stringify({ status, ...(index % 3 === 0 ? { gaps: ["gap"] } : {}) }),
      });
      ids.push(id);
      if (index % 2 === 0) {
        const knowledgeId = `k${projectIndex}-${String(index).padStart(4, "0")}`;
        addKnowledge({
          id: knowledgeId,
          idempotency_key: knowledgeId,
          title: `Knowledge ${knowledgeId}`,
          created_at: at,
          updated_at: at,
          session_id: index % 4 === 0 ? id : null,
          supersedes_id:
            index % 10 === 0 && index > 0 ? `k${projectIndex}-${String(index - 2).padStart(4, "0")}` : null,
        });
        addFeedback.run(
          `f${projectIndex}-${String(index).padStart(4, "0")}`,
          knowledgeId,
          owner.id,
          // A contradiction comes from a Session; a manual confirmation has none.
          index % 6 === 0 ? id : null,
          index % 6 === 0 ? "contradicted" : "manual_confirm",
          at,
          index % 8 === 0 ? at : null,
        );
      }
    }
    f.db.exec("COMMIT");
    sessionIds.push(ids);
  });
  return { f, owners, sessionIds };
}

function nextOf(completeness: Completeness): string | undefined {
  return completeness.state === "partial" && "nextCursor" in completeness ? completeness.nextCursor : undefined;
}

function walk(f: Fixture, query: TimelineQuery) {
  const pages: Timeline[] = [];
  let cursor: string | undefined;
  do {
    const page = f.store.getTimeline({ ...query, cursor });
    if (page.outcome !== "timeline") throw new Error(`Expected a timeline: ${page.outcome}`);
    pages.push(page);
    cursor = nextOf(page.completeness);
  } while (cursor);
  return pages;
}

/** The entries a reader of every page sees, from the totals alone. */
function countOf({ days, completedAfterRange, knowledgeEvents }: TimelineTotals): number {
  return [...days.map((day) => day.sessions), completedAfterRange.sessions, ...Object.values(knowledgeEvents)].reduce(
    (sum, count) => sum + count,
    0,
  );
}

/** The whole stream from the tables, in the stream's order: time, then source (s, r, f, c), then the row ID. */
function expectedStream(f: Fixture, zone = "UTC") {
  const start = dayStartIn(zone, FROM)!;
  const end = dayStartIn(zone, "2031-03-29")!;
  return (
    f.db
      .prepare(
        `SELECT completed_at AS at, 's' AS source, id AS key FROM sessions
         WHERE voided_at IS NULL AND completed_at >= ? AND COALESCE(started_at, completed_at) < ?
         UNION ALL
         SELECT created_at, 'c', id FROM knowledge WHERE created_at >= ? AND created_at < ?
         UNION ALL
         SELECT occurred_at, 'f', id FROM knowledge_feedback
         WHERE reversed_at IS NULL AND (session_id IS NULL OR session_id IN (SELECT id FROM sessions WHERE voided_at IS NULL)) AND occurred_at >= ? AND occurred_at < ?
         UNION ALL
         SELECT created_at, 'r', id FROM knowledge
         WHERE supersedes_id IS NOT NULL AND created_at >= ? AND created_at < ?
         ORDER BY 1 DESC, 2 DESC, 3 DESC`,
      )
      .all(start, end, start, end, start, end, start, end) as Array<{ at: string; source: string; key: string }>
  ).map((row) => `${row.source}:${row.key}`);
}

describe("timeline stream (timeline.stream)", () => {
  it("walks every Session and Knowledge event of the range once, in one order, across tracked projects", () => {
    const { f } = seeded(300);
    const pages = walk(f, { from: FROM, to: TO, limit: 97 });
    expect(pages.length).toBeGreaterThan(5);
    const listed = pages.flatMap((page) => [
      ...page.sessions.map((session) => ({ at: session.completedAt, id: `s:${session.id}` })),
      ...page.knowledgeEvents.map((event) => ({
        at: event.at,
        id:
          event.kind === "created"
            ? `c:${event.knowledgeId}`
            : event.kind === "superseded"
              ? `r:${event.supersededById}`
              : `f:f${event.knowledgeId.slice(1)}`,
      })),
    ]);
    const stream = expectedStream(f);
    expect(new Set(listed.map((row) => row.id))).toEqual(new Set(stream));
    expect(listed).toHaveLength(stream.length);
    // Each page is a contiguous slice of the stream.
    let offset = 0;
    for (const page of pages) {
      const size = page.sessions.length + page.knowledgeEvents.length;
      const slice = new Set(stream.slice(offset, offset + size));
      for (const session of page.sessions) expect(slice.has(`s:${session.id}`), session.id).toBe(true);
      offset += size;
      expect(page.completeness.state === "partial").toBe(page !== pages[pages.length - 1]);
      expect(page).not.toHaveProperty("truncated");
      expect(page.totals).toEqual(pages[0]!.totals);
      expect(countOf(page.totals)).toBe(stream.length);
    }
  });

  it("counts what the tables hold past one page, without voided Sessions and paused projects, on every page", () => {
    const { f, owners } = seeded(300);
    f.store.updateProject(owners[1]!.id, { status: "paused" });
    const owner = owners[0]!.id;
    const held = f.db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM sessions WHERE project_id = ?1 AND voided_at IS NULL AND completed_at >= ?2)
           + (SELECT COUNT(*) FROM knowledge WHERE project_id = ?1 AND created_at >= ?2 AND created_at < ?3)
           + (SELECT COUNT(*) FROM knowledge WHERE project_id = ?1 AND supersedes_id IS NOT NULL AND created_at >= ?2
                AND created_at < ?3)
           + (SELECT COUNT(*) FROM knowledge_feedback b LEFT JOIN sessions s ON s.id = b.session_id
                WHERE b.project_id = ?1 AND b.reversed_at IS NULL AND s.voided_at IS NULL AND b.occurred_at >= ?2
                AND b.occurred_at < ?3) AS n`,
      )
      .get(owner, `${FROM}T00:00:00.000Z`, "2031-03-29T00:00:00.000Z") as { n: number };
    const pages = walk(f, { from: FROM, to: TO, limit: 97 });
    expect(pages.length).toBeGreaterThan(3);
    expect(pages.map((page) => countOf(page.totals))).toEqual(pages.map(() => held.n));
    expect(pages.reduce((sum, page) => sum + page.sessions.length + page.knowledgeEvents.length, 0)).toBe(held.n);
  });

  it("counts days and events over the whole range in SQL, in the caller's zone", () => {
    // The server runs in UTC (the test environment); the viewer is in Taipei, so both bounds and days move 8 hours.
    const { f } = seeded(300);
    const zone = "Asia/Taipei";
    const first = f.store.getTimeline({ from: FROM, to: TO, limit: 1, timeZone: zone });
    if (first.outcome !== "timeline") throw new Error("Expected a timeline.");
    expect(first.timeZone).toBe(zone);
    const start = dayStartIn(zone, FROM)!;
    const end = dayStartIn(zone, "2031-03-29")!;
    const sessions = f.db
      .prepare(
        `SELECT completed_at, verification_json FROM sessions
         WHERE voided_at IS NULL AND completed_at >= ? AND completed_at < ?`,
      )
      .all(start, end) as Array<{
      completed_at: string;
      verification_json: string;
    }>;
    const days = new Map<string, { sessions: number; passed: number; failed: number; partial: number }>();
    for (const row of sessions) {
      const date = calendarDateIn(zone, row.completed_at);
      const verification = JSON.parse(row.verification_json) as { status: string; gaps?: string[] };
      const day = days.get(date) ?? { sessions: 0, passed: 0, failed: 0, partial: 0 };
      day.sessions += 1;
      if (verification.status === "passed") day.passed += 1;
      if (verification.status === "failed") day.failed += 1;
      if (verification.status === "passed" && (verification.gaps?.length ?? 0) > 0) day.partial += 1;
      days.set(date, day);
    }
    expect(first.totals?.days).toEqual(
      [...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, counts]) => ({ date, ...counts })),
    );
    expect(first.totals?.days.reduce((sum, day) => sum + day.sessions, 0)).toBe(sessions.length);
    const listed = walk(f, { from: FROM, to: TO, limit: 500, timeZone: zone }).flatMap((page) => page.sessions);
    expect(listed).toHaveLength(sessions.length);
    const stream = expectedStream(f, zone);
    const feedback = f.db
      .prepare(
        `SELECT kind FROM knowledge_feedback WHERE reversed_at IS NULL AND (session_id IS NULL OR session_id IN (SELECT id FROM sessions WHERE voided_at IS NULL))
         AND occurred_at >= ? AND occurred_at < ?`,
      )
      .all(start, end) as Array<{ kind: string }>;
    expect(first.totals?.knowledgeEvents).toEqual({
      created: stream.filter((id) => id.startsWith("c:")).length,
      confirmed: feedback.filter((row) => row.kind !== "contradicted").length,
      contradicted: feedback.filter((row) => row.kind === "contradicted").length,
      superseded: stream.filter((id) => id.startsWith("r:")).length,
    });
    expect(first.totals?.completedAfterRange).toEqual({ sessions: 0, passed: 0, failed: 0, partial: 0 });
    expect(first.totals).not.toHaveProperty("createdBySession");
  });

  it("reads the server's zone through the same boundaries when the caller sends none, and says which", () => {
    const { f } = seeded(120);
    const taipei = f.store.getTimeline({ from: FROM, to: TO, limit: 1, timeZone: "Asia/Taipei" });
    const utc = f.store.getTimeline({ from: FROM, to: TO, limit: 1 });
    const previous = process.env.TZ;
    process.env.TZ = "Asia/Taipei";
    try {
      const server = f.store.getTimeline({ from: FROM, to: TO, limit: 1 });
      expect(server).toMatchObject({ timeZone: "Asia/Taipei" });
      expect(server).toEqual(taipei);
    } finally {
      // Assigning undefined would store the string "undefined", an unknown zone for every later test.
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
    expect(utc).toMatchObject({ timeZone: "UTC" });
    if (utc.outcome !== "timeline" || taipei.outcome !== "timeline") throw new Error("Expected timelines.");
    expect(utc.totals!.days).not.toEqual(taipei.totals!.days);
  });

  it("follows a daylight saving change: a day is 23 hours long and its Sessions count on their local date", () => {
    const f = fixture();
    const owner = f.project("east");
    // New York moves from -05:00 to -04:00 at 2031-03-09 02:00 local.
    const completions = [
      "2031-03-09T04:30:00.000Z", // 03-08 23:30 EST
      "2031-03-09T05:30:00.000Z", // 03-09 00:30 EST
      "2031-03-10T03:30:00.000Z", // 03-09 23:30 EDT
      "2031-03-10T04:30:00.000Z", // 03-10 00:30 EDT; a fixed -05:00 offset would call it 03-09
    ];
    completions.forEach((completedAt, index) => f.finalize(owner, `dst-${index}`, { completedAt, files: ["a.ts"] }));
    const result = f.store.getTimeline({ from: "2031-03-09", to: "2031-03-10", timeZone: "America/New_York" });
    if (result.outcome !== "timeline") throw new Error("Expected a timeline.");
    expect(result.sessions.map((session) => session.completedAt).sort()).toEqual(completions.slice(1));
    expect(result.totals!.days.map(({ date, sessions }) => ({ date, sessions }))).toEqual([
      { date: "2031-03-09", sessions: 2 },
      { date: "2031-03-10", sessions: 1 },
    ]);
  });

  it("lists a link whose Sessions sit on different pages once, on the page of its older end", () => {
    const { f, sessionIds } = seeded(120);
    const newest = sessionIds[0]![119]!;
    const oldest = sessionIds[0]![1]!;
    const linked = f.store.linkSessions(
      {
        sessionId: newest,
        relatedSessionId: oldest,
        relation: "related",
        linked: true,
      },
      "agent",
    );
    expect(linked.outcome).toBe("session_link_updated");
    const pages = walk(f, { from: FROM, to: TO, limit: 40 });
    const holding = (id: string) => pages.findIndex((page) => page.sessions.some((session) => session.id === id));
    expect(holding(newest)).not.toBe(holding(oldest));
    const link = { sessionId: newest, relatedSessionId: oldest, relation: "related" };
    expect(pages.flatMap((page) => page.links)).toEqual([link]);
    expect(pages[holding(oldest)]!.links).toEqual([link]);
  });

  it("refuses a cursor of another scope, range or zone", () => {
    const { f, owners } = seeded(60);
    const first = f.store.getTimeline({ from: FROM, to: TO, limit: 10 });
    if (first.outcome !== "timeline") throw new Error("Expected a timeline.");
    const cursor = nextOf(first.completeness);
    expect(cursor).toBeDefined();
    expect(f.store.getTimeline({ from: FROM, to: TO, limit: 10, cursor })).toMatchObject({ outcome: "timeline" });
    for (const other of [
      { from: FROM, to: "2031-03-27" },
      { from: "2031-03-01", to: TO },
      { from: FROM, to: TO, projectId: owners[0]!.id },
      { from: FROM, to: TO, timeZone: "Asia/Taipei" },
    ]) {
      expect(f.store.getTimeline({ ...other, cursor })).toMatchObject({ outcome: "invalid_cursor" });
    }
  });

  it("reads each source of each project through its index in key order, without sorting", () => {
    const { f } = seeded(300);
    // Each source's index range: the project and the range's time column. Without statistics a later Sessions page
    // may seek (project_id, completed_at, walk_seq) instead; both bound the same two columns.
    const seeks: Record<string, { index: RegExp; columns: string[] }> = {
      s: { index: /^idx_sessions_project_(voided_completed|completed_walk)$/, columns: ["project_id", "completed_at"] },
      c: { index: /^idx_knowledge_project_created_walk$/, columns: ["project_id", "created_at"] },
      f: { index: /^idx_knowledge_feedback_project_occurred_walk$/, columns: ["project_id", "occurred_at"] },
      r: { index: /^idx_knowledge_project_superseding$/, columns: ["project_id", "created_at"] },
    };
    const calls = capture(f.db, /^SELECT '[srfc]' AS source/, () => {
      const first = f.store.getTimeline({ from: FROM, to: TO, limit: 20 });
      if (first.outcome !== "timeline") throw new Error("Expected a timeline.");
      f.store.getTimeline({ from: FROM, to: TO, limit: 20, cursor: nextOf(first.completeness) });
    });
    expect(calls.length).toBe(16);
    for (const call of calls) {
      const source = /^SELECT '([srfc])'/.exec(call.sql)![1]!;
      expectBoundedPlan(f.db, call, seeks[source]);
    }
  });
});
