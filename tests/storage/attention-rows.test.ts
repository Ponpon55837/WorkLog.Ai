// The first rows of the waiting list at once (#659): rows(N) = list[0..N), of any list, whatever is put away.
import { afterAll, describe, expect, it } from "vitest";
import {
  ATTENTION_KINDS,
  ATTENTION_ROW_LIMIT,
  type AttentionPage,
  type AttentionQuery,
} from "../../packages/core/src/index.js";
import { seenRevisionOf } from "../../packages/storage/src/attention-facts.js";
import { AttentionWalk } from "../../packages/storage/src/attention-walk.js";
import { KnowledgeDoubtReader } from "../../packages/storage/src/knowledge-doubt.js";
import { laterChanges } from "../../packages/storage/src/knowledge-staleness.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { nextAttentionCursor, shownReminders } from "../helpers/attention-pages.js";
import { AttentionTruth, AttentionWorld, instant, settleAttention, type TrueRow } from "../helpers/attention-world.js";

const HISTORIES = Number(process.env.ATTENTION_HISTORIES ?? 40);
const SEED = Number(process.env.ATTENTION_SEED ?? 1);

const store = new WorkIntelligenceStore(":memory:");
const db = store.databaseHandle;
afterAll(() => store.close());
const pages = () => store["knowledgePages"].remindersById();
const truth = new AttentionTruth(db, pages);
const explainFailure = (error: unknown) => error;

type Scope = Pick<AttentionQuery, "projectId" | "kind" | "view">;

/** Nothing is kept from one request to the next, so no answer can lean on another. */
function read(world: AttentionWorld, query: AttentionQuery): AttentionPage {
  const doubt = new KnowledgeDoubtReader(db);
  const page = new AttentionWalk(
    db,
    { doubt, pages, explainFailure },
    { examine: 5_000, now: () => instant(world.now) },
  ).page(query);
  if ("outcome" in page) throw new Error(page.reason);
  return page;
}

/** The whole list as its pages of `limit` join to it. */
function paged(world: AttentionWorld, scope: Scope, limit: number) {
  const items: AttentionPage["items"] = [];
  let cursor: string | undefined;
  do {
    const page = read(world, { ...scope, limit, cursor });
    items.push(...page.items);
    cursor = nextAttentionCursor(page);
  } while (cursor !== undefined);
  return items;
}

function expectPrefixes(world: AttentionWorld, scope: Scope, label: string): number {
  const all = read(world, { ...scope, rows: ATTENTION_ROW_LIMIT });
  const size = all.items.length;
  expect(nextAttentionCursor(all), `${label}: all of it`).toBeUndefined();
  expect(all.items, `${label}: the pages joined`).toEqual(paged(world, scope, world.pick([1, 3, 50])));
  for (const rows of new Set([1, 2, 7, 50, size - 1, size, size + 1])) {
    if (rows < 1) continue;
    const page = read(world, { ...scope, rows });
    const { items, completeness, ...counted } = page;
    const { items: list, completeness: whole, ...totals } = all;
    expect(items, `${label}: the first ${rows} of ${size}`).toEqual(list.slice(0, rows));
    expect(counted, `${label}: the totals beside ${rows}`).toEqual(totals);
    expect(nextAttentionCursor(page) !== undefined, `${label}: more than ${rows} of ${size}`).toBe(size > rows);
    if (size <= rows) expect(completeness).toEqual(whole);
  }
  return size;
}

/** `count` rows in the list: a Session of each project with one waiting decision, all of one millisecond. */
function oneRowEach(world: AttentionWorld, count: number): void {
  for (let i = 0; i < count; i += 1)
    world.session(world.project(), { at: instant(1), decisions: 1, items: 0, missing: false });
  settleAttention(db);
}

function tracked(projectId: string): boolean {
  return truth.all("SELECT 1 FROM projects WHERE id = ? AND status = 'tracked'", projectId).length > 0;
}

function putAway(world: AttentionWorld, row: TrueRow): void {
  world.choose(row, "hidden", instant(900), 0, seenRevisionOf(row.facts));
}

