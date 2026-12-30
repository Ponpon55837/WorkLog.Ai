// Review F3: link rows inside the timeline stream, each under its older end, read under the page's own meter; totals
// inside the range; created Knowledge per Session outside the timeline.
import { describe, expect, it, vi } from "vitest";
import type { Completeness, TimelineLink, TimelineQuery, TimelineResult } from "../../packages/core/src/index.js";
import { ANCHORED_LINK_READS, LINK_READ_RANGES } from "../../packages/storage/src/query/link-candidates.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { capture, declaredOrder, explain } from "../helpers/query-plan.js";
import { copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

// These rules are about a spent meter, whatever the constant: at 1 the meter is the page's own limit, so small worlds
// reach it. link-candidate-limit.test.ts runs the real constant.
vi.mock("../../packages/storage/src/query/link-candidates.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  LINK_CANDIDATE_METER: 1,
}));

type Timeline = Extract<TimelineResult, { outcome: "timeline" }>;

const RANGE = { from: "2031-03-01", to: "2031-03-31", timeZone: "UTC" } as const;
const START = "2031-03-01T00:00:00.000Z";
const END = "2031-04-01T00:00:00.000Z";
const minute = (index: number) => new Date(Date.UTC(2031, 2, 2) + index * 60_000).toISOString();
/** The statements of the page's anchored link read. */
const ANCHORED = /CROSS JOIN session_links l\b/;

/** One tracked project with `count` Sessions a minute apart (index 0 the oldest), plus a second tracked project. */
function sessions(count: number) {
  const f = fixture();
  const project = f.project("main");
  const other = f.project("other");
  const template = f.db
    .prepare("SELECT * FROM sessions WHERE id = ?")
    .get(f.finalize(project, "template", { completedAt: "2030-01-01T00:00:00.000Z", files: [] })) as Record<
    string,
    unknown
  >;
  const add = copyRows(f.db, "sessions", template);
  const ids: string[] = [];
  f.db.exec("BEGIN");
  for (let index = 0; index < count; index += 1) {
    const id = `s-${String(index).padStart(5, "0")}`;
    add({ id, idempotency_key: id, completed_at: minute(index), started_at: null });
    ids.push(id);
  }
  f.db.exec("COMMIT");
  const insertLink = f.db.prepare(
    `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
     VALUES (?, ?, ?, ?, 'web', '2031-03-01T00:00:00.000Z')`,
  );
  let links = 0;
  const link = (from: string, to: string, relation: "related" | "continues" = "related") => {
    links += 1;
    insertLink.run(`l-${String(links).padStart(6, "0")}`, from, to, relation);
  };
  return { f, project, other, ids, add, link };
}

function nextOf(completeness: Completeness): string | undefined {
  return completeness.state === "partial" && "nextCursor" in completeness ? completeness.nextCursor : undefined;
}

function walk(f: Fixture, query: TimelineQuery, maxPages = 10_000) {
  const pages: Timeline[] = [];
  let cursor: string | undefined;
  do {
    const page = f.store.getTimeline({ ...RANGE, ...query, cursor });
    if (page.outcome !== "timeline") throw new Error(`Expected a timeline: ${page.outcome}`);
    pages.push(page);
    cursor = nextOf(page.completeness);
    if (cursor !== undefined && pages.length >= maxPages) throw new Error("The walk did not end.");
  } while (cursor);
  return pages;
}

const key = (link: TimelineLink) => `${link.sessionId}>${link.relatedSessionId}:${link.relation}`;

/** Every live link whose both ends are live Sessions of the stream (the read before F3, over the whole range). */
function linksOfRange(f: Fixture): string[] {
  const rows = f.db
    .prepare(
      `SELECT l.session_id, l.related_session_id, l.relation FROM session_links l
       JOIN sessions a ON a.id = l.session_id JOIN sessions b ON b.id = l.related_session_id
       JOIN projects pa ON pa.id = a.project_id JOIN projects pb ON pb.id = b.project_id
       WHERE l.removed_at IS NULL AND a.voided_at IS NULL AND b.voided_at IS NULL
         AND pa.status = 'tracked' AND pb.status = 'tracked'
         AND a.completed_at >= ? AND b.completed_at >= ? AND a.completed_at < ? AND b.completed_at < ?`,
    )
    .all(START, START, END, END) as Array<{
    session_id: string;
    related_session_id: string;
    relation: TimelineLink["relation"];
  }>;
  return rows
    .map((row) => key({ sessionId: row.session_id, relatedSessionId: row.related_session_id, relation: row.relation }))
    .sort();
}

