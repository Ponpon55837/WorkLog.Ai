import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  OutstandingItemStatus,
  ProjectDataExport,
  ProjectDataImportStrategy,
  ProjectDataRow,
} from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { missingItemEventId, missingItemId } from "../../packages/storage/src/outstanding-item-membership.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { mulberry32 } from "../helpers/graph-world.js";
import { copySample } from "../helpers/sample-copy.js";
import { IMPORT_PATHS, importInputThrough, importThrough } from "../helpers/import-paths.js";
import { countByTime } from "../helpers/row-versions.js";
import { listViolations } from "../helpers/list-invariant.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { everyProject } from "../helpers/every-project.js";
import { clockAdvances } from "../helpers/waits.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// Fictional data only. Key blocks are put together while the tests run.
const OLD = "2026-10-01T00:00:00.000Z";
const BODY = "QUJD".repeat(16);
const KEY_LINES = ["-----BEGIN " + "PRIVATE KEY-----", BODY, "-----END " + "PRIVATE KEY-----"];
const STATUSES: readonly OutstandingItemStatus[] = ["pending", "completed", "not_needed"];
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

interface Machine {
  store: WorkIntelligenceStore;
  root: string;
  db: DatabaseSync;
}

function directory(): string {
  const root = makeTemporaryDirectory("wi-item-sets-");
  tempDirs.push(root);
  return root;
}

function machine(parent: string, name: string): Machine {
  const root = join(parent, name);
  mkdirSync(root);
  const store = new WorkIntelligenceStore(join(parent, `${name}.sqlite`));
  stores.push(store);
  return { store, root, db: store.databaseHandle };
}

/** The lists here are ordered by their times: every machine's rows count as one line of changes. */
const fileOf = (from: Machine): ProjectDataExport => {
  countByTime(...stores);
  return from.store.exportProjectData(everyProject(from.store));
};

/** `count` machines that hold one tracked project and one Session with the list `nextSteps`. */
function machines(nextSteps: string[], count = 2) {
  const parent = directory();
  const first = machine(parent, "a");
  const project = first.store.addProject("Orchard", first.root);
  first.store.updateProject(project.id, { status: "tracked" });
  const finalized = first.store.finalizeSession({
    projectRoot: first.root,
    idempotencyKey: "items",
    title: "Prune the orchard",
    summary: "Fictional summary.",
    completedAt: OLD,
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps },
  });
  if (finalized.outcome !== "finalized") throw new Error(finalized.outcome);
  const others = Array.from({ length: count - 1 }, (_unused, index) => {
    const other = machine(parent, `m${index}`);
    other.store.importProjectData({
      bundle: fileOf(first),
      remap: [{ from: canonicalizeProjectRoot(first.root), to: canonicalizeProjectRoot(other.root) }],
    });
    other.store.updateProject(project.id, { status: "tracked" });
    return other;
  });
  return { all: [first, ...others], sessionId: finalized.session.id, projectId: project.id };
}

let keys = 0;
function rewrite(on: Machine, sessionId: string, nextSteps: string[]): void {
  const result = on.store.updateSessionWorkSummary(
    {
      sessionId,
      idempotencyKey: `rewrite-${(keys += 1)}`,
      mode: "patch",
      workSummary: { nextSteps },
    },
    "web",
  );
  if (result.outcome !== "work_summary_updated") throw new Error(result.outcome);
}

const remapOf = (bundle: ProjectDataExport, to: Machine) =>
  bundle.tables.projects
    .filter((project) => String(project.root_path) !== canonicalizeProjectRoot(to.root))
    .map((project) => ({ from: String(project.root_path), to: canonicalizeProjectRoot(to.root) }));

function requestOf(bundle: ProjectDataExport, to: Machine, strategy: ProjectDataImportStrategy = "newer-wins") {
  return { bundle, strategy, remap: remapOf(bundle, to) };
}

interface Item {
  id: string;
  position: number;
  text: string;
  status: OutstandingItemStatus;
  retiredAt: string | null;
}

/** Drops the rule that keeps item events, to set up data no write would leave. */
function dropEventGuards(db: DatabaseSync): void {
  const triggers = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'outstanding_item_events'")
    .all() as Array<{ name: string }>;
  for (const { name } of triggers) db.exec(`DROP TRIGGER "${name}"`);
}

const itemsOf = (on: Machine, sessionId: string): Item[] =>
  on.db
    .prepare(
      `SELECT id, position, text, status, retired_at AS retiredAt FROM outstanding_items
       WHERE source_session_id = ? ORDER BY position, id`,
    )
    .all(sessionId) as unknown as Item[];

const statuses = (on: Machine) =>
  new Map(
    (on.db.prepare("SELECT id, status FROM outstanding_items").all() as Array<{ id: string; status: string }>).map(
      (row) => [row.id, row.status],
    ),
  );

/** The file as a release from before rows recorded leaving their list would write it. */
function withoutRetiredAt(bundle: ProjectDataExport): ProjectDataExport {
  const outstanding_items = bundle.tables.outstanding_items.map(({ retired_at: _retired, ...row }) => row);
  return { ...bundle, tables: { ...bundle.tables, outstanding_items: outstanding_items as ProjectDataRow[] } };
}

