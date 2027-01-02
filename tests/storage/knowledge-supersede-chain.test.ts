import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { supersession } from "../../packages/storage/src/knowledge-service.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough, type ImportPath } from "../helpers/import-paths.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1, 12));
});

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function machine(name: string, projectId?: string) {
  const parent = makeTemporaryDirectory("wi-supersede-chain-");
  tempDirs.push(parent);
  const root = join(parent, name);
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const db = (store as unknown as { db: DatabaseSync }).db;
  if (!projectId) {
    projectId = store.addProject("Chain fixture", root).id;
    store.updateProject(projectId, { status: "tracked" });
  }
  return { store, db, root, projectId };
}

type Machine = ReturnType<typeof machine>;

let keys = 0;

function record(m: Machine, title: string, supersedesId?: string) {
  vi.setSystemTime(Date.now() + 60_000);
  const result = m.store.recordKnowledge(
    {
      projectRoot: m.root,
      idempotencyKey: `chain-${(keys += 1)}`,
      kind: "gotcha",
      title,
      body: `${title} body.`,
      ...(supersedesId ? { supersedesId } : {}),
    },
    "agent",
  );
  if (result.outcome !== "knowledge_recorded") throw new Error(`Got ${result.outcome}.`);
  return result;
}

function update(m: Machine, knowledgeId: string, input: { status?: "active" | "archived"; body?: string }) {
  vi.setSystemTime(Date.now() + 60_000);
  return m.store.updateKnowledge({ projectRoot: m.root, knowledgeId, ...input }, "agent");
}

const statuses = (m: Machine, ids: string[]) =>
  ids.map((id) => (m.db.prepare("SELECT status FROM knowledge WHERE id = ?").get(id) as { status: string }).status);

function importInto(to: Machine, from: Machine, path: ImportPath) {
  vi.setSystemTime(Date.now() + 60_000);
  const bundle = from.store.exportProjectData({ projectIds: [from.projectId] });
  const remap = [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) }];
  const result = importThrough(path, to.store, bundle, { remap, strategy: "newer-wins" });
  to.store.updateProject(to.projectId, { status: "tracked" });
  return result;
}

/** first ← second ← third, leaving only third active. */
function chain(m: Machine): [string, string, string] {
  const first = record(m, "First rule").knowledge.id;
  const second = record(m, "Second rule", first).knowledge.id;
  const third = record(m, "Third rule", second).knowledge.id;
  return [first, second, third];
}

describe("a replaced Knowledge item stays replaced while any successor is active", () => {
  it("refuses to restore past an archived successor, naming the nearest active one", () => {
    const m = machine("a");
    const [first, second, third] = chain(m);
    expect(update(m, first, { status: "active" })).toMatchObject({
      outcome: "rejected",
      reason: "superseded_by_active",
      successorId: third,
    });
    expect(statuses(m, [first, second, third])).toEqual(["archived", "archived", "active"]);
  });

  it("archives the active predecessors of an item that becomes active again", () => {
    const m = machine("a");
    const [first, second, third] = chain(m);
    update(m, third, { status: "archived" });
    expect(update(m, first, { status: "active" })).toMatchObject({ outcome: "knowledge_updated" });
    update(m, third, { status: "active" });
    expect(statuses(m, [first, second, third])).toEqual(["archived", "archived", "active"]);
  });

  it("archives them when a replacement of an archived item is recorded", () => {
    const m = machine("a");
    const [first, second, third] = chain(m);
    update(m, third, { status: "archived" });
    update(m, first, { status: "active" });
    const next = record(m, "Fourth rule", third).knowledge.id;
    expect(statuses(m, [first, second, third, next])).toEqual(["archived", "archived", "archived", "active"]);
  });

  it("leaves the rows of a cycle as they are", () => {
    const m = machine("a");
    const [first, , third] = chain(m);
    m.db.prepare("UPDATE knowledge SET supersedes_id = ? WHERE id = ?").run(third, first);
    m.db.prepare("UPDATE knowledge SET status = 'active' WHERE id = ?").run(first);
    record(m, "Outside the cycle", third);
    update(m, first, { status: "archived" });
    expect(update(m, first, { status: "active" })).toMatchObject({ outcome: "rejected" });
  });
});

describe.each(IMPORT_PATHS)("an import leaves one active version of a chain (%s path)", (path) => {
  /** `b` edited the first rule after `a` had replaced it twice, so the newer copy of it is still active. */
  function diverged() {
    const a = machine("a");
    const first = record(a, "First rule").knowledge.id;
    const b = machine("b", a.projectId);
    importInto(b, a, path);
    const second = record(a, "Second rule", first).knowledge.id;
    const third = record(a, "Third rule", second).knowledge.id;
    update(b, first, { body: "Edited on the other machine." });
    return { a, b, ids: [first, second, third] };
  }

  it("when the successors arrive from the file", () => {
    const { a, b, ids } = diverged();
    const result = importInto(b, a, path);
    expect(statuses(b, ids)).toEqual(["archived", "archived", "active"]);
    expect(result).toMatchObject({ additions: { knowledge: 2 }, updates: { knowledge: 1 } });
  });

  it("when the newer active predecessor arrives from the file", () => {
    const { a, b, ids } = diverged();
    importInto(a, b, path);
    expect(statuses(a, ids)).toEqual(["archived", "archived", "active"]);
  });
});

it("follows every planned successor of an item, not the first alone", () => {
  const m = machine("planned");
  const first = record(m, "First").knowledge.id;
  const successor = (id: string, status: "active" | "archived") =>
    [id, { id, projectId: m.projectId, status, supersedesId: first }] as const;
  const planned = new Map([successor("one", "archived"), successor("other", "active")]);
  expect(supersession(m.db, [first], planned).superseded).toEqual([first]);
});