/** Every Session of the stream over the whole range, in stream order (newest first). */
function sessionsOfRange(f: Fixture): string[] {
  return (
    f.db
      .prepare(
        `SELECT s.id FROM sessions s JOIN projects p ON p.id = s.project_id
         WHERE p.status = 'tracked' AND s.voided_at IS NULL AND s.completed_at >= ?
           AND COALESCE(s.started_at, s.completed_at) < ?
         ORDER BY s.completed_at DESC, s.walk_seq DESC`,
      )
      .all(START, END) as Array<{ id: string }>
  ).map((row) => row.id);
}

/** The executions of the anchored link read on one page. */
function anchoredExecutions(f: Fixture, query: TimelineQuery): number {
  const { totals } = withReadProbe(f.db, () => f.store.getTimeline({ ...RANGE, ...query }));
  return [...totals.bySql].reduce((sum, [sql, statement]) => sum + (ANCHORED.test(sql) ? statement.executions : 0), 0);
}

type Neighbours = "other-project" | "other-project-paused" | "after-range" | "older";

/**
 * A newest hub linked over all four link ranges to `size` Sessions the page passes over: in another project (the
 * query scoped to the hub's), in a paused project, completed after the range, or older than the hub (their rows, not
 * the hub's). With `eligibleLast`, the hub's last link is a row under it. A newer `top` Session alone on a page of
 * limit 1 gives the cursor page.
 */
function inflated(neighbours: Neighbours, size: number, eligibleLast: boolean) {
  const { f, project, other, add, link } = sessions(40);
  const hub = "hub-00000";
  f.db.exec("BEGIN");
  add({ id: hub, idempotency_key: hub, completed_at: minute(25_000), started_at: null });
  add({ id: "top-00000", idempotency_key: "top-00000", completed_at: minute(40_000), started_at: null });
  for (let index = 0; index < size; index += 1) {
    const id = `o-${String(index).padStart(5, "0")}`;
    const outside = neighbours === "other-project" || neighbours === "other-project-paused";
    const completed =
      neighbours === "after-range"
        ? "2031-04-05T00:00:00.000Z"
        : neighbours === "older"
          ? minute(100 + Math.floor(index / 10)) // the same days at every size: the totals answer one row per day
          : minute(30_000);
    add({
      id,
      idempotency_key: id,
      project_id: outside ? other.id : project.id,
      completed_at: completed,
      started_at: null,
    });
    const relation = (index >> 1) % 2 === 0 ? "related" : "continues";
    if (index % 2 === 0) link(hub, id, relation);
    else link(id, hub, relation);
  }
  if (eligibleLast) {
    add({ id: "e-00000", idempotency_key: "e-00000", completed_at: minute(26_000), started_at: null });
    link(hub, "e-00000");
  }
  f.db.exec("COMMIT");
  if (neighbours === "other-project-paused") f.store.updateProject(other.id, { status: "paused" });
  const query: TimelineQuery = neighbours === "other-project" ? { projectId: project.id, limit: 20 } : { limit: 20 };
  const summary = (page: TimelineResult) => {
    if (page.outcome !== "timeline") throw new Error("Expected a timeline.");
    const { completeness } = page;
    return {
      sessions: page.sessions.map((session) => session.id),
      links: page.links,
      state: completeness.state,
      reason: completeness.state === "partial" ? completeness.reason : undefined,
    };
  };
  const head = f.store.getTimeline({ ...RANGE, ...query, limit: 1 });
  if (head.outcome !== "timeline") throw new Error("Expected a timeline.");
  const cursor = nextOf(head.completeness);
  const probed = withReadProbe(f.db, () => f.store.getTimeline({ ...RANGE, ...query, cursor }));
  const { executions, rows, bytes } = probed.totals;
  return {
    f,
    query,
    first: summary(f.store.getTimeline({ ...RANGE, ...query })),
    cursorPage: { work: { executions, rows, bytes }, page: summary(probed.value) },
  };
}

