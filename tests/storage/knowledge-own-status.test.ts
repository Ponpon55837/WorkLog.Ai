// The two statuses of a Knowledge item (#659): its own, which only a person or an Agent changes, and the one shown,
// archived too while a newer version is active. The truth of the random graphs is the definition, written here.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { standingArchive } from "../../packages/storage/src/agent-verdicts.js";
import { ownStatus, ownStatusSql } from "../../packages/storage/src/knowledge-own-status.js";
import { showSupersession, supersession, type ChainRow } from "../../packages/storage/src/knowledge-service.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";
import { copyRows } from "../helpers/repro-fixture.js";
import { importChoosing } from "../helpers/import-choices.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const undo: Array<() => void> = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
});

let keys = 0;

function machine(projectId?: string) {
  const directory = makeTemporaryDirectory("wi-own-status-");
  undo.push(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, "root");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(join(directory, "work.sqlite"));
  undo.push(() => store.close());
  projectId ??= store.addProject("Own status", root).id;
  if (store.databaseHandle.prepare("SELECT 1 FROM projects").get())
    store.updateProject(projectId, { status: "tracked" });
  return { store, db: store.databaseHandle, root, projectId };
}
type Machine = ReturnType<typeof machine>;

function record(m: Machine, title: string, supersedesId?: string): string {
  const result = m.store.recordKnowledge(
    {
      projectRoot: m.root,
      idempotencyKey: `own-${(keys += 1)}`,
      kind: "gotcha",
      title,
      body: `${title} body.`,
      ...(supersedesId ? { supersedesId } : {}),
    },
    "agent",
  );
  if (result.outcome !== "knowledge_recorded") throw new Error(result.outcome);
  return result.knowledge.id;
}

const update = (m: Machine, knowledgeId: string, change: { status?: "active" | "archived"; title?: string }) =>
  m.store.updateKnowledge({ projectRoot: m.root, knowledgeId, ...change }, "agent");

function bring(to: Machine, from: Machine, path: ImportPath) {
  const bundle = from.store.exportProjectData({ projectIds: [from.projectId] });
  const remap = [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) }];
  const result = importChoosing(to.store, importInputThrough(path, bundle, { remap, strategy: "newer-wins" }));
  to.store.updateProject(to.projectId, { status: "tracked" });
  return result;
}

const rowOf = (m: Machine, id: string) =>
  m.db
    .prepare("SELECT status, status_overridden AS overridden, updated_at AS at FROM knowledge WHERE id = ?")
    .get(id) as {
    status: string;
    overridden: number;
    at: string;
  };
const shown = (m: Machine, id: string) => [rowOf(m, id).status, rowOf(m, id).overridden];
const historyOf = (m: Machine, id: string) =>
  (
    m.db.prepare("SELECT action FROM knowledge_audit WHERE knowledge_id = ? ORDER BY sequence").all(id) as Array<{
      action: string;
    }>
  ).map(({ action }) => action);

describe("the own status of a Knowledge item", () => {
  it("is read alike in SQL and in memory, and is the stored one unless a newer version hides the item", () => {
    const db = new DatabaseSync(":memory:");
    undo.push(() => db.close());
    const read = db.prepare(`SELECT ${ownStatusSql("k.")} AS own
      FROM (SELECT ? AS status, ? AS status_overridden) k`);
    for (const [status, overridden, own] of [
      ["active", 0, "active"],
      ["archived", 0, "archived"],
      ["archived", 1, "active"],
    ] as const) {
      expect(ownStatus({ status, overridden })).toBe(own);
      expect(read.get(status, overridden)).toEqual({ own });
    }
  });

  it("cannot be hidden and shown as active", () => {
    const m = machine();
    const id = record(m, "Rule");
    expect(() => m.db.prepare("UPDATE knowledge SET status_overridden = 1 WHERE id = ?").run(id)).toThrow(/CHECK/);
  });
});

interface Item extends ChainRow {
  overridden: number;
}

