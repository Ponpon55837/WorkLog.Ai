// #659 R L-3: the import's refusal is one message (REST `error`), and its size must not follow the file's. A caller's
// string enters it only through `boundedText`; this file feeds both import paths the worst inputs and compares sizes.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BOUNDED_MESSAGE_UNITS, type ProjectDataExport } from "../../packages/core/src/index.js";
import { MAX_PROJECT_DATA_VALUE_LENGTH } from "../../packages/schema/src/index.js";
import { ProjectDataTransferError, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";
import { everyProject } from "../helpers/every-project.js";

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
  return source.exportProjectData(everyProject(source));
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

describe("an import refusal for stored times is a summary whose size does not follow the file's", () => {
  // The red team's two inputs: 3 values of 100,000 units (300,405 units before) and 2,000 values of 50 (219,127).
  const cases: Array<[string, number, number]> = [
    ["3 values of 10 units", 3, 10],
    ["3 values of 100,000 units", 3, 100_000],
    ["2,000 values of 50 units", 2_000, 50],
  ];
  for (const path of IMPORT_PATHS) {
    for (const [name, rows, valueLength] of cases) {
      it(`${path}: ${name} give one line for the column, at most 500 units in all`, () => {
        const bundle = exportedBundle(rows);
        rowsOf(bundle, "sessions").forEach((row, index) => {
          row.completed_at = `${index}-${"z".repeat(valueLength)}`;
        });
        const message = refusal(path, bundle);
        expect(message.split("\n")).toHaveLength(3);
        expect(message).toContain(`${rows} stored time value(s)`);
        expect(message).toContain(rows > 1 ? ` and ${rows - 1} other value(s) in ${rows - 1} row(s)` : "×1 —");
        expect(message.length).toBeLessThan(500);
      });
    }
  }

  it("words a file the same on both paths and whatever order its tables come in", () => {
    const messages = new Set<string>();
    for (const reversed of [false, true]) {
      for (const path of IMPORT_PATHS) {
        const bundle = exportedBundle(2);
        rowsOf(bundle, "sessions").forEach((row, index) => (row.completed_at = `not a time ${index}`));
        rowsOf(bundle, "work_events").forEach((row, index) => (row.occurred_at = `not a time either ${index}`));
        rowsOf(bundle, "projects").forEach((row) => (row.created_at = "never"));
        if (reversed) {
          const tables = (bundle as unknown as { tables: Record<string, Rows> }).tables;
          (bundle as unknown as { tables: Record<string, Rows> }).tables = Object.fromEntries(
            Object.entries(tables).reverse(),
          );
        }
        messages.add(refusal(path, bundle));
      }
    }
    expect([...messages]).toHaveLength(1);
    const lines = [...messages][0]!.split("\n");
    // The groups are in the order of the column lists, which run by table name, not of the file or of its tables.
    expect(lines.slice(1, -1).map((line) => line.trim().split(" ")[0])).toEqual([
      "projects.created_at",
      "sessions.completed_at",
      "work_events.occurred_at",
    ]);
  });
});

describe("a transfer error is at most 8,192 units, whoever worded it", () => {
  it("cuts a message nobody bounded and keeps it unchanged when it is built again from its own message", () => {
    const planted = new ProjectDataTransferError("invalid_input", `line\n${"y".repeat(100_000)}`);
    expect(planted.message.length).toBe(BOUNDED_MESSAGE_UNITS);
    expect(planted.message.startsWith("line\n")).toBe(true);
    expect(new ProjectDataTransferError(planted.code, planted.message).message).toBe(planted.message);
    expect(new ProjectDataTransferError("invalid_input", "short").message).toBe("short");
  });
});
