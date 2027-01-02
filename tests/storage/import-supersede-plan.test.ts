import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport, ProjectDataRow } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";
import { importChoosing } from "../helpers/import-choices.js";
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

const tick = () => vi.setSystemTime(Date.now() + 60_000);
let keys = 0;

function machine(name: string, projectId?: string, database: "memory" | "file" = "memory") {
  const parent = makeTemporaryDirectory("wi-supersede-plan-");
  tempDirs.push(parent);
  const root = join(parent, name);
  mkdirSync(root);
  const store = new WorkIntelligenceStore(database === "file" ? join(parent, "data.sqlite") : ":memory:");
  stores.push(store);
  const db = (store as unknown as { db: DatabaseSync }).db;
  if (!projectId) {
    projectId = store.addProject("Plan fixture", root).id;
    store.updateProject(projectId, { status: "tracked" });
  }
  return { store, db, root, projectId };
}

type Machine = ReturnType<typeof machine>;

function record(m: Machine, title: string, supersedesId?: string): string {
  tick();
  const result = m.store.recordKnowledge(
    {
      projectRoot: m.root,
      idempotencyKey: `plan-${(keys += 1)}`,
      kind: "gotcha",
      title,
      body: `${title} body.`,
      ...(supersedesId ? { supersedesId } : {}),
    },
    "agent",
  );
  if (result.outcome !== "knowledge_recorded") throw new Error(`Got ${result.outcome}.`);
  return result.knowledge.id;
}

function edit(m: Machine, knowledgeId: string, input: { status?: "active" | "archived"; body?: string }) {
  tick();
  m.store.updateKnowledge({ projectRoot: m.root, knowledgeId, ...input }, "agent");
}

function convention(m: Machine, knowledgeId: string) {
  tick();
  const result = m.store.setKnowledgeConvention({ projectRoot: m.root, knowledgeId, confirmed: true });
  if (result.outcome !== "knowledge_updated") throw new Error(JSON.stringify(result));
}

const bundleOf = (from: Machine) => from.store.exportProjectData({ projectIds: [from.projectId] });

function inputFor(
  to: Machine,
  from: Machine,
  path: ImportPath,
  bundle: ProjectDataExport = bundleOf(from),
  expectedPlanDigest?: string,
) {
  const remap = [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) }];
  const input = importInputThrough(path, bundle, { remap, strategy: "newer-wins" });
  if (expectedPlanDigest === undefined) return input;
  return "bundle" in input
    ? { ...input, expectedPlanDigest }
    : input.withOptions({ remap, strategy: "newer-wins", expectedPlanDigest });
}

/** An import of everything `from` holds, tracked again, as a second computer sets itself up. */
function sync(to: Machine, from: Machine, path: ImportPath) {
  tick();
  importChoosing(to.store, inputFor(to, from, path));
  to.store.updateProject(to.projectId, { status: "tracked" });
}

const rows = (m: Machine, table: string) =>
  m.db.prepare(`SELECT * FROM ${table} ORDER BY id`).all() as ProjectDataRow[];

/** What one import did to the Knowledge rows, read from the table and not from anything the import answered. */
function measure(before: ProjectDataRow[], after: ProjectDataRow[]) {
  const held = new Map(before.map((row) => [row.id, row]));
  const changed = after.filter((row) => held.has(row.id) && JSON.stringify(held.get(row.id)) !== JSON.stringify(row));
  return {
    added: after.filter((row) => !held.has(row.id)).length,
    updated: changed.length,
    withdrawn: after.filter(
      (row) =>
        row.convention_withdrawal_json !== null &&
        row.convention_withdrawal_json !== held.get(row.id)?.convention_withdrawal_json,
    ).length,
    changed,
    held,
  };
}

/** Every active row an active successor still sits above, outside cycles: empty is the supersede invariant. */
function stillSuperseded(m: Machine, among: Set<string>): string[] {
  const byId = new Map(rows(m, "knowledge").map((row) => [String(row.id), row]));
  const found: string[] = [];
  for (const head of byId.values()) {
    if (head.status !== "active" || !among.has(String(head.id))) continue;
    const path = [String(head.id)];
    let next = head.supersedes_id;
    while (typeof next === "string" && byId.has(next) && !path.includes(next)) {
      path.push(next);
      next = byId.get(next)!.supersedes_id;
    }
    if (typeof next === "string" && path.includes(next)) continue;
    found.push(...path.slice(1).filter((id) => byId.get(id)!.status === "active"));
  }
  return found;
}

