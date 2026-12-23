// What an import's plan says and what its writes do are one thing: the scope a request holds, the order rows take it
// in, the conventions named by the digest, and what an audit row's earlier content is read as.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectDataExport, ProjectDataImportResult } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";

type RequestTable = "metadata_backfill_requests" | "agent_review_requests" | "outstanding_cleanup_requests";
const REVIEW = "agent_review_requests";

const undo: Array<() => void> = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
});

const at = (minute: number) => new Date(Date.UTC(2030, 0, 1, 0, minute)).toISOString();

function machine() {
  const parent = mkdtempSync(join(tmpdir(), "wi-plan-writes-"));
  undo.push(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, "p");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  undo.push(() => store.close());
  const projectId = store.addProject("Plan fixture", root).id;
  store.updateProject(projectId, { status: "tracked" });
  return { store, db: (store as unknown as { db: DatabaseSync }).db, root, projectId };
}
type Machine = ReturnType<typeof machine>;

function pair() {
  const a = machine();
  const b = machine();
  const remap = [{ from: canonicalizeProjectRoot(a.root), to: canonicalizeProjectRoot(b.root) }];
  const file = () => structuredClone(a.store.exportProjectData({ type: "all" }));
  const input = (bundle: ProjectDataExport, path: ImportPath = "bundle") =>
    importInputThrough(path, bundle, { remap, strategy: "newer-wins" });
  return { a, b, remap, file, input };
}

/** Stores a request of `table` in `status`, last changed at `minute`. */
function put(m: Machine, table: RequestTable, id: string, status: string, minute: number, closed = false): void {
  const row: Record<string, SQLInputValue> = {
    id,
    idempotency_key: id,
    project_id: m.projectId,
    status,
    requested_at: at(0),
    completed_at: closed ? at(minute) : null,
  };
  if (table !== "outstanding_cleanup_requests") row.started_at = closed ? null : at(minute);
  if (table === "metadata_backfill_requests")
    Object.assign(row, { scope_type: "project", source_session_ids_json: "[]" });
  else row.item_count = 1;
  if (table === REVIEW) row.omitted_count = 0;
  const columns = Object.keys(row);
  m.db
    .prepare(`INSERT INTO ${table} (${columns.join()}) VALUES (${columns.map(() => "?").join()})`)
    .run(...Object.values(row));
}

const refusals = (result: ProjectDataImportResult, table: RequestTable) =>
  (result.conflictGroups ?? []).filter((group) => group.table === table).map((group) => group.reason);

/** The file's review request again under another id, still open. */
const second = (file: ProjectDataExport) => ({ ...file.tables[REVIEW][0]!, id: "new", idempotency_key: "new" });

describe("the open request of a scope", () => {
  it.each([
    ["metadata_backfill_requests", "pending"],
    ["metadata_backfill_requests", "processing"],
    [REVIEW, "pending"],
    [REVIEW, "processing"],
    [REVIEW, "failed"],
    ["outstanding_cleanup_requests", "pending"],
    ["outstanding_cleanup_requests", "awaiting_review"],
  ] as const)("%s: a stored request does not reopen beside a %s one", (table, held) => {
    const { a, b, file, input } = pair();
    put(b, table, "held", held, 1, held === "failed");
    put(b, table, "again", "cancelled", 1, true);
    put(a, table, "again", "pending", 9);
    const bundle = file();
    bundle.tables[table][0]!.requested_at = at(9);
    // A closed request is above every open copy of it, so the file's copy is not a write that could be refused.
    expect(refusals(b.store.importProjectData(input(bundle)), table)).toEqual([]);
    expect(b.db.prepare(`SELECT status FROM ${table} WHERE id = 'again'`).get()).toEqual({ status: "cancelled" });
  });

  it("an open request keeps its own state: the file's open copy is not carried", () => {
    const { a, b, file, input } = pair();
    put(b, REVIEW, "r", "pending", 1);
    put(a, REVIEW, "r", "processing", 9);
    b.store.importProjectData(input(file()));
    expect(b.db.prepare(`SELECT status FROM ${REVIEW}`).get()).toEqual({ status: "pending" });
  });

  it("a file's older open copy of a request closed here holds nothing", () => {
    const { a, b, file, input } = pair();
    put(b, REVIEW, "old", "cancelled", 9, true);
    put(a, REVIEW, "old", "pending", 1);
    const bundle = file();
    bundle.tables[REVIEW].push(second(bundle));
    b.store.importProjectData(input(bundle));
    expect(b.db.prepare(`SELECT id FROM ${REVIEW} WHERE status = 'pending'`).all()).toEqual([]);
  });

  it("a request closed here stays closed beside a new open one of the same file", () => {
    const { a, b, file, input } = pair();
    put(b, REVIEW, "stored", "cancelled", 1, true);
    put(a, REVIEW, "stored", "pending", 9);
    const bundle = file();
    bundle.tables[REVIEW].unshift(second(bundle));
    expect(refusals(b.store.importProjectData(input(bundle)), REVIEW)).toEqual([]);
    expect(b.db.prepare(`SELECT id, status FROM ${REVIEW} ORDER BY id`).all()).toEqual([
      { id: "stored", status: "cancelled" },
    ]);
  });

  it("a held scope is left alone: neither open request of the file is carried, and both are counted", () => {
    const { a, b, file, input } = pair();
    put(b, REVIEW, "r", "pending", 1);
    put(a, REVIEW, "r", "processing", 9);
    const bundle = file();
    bundle.tables[REVIEW].push(second(bundle));
    const result = b.store.importProjectData(input(bundle));
    expect(refusals(result, REVIEW)).toEqual([]);
    expect(result.openRequestsNotCarried).toEqual({ [REVIEW]: 2 });
  });
});