describe("the first rows of the waiting list", () => {
  it(`are those of the whole list, over ${HISTORIES} random histories`, { timeout: 115_000 }, () => {
    const seen = { lists: 0, rows: 0, longest: 0 };
    for (let seed = SEED; seed < SEED + HISTORIES; seed += 1) {
      const world = new AttentionWorld(db, truth, seed + 2_000_000);
      const projects = Array.from({ length: world.pick([1, 3, 9]) }, () => world.project());
      if (world.chance(0.2)) oneRowEach(world, 55);
      for (let step = 0; step < 60; step += 1) world.step();
      settleAttention(db);
      const asked: Scope[] = [
        {},
        { kind: world.pick(ATTENTION_KINDS) },
        { projectId: world.pick(projects) },
        { projectId: world.pick(projects), kind: "decision" },
        { view: "suppressed" },
      ];
      for (const scope of asked.filter(({ projectId }) => projectId === undefined || tracked(projectId))) {
        const size = expectPrefixes(world, scope, `seed ${seed} ${JSON.stringify(scope)}`);
        seen.lists += 1;
        seen.rows += size;
        seen.longest = Math.max(seen.longest, size);
      }
    }
    console.log(`${HISTORIES} histories from ${SEED}: ${JSON.stringify(seen)}`);
    expect(seen.longest).toBeGreaterThan(50);
  });

  it("are 50 for a request that names no number, and 20 for a cursor that names none", () => {
    const world = new AttentionWorld(db, truth, 1);
    oneRowEach(world, 73);
    const first = read(world, {});
    expect(first).toEqual(read(world, { rows: 50 }));
    expect(first).toMatchObject({ total: 73, suppressedCount: 0 });
    expect(first.items).toHaveLength(50);
    const next = read(world, { cursor: nextAttentionCursor(first) });
    expect(next.items).toEqual(read(world, { rows: 70 }).items.slice(50));
    expect(next.items).toHaveLength(20);
  });

  it("say there is no more exactly when the list ends with them", () => {
    const world = new AttentionWorld(db, truth, 2);
    oneRowEach(world, 8);
    const more = (rows: number) => nextAttentionCursor(read(world, { rows })) !== undefined;
    expect([7, 8, 9].map(more)).toEqual([true, false, false]);
    db.prepare("DELETE FROM session_decisions WHERE id = (SELECT MIN(id) FROM session_decisions)").run();
    // Read again for as many as were shown, of which there is one less now.
    expect(read(world, { rows: 8 })).toMatchObject({ total: 7, completeness: { state: "complete" } });
    expect(read(world, { rows: 8 }).items).toHaveLength(7);
  });

  it("are of every kind in the one order when all are of the same millisecond", () => {
    const world = new AttentionWorld(db, truth, 3);
    const [one, other] = [world.project(), world.project()];
    for (const project of [one, other, one]) {
      world.session(project, { at: instant(1), decisions: 1, items: 1, missing: true, files: ["src/a.ts"] });
      world.request("synthesis", project, "failed", instant(1));
      world.request("backfill", project, "failed", instant(1));
      world.request("backfill", project, "pending", instant(1));
    }
    for (const project of [one, other]) world.knowledge(project, world.knowledge(project));
    for (const { id, projectId } of truth.all("SELECT id, project_id AS projectId FROM knowledge"))
      world.contradict(id, projectId, truth.all("SELECT id FROM sessions WHERE project_id = ?", projectId!)[0]!.id);
    settleAttention(db);
    const kinds = new Set(read(world, { rows: 50 }).items.map(({ kind }) => kind));
    expect(kinds.size).toBeGreaterThanOrEqual(6);
    expectPrefixes(world, {}, "one millisecond");
  });

  it("are none, with the count of what is put away, once everything is", () => {
    const world = new AttentionWorld(db, truth, 4);
    oneRowEach(world, 9);
    for (const row of truth.rows()) putAway(world, row);
    expect(read(world, { rows: 1 })).toMatchObject({
      items: [],
      total: 0,
      suppressedCount: 9,
      completeness: { state: "complete" },
    });
    expectPrefixes(world, { view: "suppressed" }, "what is put away");
  });

  it("list the older fork of a project once the newer is put away", () => {
    const world = new AttentionWorld(db, truth, 5);
    const project = world.project();
    for (let i = 0; i < 2; i += 1) {
      const replaced = world.knowledge(project);
      world.knowledge(project, replaced);
      world.knowledge(project, replaced);
    }
    db.exec("UPDATE knowledge SET applies_to_json = '[]'");
    settleAttention(db);
    const [newer, older] = truth.rows();
    expect(read(world, { rows: 1 }).items).toMatchObject([{ kind: "knowledge", reason: "forked", count: 2 }]);
    putAway(world, newer!);
    const page = read(world, { rows: 1 });
    expect(page).toMatchObject({ total: 1, suppressedCount: 1, completeness: { state: "complete" } });
    expect(page.items).toMatchObject([{ id: older!.id, reason: "forked", updatedAt: older!.at }]);
  });

  it("are found behind more that is put away than a page examines", () => {
    const world = new AttentionWorld(db, truth, 6);
    const project = world.project();
    world.session(project, { at: instant(1), decisions: 30, items: 0, missing: false });
    settleAttention(db);
    const rows = truth.rows();
    for (const row of rows.slice(0, 28)) putAway(world, row);
    const doubt = new KnowledgeDoubtReader(db);
    const walk = new AttentionWalk(db, { doubt, pages, explainFailure }, { examine: 5, now: () => instant(world.now) });
    const scope = { projectId: project, kind: "decision" } as const;
    expect(walk.page({ ...scope, limit: 2 })).toMatchObject({ items: [], completeness: { reason: "work_budget" } });
    const first = walk.page({ ...scope, rows: 2 });
    expect(first).toMatchObject({ total: 2, suppressedCount: 28, completeness: { state: "complete" } });
    expect("items" in first && shownReminders(first.items).map(({ id }) => id)).toEqual(
      rows.slice(28).map(({ id }) => id),
    );
  });
});