describe.each(IMPORT_PATHS)("item rows on import (%s)", (path) => {
  const WORDS = ["Prune the pears", "Water the figs", "Mend the fence", "Order the nets", "Stake the plum"];

  it.each([1, 2, 3, 4, 5, 6])("seed %i: every import leaves lists and rows in step, and is idle again", (seed) => {
    const random = mulberry32(seed);
    const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)]!;
    const { all, sessionId } = machines([WORDS[0]!, WORDS[0]!, WORDS[1]!], 3);
    for (let step = 0; step < 14; step += 1) {
      const label = `seed ${seed} step ${step}`;
      const on = pick(all);
      const kind = pick(["rewrite", "rewrite", "status", "import", "import"]);
      if (kind === "rewrite") {
        const list = Array.from({ length: pick([0, 1, 2, 3, 4]) }, () => pick(WORDS));
        rewrite(on, sessionId, list);
      } else if (kind === "status") {
        const rows = itemsOf(on, sessionId);
        if (rows.length > 0) on.store.updateOutstandingItemStatus(pick(rows).id, pick(STATUSES), "web");
      } else {
        const from = pick(all.filter((other) => other !== on));
        let bundle = fileOf(from);
        if (random() < 0.3) bundle = withoutRetiredAt(bundle);
        const strategy = pick<ProjectDataImportStrategy>(["merge", "newer-wins"]);
        const request = requestOf(bundle, on, strategy);
        const before = statuses(on);
        const preview = on.store.previewProjectDataImport(request);
        const result = importThrough(path, on.store, bundle, request);
        expect(result.changed, label).toBe(preview.writesData);
        // An import changes a status only by taking a newer row from the file.
        const taken = new Map(bundle.tables.outstanding_items.map((row) => [String(row.id), String(row.status)]));
        for (const [id, status] of statuses(on)) {
          if (before.has(id) && before.get(id) !== status) expect(status, label).toBe(taken.get(id));
        }
        expect(importThrough(path, on.store, bundle, request).changed, `${label}: again`).toBe(false);
      }
      expect(listViolations(on.db), label).toEqual([]);
    }
  });

  it("places the rows of a file that wins, and counts the local ones that leave the list", () => {
    const { all, sessionId } = machines(["Prune the pears", "Water the figs"]);
    const [a, b] = all as [Machine, Machine];
    rewrite(b, sessionId, ["Mend the fence", "Water the figs"]);
    const bundle = fileOf(b);
    const request = requestOf(bundle, a);
    const left = itemsOf(a, sessionId).find((item) => item.text === "Prune the pears")!;

    const preview = a.store.previewProjectDataImport(request);
    expect(preview.replacedLocal).toEqual({ outstanding_items: 1 });
    const result = a.store.importProjectData(importInputThrough(path, bundle, request));

    expect(result.backupFileName).toBeDefined();
    expect(listViolations(a.db)).toEqual([]);
    expect(itemsOf(a, sessionId).find((item) => item.id === left.id)).toMatchObject({ retiredAt: expect.any(String) });
  });

  it.each(["completed", "pending"] as const)(
    "keeps a %s item stored before a masking rule, where a newer file lists it and has no row for it",
    (status) => {
      const token = `ghp_${"A1b2".repeat(9)}`;
      const { all, sessionId } = machines(["Water the figs", `Rotate ${token}`]);
      const [a, b] = all as [Machine, Machine];
      const item = itemsOf(a, sessionId)[1]!;
      // The words as a release from before the rule stored them on this computer only.
      a.db.prepare("UPDATE outstanding_items SET text = ? WHERE id = ?").run(`Rotate ${token}`, item.id);
      a.db
        .prepare("UPDATE sessions SET work_summary_json = replace(work_summary_json, ?, ?) WHERE id = ?")
        .run(item.text, `Rotate ${token}`, sessionId);
      if (status !== "pending") a.store.updateOutstandingItemStatus(item.id, status, "web");
      rewrite(b, sessionId, [`Rotate ${token}`, "Water the figs"]);
      const bundle = fileOf(b);
      bundle.tables.outstanding_items = bundle.tables.outstanding_items.filter((row) => row.id !== item.id);
      bundle.tables.outstanding_item_events = bundle.tables.outstanding_item_events.filter(
        (event) => event.item_id !== item.id,
      );
      const request = requestOf(bundle, a);

      const preview = a.store.previewProjectDataImport(request);
      expect(preview.replacedLocal).toEqual({});
      const result = importThrough(path, a.store, bundle, request);

      const rows = itemsOf(a, sessionId);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toEqual({ id: item.id, position: 0, text: item.text, status, retiredAt: null });
      expect(listViolations(a.db)).toEqual([]);
      expect(result.changed).toBe(preview.writesData);
      expect(importThrough(path, a.store, bundle, request).changed).toBe(false);
    },
  );

  it("leaves an item stored before a masking rule on the local list that stored it", () => {
    const token = `ghp_${"A1b2".repeat(9)}`;
    const { all, sessionId } = machines([`Rotate ${token}`, "Water the figs"]);
    const [a, b] = all as [Machine, Machine];
    const bundle = fileOf(b);
    const masked = itemsOf(a, sessionId)[0]!.text;
    // Both the list and the row, as a release from before the rule stored them on this computer only.
    a.db.prepare("UPDATE outstanding_items SET text = ? WHERE text = ?").run(`Rotate ${token}`, masked);
    a.db
      .prepare("UPDATE sessions SET work_summary_json = replace(work_summary_json, ?, ?) WHERE id = ?")
      .run(masked, `Rotate ${token}`, sessionId);
    const before = itemsOf(a, sessionId);
    const request = requestOf(bundle, a, "merge");

    expect(a.store.previewProjectDataImport(request).replacedLocal).toEqual({});
    importThrough(path, a.store, bundle, request);

    expect(before[0]!.text).toContain(token);
    expect(itemsOf(a, sessionId)).toEqual(before);
  });

  it("writes a backup when only the places of local rows are wrong", () => {
    const { all, sessionId } = machines(["Prune the pears"]);
    const [a] = all as [Machine];
    const bundle = fileOf(a);
    a.db.exec("UPDATE outstanding_items SET position = 7");

    const request = requestOf(bundle, a);
    expect(a.store.previewProjectDataImport(request).writesData).toBe(true);
    const result = importThrough(path, a.store, bundle, request);

    expect(result.changed).toBe(true);
    expect(result.backupFileName).toBeDefined();
    expect(listViolations(a.db)).toEqual([]);
    expect(itemsOf(a, sessionId)).toHaveLength(1);
  });

  it("adds a row, with a creation event, for an item of the file's list that neither side has a row for", () => {
    const { all, sessionId } = machines(["Prune the pears"]);
    const [a, b] = all as [Machine, Machine];
    rewrite(b, sessionId, ["Prune the pears", "Water the figs"]);
    const full = fileOf(b);
    const [kept] = itemsOf(a, sessionId);
    const bundle: ProjectDataExport = {
      ...full,
      tables: {
        ...full.tables,
        outstanding_items: full.tables.outstanding_items.filter((row) => row.id === kept!.id),
        outstanding_item_events: full.tables.outstanding_item_events.filter((row) => row.item_id === kept!.id),
      },
    };
    const request = requestOf(bundle, a);
    const result = importThrough(path, a.store, bundle, request);

    expect(result.conflictDetails).toEqual([]);
    const id = missingItemId(sessionId, 1, new Set());
    expect(itemsOf(a, sessionId)[1]).toMatchObject({ id, text: "Water the figs", status: "pending" });
    expect(a.db.prepare("SELECT id, source FROM outstanding_item_events WHERE item_id = ?").all(id)).toEqual([
      { id: missingItemEventId(id), source: "migration" },
    ]);
    expect(listViolations(a.db)).toEqual([]);
  });

  it("takes another ID when the one for the place is already a row", () => {
    const { all, sessionId } = machines([]);
    const [a, b] = all as [Machine, Machine];
    const claimed = missingItemId(sessionId, 0, new Set());
    b.store.finalizeSession({
      projectRoot: b.root,
      idempotencyKey: "other",
      title: "Another Session",
      summary: "Fictional summary.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["Order the nets"] },
    });
    dropEventGuards(b.db);
    b.db.exec("PRAGMA foreign_keys = OFF");
    b.db.exec("DELETE FROM outstanding_item_events");
    b.db.prepare("UPDATE outstanding_items SET id = ?").run(claimed);
    b.db.exec("PRAGMA foreign_keys = ON");
    rewrite(b, sessionId, ["Water the figs"]);
    b.db
      .prepare(
        "DELETE FROM outstanding_item_events WHERE item_id IN (SELECT id FROM outstanding_items WHERE source_session_id = ?)",
      )
      .run(sessionId);
    b.db.prepare("DELETE FROM outstanding_items WHERE source_session_id = ?").run(sessionId);
    const bundle = fileOf(b);
    importThrough(path, a.store, bundle, requestOf(bundle, a));

    expect(itemsOf(a, sessionId).map((item) => item.id)).toEqual([missingItemId(sessionId, 0, new Set([claimed]))]);
    expect(listViolations(a.db)).toEqual([]);
  });

  it("keeps the local list when the file carries a Session's items without the Session", () => {
    const { all, sessionId } = machines(["Prune the pears"]);
    const [a, b] = all as [Machine, Machine];
    rewrite(b, sessionId, ["Water the figs"]);
    const full = fileOf(b);
    const bundle: ProjectDataExport = {
      ...full,
      tables: { ...full.tables, sessions: [], session_work_summary_updates: [], work_events: [] },
    };
    const before = itemsOf(a, sessionId);
    const result = importThrough(path, a.store, bundle, requestOf(bundle, a));

    expect(listViolations(a.db)).toEqual([]);
    const { status: _status, ...placed } = before[0]!;
    expect(itemsOf(a, sessionId).find((item) => item.id === before[0]!.id)).toMatchObject(placed);
    expect(result.additions.outstanding_items).toBe(1);
  });

  it("refuses a confirmed import once the placement it showed has changed", () => {
    const { all, sessionId } = machines(["Prune the pears", "Prune the pears"]);
    const [a, b] = all as [Machine, Machine];
    rewrite(b, sessionId, ["Prune the pears"]);
    const bundle = fileOf(b);
    const carried = new Set(bundle.tables.outstanding_items.map((row) => String(row.id)));
    // Two rows only this machine has, of the words the file's list holds once.
    const [first] = itemsOf(a, sessionId);
    dropEventGuards(a.db);
    a.db.exec("DELETE FROM outstanding_item_events");
    a.db.prepare("UPDATE outstanding_items SET id = 'local-' || position").run();
    const mine = { ...bundle, tables: { ...bundle.tables, outstanding_items: [], outstanding_item_events: [] } };
    expect(carried.has(first!.id)).toBe(true);
    const request = requestOf(mine, a);
    const preview = a.store.previewProjectDataImport(request);
    // The place goes to the other row now.
    a.db.exec("DELETE FROM outstanding_items WHERE id = 'local-0'");

    expect(() => a.store.importProjectData({ ...request, expectedPlanDigest: preview.planDigest })).toThrow(
      expect.objectContaining({ code: "import_plan_changed" }),
    );
  });

  it("reads the file rows no place explains as one list, and takes the field's words for the others", () => {
    const { all, sessionId } = machines(["Prune the pears", "Water the figs", "Mend the fence"]);
    const [a, b] = all as [Machine, Machine];
    rewrite(b, sessionId, ["Stake the plum"]);
    const full = fileOf(b);
    // A file whose old rows still hold, item by item, lines the masker only knows together.
    const left = full.tables.outstanding_items
      .filter((row) => row.retired_at !== null)
      .sort((x, y) => Number(x.position) - Number(y.position))
      .map((row) => row.id);
    const bundle: ProjectDataExport = {
      ...full,
      tables: {
        ...full.tables,
        outstanding_items: full.tables.outstanding_items.map((row) =>
          left.includes(row.id!) ? { ...row, text: KEY_LINES[left.indexOf(row.id!)]! } : row,
        ),
      },
    };
    expect(left).toHaveLength(3);
    importThrough(path, a.store, bundle, requestOf(bundle, a));

    expect(itemsOf(a, sessionId).some((item) => item.text.includes(BODY))).toBe(false);
    expect(listViolations(a.db)).toEqual([]);
  });

  it("gives rows the words of the masked list, in an export and in an import alike", () => {
    const { all, sessionId } = machines(["a", "b", "c"]);
    const [a, b] = all as [Machine, Machine];
    // A database from before writes masked: the field and the rows hold the lines as they were sent.
    a.db
      .prepare("UPDATE sessions SET work_summary_json = json_set(work_summary_json, '$.nextSteps', json(?))")
      .run(JSON.stringify(KEY_LINES));
    KEY_LINES.forEach((line, position) =>
      a.db.prepare("UPDATE outstanding_items SET text = ? WHERE position = ?").run(line, position),
    );
    const memory = fileOf(a);
    const target = join(directory(), "export.json");
    a.store.writeProjectDataExport(everyProject(a.store), target);
    const streamed = JSON.parse(readFileSync(target, "utf8")) as ProjectDataExport;

    expect(JSON.stringify(memory)).not.toContain(BODY);
    expect(streamed.tables.outstanding_items).toEqual(memory.tables.outstanding_items);

    const raw: ProjectDataExport = {
      ...memory,
      tables: {
        ...memory.tables,
        sessions: memory.tables.sessions.map((session) => ({
          ...session,
          updated_at: "2099-01-01T00:00:00.000Z",
          work_summary_json: JSON.stringify({
            ...(JSON.parse(String(session.work_summary_json)) as object),
            nextSteps: KEY_LINES,
          }),
        })),
        outstanding_items: memory.tables.outstanding_items.map((row) => ({
          ...row,
          text: KEY_LINES[Number(row.position)]!,
        })),
      },
    };
    const { sessions, ...others } = raw.tables;
    for (const bundle of [raw, { ...raw, tables: { ...others, sessions } }]) {
      importThrough(path, b.store, bundle, requestOf(bundle, b));
      expect(itemsOf(b, sessionId).some((item) => item.text.includes(BODY))).toBe(false);
      expect(listViolations(b.db)).toEqual([]);
    }
  });
});