/** Whether an active item off every circle replaced `id`, directly or through others of its project. */
function hidden(items: Map<string, Item>, own: (item: Item) => string, id: string): boolean {
  const previous = (item: Item) => {
    const earlier = item.supersedesId === null ? undefined : items.get(item.supersedesId);
    return earlier?.projectId === item.projectId ? earlier : undefined;
  };
  return [...items.values()].some((item) => {
    if (own(item) !== "active") return false;
    const met = new Set<Item>();
    for (let at = previous(item); at && !met.has(at); at = previous(at)) met.add(at);
    return !met.has(item) && met.has(items.get(id)!);
  });
}

describe("supersession", () => {
  it("names what changes for the chains of the written items, over random graphs", () => {
    const m = machine();
    record(m, "Template");
    const template = m.db.prepare("SELECT * FROM knowledge").get() as Record<string, unknown>;
    const elsewhere = join(m.root, "elsewhere");
    mkdirSync(elsewhere);
    const projects = [m.projectId, m.store.addProject("Elsewhere", elsewhere).id];
    const insert = copyRows(m.db, "knowledge", template);
    let state = 11;
    const random = (below: number) => (state = (state * 48271) % 2147483647) % below;
    const seen = { superseded: 0, held: 0, released: 0, planned: 0 };
    for (let graph = 0; graph < 1000; graph += 1) {
      m.db.exec("DELETE FROM knowledge");
      const items = new Map<string, Item>();
      const names = Array.from({ length: 2 + random(8) }, (_, index) => `g${graph}-${index}`);
      for (const id of names) {
        const projectId = projects[random(8) === 0 ? 1 : 0]!;
        const status = random(3) ? "active" : "archived";
        items.set(id, { id, projectId, status, overridden: 0, supersedesId: null });
        insert({ id, idempotency_key: id, project_id: projectId, status });
      }
      const point = m.db.prepare("UPDATE knowledge SET supersedes_id = ? WHERE id = ?");
      for (const item of items.values()) {
        const previous = names[random(names.length)]!;
        if (previous === item.id || random(5) === 0) continue;
        item.supersedesId = previous;
        point.run(previous, item.id);
      }
      // What is shown is right before the write, as every write leaves it.
      showSupersession(m.db, supersession(m.db, names), "2030-01-01T00:00:00.000Z");
      const stored = () =>
        new Map(
          (
            m.db
              .prepare(
                `SELECT id, project_id AS projectId, status, status_overridden AS overridden, supersedes_id AS supersedesId
                 FROM knowledge ORDER BY id`,
              )
              .all() as unknown as Item[]
          ).map((item) => [item.id, item]),
        );
      const right = (rows: Map<string, Item>) =>
        [...rows.values()].map((item) => [
          item.id,
          ...(ownStatus(item) === "active" && hidden(rows, ownStatus, item.id)
            ? ["archived", 1]
            : [ownStatus(item), 0]),
        ]);
      const now = (rows: Map<string, Item>) =>
        [...rows.values()].map((item) => [item.id, item.status, item.overridden]);
      const before = stored();
      expect(now(before)).toEqual(right(before));

      const written = names[random(names.length)]!;
      const { overridden: _overridden, ...old } = before.get(written)!;
      const change: ChainRow = { ...old, status: random(2) ? "active" : "archived" };
      const planned = supersession(m.db, [written], new Map([[written, change]]));
      m.db.prepare("UPDATE knowledge SET status = ?, status_overridden = 0 WHERE id = ?").run(change.status, written);
      const asStored = supersession(m.db, [written]);
      expect(planned).toEqual(asStored);
      const middle = stored();
      const behind = right(middle).filter(([, , overridden]) => overridden === 1);
      for (const id of planned.held) expect(behind.map(([name]) => name)).toContain(id);
      showSupersession(m.db, planned, "2030-01-01T00:00:00.000Z");
      const after = stored();
      expect(now(after)).toEqual(right(after));
      seen.superseded += planned.superseded.length;
      seen.held += planned.held.length;
      seen.released += planned.released.length;
      seen.planned += 1;
    }
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(50);
  });
});