describe("what a Knowledge reminder is compared by", () => {
  it("is told apart by the Session: of two put away, only the one with a later Session it was not seen with is back", () => {
    const world = new AttentionWorld(db, truth, 7);
    const project = world.project();
    const change = (minute: number, file: string) =>
      world.session(project, { at: instant(minute), decisions: 0, items: 0, missing: false, files: [file] });
    const rules = ["src/a.ts", "src/b.ts"].map((path) => {
      const id = world.knowledge(project);
      db.prepare("UPDATE knowledge SET applies_to_json = ? WHERE id = ?").run(JSON.stringify([path]), id);
      return id;
    });
    change(20, "src/a.ts");
    change(20, "src/b.ts");
    settleAttention(db);
    for (const row of truth.rows()) putAway(world, row);
    const waiting = () => shownReminders(read(world, { rows: 50 }).items).map(({ sourceId }) => sourceId);
    expect(read(world, { rows: 50 })).toMatchObject({ total: 0, suppressedCount: 2 });
    change(20, "src/b.ts");
    settleAttention(db);
    expect(waiting()).toEqual([rules[1]]);
  });

  it(`names every later Session once, over ${HISTORIES} random histories`, { timeout: 115_000 }, () => {
    let named = 0;
    for (let seed = SEED; seed < SEED + HISTORIES; seed += 1) {
      const world = new AttentionWorld(db, truth, seed + 3_000_000);
      const project = world.project();
      for (let step = 0; step < 60; step += 1) {
        world.step();
        if (world.chance(0.2)) world.knowledge(project);
      }
      settleAttention(db);
      const ids = truth.all("SELECT id FROM knowledge WHERE status = 'active'").map(({ id }) => String(id));
      const doubt = new KnowledgeDoubtReader(db);
      const facts = doubt.reminderFacts(doubt.itemsOf(ids));
      const changes = laterChanges(db, ids);
      for (const [id, { related, undetermined }] of facts) {
        if (undetermined) continue;
        const later = related.filter((record) => record.startsWith("changed:"));
        const expected = (changes.get(id) ?? []).map((change) => `changed:${change.id}@${change.completedAt}`);
        expect([...later].sort(), `seed ${seed} ${id}`).toEqual(expected.sort());
        named += later.length;
      }
    }
    expect(named).toBeGreaterThan(0);
  });
});
