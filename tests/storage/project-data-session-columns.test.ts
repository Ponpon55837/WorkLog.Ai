import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { seedProjectDataWorld, type SeededProjectDataWorld } from "./project-data-world.js";
import { everyProject } from "../helpers/every-project.js";

// A row that repeats its target's Session in a column of its own (`void_audit.session_id`, a review item's
// `source_session_id`) is deleted by that column when the Session is deleted for good. A file that makes the two differ
// would have the deletion of one Session take a row that records another, so an import refuses it.

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function seedWorld(): SeededProjectDataWorld {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-session-columns-"));
  tempDirs.push(root);
  const world = seedProjectDataWorld(root);
  stores.push(world.store);
  return world;
}

function emptyStore(): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return store;
}

/** The seeded world's one void record: it targets a piece of Evidence of its Session. */
const voidRow = (bundle: ProjectDataExport) => {
  const row = bundle.tables.void_audit.find((candidate) => candidate.target_type === "evidence");
  if (!row) throw new Error("The fixture has a void record of Evidence.");
  return row;
};

describe.each(IMPORT_PATHS)("an import (%s) of a void record", (path) => {
  it("accepts the records a store writes: a Session's own, and a piece of Evidence of its Session", () => {
    const { store, sessionIds } = seedWorld();
    const bundle = store.exportProjectData(everyProject(store));
    bundle.tables.void_audit.push({
      ...voidRow(bundle),
      id: "void-own",
      target_type: "session",
      target_id: sessionIds[0][1],
      session_id: sessionIds[0][1],
    });
    expect(bundle.tables.void_audit.map((row) => row.target_type).sort()).toEqual(["evidence", "session"]);
    const destination = emptyStore();
    const result = importThrough(path, destination, bundle);
    expect(result.conflicts.void_audit ?? 0).toBe(0);
    expect(destination.exportProjectData(everyProject(destination)).tables.void_audit).toHaveLength(2);
  });

  it("refuses a Session record held by another Session", () => {
    const { store, sessionIds } = seedWorld();
    const bundle = store.exportProjectData(everyProject(store));
    const added = {
      ...voidRow(bundle),
      id: "void-mismatch",
      target_type: "session",
      target_id: sessionIds[0][1],
      session_id: sessionIds[0][0],
    };
    bundle.tables.void_audit.push(added);
    const destination = emptyStore();
    const preview = destination.previewProjectDataImport({ bundle });
    expect(preview.conflicts.void_audit).toBe(1);
    expect(preview.conflictDetails.map((detail) => detail.reason)).toContain(
      "作廢紀錄的 Session 與它的目標所屬的 Session 不一致。",
    );
    const result = importThrough(path, destination, bundle);
    expect(result.conflicts.void_audit).toBe(1);
    expect(
      destination.exportProjectData(everyProject(destination)).tables.void_audit.map((row) => row.id),
    ).not.toContain("void-mismatch");
  });

  it("refuses an Evidence record held by a Session other than the Evidence's", () => {
    const { store, sessionIds } = seedWorld();
    const bundle = store.exportProjectData(everyProject(store));
    voidRow(bundle).session_id = sessionIds[0][1];
    const preview = emptyStore().previewProjectDataImport({ bundle });
    expect(preview.conflicts.void_audit).toBe(1);
    expect(preview.conflictDetails.map((detail) => detail.reason)).toContain(
      "作廢紀錄的 Session 與它的目標所屬的 Session 不一致。",
    );
  });

  it("takes the Evidence's Session from the database that already holds it, not from the file", () => {
    const { store, sessionIds } = seedWorld();
    const bundle = store.exportProjectData(everyProject(store));
    const destination = emptyStore();
    importThrough(path, destination, bundle);
    // The file now says the Evidence belongs to the other Session, and the record agrees with the file.
    const evidence = bundle.tables.evidence.find((row) => row.id === voidRow(bundle).target_id);
    if (!evidence) throw new Error("The fixture has the Evidence.");
    evidence.session_id = sessionIds[0][1];
    const record = voidRow(bundle);
    record.id = "void-new";
    record.session_id = sessionIds[0][1];
    const preview = destination.previewProjectDataImport({ bundle });
    // The Evidence is another Session's here, so it is refused, and the record with it.
    expect(preview.conflictDetails.map(({ table, id, category }) => ({ table, id, category }))).toEqual([
      { table: "evidence", id: evidence.id, category: "dependency" },
      { table: "void_audit", id: "void-new", category: "dependency" },
    ]);
  });
});

describe.each(IMPORT_PATHS)("an import (%s) of an Agent review item", (path) => {
  it("refuses a decision item whose source Session is not its decision's Session", () => {
    const { store, sessionIds } = seedWorld();
    const bundle = store.exportProjectData(everyProject(store));
    const decision = bundle.tables.session_decisions.find((row) => row.session_id === sessionIds[0][0]);
    const item = bundle.tables.agent_review_request_items[0];
    if (!decision || !item) throw new Error("The fixture has a decision and a review item.");
    item.item_id = decision.id ?? null;
    const consistent = emptyStore().previewProjectDataImport({ bundle });
    expect(consistent.conflicts.agent_review_request_items ?? 0).toBe(0);

    item.source_session_id = sessionIds[1][0];
    const destination = emptyStore();
    const preview = destination.previewProjectDataImport({ bundle });
    expect(preview.conflicts.agent_review_request_items).toBe(1);
    expect(preview.conflictDetails.map((detail) => detail.reason)).toContain(
      "Agent 審查項目的來源 Session 與它引用的決策所屬的 Session 不一致。",
    );
    expect(importThrough(path, destination, bundle).conflicts.agent_review_request_items).toBe(1);
  });
});