/** The rows of a page in stream order as the API lists them: Sessions newest first, each followed by its link rows. */
function rowCount(page: Timeline): number {
  return page.sessions.length + page.knowledgeEvents.length + page.links.length;
}

describe("timeline link rows (review F3)", () => {
  it("lists a link once, on the page of its older end, both when the ends share a page and when they do not", () => {
    const { f, ids, link } = sessions(30);
    link(ids[29]!, ids[0]!); // ends on different pages at limit 10
    link(ids[3]!, ids[2]!, "continues"); // both ends on the last page
    const pages = walk(f, { limit: 10 });
    const all = pages.flatMap((page) => page.links.map(key));
    expect(all.sort()).toEqual(linksOfRange(f));
    const pageOf = (id: string) => pages.findIndex((page) => page.sessions.some((session) => session.id === id));
    expect(pages[pageOf(ids[0]!)]!.links.map(key)).toContain(
      key({ sessionId: ids[29]!, relatedSessionId: ids[0]!, relation: "related" }),
    );
    expect(pages[pageOf(ids[2]!)]!.links.map(key)).toContain(
      key({ sessionId: ids[3]!, relatedSessionId: ids[2]!, relation: "continues" }),
    );
    for (const page of pages) expect(rowCount(page)).toBeLessThanOrEqual(10);
  });

  it("lists a continues link whose parent completed after its child, under the child", () => {
    const { f, ids, link } = sessions(5);
    link(ids[1]!, ids[4]!, "continues"); // the older Session continues the newer one
    const links = walk(f, { limit: 2 }).flatMap((page) => page.links);
    expect(links).toEqual([{ sessionId: ids[1]!, relatedSessionId: ids[4]!, relation: "continues" }]);
  });

  it("reads at most `limit` candidates under a newest hub of 1,200 links and yields each link once over the walk", () => {
    const { f, ids, link } = sessions(1_201);
    const hub = ids[1_200]!;
    for (let index = 0; index < 1_200; index += 1) link(hub, ids[index]!);
    const calls = capture(f.db, ANCHORED, () => {
      const first = f.store.getTimeline({ ...RANGE, limit: 50 });
      if (first.outcome !== "timeline") throw new Error("Expected a timeline.");
      expect(first.sessions.map((session) => session.id)).toEqual([hub]);
      expect(first.links).toEqual([]);
      expect(first.completeness).toMatchObject({ state: "partial", reason: "work_budget" });
    });
    expect(calls).toHaveLength(LINK_READ_RANGES.all);
    const { totals } = withReadProbe(f.db, () => f.store.getTimeline({ ...RANGE, limit: 50 }));
    const candidateRows = [...totals.bySql].filter(([sql]) => ANCHORED.test(sql));
    // The meter's 50, one look-ahead row, and at most one head row in each other range.
    expect(candidateRows.reduce((sum, [, statement]) => sum + statement.rows, 0)).toBeLessThanOrEqual(
      50 + 1 + (LINK_READ_RANGES.all - 1),
    );
    const links = walk(f, { limit: 50 }).flatMap((page) => page.links.map(key));
    expect(links).toHaveLength(1_200);
    expect([...links].sort()).toEqual(linksOfRange(f));
  });

  it("walks past 1,200 candidates that all fail with empty, resumable pages that end", () => {
    const { f, ids, project, other, add, link } = sessions(4);
    const hub = ids[0]!;
    f.db.exec("BEGIN");
    for (let index = 0; index < 1_200; index += 1) {
      const id = `x-${String(index).padStart(5, "0")}`;
      const kind = index % 3;
      add({
        id,
        idempotency_key: id,
        project_id: kind === 0 ? other.id : project.id,
        completed_at: kind === 2 ? "2031-05-01T00:00:00.000Z" : minute(10 + index),
        started_at: null,
        voided_at: kind === 1 ? minute(10 + index) : null,
      });
      link(hub, id);
    }
    f.db.exec("COMMIT");
    // The other project is paused: its Sessions are no Sessions of the stream.
    f.store.updateProject(other.id, { status: "paused" });
    const pages = walk(f, { limit: 25 });
    expect(pages.flatMap((page) => page.links)).toEqual([]);
    expect(pages.some((page) => rowCount(page) === 0 && nextOf(page.completeness) !== undefined)).toBe(true);
    expect(pages.flatMap((page) => page.sessions.map((session) => session.id))).toEqual([...ids].reverse());
  });

  it("ends the page at a Session whose next valid link is not found yet: nothing later in the stream is emitted", () => {
    const { f, ids, link } = sessions(3_004);
    // x has 3,000 links to older Sessions (rows under those, not under x), then one from a newer Session (a row under x).
    const x = ids[3_002]!;
    for (let index = 0; index < 3_000; index += 1) link(x, ids[index]!, index % 2 === 0 ? "related" : "continues");
    link(ids[3_003]!, x);
    const first = f.store.getTimeline({ ...RANGE, limit: 5 });
    if (first.outcome !== "timeline") throw new Error("Expected a timeline.");
    expect(first.sessions.map((session) => session.id)).toEqual([ids[3_003], x]);
    expect(first.links).toEqual([]);
    expect(first.completeness).toMatchObject({ state: "partial", reason: "work_budget" });
    const pages = walk(f, { limit: 50 });
    expect(pages.flatMap((page) => page.sessions.map((session) => session.id))).toEqual([...ids].reverse());
    const links = pages.flatMap((page) => page.links.map(key));
    expect(links).toHaveLength(3_001);
    expect([...links].sort()).toEqual(linksOfRange(f));
  });

  it("moves on every page at limit 1 and never stalls", () => {
    const { f, ids, link } = sessions(3);
    link(ids[2]!, ids[0]!);
    link(ids[1]!, ids[0]!);
    const pages = walk(f, { limit: 1 }, 20);
    for (const page of pages) expect(rowCount(page)).toBeLessThanOrEqual(1);
    expect(pages.flatMap((page) => page.links.map(key)).sort()).toEqual(linksOfRange(f));
    expect(pages.flatMap((page) => page.sessions.map((session) => session.id))).toEqual([...ids].reverse());
  });

  it("drops the link rows of a cursor's Session that left the stream between pages", () => {
    const { f, ids, link } = sessions(3);
    link(ids[2]!, ids[1]!);
    link(ids[0]!, ids[1]!);
    const first = f.store.getTimeline({ ...RANGE, limit: 2 });
    if (first.outcome !== "timeline") throw new Error("Expected a timeline.");
    expect(first.sessions.map((session) => session.id)).toEqual([ids[2], ids[1]]);
    f.db.prepare("UPDATE sessions SET voided_at = completed_at WHERE id = ?").run(ids[1]!);
    const next = f.store.getTimeline({ ...RANGE, limit: 2, cursor: nextOf(first.completeness) });
    if (next.outcome !== "timeline") throw new Error("Expected a timeline.");
    expect(next.links).toEqual([]);
    expect(next.sessions.map((session) => session.id)).toEqual([ids[0]]);
  });

  it("keeps a page's rows within 2 x limit + partitions + fixed at degree 10 and 1,000", () => {
    const rowsAt = (degree: number) => {
      const { f, ids, link } = sessions(1_010);
      // The hub is on the first page, and every one of its links is a candidate there.
      const hub = ids[1_005]!;
      for (let index = 0; index < degree; index += 1) link(hub, ids[index]!);
      return withReadProbe(f.db, () => f.store.getTimeline({ ...RANGE, limit: 20 })).totals;
    };
    // Two tracked projects, four sources each; fixed: the database id and the first page's total rows. The totals'
    // exact counts read every Session of the range (`aggregatedRows`, the formula
    // of `timeline (month)` in scale-answer-costs.json); they do not depend on the links.
    const bound = 2 * 20 + 2 * 4 + 12;
    const few = rowsAt(10);
    const many = rowsAt(1_000);
    expect(few.rows).toBeLessThanOrEqual(bound);
    expect(many.rows).toBeLessThanOrEqual(bound);
    expect(many.aggregatedRows).toBe(few.aggregatedRows);
  });

  it("reads a page's links with four statements, each through its own relation-keyed index without a sort", () => {
    const { f, ids, link } = sessions(20);
    for (const id of ids.slice(1)) link(id, ids[0]!, "related");
    for (const id of ids.slice(2)) link(ids[1]!, id, "continues");
    const calls = capture(f.db, ANCHORED, () => void f.store.getTimeline({ ...RANGE, limit: 10 }));
    expect(calls).toHaveLength(LINK_READ_RANGES.all);
    expect(new Set(calls.map((call) => call.sql))).toEqual(new Set(ANCHORED_LINK_READS));
    const indexes = calls.map((call) => {
      const detail = explain(f.db, call);
      expect(detail.split("\n")[0]).toBe("SCAN a");
      expect(detail).not.toMatch(/TEMP B-TREE/);
      const used = detail.match(/idx_session_links_(from|to)_walk/g) ?? [];
      expect(used).toHaveLength(1);
      return used[0];
    });
    expect(new Set(indexes)).toEqual(new Set(["idx_session_links_from_walk", "idx_session_links_to_walk"]));
    for (const sql of ANCHORED_LINK_READS) {
      expect(declaredOrder(sql)).toBe("a.pos, l.walk_seq");
      expect(sql).toMatch(/ LIMIT \?$/);
    }
  });

  it("lists the same pages when SQLite reverses every order it was not asked for", () => {
    const { f, ids, link } = sessions(40);
    for (const id of ids.slice(1, 31)) link(id, ids[0]!);
    for (const id of ids.slice(5, 25)) link(ids[35]!, id, "continues");
    for (const id of ids.slice(10, 20)) link(id, ids[38]!, "related");
    const reference = walk(f, { limit: 7 });
    f.db.exec("PRAGMA reverse_unordered_selects = 1");
    try {
      expect(walk(f, { limit: 7 })).toEqual(reference);
    } finally {
      f.db.exec("PRAGMA reverse_unordered_selects = 0");
    }
  });
});

