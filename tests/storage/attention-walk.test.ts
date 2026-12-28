import { afterAll, describe, expect, it } from "vitest";
import {
  ATTENTION_KINDS,
  isAttentionItemGroup,
  type AttentionEntry,
  type AttentionKind,
  type AttentionPage,
  type AttentionQuery,
} from "../../packages/core/src/index.js";
import { seenRevisionOf } from "../../packages/storage/src/attention-facts.js";
import { ATTENTION_STREAMS } from "../../packages/storage/src/attention-streams.js";
import { AttentionWalk } from "../../packages/storage/src/attention-walk.js";
import { KnowledgeDoubtReader } from "../../packages/storage/src/knowledge-doubt.js";
import { vmStepsAvailable, withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import {
  AttentionTruth,
  AttentionWorld,
  groupedTruth,
  instant,
  isPutAway,
  settleAttention,
  type TrueEntry,
} from "../helpers/attention-world.js";
import { withholdStaleness } from "../helpers/staleness-pending.js";
import { expectOpenSessions } from "../helpers/open-sessions.js";
import { nextAttentionCursor, shownReminders } from "../helpers/attention-pages.js";

const HISTORIES = Number(process.env.ATTENTION_HISTORIES ?? 40);
const SEED = Number(process.env.ATTENTION_SEED ?? 1);

const store = new WorkIntelligenceStore(":memory:");
const db = store.databaseHandle;
afterAll(() => store.close());
const pages = () => store["knowledgePages"].remindersById();
const truth = new AttentionTruth(db, pages);

const ids = (items: readonly { id: string }[]) => items.map(({ id }) => id);
const countOf = (entry: AttentionEntry) => (isAttentionItemGroup(entry) ? entry.count : 1);
const asTrue = (entry: AttentionEntry): TrueEntry => ({
  id: entry.id,
  count: countOf(entry),
  at: entry.updatedAt,
  members: ids(shownReminders([entry])),
});

const dataRevision = () => Number(truth.all("SELECT data_revision AS at FROM change_revisions")[0]!.at);

function walkAt(world: AttentionWorld, examine = 5_000): AttentionWalk {
  const doubt = new KnowledgeDoubtReader(db);
  return new AttentionWalk(
    db,
    { doubt, pages, explainFailure: (error) => error },
    { examine, now: () => instant(world.now) },
  );
}

function pageOf(walk: AttentionWalk, query: AttentionQuery): AttentionPage {
  const page = walk.page(query);
  if ("outcome" in page) throw new Error(page.reason);
  return page;
}

/** Every page joined, with what the first said of them all. `between` runs after a page that is not the last. */
function walkAll(walk: AttentionWalk, query: AttentionQuery, between?: () => void) {
  const items: AttentionEntry[] = [];
  let first: AttentionPage | undefined;
  for (let cursor: string | undefined, count = 0; count < 10_000; count += 1) {
    const page = pageOf(walk, { ...query, cursor });
    first ??= page;
    expect(page.items.length).toBeLessThanOrEqual(query.limit ?? 20);
    items.push(...page.items);
    cursor = nextAttentionCursor(page);
    if (cursor === undefined) return { items, first, pages: count + 1 };
    between?.();
  }
  throw new Error("The walk does not end.");
}

/** `count` waiting decisions named d1, d2, … in the order of the list, `each` to a Session, all of one instant. */
function manyDecisions(projectId: string, count: number, each: number): void {
  const sessions = Math.ceil(count / each);
  db.prepare(
    `WITH RECURSIVE g(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM g WHERE i < ?1)
     INSERT INTO sessions (id, project_id, idempotency_key, title, summary, status, completed_at, created_at,
       changed_files_confirmed, verification_json)
     SELECT 's' || i, ?2, 's' || i, 't', 's', 'finalized', ?3, ?3, 1, '{}' FROM g`,
  ).run(sessions, projectId, instant(1));
  db.prepare(
    `WITH RECURSIVE g(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM g WHERE i < ?1), n(sessions, each) AS (SELECT CAST(?2 AS INTEGER), CAST(?3 AS INTEGER))
     INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status)
     SELECT 'd' || i, 's' || (sessions - (i - 1) / each), ?4, (i - 1) % each, 'd', 'agent_autonomous', 'pending'
     FROM g, n`,
  ).run(count, sessions, each, projectId);
}

function expectList(world: AttentionWorld, label: string) {
  const now = instant(world.now);
  const stored = truth.choices();
  const projects = truth.all("SELECT id FROM projects WHERE status = 'tracked'").map(({ id }) => String(id));
  const query: AttentionQuery = {
    limit: world.pick([1, 2, 3, 7, 20]),
    ...(world.chance(0.3) && projects.length > 0 ? { projectId: world.pick(projects) } : {}),
    ...(world.chance(0.3) ? { kind: world.pick(ATTENTION_KINDS) } : {}),
  };
  const rows = truth
    .rows()
    .filter((row) => !query.kind || row.kind === query.kind)
    .filter((row) => !query.projectId || row.projectId === query.projectId);
  const visible = rows.filter((row) => !isPutAway(row, stored.get(row.id), now));
  const away = rows
    .filter((row) => isPutAway(row, stored.get(row.id), now))
    .map(({ id }) => ({ id, at: String(stored.get(id)!.updated_at), seq: Number(stored.get(id)!.walk_seq) }))
    .sort((a, b) => (a.at === b.at ? b.seq - a.seq : a.at > b.at ? -1 : 1));
  const walk = walkAt(world, world.pick([1, 3, 10, 5_000]));
  const listed = walkAll(walk, query);
  const single = (row: (typeof visible)[number]) => ({ id: row.id, count: 1, at: row.at, members: [row.id] });
  const expected = query.projectId && query.kind ? visible.map(single) : groupedTruth(visible);
  expect(listed.items.map(asTrue), `${label}: the list`).toEqual(expected);
  expect(new Set(ids(listed.items)).size, `${label}: every row once`).toBe(listed.items.length);
  expect(
    listed.items.reduce((sum, entry) => sum + countOf(entry), 0),
    `${label}: the counts make the total`,
  ).toBe(listed.first.total);
  expect(ids(walkAll(walk, { ...query, view: "suppressed" }).items), `${label}: what is put away`).toEqual(ids(away));
  const { total, suppressedCount, groups } = listed.first;
  expect({ total, suppressedCount }, `${label}: the totals`).toEqual({
    total: visible.length,
    suppressedCount: away.length,
  });
  for (const { kind, total: ofKind } of groups)
    expect(ofKind, `${label}: the total of ${kind}`).toBe(visible.filter((row) => row.kind === kind).length);
  return {
    visible,
    away,
    grouped: listed.items.filter(isAttentionItemGroup).length,
    preparing: groups.some(({ state }) => state === "pending"),
    kinds: rows.map(({ kind }) => kind),
  };
}

describe("the waiting list read page by page", () => {
  it(`lists what the facts say, over ${HISTORIES} random histories`, { timeout: 115_000 }, () => {
    const seen = { visible: 0, away: 0, grouped: 0, preparing: 0, checks: 0 };
    const kinds = new Map<string, number>();
    for (let seed = SEED; seed < SEED + HISTORIES; seed += 1) {
      const world = new AttentionWorld(db, truth, seed);
      for (let projects = world.pick([1, 2, 4]); projects > 0; projects -= 1) world.project();
      for (let step = 1; step <= 60; step += 1) {
        world.step();
        if (step % 12 !== 0) continue;
        const label = `seed ${seed} step ${step}`;
        settleAttention(db);
        expectOpenSessions(db, label);
        const found = expectList(world, label);
        seen.visible += found.visible.length;
        seen.away += found.away.length;
        seen.grouped += found.grouped;
        seen.preparing += Number(found.preparing);
        seen.checks += 1;
        for (const kind of found.kinds) kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
      }
    }
    console.log(`${HISTORIES} histories from ${SEED}: ${JSON.stringify({ ...seen, ...Object.fromEntries(kinds) })}`);
    expect(seen.away).toBeGreaterThan(0);
    expect(seen.grouped).toBeGreaterThan(0);
    // What is stored of the paths and what stands in for it while it lacks some.
    expect(seen.preparing).toBeGreaterThan(0);
    expect(seen.preparing).toBeLessThan(seen.checks);
    expect(new Set(kinds.keys())).toEqual(new Set(ATTENTION_KINDS));
  });

  it(
    "refuses the next page exactly when something was written, and lists all once from the start",
    {
      timeout: 115_000,
    },
    () => {
      const found = { refused: 0, continued: 0 };
      for (let seed = SEED; seed < SEED + HISTORIES; seed += 1) {
        const world = new AttentionWorld(db, truth, seed + 1_000_000);
        world.project();
        world.project();
        for (let step = 0; step < 35; step += 1) world.step();
        settleAttention(db);
        const walk = walkAt(world);
        const cursor = nextAttentionCursor(pageOf(walk, { limit: 1 }));
        if (cursor === undefined) continue;
        const before = dataRevision();
        world.step();
        settleAttention(db);
        const next = walk.page({ limit: 1, cursor });
        if (dataRevision() === before) {
          found.continued += 1;
          expect(next, `seed ${seed}`).toHaveProperty("items");
        } else {
          found.refused += 1;
          expect(next, `seed ${seed}`).toEqual({ outcome: "invalid_cursor", reason: "data_changed" });
        }
        expectList(world, `seed ${seed}`);
      }
      expect(found.refused).toBeGreaterThan(0);
      expect(found.continued).toBeGreaterThan(0);
    },
  );

  it("shows a snoozed reminder at the moment its time is up, and never in the middle of a walk", () => {
    const world = new AttentionWorld(db, truth, 7);
    const project = world.project();
    for (let i = 0; i < 6; i += 1) world.session(project, { at: instant(i), decisions: 1, items: 0, missing: false });
    const oldest = truth.rows().at(-1)!;
    world.choose(oldest, "snoozed", instant(900), world.now + 1, seenRevisionOf(oldest.facts));
    settleAttention(db);
    const walk = walkAt(world);
    const query = { projectId: project, kind: "decision" } as const;
    const first = pageOf(walk, { ...query, limit: 2 });
    const cursor = nextAttentionCursor(first);
    world.now += 1;
    expect(pageOf(walk, { ...query, cursor }).items).toHaveLength(3);
    expect(ids(walkAll(walk, query).items)).toContain(oldest.id);
  });

  it.each(["visible", "suppressed"] as const)(
    "leaves out of every later page of the %s list what its first page could not read, and names it",
    (view) => {
      const world = new AttentionWorld(db, truth, 13);
      const project = world.project();
      for (const of of [project, world.project(), world.project()])
        world.session(of, { at: instant(1), decisions: 1, items: 0, missing: false });
      // Older than the decisions, so it would be listed after the first page.
      world.request("synthesis", project, "pending", instant(0));
      settleAttention(db);
      if (view === "suppressed")
        for (const [index, row] of [...truth.rows()].reverse().entries())
          world.choose(row, "hidden", instant(900 + index), 0, seenRevisionOf(row.facts));
      const walk = walkAt(world);

      const first = walk.page({ view, limit: 1 }, ["synthesis"]);
      if ("outcome" in first) throw new Error(first.reason);
      let cursor = nextAttentionCursor(first);
      const later: AttentionPage[] = [];
      while (cursor !== undefined) {
        later.push(pageOf(walk, { view, limit: 1, cursor }));
        cursor = nextAttentionCursor(later.at(-1)!);
      }

      expect(later.length).toBeGreaterThan(0);
      for (const page of later) expect(page.groups).toContainEqual({ kind: "synthesis", state: "failed" });
      expect([first, ...later].flatMap(({ items }) => items.map(({ kind }) => kind))).toEqual([
        "decision",
        "decision",
        "decision",
      ]);
    },
  );

  it("goes on with each of several walks of one moment as if it were the only one", () => {
    const world = new AttentionWorld(db, truth, 17);
    const [a, b] = [world.project(), world.project()];
    for (const project of [a, b, a, b, a, b]) world.session(project, { decisions: 1, items: 1, missing: false });
    // Older than the decisions, so they would be listed after the first page.
    for (const project of [a, b]) world.request("synthesis", project, "pending", instant(0));
    const rows = truth.rows();
    for (const [index, project] of [a, b].entries())
      for (const kind of ["decision", "synthesis"]) {
        const row = rows.find((candidate) => candidate.kind === kind && candidate.projectId === project)!;
        world.choose(row, "hidden", instant(900 + index), 0, seenRevisionOf(row.facts));
      }
    settleAttention(db);
    const walk = walkAt(world);
    const walks: Array<[AttentionQuery, AttentionKind[]]> = [
      [{}, []],
      [{ projectId: a }, []],
      [{ projectId: b }, []],
      [{ kind: "decision" }, []],
      [{}, ["synthesis"]],
    ];
    const next = walks.map(([query, leftOut]) => {
      const page = walk.page({ ...query, limit: 1 }, leftOut);
      if ("outcome" in page) throw new Error(page.reason);
      return { ...query, limit: 20, cursor: nextAttentionCursor(page)! };
    });
    // Each after every other one, so that none finds what was kept of its own.
    for (const query of [...next, ...[...next].reverse()])
      for (const other of next) {
        pageOf(walk, other);
        expect(pageOf(walk, query)).toEqual(pageOf(walkAt(world), query));
      }
  });

  it("uses nothing it kept once a kind is prepared again, though nothing was written", () => {
    const world = new AttentionWorld(db, truth, 18);
    const project = world.project();
    for (let i = 0; i < 3; i += 1) world.knowledge(project);
    db.exec(`UPDATE knowledge SET applies_to_json = '["src/a.ts"]'`);
    for (const minute of [10, 11])
      world.session(project, { at: instant(minute), decisions: 1, items: 1, missing: false, files: ["src/a.ts"] });
    settleAttention(db);
    const hidden = truth.rows().find(({ reason }) => reason === "stale")!;
    world.choose(hidden, "hidden", instant(900), 0, seenRevisionOf(hidden.facts));
    settleAttention(db);
    const walk = walkAt(world);
    const query = { limit: 1 };
    const first = pageOf(walk, query);
    expect(first).toMatchObject({ total: 5, suppressedCount: 1 });

    const restore = withholdStaleness(db);
    try {
      const again = pageOf(walk, query);
      expect(again).toEqual(pageOf(walkAt(world), query));
      expect(again).toMatchObject({ total: 3, suppressedCount: 0 });
      const cursor = nextAttentionCursor(first);
      expect(pageOf(walk, { ...query, cursor })).toEqual(pageOf(walkAt(world), { ...query, cursor }));
    } finally {
      restore();
    }
    expect(pageOf(walk, query)).toEqual(first);
  });

  it("goes on past everything that is put away, page by page, and lists what is behind it", () => {
    const world = new AttentionWorld(db, truth, 11);
    const query = { projectId: world.project(), kind: "decision" } as const;
    manyDecisions(query.projectId, 5_003, 1);
    // The three oldest stay.
    db.prepare(
      `INSERT INTO attention_preferences
         (id, project_id, kind, source_id, source_revision, state, revision, updated_at)
       SELECT 'a' || d.id, d.project_id, 'decision', d.id, ?, 'hidden', 1, ? FROM session_decisions d
       WHERE CAST(substr(d.id, 2) AS INTEGER) <= 5000`,
    ).run(seenRevisionOf({ own: [], related: [] }), instant(900));
    settleAttention(db);
    const walk = walkAt(world);
    const first = pageOf(walk, { ...query, limit: 20 });
    expect(first.items).toEqual([]);
    expect(first).toMatchObject({ total: 3, suppressedCount: 5_000 });
    expect(first.completeness).toMatchObject({ state: "partial", reason: "work_budget" });
    const { items, pages: read } = walkAll(walk, { ...query, limit: 20 });
    expect(shownReminders(items).map(({ sourceId }) => sourceId)).toEqual(["d5001", "d5002", "d5003"]);
    expect(read).toBe(2);
    // As a group they are one row, placed and counted by what stays.
    const grouped = pageOf(walk, { limit: 20 });
    expect(grouped).toMatchObject({ total: 3, completeness: { state: "complete" }, items: [{ count: 3 }] });
    expect(shownReminders(grouped.items).map(({ sourceId }) => sourceId)).toEqual(["d5001", "d5002", "d5003"]);
    expect(walkAll(walk, { limit: 50, view: "suppressed" }).items).toHaveLength(5_000);
  });

  it("reads for one kind only what is put away of it, however much is of others", () => {
    const measured = [10, 1_000].map((others) => {
      const world = new AttentionWorld(db, truth, 17);
      const projectId = world.project();
      world.project();
      manyDecisions(projectId, others, 1);
      const seen = seenRevisionOf({ own: [], related: [] });
      db.prepare(
        `INSERT INTO attention_preferences
           (id, project_id, kind, source_id, source_revision, state, revision, updated_at)
         SELECT 'a' || id, project_id, 'decision', id, ?, 'hidden', 1, ? FROM session_decisions`,
      ).run(seen, instant(900));
      settleAttention(db);
      return [{ projectId }, {}].map((scope) => {
        const { value, totals } = withReadProbe(db, () => pageOf(walkAt(world), { ...scope, kind: "metadata" }));
        expect(value).toMatchObject({ items: [], total: 0, suppressedCount: 0 });
        return { rows: totals.rows, steps: totals.vmSteps };
      });
    });
    expect(measured[1]).toEqual(measured[0]);
  });

  it("lists what is put away of one kind by when it was put away, newest first", () => {
    const world = new AttentionWorld(db, truth, 18);
    const query = { projectId: world.project(), kind: "decision", view: "suppressed", limit: 2 } as const;
    manyDecisions(query.projectId, 5, 1);
    settleAttention(db);
    const rows = new Map(truth.rows().map((row) => [row.sourceId, row]));
    const newestFirst = ["d3", "d1", "d5", "d2", "d4"];
    for (const [index, id] of newestFirst.toReversed().entries()) {
      const row = rows.get(id)!;
      world.choose(row, "hidden", instant(900 + index), 0, seenRevisionOf(row.facts));
    }

    const { items } = walkAll(walkAt(world), query);

    expect(shownReminders(items).map(({ sourceId }) => sourceId)).toEqual(newestFirst);
  });

  it("lists 4,000 decisions of one millisecond once each, at the same work per page wherever it stands", () => {
    const world = new AttentionWorld(db, truth, 12);
    const query = { projectId: world.project(), kind: "decision" } as const;
    manyDecisions(query.projectId, 4_000, 4);
    const walk = walkAt(world);
    const work: number[] = [];
    const seen: string[] = [];
    for (let cursor: string | undefined; ;) {
      const { value: page, totals } = withReadProbe(db, () => pageOf(walk, { ...query, limit: 50, cursor }));
      seen.push(...ids(page.items));
      if (cursor !== undefined) work.push(totals.vmSteps!);
      cursor = nextAttentionCursor(page);
      if (cursor === undefined) break;
    }
    expect(seen).toEqual(truth.rows().map(({ id }) => id));
    expect(seen).toHaveLength(4_000);
    if (vmStepsAvailable()) expect(Math.max(...work)).toBeLessThanOrEqual(work[0]! * 1.1);
  });

  it("merges 200 projects in the order of the list", () => {
    const world = new AttentionWorld(db, truth, 13);
    for (let i = 0; i < 200; i += 1) world.session(world.project(), { items: 1 });
    settleAttention(db);
    const { items } = walkAll(walkAt(world), { limit: 50 });
    expect(items.map(asTrue)).toEqual(groupedTruth(truth.rows()));
    expect(new Set(items.map(({ projectId }) => projectId)).size).toBe(200);
  });

  it("lists no more of a project that is paused between two pages, and all of the others", () => {
    const world = new AttentionWorld(db, truth, 14);
    const [paused, kept] = [world.project(), world.project()];
    for (let i = 0; i < 8; i += 1)
      world.session(i % 2 ? paused : kept, { at: instant(i), decisions: 1, items: 1, missing: false });
    const walk = walkAt(world);
    const cursor = nextAttentionCursor(pageOf(walk, { limit: 1 }));
    db.prepare("UPDATE projects SET status = 'paused' WHERE id = ?").run(paused);
    expect(walk.page({ limit: 1, cursor })).toEqual({ outcome: "invalid_cursor", reason: "data_changed" });
    const { items } = walkAll(walk, { limit: 1 });
    expect(items.map((entry) => [entry.kind, entry.projectId, countOf(entry)])).toEqual([
      ["decision", kept, 4],
      ["outstanding", kept, 1],
    ]);
  });

  it("lists the other kinds and names the one that cannot be read", () => {
    const other = new WorkIntelligenceStore(":memory:");
    try {
      const facts = new AttentionTruth(other.databaseHandle, () => other["knowledgePages"].remindersById());
      const world = new AttentionWorld(other.databaseHandle, facts, 8);
      world.session(world.project(), { decisions: 2, items: 1, missing: true });
      settleAttention(other.databaseHandle);
      other.databaseHandle.exec("DROP TABLE knowledge_page_state");
      const doubt = new KnowledgeDoubtReader(other.databaseHandle);
      const walk = new AttentionWalk(other.databaseHandle, {
        doubt,
        pages: () => other["knowledgePages"].remindersById(),
        explainFailure: (error) => error,
      });
      const page = pageOf(walk, {});
      expect(page.items.map(({ kind }) => kind)).toEqual(["decision", "metadata", "outstanding"]);
      expect(page.groups.filter(({ state }) => state !== "complete")).toEqual([
        { kind: "knowledge_page", state: "failed" },
      ]);
      expect(page).toMatchObject({ total: 4, suppressedCount: 0 });
    } finally {
      other.close();
    }
  });

  it("counts a rule once, for its fork before its doubt, and each doubted rule of a branch besides", () => {
    const world = new AttentionWorld(db, truth, 16);
    const project = world.project();
    world.session(project, { decisions: 0, items: 0, missing: false });
    const session = truth.all("SELECT id FROM sessions")[0]!.id;
    const replaced = world.knowledge(project);
    const first = world.knowledge(project, replaced);
    const second = world.knowledge(project, replaced);
    const walk = walkAt(world);
    const waiting = () => {
      settleAttention(db);
      const page = pageOf(walk, { projectId: project, kind: "knowledge" });
      const byId = (a: string[], b: string[]) => (a[0]! < b[0]! ? -1 : 1);
      expect(page.items.map(({ id }) => id)).toEqual(truth.rows().map(({ id }) => id));
      return {
        total: page.total,
        items: shownReminders(page.items)
          .map(({ sourceId, reason }) => [sourceId, reason])
          .sort(byId),
      };
    };
    // One to decide: the rule that was replaced twice.
    db.exec("UPDATE knowledge SET applies_to_json = '[]'");
    expect(waiting()).toEqual({ total: 1, items: [[replaced, "forked"]] });
    // Its own doubt adds nothing: both would be one reminder with one choice.
    world.contradict(replaced, project, session);
    expect(waiting()).toEqual({ total: 1, items: [[replaced, "forked"]] });
    // A rule of a branch is another rule.
    world.contradict(first, project, session);
    expect(waiting()).toEqual({
      total: 2,
      items: [
        [replaced, "forked"],
        [first, "review"],
      ].sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
    });
    // The fork is settled when one branch is left, and the doubt that stood behind it shows.
    db.prepare("UPDATE knowledge SET status = 'archived' WHERE id = ?").run(second);
    expect(waiting()).toEqual({
      total: 2,
      items: [
        [replaced, "review"],
        [first, "review"],
      ].sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
    });
  });

  it("has one stream per kind and reason, and refuses the cursor of another list", () => {
    expect(new Set(ATTENTION_STREAMS.map(({ kind, reason }) => `${kind} ${reason}`)).size).toBe(
      ATTENTION_STREAMS.length,
    );
    const world = new AttentionWorld(db, truth, 15);
    world.session(world.project(), { decisions: 3, items: 1, missing: false });
    const walk = walkAt(world);
    const page = pageOf(walk, { limit: 1 });
    const cursor = nextAttentionCursor(page);
    expect(walk.page({ kind: "decision", cursor })).toEqual({ outcome: "invalid_cursor", reason: "other_query" });
    expect(walk.page({ view: "suppressed", cursor })).toMatchObject({ outcome: "invalid_cursor" });
  });
});