const rowsById = (on: Machine, table: "outstanding_items" | "outstanding_item_events") =>
  new Map(
    (on.db.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>).map((row) => [
      String(row.id),
      JSON.stringify(row),
    ]),
  );

const addedTo = (before: Map<string, string>, after: Map<string, string>) =>
  [...after.keys()].filter((id) => !before.has(id));

describe.each(IMPORT_PATHS)("what an import of item rows says it does (%s)", (path) => {
  it("keeps open an item the local list keeps listed, with the event of the machine that dropped it", async () => {
    const { all, sessionId } = machines(["Prune the pears", "Water the figs"]);
    const [a, b] = all as [Machine, Machine];
    const item = itemsOf(a, sessionId)[0]!;
    await clockAdvances();
    // The other machine takes the item off its list, which closes it there as not needed.
    rewrite(b, sessionId, ["Water the figs"]);
    await clockAdvances();
    // The later rewrite here keeps the item, so this list is the newer one.
    rewrite(a, sessionId, ["Prune the pears", "Water the figs", "Mend the fence"]);
    const bundle = fileOf(b);
    const request = requestOf(bundle, a);

    const preview = a.store.previewProjectDataImport(request);
    importThrough(path, a.store, bundle, request);

    expect(itemsOf(a, sessionId).find((row) => row.id === item.id)).toMatchObject({
      position: 0,
      text: "Prune the pears",
      retiredAt: null,
      status: "pending",
    });
    const events = (db: DatabaseSync) =>
      db
        .prepare(
          `SELECT id, from_status AS fromStatus, to_status AS toStatus, source, created_at AS createdAt
           FROM outstanding_item_events WHERE item_id = ? AND to_status = 'not_needed'`,
        )
        .all(item.id);
    expect(events(b.db)).toHaveLength(1);
    expect(events(a.db)).toEqual(events(b.db));
    expect(preview.keptLocal.outstanding_items).toBe(1);
    expect(preview.updates.outstanding_items ?? 0).toBe(0);
    expect(preview.replacedLocal).toEqual({});
    expect(listViolations(a.db)).toEqual([]);
  });

  it.each([
    ["was rewritten", true],
    ["stayed as it was", false],
  ])("confirms a file of items without their Session only while the local list %s", async (_name, rewritten) => {
    const { all, sessionId } = machines(["Prune the pears"]);
    const [a, b] = all as [Machine, Machine];
    rewrite(b, sessionId, ["Water the figs"]);
    const full = fileOf(b);
    const bundle: ProjectDataExport = {
      ...full,
      tables: { ...full.tables, sessions: [], session_work_summary_updates: [], work_events: [] },
    };
    const request = requestOf(bundle, a);
    const preview = a.store.previewProjectDataImport(request);
    await clockAdvances();
    if (rewritten) rewrite(a, sessionId, ["Prune the pears next week"]);
    const before = [rowsById(a, "outstanding_items"), rowsById(a, "outstanding_item_events")];
    const confirm = () => a.store.importProjectData({ ...request, expectedPlanDigest: preview.planDigest });

    if (!rewritten) {
      expect(confirm().changed).toBe(true);
      return;
    }
    expect(confirm).toThrow(expect.objectContaining({ code: "import_plan_changed" }));
    expect([rowsById(a, "outstanding_items"), rowsById(a, "outstanding_item_events")]).toEqual(before);
  });

  it("counts in the preview what the import reports and what the database then changed", async () => {
    const { all, sessionId } = machines(["Prune the pears", "Water the figs"]);
    const [a, b] = all as [Machine, Machine];
    await clockAdvances();
    rewrite(b, sessionId, ["Prune the pears", "Mend the fence", "Stake the plum"]);
    const full = fileOf(b);
    // One item of the list comes without a row, so the import adds one.
    const lost = full.tables.outstanding_items.find((row) => row.text === "Stake the plum")!.id;
    const bundle: ProjectDataExport = {
      ...full,
      tables: {
        ...full.tables,
        outstanding_items: full.tables.outstanding_items.filter((row) => row.id !== lost),
        outstanding_item_events: full.tables.outstanding_item_events.filter((row) => row.item_id !== lost),
      },
    };
    const request = requestOf(bundle, a);
    const items = rowsById(a, "outstanding_items");
    const events = rowsById(a, "outstanding_item_events");

    const preview = a.store.previewProjectDataImport(request);
    const result = importThrough(path, a.store, bundle, request);

    for (const key of ["additions", "updates", "replacedLocal", "keptLocal", "conflicts"] as const) {
      expect(result[key], key).toEqual(preview[key]);
    }
    const itemsAfter = rowsById(a, "outstanding_items");
    const changed = [...items].filter(([id, row]) => itemsAfter.get(id) !== row);
    expect(preview.additions.outstanding_items).toBe(2);
    expect(addedTo(items, itemsAfter)).toHaveLength(2);
    expect(preview.updates.outstanding_items).toBe(1);
    expect(preview.replacedLocal).toEqual({ outstanding_items: 1 });
    expect(changed).toHaveLength(1);
    expect(addedTo(events, rowsById(a, "outstanding_item_events"))).toHaveLength(
      preview.additions.outstanding_item_events!,
    );
    expect(itemsAfter.size - items.size).toBe(preview.additions.outstanding_items);
    expect(listViolations(a.db)).toEqual([]);
  });

  it("counts a recorded place past any list as the end of the list", () => {
    const { all, sessionId } = machines(["Prune the pears"]);
    const [a, b] = all as [Machine, Machine];
    rewrite(b, sessionId, ["Water the figs"]);
    const full = fileOf(b);
    const bundle: ProjectDataExport = {
      ...full,
      tables: {
        ...full.tables,
        outstanding_items: full.tables.outstanding_items.map((row) =>
          row.retired_at === null ? row : { ...row, position: Number.MAX_SAFE_INTEGER },
        ),
      },
    };

    importThrough(path, a.store, bundle, requestOf(bundle, a));

    expect(itemsOf(a, sessionId).map((row) => row.position)).toEqual([0, 1]);
    rewrite(a, sessionId, []);
    expect(() => fileOf(a)).not.toThrow();
  });
});

