// #659 R L-3: the import's refusal is one message (REST `error`), and its size must not follow the file's. A caller's
// string enters it only through `boundedText`; this file feeds both import paths the worst inputs and compares sizes.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { MAX_PROJECT_DATA_VALUE_LENGTH } from "../../packages/schema/src/index.js";
import { ProjectDataTransferError, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";

type Rows = Array<Record<string, unknown>>;

function exportedBundle(sessions: number): ProjectDataExport {
  const source = new WorkIntelligenceStore(":memory:");
  const root = mkdtempSync(join(tmpdir(), "wi-import-bound-"));
  const project = source.addProject("Synthetic bound project", root);
  source.updateProject(project.id, { status: "tracked" });
  for (let index = 0; index < sessions; index += 1) {
    source.finalizeSession({
      projectRoot: root,
      idempotencyKey: `bound-${index}`,
      title: `Synthetic ${index}`,
      summary: "Synthetic.",
      completedAt: new Date(Date.parse("2026-03-01T00:00:00.000Z") + index * 60_000).toISOString(),
      events: [{ type: "execution", summary: `Synthetic event ${index}` }],
    });
  }
  return source.exportProjectData({ type: "all" });
}

const rowsOf = (bundle: ProjectDataExport, table: string): Rows =>
  (bundle as unknown as { tables: Record<string, Rows> }).tables[table]!;

function refusal(path: ImportPath, bundle: ProjectDataExport): string {
  const store = new WorkIntelligenceStore(":memory:");
  try {
    store.importProjectData(importInputThrough(path, bundle));
  } catch (error) {
    if (error instanceof ProjectDataTransferError) return error.message;
    throw error;
  }
  throw new Error("The import was accepted.");
}

describe("an import refusal names a caller's column at most 64 units long", () => {
  for (const path of IMPORT_PATHS) {
    it(`${path}: a too-long value under a 65-unit and a 100,000-unit column gives messages of equal size`, () => {
      const messageFor = (length: number) => {
        const bundle = exportedBundle(1);
        rowsOf(bundle, "sessions")[0]![`${"c".repeat(length)}`] = "x".repeat(MAX_PROJECT_DATA_VALUE_LENGTH + 1);
        return refusal(path, bundle);
      };
      const long = messageFor(100_000);
      expect(long).toContain(`tables.sessions[0].${"c".repeat(64)}…`);
      expect(long).not.toContain("c".repeat(65));
      expect(long.length).toBe(messageFor(65).length);
    });
  }
});
