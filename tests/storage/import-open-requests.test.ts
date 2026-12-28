import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectDataExport, ProjectDataRow } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A tracked project with a Session that lacks metadata, and its backfill request for one project or for all. */
function setup(scope: "project" | "all") {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const root = mkdtempSync(join(tmpdir(), "wi-open-requests-"));
  tempDirs.push(root);
  const project = store.addProject("Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "open-requests",
    title: "Fictional Session",
    summary: "Fictional summary.",
    changedFiles: [],
    verification: { status: "not_run" },
  });
  const result = store.createMetadataBackfillRequest(scope === "project" ? { projectId: project.id } : {});
  if (result.outcome !== "metadata_backfill_request") throw new Error(`Got ${result.outcome}.`);
  const db = (store as unknown as { db: DatabaseSync }).db;
  return { store, db };
}

/** The bundle with a second open request of the same scope, as another machine would have made it. */
function withSecondRequest(bundle: ProjectDataExport): ProjectDataExport {
  const copy = structuredClone(bundle);
  const requests = copy.tables.metadata_backfill_requests as unknown as ProjectDataRow[];
  requests.push({ ...requests[0]!, id: "second-request", idempotency_key: "second-request", status: "processing" });
  return copy;
}

const open = (db: DatabaseSync) =>
  db
    .prepare("SELECT COUNT(*) AS n FROM metadata_backfill_requests WHERE status IN ('pending', 'processing')")
    .get() as { n: number };

describe.each(["project", "all"] as const)("open backfill requests of one scope (%s) across an import", (scope) => {
  it.each(IMPORT_PATHS)("carries neither of two open ones in a file and counts them (%s path)", (path) => {
    const { store } = setup(scope);
    const bundle = withSecondRequest(store.exportProjectData({ type: "all" }));
    const target = new WorkIntelligenceStore(":memory:");
    stores.push(target);
    const result = importThrough(path, target, bundle);
    expect(result).toMatchObject({
      outcome: "project_data_imported",
      conflicts: { metadata_backfill_requests: 0 },
      openRequestsNotCarried: { metadata_backfill_requests: 2 },
    });
    expect(open((target as unknown as { db: DatabaseSync }).db)).toEqual({ n: 0 });
  });

  it.each(IMPORT_PATHS)("keeps the local one and counts the file's (%s path)", (path) => {
    const { store, db } = setup(scope);
    const bundle = store.exportProjectData({ type: "all" });
    const requests = bundle.tables.metadata_backfill_requests as unknown as ProjectDataRow[];
    requests[0] = { ...requests[0]!, id: "other-request", idempotency_key: "other-request" };
    const result = importThrough(path, store, bundle);
    expect(result).toMatchObject({
      outcome: "project_data_imported",
      conflicts: { metadata_backfill_requests: 0 },
      openRequestsNotCarried: { metadata_backfill_requests: 1 },
    });
    expect(open(db)).toEqual({ n: 1 });
  });
});

describe.each(IMPORT_PATHS)("a report request an Agent has taken, in a file (%s path)", (path) => {
  it("is not carried, and the result counts it", () => {
    const { store } = setup("project");
    const projectId = store.listProjects()[0]!.id;
    const created = store.createReportSynthesisRequest({ projectId, period: "week" });
    if (created.outcome !== "report_synthesis_request") throw new Error(`Got ${created.outcome}.`);
    store.getReportSynthesisContext({ requestId: created.request.id });
    const bundle = store.exportProjectData({ type: "all" });
    expect(bundle.tables.report_synthesis_requests).toMatchObject([{ status: "processing" }]);
    const target = new WorkIntelligenceStore(":memory:");
    stores.push(target);

    expect(importThrough(path, target, bundle)).toMatchObject({
      outcome: "project_data_imported",
      openRequestsNotCarried: { report_synthesis_requests: 1 },
    });
    expect(
      (target as unknown as { db: DatabaseSync }).db.prepare("SELECT * FROM report_synthesis_requests").all(),
    ).toEqual([]);
  });
});