describe("an older file imported into an empty database", () => {
  /** Rows as an older release left them, placed by `placeOf`; both routes to this version must agree. */
  function expectSameAsUpgrade(list: string[], placeOf: (item: Item) => Pick<Item, "position" | "status">) {
    const { all, sessionId } = machines(["x", "y", "z", "x", "y"], 1);
    const [a] = all as [Machine];
    a.db
      .prepare("UPDATE sessions SET work_summary_json = json_set(work_summary_json, '$.nextSteps', json(?))")
      .run(JSON.stringify(list));
    a.db.exec("UPDATE outstanding_items SET position = position + 100");
    for (const item of itemsOf(a, sessionId)) {
      const { position, status } = placeOf({ ...item, position: item.position - 100 });
      a.db.prepare("UPDATE outstanding_items SET position = ?, status = ? WHERE id = ?").run(position, status, item.id);
    }
    const bundle = withoutRetiredAt(fileOf(a));
    const empty = machine(directory(), "empty");
    importThrough("bundle", empty.store, bundle, requestOf(bundle, empty));

    undoMigrationsAfter(a.db, 72);
    a.db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(a.db, { timeHashes: null });
    a.db.exec("COMMIT");

    expect(itemsOf(empty, sessionId)).toEqual(itemsOf(a, sessionId));
    expect(listViolations(empty.db)).toEqual([]);
  }

  it.each([21, 22, 23, 24, 25])("seed %i leaves what upgrading the same data in place leaves", (seed) => {
    const random = mulberry32(seed);
    const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)]!;
    const list = Array.from({ length: pick([0, 1, 2, 3]) }, () => pick(["x", "y", "z"]));
    expectSameAsUpgrade(list, (item) => ({
      position: random() < 0.5 ? item.position : item.position + 100,
      status: pick(STATUSES),
    }));
  });

  it("ranks rows of the same words by status, not by the place an older row happens to name", () => {
    // The completed row stands where the list holds its words; the pending one of the same words does not.
    expectSameAsUpgrade(["x"], (item) =>
      item.position === 0 ? { position: 0, status: "completed" } : { position: item.position + 100, status: "pending" },
    );
  });
});