describe("timeline link reads per page (#659 scale goal 7)", () => {
  it("runs the link read four times on a page, however many Sessions it lists", () => {
    const measure = (count: number) => {
      const { f, ids, link } = sessions(count);
      for (let index = 1; index < count; index += 1) link(ids[index]!, ids[index - 1]!);
      const { totals } = withReadProbe(f.db, () => f.store.getTimeline({ ...RANGE, limit: 500 }));
      const anchored = [...totals.bySql].filter(([sql]) => ANCHORED.test(sql));
      const perSession = [...totals.bySql].filter(([sql]) => /WHERE l\.(session_id|related_session_id) = \?/.test(sql));
      // The database identity is read only to write a next-page cursor (#699 card 3c): once on the 400-Session page,
      // never on the 3-Session one, which ends complete. It is per page, not per Session, so it is left out here.
      const identity = [...totals.bySql].filter(([sql]) =>
        /SELECT database_id AS databaseId FROM change_revisions/.test(sql),
      );
      return {
        executions: totals.executions - identity.reduce((sum, [, statement]) => sum + statement.executions, 0),
        anchored: anchored.reduce((sum, [, statement]) => sum + statement.executions, 0),
        perSession: perSession.length,
      };
    };
    const small = measure(3);
    const large = measure(400);
    expect(small).toEqual({ executions: large.executions, anchored: LINK_READ_RANGES.all, perSession: 0 });
    expect(large.anchored).toBe(LINK_READ_RANGES.all);
  });

  it("runs it eight times on a page whose cursor is inside a Session's links, at any page size", () => {
    for (const count of [40, 400]) {
      const { f, ids, link } = sessions(count);
      // The oldest Session has 30 rows under it: pages end inside them.
      for (const id of ids.slice(1, 31)) link(id, ids[0]!);
      let cursor: string | undefined;
      const executions = new Set<number>();
      do {
        executions.add(anchoredExecutions(f, { limit: 10, cursor }));
        const page = f.store.getTimeline({ ...RANGE, limit: 10, cursor });
        if (page.outcome !== "timeline") throw new Error("Expected a timeline.");
        cursor = nextOf(page.completeness);
      } while (cursor);
      expect([...executions].sort()).toEqual([LINK_READ_RANGES.all, 2 * LINK_READ_RANGES.all]);
    }
  });

  it("does not read links on a page without Sessions", () => {
    const { f, project } = sessions(0);
    const recorded = f.store.recordKnowledge(
      {
        projectRoot: project.root,
        idempotencyKey: "template",
        kind: "gotcha",
        title: "Template",
        body: "Template body.",
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    const add = copyRows(
      f.db,
      "knowledge",
      f.db.prepare("SELECT * FROM knowledge WHERE id = ?").get(recorded.knowledge.id) as Record<string, unknown>,
    );
    for (let index = 0; index < 3; index += 1)
      add({ id: `k-${index}`, idempotency_key: `k-${index}`, created_at: minute(index), updated_at: minute(index) });
    const page = f.store.getTimeline({ ...RANGE, limit: 10 });
    if (page.outcome !== "timeline") throw new Error("Expected a timeline.");
    expect(page.knowledgeEvents).toHaveLength(3);
    expect(anchoredExecutions(f, { limit: 10 })).toBe(0);
  });

  // Pages that only pass over candidates are empty `work_budget` pages, so the page count grows with the neighbours:
  // that is the registered meter behaviour P2-7 (b) removes, and the page count is not asserted.
  describe.each(["other-project", "other-project-paused", "after-range", "older"] as const)(
    "with a fixed page size under a hub of neighbours %s",
    (neighbours) => {
      it.each([false, true])("does no more work at 3,000 than at 300 (eligible last link: %s)", (eligibleLast) => {
        const small = inflated(neighbours, 300, eligibleLast);
        const large = inflated(neighbours, 3_000, eligibleLast);
        expect(large.cursorPage).toEqual(small.cursorPage);
        expect(large.first).toEqual(small.first);
        if (neighbours === "other-project") return;
        for (const world of [small, large]) {
          const pages = walk(world.f, world.query);
          for (const page of pages) expect(rowCount(page)).toBeLessThanOrEqual(20);
          expect(pages.flatMap((page) => page.sessions.map((session) => session.id))).toEqual(sessionsOfRange(world.f));
          expect(pages.flatMap((page) => page.links.map(key)).sort()).toEqual(linksOfRange(world.f));
        }
      });
    },
  );
});

describe("timeline totals inside the range (review F3)", () => {
  it("counts a Session that started in the range and completed after it apart, and keeps the days to `to`", () => {
    const { f, ids, add } = sessions(3);
    add({ id: "late", idempotency_key: "late", started_at: minute(5), completed_at: "2031-04-03T00:00:00.000Z" });
    const result = f.store.getTimeline({ ...RANGE, limit: 50 });
    if (result.outcome !== "timeline") throw new Error("Expected a timeline.");
    expect(result.sessions.map((session) => session.id)).toEqual(["late", ...[...ids].reverse()]);
    expect(result.totals!.completedAfterRange).toEqual({ sessions: 1, passed: 1, failed: 0, partial: 0 });
    expect(result.totals!.days.every((day) => day.date <= RANGE.to)).toBe(true);
    const sum = result.totals!.days.reduce((total, day) => total + day.sessions, 0);
    expect(sum + result.totals!.completedAfterRange.sessions).toBe(result.sessions.length);
  });
});

describe("countKnowledgeBySession (review F3)", () => {
  it("counts Knowledge from a Session whenever it was created, by a seek per ID", () => {
    const { f, project, ids } = sessions(3);
    const template = f.store.recordKnowledge(
      {
        projectRoot: project.root,
        idempotencyKey: "template",
        kind: "gotcha",
        title: "Template",
        body: "Template body.",
      },
      "agent",
    );
    if (template.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    const row = f.db.prepare("SELECT * FROM knowledge WHERE id = ?").get(template.knowledge.id) as Record<
      string,
      unknown
    >;
    const add = copyRows(f.db, "knowledge", row);
    add({ id: "k-1", idempotency_key: "k-1", session_id: ids[0], created_at: "2035-01-01T00:00:00.000Z" });
    add({ id: "k-2", idempotency_key: "k-2", session_id: ids[0], created_at: minute(1) });
    add({ id: "k-3", idempotency_key: "k-3", session_id: ids[1], created_at: minute(2) });
    expect(f.store.countKnowledgeBySession([ids[0]!, ids[1]!, ids[2]!])).toEqual({ [ids[0]!]: 2, [ids[1]!]: 1 });
    expect(f.store.countKnowledgeBySession([])).toEqual({});
    const calls = capture(f.db, /GROUP BY k\.session_id/, () => void f.store.countKnowledgeBySession([ids[0]!]));
    expect(explain(f.db, calls[0]!)).toMatch(/SEARCH k USING (COVERING )?INDEX idx_knowledge_session_updated/);
  });
});
