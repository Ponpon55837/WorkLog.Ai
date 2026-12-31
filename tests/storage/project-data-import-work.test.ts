import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import {
  vmStepsAvailable,
  withProcessReadProbe,
  type ReadProbeTotals,
} from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { writeSyntheticProjectExport } from "../helpers/synthetic-project-export.js";

/** The work of one import (or preview) of a file whose every row is already stored alike. */
interface Measured {
  /** Rows of the file. */
  fileRows: number;
  fileSessions: number;
  totals: ReadProbeTotals;
}

const SIZES = [150, 300] as const;
/** The same at both sizes: the citation rule copies the file's Sessions only where the file has Knowledge. */
const KNOWLEDGE_ROWS = 3;
const OPERATIONS = ["preview", "import"] as const;
const measured = new Map<string, Measured>();
const directories: string[] = [];

/** `[at the smaller size, at the larger size]`. */
function pair(operation: (typeof OPERATIONS)[number]): [Measured, Measured] {
  const [small, large] = SIZES.map((size) => measured.get(`${operation}:${size}`)!);
  return [small!, large!];
}

/** Statements that walk a table the file fills, or the open items it asks for by Session, whatever rows they return. */
function walksOfAskedTables(totals: ReadProbeTotals): string[] {
  return totals.unbounded
    .filter(({ steps }) => steps.some((step) => /\bSCAN (?:sessions|work_events|outstanding_items)\b/.test(step)))
    .map(({ sql }) => sql)
    .sort();
}

beforeAll(async () => {
  for (const size of SIZES) {
    const directory = mkdtempSync(join(tmpdir(), "work-intelligence-import-work-"));
    directories.push(directory);
    const file = join(directory, "export.json");
    writeSyntheticProjectExport(file, size, KNOWLEDGE_ROWS);
    const bundle = (): ProjectDataExport => JSON.parse(readFileSync(file, "utf8")) as ProjectDataExport;
    const tables = bundle().tables;
    if (tables.knowledge.length !== KNOWLEDGE_ROWS) throw new Error("The file must hold the Knowledge rows.");
    const databasePath = join(directory, "destination.sqlite");
    const seed = new WorkIntelligenceStore(databasePath);
    seed.importProjectData({ bundle: bundle() });
    seed.close();
    const run = {
      preview: (store: WorkIntelligenceStore) => store.previewProjectDataImport({ bundle: bundle() }).writesData,
      import: (store: WorkIntelligenceStore) => store.importProjectData({ bundle: bundle() }).changed,
    };
    const fileRows = Object.values(tables).reduce((sum, rows) => sum + rows.length, 0);
    for (const operation of OPERATIONS) {
      // A connection of its own: a statement the seeding left prepared would run uncounted.
      const store = new WorkIntelligenceStore(databasePath);
      try {
        const { value, totals } = await withProcessReadProbe(() => run[operation](store));
        if (value) throw new Error(`The ${operation} must find every row already stored.`);
        measured.set(`${operation}:${size}`, { fileRows, fileSessions: tables.sessions.length, totals });
      } finally {
        store.close();
      }
    }
  }
}, 60_000);

afterAll(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

// The same file twice as large, on one machine or another: these are counts, so a slow runner cannot move them.
describe.each(OPERATIONS)("%s of a file already stored", (operation) => {
  it("runs no more statements for a larger file", () => {
    const [small, large] = pair(operation);
    expect(large.fileRows).toBeGreaterThan(1.9 * small.fileRows);
    expect(large.totals.executions).toBe(small.totals.executions);
  });

  it("reads each row of the file three times, and each Session once more", () => {
    const [small, large] = pair(operation);
    // Per row: the id walk of its table, then its id and its columns by id (`rowsByIds`).
    const perFile = ({ fileRows, fileSessions }: Measured) => 3 * fileRows + fileSessions;
    expect(large.totals.rows - small.totals.rows).toBeLessThanOrEqual(perFile(large) - perFile(small));
  });

  it("walks a table it asks for by id or Session only to list its ids", () => {
    for (const { totals } of pair(operation))
      expect(walksOfAskedTables(totals)).toEqual([
        "SELECT id FROM outstanding_items",
        "SELECT id FROM sessions",
        "SELECT id FROM work_events",
      ]);
  });

  it.runIf(vmStepsAvailable())("takes SQLite steps in proportion to the rows of the file", () => {
    const [small, large] = pair(operation);
    const steps = large.totals.vmSteps! - small.totals.vmSteps!;
    // Measured 33.1 a row: 0.6 of it is the search for open items here by each Session of the file, 8 steps a Session,
    // because a Session can list steps the file holds no item for. One more walk of every table adds 3 a row, a trigger
    // or lookup per row tens.
    expect(steps).toBeLessThanOrEqual(34 * (large.fileRows - small.fileRows));
  });

  it("holds the write lock for a fixed number of statements", () => {
    const [small, large] = pair(operation);
    expect(large.totals.writeLock).toEqual(small.totals.writeLock);
  });
});
