import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport, ProjectDataRow } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { LOCAL_DERIVED_FIELDS } from "../../packages/storage/src/project-data-transfer.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];
let day = 0;
let keys = 0;

// Each case starts on its own day, so no case's clock can squeeze the edits of the next one together.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, (day += 1), 9));
});

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const tick = () => vi.setSystemTime(Date.now() + 60_000);

function machine(projectId?: string) {
  const parent = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-automatic-dates-")));
  directories.push(parent);
  const root = join(parent, "p");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  if (!projectId) {
    projectId = store.addProject("Fictional project", root).id;
    store.updateProject(projectId, { status: "tracked" });
  }
  return { store, db: (store as unknown as { db: DatabaseSync }).db, root, projectId };
}

type Machine = ReturnType<typeof machine>;

const fileOf = (from: Machine): ProjectDataExport =>
  structuredClone(from.store.exportProjectData({ type: "project", projectId: from.projectId }));

function load(to: Machine, from: Machine, path: ImportPath, file = fileOf(from)) {
  tick();
  const remap = [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) }];
  const result = to.store.importProjectData(importInputThrough(path, file, { remap, strategy: "newer-wins" }));
  to.store.updateProject(to.projectId, { status: "tracked" });
  expect(result.conflictDetails).toEqual([]);
  return result;
}

function record(m: Machine, title: string, supersedesId?: string): string {
  tick();
  const result = m.store.recordKnowledge({
    projectRoot: m.root,
    idempotencyKey: `automatic-${(keys += 1)}`,
    kind: "gotcha",
    title,
    body: `${title} body.`,
    ...(supersedesId ? { supersedesId } : {}),
  });
  if (result.outcome !== "knowledge_recorded") throw new Error(result.outcome);
  return result.knowledge.id;
}

function update(
  m: Machine,
  knowledgeId: string,
  input: { body?: string; status?: "active" | "archived"; confirm?: boolean },
) {
  tick();
  const result = m.store.updateKnowledge({ projectRoot: m.root, knowledgeId, ...input });
  if (result.outcome !== "knowledge_updated") throw new Error(JSON.stringify(result));
}

function knowledge(m: Machine, id: string): ProjectDataRow {
  return { ...m.db.prepare("SELECT * FROM knowledge WHERE id = ?").get(id) } as unknown as ProjectDataRow;
}

/** The row less what each machine keeps for itself. */
function compared(m: Machine, id: string): ProjectDataRow {
  const local = ["change_seq", "walk_seq", ...LOCAL_DERIVED_FIELDS.knowledge!];
  return Object.fromEntries(Object.entries(knowledge(m, id)).filter(([column]) => !local.includes(column)));
}

function exchange(machines: readonly Machine[], path: ImportPath, rounds = 2) {
  for (let round = 0; round < rounds; round += 1) {
    for (const to of machines) for (const from of machines) if (to !== from) load(to, from, path);
  }
}

/** Every machine holds x; the first one also replaced it with y. */
function replacedOnFirst(path: ImportPath, count: number) {
  const a = machine();
  const x = record(a, "x");
  const others = Array.from({ length: count - 1 }, () => machine(a.projectId));
  for (const other of others) load(other, a, path);
  return { a, others, x, y: record(a, "y", x) };
}

function withdrawConfirmation(m: Machine, id: string, since: string) {
  tick();
  const { knowledgeService } = m.store as unknown as {
    knowledgeService: {
      withdrawConfirmation(projectId: string, knowledgeId: string, since: string): { withdrawn: boolean };
    };
  };
  expect(knowledgeService.withdrawConfirmation(m.projectId, id, since).withdrawn).toBe(true);
}