/** Previews, imports and holds the preview to what the table shows. */
function importAsPreviewed(to: Machine, from: Machine, path: ImportPath, bundle?: ProjectDataExport) {
  tick();
  const input = inputFor(to, from, path, bundle);
  const preview = to.store.previewProjectDataImport(input);
  const before = rows(to, "knowledge");
  const result = importChoosing(to.store, input);
  const actual = measure(before, rows(to, "knowledge"));
  to.store.updateProject(to.projectId, { status: "tracked" });
  expect({
    added: preview.additions.knowledge,
    updated: preview.updates.knowledge,
    withdrawn: preview.conventionsWithdrawn ?? 0,
    writes: preview.writesData,
  }).toMatchObject({ added: actual.added, updated: actual.updated, withdrawn: actual.withdrawn });
  if (actual.added + actual.updated > 0) expect(preview.writesData).toBe(true);
  expect(result).toMatchObject({ updates: preview.updates, additions: preview.additions });
  for (const row of actual.changed) {
    if (row.status === "archived" && actual.held.get(row.id)!.status === "active") {
      // Nobody archived it: no version moves, and its own status is still active.
      expect(row).toMatchObject({ status_overridden: 1, updated_at: actual.held.get(row.id)!.updated_at });
    }
  }
  return { preview, actual };
}

const statuses = (m: Machine, ids: string[]) =>
  ids.map((id) => (m.db.prepare("SELECT status FROM knowledge WHERE id = ?").get(id) as { status: string }).status);

