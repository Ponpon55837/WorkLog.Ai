import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport, ProjectDataRow } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";
import { shareRequests } from "../helpers/shared-request.js";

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

function machine(projectId?: string) {
  const parent = mkdtempSync(join(tmpdir(), "wi-request-scope-"));
  tempDirs.push(parent);
  const root = join(parent, "p");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const db = (store as unknown as { db: DatabaseSync }).db;
  if (!projectId) {
    projectId = store.addProject("Scope fixture", root).id;
    store.updateProject(projectId, { status: "tracked" });
  }
  return { store, db, root, projectId };
}

type Machine = ReturnType<typeof machine>;

/** A Session with a decision and a next step, so each of the three requests has something to work on. */
function finalize(m: Machine) {
  tick();
  const result = m.store.finalizeSession({
    projectRoot: m.root,
    idempotencyKey: `scope-${(keys += 1)}`,
    title: "Fictional Session",
    summary: "Fictional summary.",
    changedFiles: [],
    verification: { status: "not_run" },
    workSummary: {
      outcomes: ["Fictional outcome"],
      scope: [],
      decisions: [{ text: `Fictional decision ${keys}`, origin: "agent_autonomous" }],
      verification: [],
      nextSteps: [`Fictional next step ${keys}`],
    },
  });
  if (result.outcome !== "finalized") throw new Error(`Got ${result.outcome}.`);
}

const KINDS = [
  {
    table: "metadata_backfill_requests",
    open: ["pending", "processing"],
    create: (m: Machine) => m.store.createMetadataBackfillRequest({ projectId: m.projectId }),
    cancel: (m: Machine, id: string) => m.store.cancelMetadataBackfillRequest(id),
  },
  {
    table: "agent_review_requests",
    open: ["pending", "processing", "failed"],
    create: (m: Machine) =>
      m.store.createAgentReviewRequest({ projectId: m.projectId, idempotencyKey: `review-${(keys += 1)}` }),
    cancel: (m: Machine, id: string) => m.store.cancelAgentReviewRequest(id),
  },
  {
    table: "outstanding_cleanup_requests",
    open: ["pending", "awaiting_review"],
    create: (m: Machine) =>
      m.store.createOutstandingCleanupRequest({ projectId: m.projectId, idempotencyKey: `cleanup-${(keys += 1)}` }),
    cancel: (m: Machine, id: string) => m.store.cancelOutstandingCleanupRequest(id),
  },
] as const;

type Kind = (typeof KINDS)[number];

function request(m: Machine, kind: Kind): string {
  tick();
  const result = kind.create(m);
  if (!("request" in result)) throw new Error(JSON.stringify(result));
  return result.request.id;
}

const rowsOf = (m: Machine, kind: Kind) =>
  m.db.prepare(`SELECT * FROM ${kind.table} ORDER BY id`).all() as unknown as ProjectDataRow[];

/** The requests of the file that this computer now holds as another's work: none for a table without that status. */
const elsewhereOf = (m: Machine, kind: Kind) =>
  rowsOf(m, kind)
    .filter((row) => row.status === "elsewhere")
    .map((row) => row.id);
const comes = (kind: Kind, ids: string[]) => (kind.table === "metadata_backfill_requests" ? [] : ids.sort());

const openOf = (m: Machine, kind: Kind) =>
  rowsOf(m, kind).filter((row) => kind.open.includes(String(row.status) as never));

const fileOf = (from: Machine) =>
  structuredClone(from.store.exportProjectData({ type: "project", projectId: from.projectId }));

/** Imports `file` of `from` into `to`, tracked again, as a second computer sets itself up. */
function load(to: Machine, from: Machine, path: ImportPath, file: ProjectDataExport = fileOf(from)) {
  tick();
  const remap = [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) }];
  const result = to.store.importProjectData(importInputThrough(path, file, { remap, strategy: "newer-wins" }));
  to.store.updateProject(to.projectId, { status: "tracked" });
  return result;
}

/** A second open request in the file, as another computer would have made it. */
function withExtraRequest(file: ProjectDataExport, kind: Kind, status: string = "pending"): ProjectDataExport {
  const copy = structuredClone(file);
  const requests = copy.tables[kind.table] as unknown as ProjectDataRow[];
  requests.push({ ...requests[0]!, id: "extra-request", idempotency_key: "extra-request", status });
  return copy;
}