describe.each(IMPORT_PATHS)("an item a file brings a newer version of (%s path)", (path) => {
  /** `b` still has the first rule active when the file with its replacement comes. */
  function met() {
    const a = machine();
    const first = record(a, "First rule");
    const b = machine(a.projectId);
    bring(b, a, path);
    const second = record(a, "Second rule", first);
    update(b, first, { title: "First rule, edited on the other computer" });
    const before = rowOf(b, first);
    const history = historyOf(b, first);
    bring(b, a, path);
    return { a, b, first, second, before, history };
  }

  it("is shown as archived with no new version and no history, and a file says its own status", () => {
    const { a, b, first, before, history } = met();
    expect(rowOf(b, first)).toEqual({ status: "archived", overridden: 1, at: before.at });
    // The one row that came is the file's: its computer did archive the item.
    expect(historyOf(b, first)).toHaveLength(history.length + 1);
    expect(historyOf(a, first)).toEqual(["created", "archived"]);
    const [row] = b.store
      .exportProjectData({ projectIds: [b.projectId] })
      .tables.knowledge.filter(({ id }) => id === first);
    expect(row).toMatchObject({ status: "active" });
    expect(row).not.toHaveProperty("status_overridden");
  });

  it("changes nothing the second time", () => {
    const { a, b } = met();
    expect(bring(b, a, path)).toMatchObject({ changed: false });
  });

  it("is shown as active again once a file, or a person here, archives the newer version", () => {
    const one = met();
    update(one.a, one.second, { status: "archived" });
    const { updates } = bring(one.b, one.a, path);
    expect(shown(one.b, one.first)).toEqual(["active", 0]);
    expect(updates.knowledge).toBe(2);

    const two = met();
    update(two.b, two.second, { status: "archived" });
    expect(rowOf(two.b, two.first)).toEqual({ status: "active", overridden: 0, at: two.before.at });
  });

  it("is archived for good by a replacement made here, with its history", () => {
    const { b, first, second } = met();
    const third = record(b, "Third rule", second);
    expect(shown(b, first)).toEqual(["archived", 0]);
    expect(historyOf(b, first).at(-1)).toBe("archived");
    update(b, third, { status: "archived" });
    expect(shown(b, first)).toEqual(["archived", 0]);
    expect(shown(b, second)).toEqual(["archived", 0]);
  });

  it("keeps its own status through an edit that sends the shown one", () => {
    const { b, first } = met();
    update(b, first, { title: "Only the title", status: "archived" });
    expect(shown(b, first)).toEqual(["archived", 1]);
  });

  it("does not pass for the archive an earlier verdict made", () => {
    const { b, first } = met();
    const audit = b.db.prepare("SELECT id, action FROM knowledge_audit WHERE knowledge_id = ? AND action = 'archived'");
    const verdict = audit.get(first) as { id: string };
    // The other computer archived the item; here its own status is active, so that archive does not stand.
    expect(standingArchive(b.db, first, { id: verdict.id, decided_at: null })).toBeUndefined();
    update(b, first, { title: "Edited while hidden" });
    expect(standingArchive(b.db, first, { id: verdict.id, decided_at: null })).toBeUndefined();
  });
});

describe.each(IMPORT_PATHS)("an item that was never archived itself (%s)", (path) => {
  it("comes to a third computer as it is, hidden by its newer version and not archived", () => {
    const a = machine();
    const old = record(a, "Rule");
    const b = machine(a.projectId);
    bring(b, a, path);
    const newer = record(b, "Newer rule", old);
    update(a, old, { title: "Edited" });
    bring(a, b, path);
    const c = machine(a.projectId);

    bring(c, a, path);

    expect(shown(a, old)).toEqual(["archived", 1]);
    expect(shown(c, old)).toEqual(["archived", 1]);
    update(c, newer, { status: "archived" });
    expect(shown(c, old)).toEqual(["active", 0]);
    expect(rowOf(c, old).at).toBe(rowOf(a, old).at);
  });
});