describe.each(IMPORT_PATHS)("the preview of an import that archives superseded Knowledge (%s path)", (path) => {
  /** `b` edited the first rule after `a` had replaced it twice, so the newer copy of it is still active. */
  function diverged(database: "memory" | "file" = "memory") {
    const a = machine("a");
    const first = record(a, "First rule");
    const b = machine("b", a.projectId, database);
    sync(b, a, path);
    const second = record(a, "Second rule", first);
    const third = record(a, "Third rule", second);
    edit(b, first, { body: "Edited on the other machine." });
    return { a, b, first, second, third };
  }

  it("counts a row the file keeps as updated once it is archived", () => {
    const { a, b, first, second, third } = diverged();
    const { preview } = importAsPreviewed(b, a, path);
    expect(preview).toMatchObject({
      additions: { knowledge: 2 },
      updates: { knowledge: 1 },
      keptLocal: { knowledge: 0 },
    });
    expect(statuses(b, [first, second, third])).toEqual(["archived", "archived", "active"]);
  });

  // A computer that lost the replaced item still exports what its successor names.
  it("archives and previews a predecessor that is here and not in the file", () => {
    const { a, b, first, second, third } = diverged();
    const bundle = bundleOf(a);
    bundle.tables.knowledge = bundle.tables.knowledge.filter((row) => row.id !== first);
    bundle.tables.knowledge_audit = bundle.tables.knowledge_audit.filter((row) => row.knowledge_id !== first);
    const { preview } = importAsPreviewed(b, a, path, bundle);
    expect(preview).toMatchObject({
      additions: { knowledge: 2 },
      updates: { knowledge: 1 },
      conflicts: { knowledge: 0 },
    });
    expect(statuses(b, [first, second, third])).toEqual(["archived", "archived", "active"]);
  });

  it("keeps a predecessor that only the file holds as an addition", () => {
    const { a, b, first, second, third } = diverged();
    sync(b, a, path);
    edit(a, first, { body: "Still on the first machine." });
    b.db.exec("PRAGMA foreign_keys = OFF");
    b.db.prepare("DELETE FROM knowledge WHERE id = ?").run(first);
    b.db.exec("PRAGMA foreign_keys = ON");
    // As on a computer that never had the item, not one that deleted it.
    b.db.exec("DELETE FROM deletion_record");
    const bundle = bundleOf(a);
    const row = (bundle.tables.knowledge as ProjectDataRow[]).find((entry) => entry.id === first)!;
    row.status = "active";
    const { preview } = importAsPreviewed(b, a, path, bundle);
    expect(preview.additions.knowledge).toBe(1);
    expect(statuses(b, [first, second, third])).toEqual(["archived", "archived", "active"]);
  });

  it("archives behind each of two successors of one item", () => {
    const a = machine("a");
    const first = record(a, "First rule");
    const b = machine("b", a.projectId);
    sync(b, a, path);
    const left = record(a, "Left rule", first);
    const right = record(a, "Right rule", first);
    edit(b, first, { body: "Edited on the other machine." });
    importAsPreviewed(b, a, path);
    expect(statuses(b, [first, left, right])).toEqual(["archived", "active", "active"]);
  });

  it("leaves a cycle alone and says so before importing", () => {
    const { a, b, first, third } = diverged();
    sync(b, a, path);
    b.db.prepare("UPDATE knowledge SET supersedes_id = ? WHERE id = ?").run(third, first);
    b.db.prepare("UPDATE knowledge SET status = 'active', status_overridden = 0 WHERE id = ?").run(first);
    edit(a, third, { body: "Changed again." });
    importAsPreviewed(b, a, path);
    expect(statuses(b, [first, third])).toEqual(["active", "active"]);
  });

  it("refuses a confirmation made stale by a new convention on a row to be archived, writing nothing", () => {
    const { a, b, first } = diverged("file");
    tick();
    const bundle = bundleOf(a);
    const input = inputFor(b, a, path, bundle);
    const planDigest = b.store.previewProjectDataImport(input).planDigest;
    convention(b, first);
    const dump = () =>
      (b.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[])
        .filter(({ name }) => !name.includes("fts"))
        .map(({ name }) => [name, JSON.stringify(b.db.prepare(`SELECT * FROM "${name}"`).all())]);
    const backups = () => {
      const directory = b.store.backupDirectory!;
      return existsSync(directory) ? readdirSync(directory).sort() : [];
    };
    const [tables, files] = [dump(), backups()];
    const confirmed = inputFor(b, a, path, bundle, planDigest);
    expect(() => b.store.importProjectData(confirmed)).toThrowError(
      expect.objectContaining({ code: "import_plan_changed" }),
    );
    expect(dump()).toEqual(tables);
    expect(backups()).toEqual(files);
  });

  it("refuses a confirmation made stale by a new local replacement", () => {
    const { a, b, first } = diverged();
    tick();
    const bundle = bundleOf(a);
    const input = inputFor(b, a, path, bundle);
    const planDigest = b.store.previewProjectDataImport(input).planDigest;
    record(b, "Local replacement", first);
    const before = rows(b, "knowledge");
    const confirmed = inputFor(b, a, path, bundle, planDigest);
    expect(() => b.store.importProjectData(confirmed)).toThrowError(
      expect.objectContaining({ code: "import_plan_changed" }),
    );
    expect(rows(b, "knowledge")).toEqual(before);
  });

  it("gives the same digest later, and nothing to write the second time", () => {
    const { a, b } = diverged();
    tick();
    const input = inputFor(b, a, path);
    const planDigest = b.store.previewProjectDataImport(input).planDigest;
    tick();
    expect(b.store.previewProjectDataImport(input).planDigest).toBe(planDigest);
    const bundle = bundleOf(a);
    importAsPreviewed(b, a, path, bundle);
    const state = [rows(b, "knowledge"), rows(b, "knowledge_audit")];
    const { preview } = importAsPreviewed(b, a, path, bundle);
    expect(preview.writesData).toBe(false);
    expect([rows(b, "knowledge"), rows(b, "knowledge_audit")]).toEqual(state);
  });

  it("gives an archived item's convention place to one the file brings", () => {
    const { a, b, first } = diverged();
    for (const title of ["One", "Two", "Three", "Four"]) convention(b, record(b, title));
    convention(b, first);
    const brought = record(a, "Brought rule");
    convention(a, brought);
    const { preview } = importAsPreviewed(b, a, path);
    expect(preview.conventionsWithdrawn).toBe(1);
    expect(
      b.db.prepare("SELECT convention_confirmed_at IS NOT NULL AS held FROM knowledge WHERE id = ?").get(brought),
    ).toEqual({ held: 1 });
  });

  it("matches the table over random chains edited on two machines", () => {
    let seed = 659;
    const pick = (size: number) => (seed = (seed * 48271) % 2147483647) % size;
    for (let round = 0; round < 5; round += 1) {
      const a = machine("a");
      const ids = [record(a, `Rule ${round}`)];
      const b = machine("b", a.projectId);
      sync(b, a, path);
      for (let step = 0; step < 6; step += 1) {
        const on = pick(3) === 0 ? b : a;
        const known = ids.filter((id) => on.db.prepare("SELECT 1 FROM knowledge WHERE id = ?").get(id));
        const id = known[pick(known.length)]!;
        const choice = pick(4);
        if (choice === 0) ids.push(record(on, `Rule ${round}-${step}`, id));
        else if (choice === 1) edit(on, id, { body: `Edit ${step}.` });
        else edit(on, id, { status: choice === 2 ? "active" : "archived" });
        if (pick(5) === 0) sync(b, a, path);
      }
      const { actual } = importAsPreviewed(b, a, path);
      // Only the chains the import wrote are settled, so the invariant is held from the rows it wrote.
      const written = new Set(
        rows(b, "knowledge").flatMap((row) => (actual.held.get(row.id) === undefined ? [String(row.id)] : [])),
      );
      for (const row of actual.changed) written.add(String(row.id));
      expect({ round, left: stillSuperseded(b, written) }).toEqual({ round, left: [] });
    }
  });
});