describe.each(KINDS)("one open request of $table per scope across an import", (kind) => {
  it.each(IMPORT_PATHS)("replaces a cancelled request with the new one and then changes nothing (%s)", (path) => {
    const a = machine();
    finalize(a);
    const first = request(a, kind);
    const b = machine(a.projectId);
    load(b, a, path);
    shareRequests(a.db, b.db, kind.table);
    tick();
    kind.cancel(a, first);
    const second = request(a, kind);
    const file = fileOf(a);
    const imported = load(b, a, path, file);
    expect(imported.conflicts[kind.table]).toBe(0);
    // The new request is still open where the file was written, so it is not open here.
    expect(openOf(b, kind)).toEqual([]);
    expect(rowsOf(b, kind).find((row) => row.id === first)?.status).toBe("cancelled");
    expect(elsewhereOf(b, kind)).toEqual(comes(kind, [second]));
    const after = rowsOf(b, kind);
    expect(load(b, a, path, file).changed).toBe(false);
    expect(rowsOf(b, kind)).toEqual(after);
  });

  it.each(IMPORT_PATHS)("keeps the local open request beside the other one of the file (%s)", (path) => {
    const a = machine();
    finalize(a);
    request(a, kind);
    const b = machine(a.projectId);
    load(b, a, path);
    shareRequests(a.db, b.db, kind.table);
    const file = fileOf(a);
    const requests = file.tables[kind.table] as unknown as ProjectDataRow[];
    requests[0] = { ...requests[0]!, id: "other-request", idempotency_key: "other-request" };
    const result = load(b, a, path, file);
    expect(result.conflictGroups.filter((group) => group.table === kind.table)).toEqual([]);
    expect(openOf(b, kind)).toHaveLength(1);
    expect(elsewhereOf(b, kind)).toEqual(comes(kind, ["other-request"]));
  });

  it.each(IMPORT_PATHS)("opens neither of the two open requests of a file (%s)", (path) => {
    const a = machine();
    finalize(a);
    const first = request(a, kind);
    const target = machine(a.projectId);
    const result = load(target, a, path, withExtraRequest(fileOf(a), kind));
    expect(result.conflictGroups.filter((group) => group.table === kind.table)).toEqual([]);
    expect(openOf(target, kind)).toEqual([]);
    expect(elsewhereOf(target, kind)).toEqual(comes(kind, [first, "extra-request"]));
  });
});

describe("open backfill requests across an import", () => {
  const kind = KINDS[0];

  it.each(IMPORT_PATHS)("never leaves two open ones after a cancel and a new request elsewhere (%s)", (path) => {
    let doubled = 0;
    // The file's row order follows the random ids, so one round would not meet both orders.
    for (let round = 0; round < 14; round += 1) {
      const a = machine();
      finalize(a);
      const first = request(a, kind);
      const b = machine(a.projectId);
      load(b, a, path);
      shareRequests(a.db, b.db, kind.table);
      tick();
      b.store.cancelMetadataBackfillRequest(first);
      finalize(a);
      request(a, kind);
      tick();
      a.store.getMetadataBackfillContext({ requestId: first });
      load(b, a, path);
      if (openOf(b, kind).length > 1) doubled += 1;
    }
    expect(doubled).toBe(0);
  });

  it.each(IMPORT_PATHS)("adds none where this database already holds two open ones (%s)", (path) => {
    const a = machine();
    finalize(a);
    const first = request(a, kind);
    const b = machine(a.projectId);
    load(b, a, path);
    shareRequests(a.db, b.db, kind.table);
    const { walk_seq: _stamp, ...stored } = rowsOf(b, kind)[0]!;
    const second = { ...stored, id: "second-local", idempotency_key: "second-local", status: "processing" };
    const columns = Object.keys(second);
    // The state an earlier version left, which the index of this one refuses.
    b.db.exec("DROP INDEX idx_metadata_backfill_requests_open");
    b.db
      .prepare(`INSERT INTO ${kind.table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
      .run(...columns.map((column) => second[column as keyof typeof second] as string | null));
    load(b, a, path, withExtraRequest(fileOf(a), kind));
    expect(
      openOf(b, kind)
        .map((row) => row.id)
        .sort(),
    ).toEqual([first, "second-local"].sort());
  });

  it.each(IMPORT_PATHS)("carries no open request, for a project or for all (%s)", (path) => {
    const a = machine();
    finalize(a);
    request(a, kind);
    tick();
    a.store.createMetadataBackfillRequest({});
    const all = a.store.exportProjectData({ type: "all" });
    const target = machine(a.projectId);
    const result = load(target, a, path, structuredClone(all));
    expect(result.conflicts.metadata_backfill_requests).toBe(0);
    expect(rowsOf(target, kind)).toEqual([]);
  });
});