function record(m: Machine, key: string): string {
  const result = m.store.recordKnowledge({
    projectRoot: m.root,
    idempotencyKey: key,
    kind: "gotcha",
    title: key,
    body: key,
  });
  if (!("knowledge" in result)) throw new Error("not recorded");
  return result.knowledge.id;
}
const mark = (m: Machine, knowledgeId: string, confirmed = true) =>
  m.store.setKnowledgeConvention({ projectRoot: m.root, knowledgeId, confirmed });
const update = (m: Machine, knowledgeId: string, change: { body: string } | { confirm: true }) =>
  m.store.updateKnowledge({ projectRoot: m.root, knowledgeId, ...change });

it("a plan that withdraws the same number of other conventions is stale", () => {
  const { a, b, remap, file, input } = pair();
  const ids = ["1", "2", "3"].map((key) => record(a, key)).sort();
  b.store.importProjectData(input(file()));
  mark(b, ids[0]!);
  mark(b, ids[1]!);
  for (const id of ids) update(a, id, { body: `${id} changed` });
  const bundle = file();
  const preview = b.store.previewProjectDataImport(input(bundle));
  expect(preview.conventionsWithdrawn).toBe(2);
  mark(b, ids[1]!, false);
  mark(b, ids[2]!);
  expect(() =>
    b.store.importProjectData({ bundle, remap, strategy: "newer-wins", expectedPlanDigest: preview.planDigest }),
  ).toThrow("匯入計畫與你看到的預覽不同");
});

describe("the earlier content of a withdrawn confirmation", () => {
  /** The file says the manual confirmation was withdrawn, with `before` as its audit row's earlier content. */
  function withdraw(bundle: ProjectDataExport, before: string): string {
    const report = bundle.tables.knowledge_feedback.find((row) => row.kind === "manual_confirm")!;
    report.reversed_at = report.occurred_at!;
    bundle.tables.knowledge_audit.find((row) => row.id === report.id)!.before_json = before;
    return String(report.occurred_at);
  }

  const NO_SNAPSHOT = [
    "[]",
    '{"review":null}',
    '{"review":{"reason":"contradicted"}}',
    '{"lastConfirmedAt":{}}',
    '{"lastConfirmedSessionId":{"a":1}}',
  ];
  it.each(IMPORT_PATHS.flatMap((path) => NO_SNAPSHOT.map((before) => [path, before] as const)))(
    "%s: %s is no snapshot, so the confirmation and the convention stay",
    (path, before) => {
      const { a, b, file, input } = pair();
      const id = record(a, "k");
      b.store.importProjectData(input(file()));
      mark(b, id);
      update(a, id, { confirm: true });
      const bundle = file();
      const confirmedAt = withdraw(bundle, before);
      expect(b.store.previewProjectDataImport(input(bundle, path)).conventionsWithdrawn ?? 0).toBe(0);
      expect(b.store.importProjectData(input(bundle, path)).conventionsWithdrawn ?? 0).toBe(0);
      expect(
        b.db.prepare("SELECT last_confirmed_at, convention_confirmed_at IS NULL AS gone FROM knowledge").get(),
      ).toEqual({ last_confirmed_at: confirmedAt, gone: 0 });
    },
  );

  it.each(IMPORT_PATHS)("%s: a snapshot with a review takes the convention with it, as the preview says", (path) => {
    const { a, b, file, input } = pair();
    const id = record(a, "k");
    b.store.importProjectData(input(file()));
    mark(b, id);
    update(a, id, { confirm: true });
    const bundle = file();
    withdraw(bundle, JSON.stringify({ review: { reason: "contradicted", at: at(0) } }));
    expect(b.store.previewProjectDataImport(input(bundle, path)).conventionsWithdrawn).toBe(1);
    expect(b.store.importProjectData(input(bundle, path)).conventionsWithdrawn).toBe(1);
    expect(
      b.db.prepare("SELECT last_confirmed_at, convention_confirmed_at IS NULL AS gone FROM knowledge").get(),
    ).toEqual({ last_confirmed_at: null, gone: 1 });
  });

  it("frees no place among the five conventions of a project", () => {
    const { a, b, file, input } = pair();
    const id = record(a, "T");
    b.store.importProjectData(input(file()));
    mark(b, id);
    for (const key of ["L1", "L2", "L3", "L4"]) mark(b, record(b, key));
    update(a, id, { confirm: true });
    mark(a, record(a, "New"));
    const bundle = file();
    withdraw(bundle, '{"review":null}');
    b.store.importProjectData(input(bundle));
    expect(
      b.db
        .prepare(
          `SELECT COUNT(*) AS n FROM knowledge
           WHERE convention_confirmed_at IS NOT NULL AND status = 'active' AND review_json IS NULL`,
        )
        .get(),
    ).toEqual({ n: 5 });
  });
});