describe.each(IMPORT_PATHS)("the preview of an import that withdraws a confirmation (%s path)", (path) => {
  /** `a` confirmed, `b` took it over and edited the item, then `a` withdrew the confirmation. */
  function withdrawn(contradictedFirst = false) {
    const a = machine("a");
    const id = record(a, "Rule");
    const b = machine("b", a.projectId);
    if (contradictedFirst) {
      tick();
      a.store.finalizeSession({
        projectRoot: a.root,
        idempotencyKey: `plan-${(keys += 1)}`,
        title: "Fictional Session",
        summary: "Fictional summary.",
        changedFiles: [],
        verification: { status: "passed" },
        contradictedKnowledgeIds: [id],
      });
    }
    tick();
    a.store.updateKnowledge({ projectRoot: a.root, knowledgeId: id, confirm: true }, "agent");
    sync(b, a, path);
    tick();
    const service = a.store as unknown as {
      knowledgeService: { withdrawConfirmation(projectId: string, knowledgeId: string, since: string): unknown };
    };
    service.knowledgeService.withdrawConfirmation(a.projectId, id, "");
    edit(b, id, { body: "Edited on the other machine." });
    return { a, b, id };
  }
  const confirmations = (m: Machine, id: string) =>
    (
      m.db
        .prepare(
          "SELECT COUNT(*) AS n FROM knowledge_feedback WHERE knowledge_id = ? AND kind = 'manual_confirm' AND reversed_at IS NULL",
        )
        .get(id) as { n: number }
    ).n;

  it("counts the withdrawn report as the only change to what was confirmed", () => {
    const { a, b, id } = withdrawn();
    expect(confirmations(b, id)).toBe(1);
    const { preview } = importAsPreviewed(b, a, path);
    expect(preview).toMatchObject({ updates: { knowledge_feedback: 1 }, writesData: true });
    expect(confirmations(b, id)).toBe(0);
    const again = importAsPreviewed(b, a, path);
    expect(again.preview.writesData).toBe(false);
  });

  it("counts the convention a restored review takes, and refuses a digest taken before the mark was set", () => {
    const { a, b, id } = withdrawn(true);
    tick();
    const bundle = bundleOf(a);
    const planDigest = b.store.previewProjectDataImport(inputFor(b, a, path, bundle)).planDigest;
    convention(b, id);
    const before = rows(b, "knowledge");
    expect(() => b.store.importProjectData(inputFor(b, a, path, bundle, planDigest))).toThrowError(
      expect.objectContaining({ code: "import_plan_changed" }),
    );
    expect(rows(b, "knowledge")).toEqual(before);
    const { preview } = importAsPreviewed(b, a, path, bundle);
    expect(preview.conventionsWithdrawn).toBe(1);
  });
});
