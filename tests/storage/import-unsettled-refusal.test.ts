import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";

// #659 mcp-a round 7 (red team round 6 L-1): an import refuses a row whose redaction does not settle, and changes
// nothing. No input makes the real redaction run more than three rounds (fuzzed), so this file makes redaction never
// settle by replacing `redactRow` for a title that starts with "Never settles". Both import paths run each row through
// the one row pipeline (`importedRow`), so on both the first redaction is replaced too and every round changes the
// row; the credential in the title is not what starts the loop. Nothing in the product is added for the test. The
// branch goes with the loop when #675 makes redaction idempotent.
vi.mock("../../packages/storage/src/project-data-export.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../packages/storage/src/project-data-export.js")>();
  return {
    ...actual,
    redactRow: ((...args: Parameters<typeof actual.redactRow>) => {
      const redacted = actual.redactRow(...args);
      const title = redacted.row.title;
      if (typeof title !== "string" || !title.startsWith("Never settles")) return redacted;
      return { ...redacted, row: { ...redacted.row, title: `${title}.` } };
    }) as typeof actual.redactRow,
  };
});

const ROOT = resolve("/wi-fixture/unsettled-refusal");
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function open(): { store: WorkIntelligenceStore; db: DatabaseSync } {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return { store, db: (store as unknown as { db: DatabaseSync }).db };
}

describe("an import refuses a row whose redaction does not settle (#659 mcp-a round 7)", () => {
  it("L-1: refuses the whole file on both paths and leaves the revision, audits and rows as they were", () => {
    const origin = open();
    const project = origin.store.addProject("Synthetic unsettled", ROOT);
    origin.store.updateProject(project.id, { status: "tracked" });
    const finalized = origin.store.finalizeSession({
      projectRoot: ROOT,
      idempotencyKey: "session",
      title: "Synthetic session",
      summary: "Synthetic.",
      completedAt: "2031-03-01T00:00:00.000Z",
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
    });
    if (finalized.outcome !== "finalized") throw new Error("Expected a Session.");
    const recorded = origin.store.recordKnowledge({
      projectRoot: ROOT,
      idempotencyKey: "knowledge",
      kind: "gotcha",
      title: "Synthetic rule",
      body: "Synthetic.",
      appliesTo: ["src/a.ts"],
    });
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    const bundle = origin.store.exportProjectData({ type: "project", projectId: project.id });
    // Built at run time so no credential literal is in the source.
    const credential = `${["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_")}`;
    const changed = structuredClone(bundle);
    (changed.tables.knowledge[0] as Record<string, unknown>).title = `Never settles ${credential}`;
    (changed.tables.sessions[0] as Record<string, unknown>).title = "Changed session title";

    for (const path of IMPORT_PATHS) {
      const { store, db } = open();
      importThrough(path, store, bundle);
      const revision = store.getChangeToken().dataRevision;
      const state = () => ({
        audits: (db.prepare("SELECT COUNT(*) AS n FROM project_data_import_audits").get() as { n: number }).n,
        knowledge: db.prepare("SELECT title, body FROM knowledge").all(),
        sessions: db.prepare("SELECT title FROM sessions").all(),
        revision: store.getChangeToken().dataRevision,
      });
      const before = state();
      expect(before.revision).toBe(revision);
      expect(() => importThrough(path, store, changed), path).toThrow(
        /tables\.knowledge\[0\] 遮蔽憑證後在 8 輪內沒有穩定/,
      );
      expect(state(), path).toEqual(before);
    }
  });
});