describe("what an import archives by itself", () => {
  it.each(IMPORT_PATHS)("keeps the latest text of two machines (%s)", (path) => {
    const { a, others, x } = replacedOnFirst(path, 2);
    const b = others[0]!;
    update(b, x, { body: "edit one" });
    const older = fileOf(b);
    update(b, x, { body: "edit two" });
    load(a, b, path, older);
    load(a, b, path);
    exchange([a, b], path);

    expect(compared(a, x)).toEqual(compared(b, x));
    expect(knowledge(a, x)).toMatchObject({ body: "edit two", status: "archived" });
    expect(load(a, b, path).changed).toBe(false);
    expect(load(b, a, path).changed).toBe(false);
  });

  it.each(IMPORT_PATHS)("keeps the latest text of three machines (%s)", (path) => {
    const { a, others, x } = replacedOnFirst(path, 3);
    const [b, c] = others as [Machine, Machine];
    update(b, x, { body: "edit one" });
    const older = fileOf(b);
    update(c, x, { body: "edit two" });
    load(a, b, path, older);
    load(b, a, path);
    exchange([a, b, c], path);

    expect(compared(b, x)).toEqual(compared(a, x));
    expect(compared(c, x)).toEqual(compared(a, x));
    expect(knowledge(a, x)).toMatchObject({ body: "edit two", status: "archived" });
  });

  it.each(IMPORT_PATHS)("does not undo a later restore (%s)", (path) => {
    const { a, others, x, y } = replacedOnFirst(path, 2);
    const b = others[0]!;
    load(b, a, path);
    update(b, y, { status: "archived" });
    update(b, x, { status: "active" });
    update(b, y, { body: "y again" });
    const older = fileOf(b);
    const edited = older.tables.knowledge as unknown as ProjectDataRow[];
    // The file of a moment before y was archived there, with x already edited.
    Object.assign(
      edited.find((row) => row.id === y)!,
      knowledge(a, y),
    );
    for (const column of ["change_seq", "walk_seq"]) delete edited.find((row) => row.id === y)![column];
    update(b, x, { body: "restored text" });
    load(a, b, path, older);
    expect(knowledge(a, x).status).toBe("archived");
    load(a, b, path);
    exchange([a, b], path);

    for (const id of [x, y]) expect(compared(a, id)).toEqual(compared(b, id));
    expect(knowledge(a, x)).toMatchObject({ body: "restored text", status: "active" });
    expect(knowledge(a, y).status).toBe("archived");
  });

  it.each(IMPORT_PATHS)("is dated by the row it archives, in the row, its audit and its convention (%s)", (path) => {
    const a = machine();
    const x = record(a, "x");
    const b = machine(a.projectId);
    load(b, a, path);
    record(b, "y", x);
    update(a, x, { body: "later edit" });
    tick();
    expect(a.store.setKnowledgeConvention({ projectRoot: a.root, knowledgeId: x, confirmed: true }).outcome).toBe(
      "knowledge_updated",
    );
    const rank = String(knowledge(a, x).updated_at);
    load(a, b, path);

    const next = new Date(Date.parse(rank) + 1).toISOString();
    const row = knowledge(a, x);
    expect(row).toMatchObject({ status: "archived", updated_at: next, convention_confirmed_at: null });
    expect(JSON.parse(String(row.convention_withdrawal_json))).toMatchObject({ at: next, reason: "superseded" });
    expect(
      a.db
        .prepare("SELECT occurred_at FROM knowledge_audit WHERE knowledge_id = ? AND action = 'archived'")
        .all(x)
        .map((audit) => audit.occurred_at),
    ).toContain(next);
  });
});

describe("the confirmation an import withdraws by itself", () => {
  it.each(IMPORT_PATHS)("does not outrank a later edit (%s)", (path) => {
    const a = machine();
    const x = record(a, "x");
    update(a, x, { confirm: true });
    const confirmedAt = String(knowledge(a, x).last_confirmed_at);
    const b = machine(a.projectId);
    load(b, a, path);
    withdrawConfirmation(a, x, confirmedAt);
    update(b, x, { body: "edit one" });
    const older = fileOf(b);
    const rank = String(knowledge(b, x).updated_at);
    update(b, x, { body: "edit two" });
    load(a, b, path, older);
    const next = new Date(Date.parse(rank) + 1).toISOString();
    expect(knowledge(a, x)).toMatchObject({ body: "edit one", last_confirmed_at: null, updated_at: next });
    expect(
      a.db.prepare("SELECT 1 FROM knowledge_audit WHERE knowledge_id = ? AND occurred_at = ?").all(x, next),
    ).toHaveLength(1);
    load(a, b, path);
    exchange([a, b], path);

    expect(compared(a, x)).toEqual(compared(b, x));
    expect(knowledge(a, x)).toMatchObject({ body: "edit two", last_confirmed_at: null });
  });
});