describe.each(IMPORT_PATHS)("the released sample database, exported without the leaving times (%s)", (path) => {
  it("imports into an empty database with its lists and rows in step, and is idle again", () => {
    const sample = copySample(join(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite"));
    const source = new WorkIntelligenceStore(sample.databasePath);
    stores.push(source);
    const bundle = withoutRetiredAt(source.exportProjectData(everyProject(source)));
    expect(bundle.tables.outstanding_items.length).toBeGreaterThan(0);
    const empty = machine(directory(), "empty");
    const request = requestOf(bundle, empty);

    importThrough(path, empty.store, bundle, request);

    expect(listViolations(empty.db)).toEqual([]);
    expect(importThrough(path, empty.store, bundle, request).changed).toBe(false);
  });
});

/** A status written by leaving a list gives way to the list that won; a status someone chose does not. */
describe.each(IMPORT_PATHS)("the status of an item one side dropped from its list (%s)", (path) => {
  const [X, Y] = ["Prune the pears before the frost arrives", "Mend the fence"];
  const LONGER = `${X} next week`;

  /** Imports `from` into `to`, checking that the preview, the report and the rows agree. */
  function pull(from: Machine, to: Machine, older = false) {
    const bundle = older ? withoutRetiredAt(fileOf(from)) : fileOf(from);
    const request = requestOf(bundle, to);
    const rows = rowsById(to, "outstanding_items");
    const preview = to.store.previewProjectDataImport(request);
    const result = importThrough(path, to.store, bundle, request);
    for (const key of ["additions", "updates", "replacedLocal", "keptLocal", "conflicts"] as const) {
      expect(result[key], key).toEqual(preview[key]);
    }
    expect(result.changed).toBe(preview.writesData);
    const after = rowsById(to, "outstanding_items");
    const changed = [...rows].filter(([id, row]) => after.get(id) !== row).length;
    if (!preview.writesData) expect(changed).toBe(0);
    expect(importThrough(path, to.store, bundle, request).changed, "again").toBe(false);
    expect(listViolations(to.db)).toEqual([]);
    return { updates: preview.updates.outstanding_items ?? 0, kept: preview.keptLocal.outstanding_items ?? 0, changed };
  }

  const found = (on: Machine, sessionId: string, start: string) =>
    itemsOf(on, sessionId).find((row) => row.text.startsWith(start))!;
  const statusOf = (on: Machine, sessionId: string, start = "Prune") => found(on, sessionId, start).status;
  const mark = (on: Machine, sessionId: string, status: OutstandingItemStatus, start = "Prune") =>
    on.store.updateOutstandingItemStatus(found(on, sessionId, start).id, status, "web");

  /** Every machine takes every other's file, twice over; answers the statuses each then shows for the item. */
  function exchange(all: Machine[], sessionId: string): OutstandingItemStatus[] {
    for (let round = 0; round < 2; round += 1) {
      for (const from of all) for (const to of all) if (from !== to) pull(from, to);
    }
    return all.map((on) => statusOf(on, sessionId));
  }

  async function dropped(write: (a: Machine, sessionId: string) => void) {
    const { all, sessionId } = machines([X]);
    const [a, b] = all as [Machine, Machine];
    await clockAdvances();
    rewrite(b, sessionId, []);
    await clockAdvances();
    write(a, sessionId);
    await clockAdvances();
    return { a, b, sessionId };
  }

  it.each([
    ["an item added in front of it", [Y, X]],
    ["a longer wording of it", [LONGER]],
  ])("stays open where the newer list has %s, whichever imports first", async (_name, list) => {
    for (const forward of [true, false]) {
      const { a, b, sessionId } = await dropped((on, id) => rewrite(on, id, list));
      const order: Array<[Machine, Machine]> = forward
        ? [
            [b, a],
            [a, b],
          ]
        : [
            [a, b],
            [b, a],
          ];
      for (const [from, to] of order) pull(from, to);
      expect([statusOf(a, sessionId), statusOf(b, sessionId)]).toEqual(["pending", "pending"]);
    }
  });

  it("is kept on the side with the newer list, and counted as updated on the side that dropped it", async () => {
    const { a, b, sessionId } = await dropped((on, id) => rewrite(on, id, [Y, X]));
    expect(pull(b, a)).toEqual({ updates: 0, kept: 1, changed: 0 });
    expect(pull(a, b)).toEqual({ updates: 1, kept: 0, changed: 1 });
    expect(statusOf(b, sessionId)).toBe("pending");
  });

  it("is not counted once both hold the same closed copy and only the Session changed since", async () => {
    const { all, sessionId } = machines([X]);
    const [a, b] = all as [Machine, Machine];
    await clockAdvances();
    rewrite(b, sessionId, []);
    pull(b, a);
    await clockAdvances();
    b.store.updateSessionWorkSummary(
      {
        sessionId,
        idempotencyKey: "outcome",
        mode: "patch",
        workSummary: { outcomes: ["Measured the fence."] },
      },
      "web",
    );
    expect(pull(a, b)).toEqual({ updates: 0, kept: 0, changed: 0 });
    expect(pull(b, a)).toEqual({ updates: 0, kept: 0, changed: 0 });
    expect([statusOf(a, sessionId), statusOf(b, sessionId)]).toEqual(["not_needed", "not_needed"]);
  });

  it("stays as someone chose it: marked not needed there, then reworded here", async () => {
    const { all, sessionId } = machines([X]);
    const [a, b] = all as [Machine, Machine];
    await clockAdvances();
    mark(b, sessionId, "not_needed");
    await clockAdvances();
    rewrite(a, sessionId, [LONGER]);
    expect(exchange(all, sessionId)).toEqual(["not_needed", "not_needed"]);
  });

  it("stays completed where the machine that completed it rewrote the list after the other dropped it", async () => {
    const { all, sessionId } = machines([X]);
    const [a, b] = all as [Machine, Machine];
    await clockAdvances();
    mark(a, sessionId, "completed");
    await clockAdvances();
    rewrite(b, sessionId, []);
    await clockAdvances();
    rewrite(a, sessionId, [X, Y]);
    expect(exchange(all, sessionId)).toEqual(["completed", "completed"]);
  });

  it("is dropped on a machine that had not changed its list", async () => {
    const { a, b, sessionId } = await dropped(() => {});
    pull(b, a);
    expect(statusOf(a, sessionId)).toBe("not_needed");
  });

  it("is read from a file that records no leaving as closed by the list it is missing from", async () => {
    const { a, b, sessionId } = await dropped((on, id) => rewrite(on, id, [LONGER]));
    pull(b, a, true);
    expect(statusOf(a, sessionId)).toBe("pending");
  });

  it("stays open when the other machine changed and dropped it within one millisecond", async () => {
    const { all, sessionId } = machines([X]);
    const [a, b] = all as [Machine, Machine];
    await clockAdvances();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
    try {
      mark(b, sessionId, "completed");
      mark(b, sessionId, "pending");
      rewrite(b, sessionId, []);
    } finally {
      vi.useRealTimers();
    }
    await clockAdvances();
    rewrite(a, sessionId, [LONGER]);
    expect(exchange(all, sessionId)).toEqual(["pending", "pending"]);
  });

  it("is open again on both when both dropped it and one then listed it again", async () => {
    const { all, sessionId } = machines([X]);
    const [a, b] = all as [Machine, Machine];
    await clockAdvances();
    rewrite(b, sessionId, []);
    await clockAdvances();
    rewrite(a, sessionId, []);
    await clockAdvances();
    rewrite(a, sessionId, [X]);
    expect(exchange(all, sessionId)).toEqual(["pending", "pending"]);
  });

  it("compares the two copies as usual when both hold the Session in one version", async () => {
    const { all, sessionId } = machines([X]);
    const [a, b] = all as [Machine, Machine];
    await clockAdvances();
    rewrite(a, sessionId, []);
    pull(a, b);
    // The same Session on both, and one copy of the row left its list still pending, at an earlier version.
    b.db.exec("UPDATE outstanding_items SET status = 'pending', updated_at = created_at");
    pull(b, a);
    pull(a, b);
    expect([statusOf(a, sessionId), statusOf(b, sessionId)]).toEqual(["not_needed", "not_needed"]);
  });

  it("stays open where three machines dropped and listed it in turn", async () => {
    const { all, sessionId } = machines([X], 3);
    const [a, b, c] = all as [Machine, Machine, Machine];
    await clockAdvances();
    rewrite(c, sessionId, []);
    await clockAdvances();
    rewrite(b, sessionId, []);
    await clockAdvances();
    rewrite(c, sessionId, [Y]);
    await clockAdvances();
    rewrite(a, sessionId, [LONGER]);
    pull(b, c);
    pull(c, a);
    expect(statusOf(a, sessionId)).toBe("pending");
    expect(exchange(all, sessionId)).toEqual(["pending", "pending", "pending"]);
  });

  it("stays as chosen on a row an import retired, when a newer list holds it again", async () => {
    const { all, sessionId } = machines([X], 3);
    const [a, b, c] = all as [Machine, Machine, Machine];
    await clockAdvances();
    rewrite(b, sessionId, [X, Y]);
    pull(b, c);
    await clockAdvances();
    mark(c, sessionId, "not_needed", "Mend");
    await clockAdvances();
    rewrite(a, sessionId, [X, "Water the figs"]);
    pull(a, c);
    await clockAdvances();
    rewrite(b, sessionId, [X, Y, "Dig the bed"]);
    pull(c, b);
    expect(statusOf(b, sessionId, "Mend")).toBe("not_needed");
  });

  /** The status and both times of each item, the three values a row's standing is read from. */
  const standing = (on: Machine) =>
    on.db
      .prepare("SELECT id, status, updated_at AS updatedAt, retired_at AS retiredAt FROM outstanding_items ORDER BY id")
      .all();
  const pending = (on: Machine) => {
    const listed = on.store.listOutstandingItems({ status: "pending" });
    if (!("items" in listed)) throw new Error(listed.outcome);
    return listed.items.map((item) => item.text);
  };

  /**
   * Both machines drop the item, the second later than the first, whose list is then written last. The second then
   * holds what a release from before these rules leaves after importing the first: its Session, beside its own newer
   * copy of the row.
   */
  async function droppedByBoth(count: number) {
    const { all, sessionId } = machines([X, Y], count);
    const [a, b] = all as [Machine, Machine];
    await clockAdvances();
    rewrite(a, sessionId, [Y]);
    await clockAdvances();
    rewrite(b, sessionId, [Y, "Paint the shed"]);
    await clockAdvances();
    rewrite(a, sessionId, [Y, "Water the figs"]);
    await clockAdvances();
    const own = found(b, sessionId, "Prune");
    const at = b.db.prepare("SELECT updated_at AS updatedAt FROM outstanding_items WHERE id = ?").get(own.id)!;
    pull(a, b);
    b.db
      .prepare("UPDATE outstanding_items SET status = ?, updated_at = ?, retired_at = ? WHERE id = ?")
      .run(own.status, String(at.updatedAt), own.retiredAt, own.id);
    return { all, a, b, sessionId };
  }

  function upgrade(on: Machine) {
    undoMigrationsAfter(on.db, 72);
    on.db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(on.db, { timeHashes: null });
    on.db.exec("COMMIT");
  }

  it.each([
    ["one machine then lists it again", false, false],
    ["a third machine that always listed it writes last", true, false],
    ["one machine then lists it again, both upgraded from a release without leaving times", false, true],
  ])("is open again on every machine when both dropped it and %s", async (_name, third, upgraded) => {
    const { all, a, b, sessionId } = await droppedByBoth(third ? 3 : 2);
    if (upgraded) for (const on of [a, b]) upgrade(on);
    pull(b, a);
    pull(a, b);
    await clockAdvances();
    if (third) {
      const c = all[2]!;
      rewrite(c, sessionId, [X, Y, "Water the figs"]);
      pull(c, a);
      pull(c, b);
    } else {
      rewrite(a, sessionId, [X, Y, "Water the figs"]);
    }
    exchange(all, sessionId);
    for (const on of all) {
      expect(pending(on)).toContain(X);
      expect(standing(on).filter((row) => row.status !== "pending")).toEqual([]);
    }
    for (const on of all) expect(standing(on)).toEqual(standing(a));
  });

  it("keeps all three local values where the newer closed copy is only listed as a conflict", async () => {
    const { all, sessionId } = machines([X]);
    const [a, b] = all as [Machine, Machine];
    await clockAdvances();
    mark(a, sessionId, "not_needed");
    rewrite(a, sessionId, []);
    await clockAdvances();
    rewrite(b, sessionId, []);
    const before = standing(a);
    const bundle = fileOf(b);
    const request = requestOf(bundle, a, "merge");
    importThrough(path, a.store, bundle, request);
    expect(standing(a)).toEqual(before);
    expect(importThrough(path, a.store, bundle, request).changed).toBe(false);
  });

  it("reads one write as closed by leaving on both when one of its two copies records that", async () => {
    const { all, sessionId } = machines([X]);
    const [a, b] = all as [Machine, Machine];
    await clockAdvances();
    rewrite(a, sessionId, []);
    pull(a, b);
    b.db.exec("UPDATE outstanding_items SET retired_at = created_at");
    expect(pull(b, a)).toEqual({ updates: 0, kept: 0, changed: 0 });
    expect(pull(a, b)).toEqual({ updates: 1, kept: 0, changed: 1 });
    expect(standing(b)).toEqual(standing(a));
    expect(b.db.prepare("SELECT retired_at = updated_at AS closed FROM outstanding_items").get()).toEqual({
      closed: 1,
    });
  });

  it("takes all three values of a later chosen status from the machine whose Session lost", async () => {
    const { all, sessionId } = machines([X]);
    const [a, b] = all as [Machine, Machine];
    await clockAdvances();
    rewrite(a, sessionId, []);
    await clockAdvances();
    rewrite(b, sessionId, []);
    await clockAdvances();
    rewrite(a, sessionId, [Y]);
    await clockAdvances();
    mark(b, sessionId, "completed");
    pull(b, a);
    pull(a, b);
    expect(found(a, sessionId, "Prune").status).toBe("completed");
    expect(standing(b)).toEqual(standing(a));
  });

  it("counts two items of the same words apart where a file records no leaving", async () => {
    const [before, after] = ["Prune the pears before frost", "Prune the pears before snow"];
    const { all, sessionId } = machines([before, after]);
    const [a, b] = all as [Machine, Machine];
    await clockAdvances();
    rewrite(a, sessionId, [before, before]);
    await clockAdvances();
    rewrite(a, sessionId, [before]);
    await clockAdvances();
    rewrite(b, sessionId, [after]);
    pull(a, b, true);
    expect(pending(b)).toEqual([after]);
    expect(listViolations(b.db)).toEqual([]);
  });

  // Current behaviour, pinned: a completion that a later drop has already covered on one machine is gone from it, so
  // the order of imports decides between the two answers. Each order ends with every machine agreeing.
  it.each([
    ["the machine that completed it imports the drop first", true, "pending"],
    ["the newest list imports the completion first", false, "completed"],
  ] as const)("with a completion, a later drop and a newest list: %s", async (_name, dropFirst, expected) => {
    const { all, sessionId } = machines([X], 3);
    const [a, b, c] = all as [Machine, Machine, Machine];
    await clockAdvances();
    mark(c, sessionId, "completed");
    await clockAdvances();
    rewrite(b, sessionId, []);
    await clockAdvances();
    rewrite(a, sessionId, [LONGER]);
    if (dropFirst) {
      pull(b, c);
      pull(c, a);
    } else {
      pull(c, a);
      pull(b, a);
    }
    expect(exchange(all, sessionId)).toEqual([expected, expected, expected]);
  });
});
