// What relatedPending reads (#659) follows the postings of the question, not the pending items, and what its projection
// says when it cannot answer for every one of them.
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import type { OutstandingItemFocus, RelatedPendingItem } from "../../packages/storage/src/outstanding-item-service.js";
import { PENDING_TEXT } from "../../packages/storage/src/projector/pending-text.js";
import { isProjectionCurrent, runProjectionSlice } from "../../packages/storage/src/projector/projector.js";
import { copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

type Answer = { items: RelatedPendingItem[]; total: number; completeness: unknown };
const related = (f: Fixture, input: OutstandingItemFocus): Answer =>
  (
    f.store as unknown as { outstandingItems: { relatedPending(i: OutstandingItemFocus): Answer } }
  ).outstandingItems.relatedPending(input);

function build(db: DatabaseSync) {
  while (!isProjectionCurrent(db, PENDING_TEXT))
    for (const work of ["changes", "walk"] as const) runProjectionSlice(db, PENDING_TEXT, work, { maxEntities: 500 });
}

/** `sessions` Sessions of `each` pending items: "shared" in each, "seldom" in the oldest one. */
function seeded(sessions: number, each: number, onDisk = false) {
  const f = fixture({ onDisk });
  const project = f.project("alpha");
  const first = f.finalize(project, "t", {
    completedAt: "2026-01-01T00:00:00.000Z",
    files: ["src/t.ts"],
    nextSteps: ["shared seldom 0"],
  });
  const row = (table: string, where: string) =>
    f.db.prepare(`SELECT * FROM ${table} WHERE ${where} = ?`).get(first) as Record<string, unknown>;
  const addSession = copyRows(f.db, "sessions", row("sessions", "id"));
  const addItem = copyRows(f.db, "outstanding_items", row("outstanding_items", "source_session_id"));
  f.db.exec("BEGIN");
  for (let s = 0; s < sessions; s += 1) {
    addSession({
      id: `s-${s}`,
      idempotency_key: `s-${s}`,
      title: `Title ${s}`,
      changed_files_json: JSON.stringify([`lib/f-${s}.ts`]),
    });
    for (let i = 0; i < each; i += 1)
      addItem({ id: `i-${s}-${i}`, source_session_id: `s-${s}`, position: i, text: `shared ${s} ${i}` });
  }
  f.db.exec("COMMIT");
  return { f, project, first };
}

function work(f: Fixture, input: OutstandingItemFocus) {
  related(f, input);
  const { value, totals } = withReadProbe(f.db, () => related(f, input));
  return {
    value,
    rows: totals.rows,
    steps: [...totals.bySql.values()].reduce((sum, sql) => sum + (sql.vmSteps ?? 0), 0),
  };
}

describe("what related pending reads", () => {
  it("does not grow with the pending items a question does not name", () => {
    const [small, large] = [seeded(100, 5), seeded(1_000, 5)].map(({ f, project }) => {
      build(f.db);
      return (
        [
          { projectId: project.id, task: "seldom" },
          { projectId: project.id, task: "nothing" },
          { projectId: project.id, paths: ["src/t.ts", "deep/lib/f-7.ts"] },
        ] satisfies OutstandingItemFocus[]
      ).map((input) => work(f, input));
    });
    large!.forEach((after, at) => {
      expect(after.value.total).toBe(small![at]!.value.total);
      expect(after.rows).toBe(small![at]!.rows);
      expect(after.steps).toBeLessThanOrEqual(small![at]!.steps * 1.1 + 50);
    });
  });

  it("looks nothing up per posting: one step count per posting, and items read in the first Sessions only", () => {
    const { f, project } = seeded(40, 100);
    build(f.db);
    const { value, rows, steps } = work(f, { projectId: project.id, task: "shared" });
    expect(value.total).toBe(4_001);
    expect(rows).toBeLessThan(200);
    expect(steps).toBeLessThan(4_001 * 20);
  });
});

describe("the items that only name an issue of a next step", () => {
  it("count and show only as the first three", () => {
    const { f, project } = seeded(1, 5);
    f.db.exec("UPDATE outstanding_items SET text = text || ' #12' WHERE source_session_id = 's-0'");
    build(f.db);
    const { items, total } = related(f, { projectId: project.id, nextSteps: ["Close #12"] });
    expect(items.map(({ id, possibleDuplicateOf }) => [id, possibleDuplicateOf])).toEqual([
      ["i-0-0", 0],
      ["i-0-1", 0],
      ["i-0-2", 0],
    ]);
    expect(total).toBe(3);
  });
});

describe("what related pending says of its projection", () => {
  it("has no answer while it is first built, and says so", () => {
    const { f, project } = seeded(1, 1);
    expect(related(f, { projectId: project.id, task: "shared" })).toEqual({
      items: [],
      total: 0,
      completeness: { state: "pending", projection: "pending_text", reason: "rebuilding" },
    });
    build(f.db);
    expect(related(f, { projectId: project.id, task: "shared" })).toMatchObject({
      total: 2,
      completeness: { state: "complete" },
    });
  });

  it("applies what was written since, and inside a transaction says it is behind", () => {
    const { f, project } = seeded(1, 1);
    build(f.db);
    f.db.prepare("UPDATE outstanding_items SET text = 'renewed' WHERE id = 'i-0-0'").run();
    f.db.exec("BEGIN");
    expect(related(f, { projectId: project.id, task: "shared" }).completeness).toMatchObject({
      state: "pending",
      reason: "behind",
    });
    f.db.exec("COMMIT");
    expect(related(f, { projectId: project.id, task: "shared" })).toMatchObject({
      total: 1,
      completeness: { state: "complete" },
    });
  });

  it("says a Session's list of changed files over the stored bound was passed over, until it is not", () => {
    const { f, project } = seeded(1, 1);
    const files = f.db.prepare("UPDATE sessions SET changed_files_json = ? WHERE id = 's-0'");
    files.run(JSON.stringify(["lib/f-0.ts", "x".repeat(1_300_000)]));
    build(f.db);
    expect(related(f, { projectId: project.id, paths: ["lib/f-0.ts"] })).toMatchObject({
      total: 0,
      completeness: { state: "pending", reason: "skipped" },
    });
    files.run(JSON.stringify(["lib/f-0.ts"]));
    expect(related(f, { projectId: project.id, paths: ["lib/f-0.ts"] })).toMatchObject({
      total: 1,
      completeness: { state: "complete" },
    });
  });

  it("keeps nothing of a deleted Session or project", () => {
    const { f, project, first } = seeded(2, 2, true);
    build(f.db);
    const count = (table: string) => (f.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    const tables = [
      "pending_items",
      "pending_sessions",
      "pending_paths",
      "pending_path_sessions",
      "pending_text_terms",
    ];
    const before = tables.map(count);
    f.db.prepare("UPDATE sessions SET voided_at = completed_at WHERE id = ?").run(first);
    f.store.deleteSession(first);
    build(f.db);
    tables.forEach((table, at) => expect(count(table), table).toBeLessThan(before[at]!));
    expect(
      f.db.prepare("SELECT COUNT(*) AS n FROM pending_text_fts WHERE pending_text_fts MATCH 'seldom'").get(),
    ).toEqual({ n: 0 });
    const { name } = f.db.prepare("SELECT name FROM projects WHERE id = ?").get(project.id) as { name: string };
    f.store.deleteProject(project.id, name);
    build(f.db);
    expect(tables.map(count)).toEqual([0, 0, 0, 0, 0]);
  });
});
