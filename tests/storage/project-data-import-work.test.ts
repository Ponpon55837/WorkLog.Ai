import { readFileSync, rmSync } from "node:fs";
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
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/** The work of one import (or preview) of a file whose every row is already stored alike. */
interface Measured {
  /** Rows of the file. */
  fileRows: number;
  fileSessions: number;
  totals: ReadProbeTotals;
}

/** A file, one with twice the Sessions, and the first with the 12 events added to each Session (not the finalize's own) twice. */
const FILES = {
  small: { sessions: 150, eventCopies: 0 },
  large: { sessions: 300, eventCopies: 0 },
  "more events": { sessions: 150, eventCopies: 1 },
} as const;
/** The same at both sizes: the citation rule copies the file's Sessions only where the file has Knowledge. */
const KNOWLEDGE_ROWS = 3;
const OPERATIONS = ["preview", "import"] as const;
const measured = new Map<string, Measured>();
const directories: string[] = [];

const of = (operation: (typeof OPERATIONS)[number], file: keyof typeof FILES) => measured.get(`${operation}:${file}`)!;

/** `[of the small file, of the large one]`. */
function pair(operation: (typeof OPERATIONS)[number]): [Measured, Measured] {
  return [of(operation, "small"), of(operation, "large")];
}

/** The file at `path`, each event added to its Sessions repeated `copies` times under other ids. */
function readBundle(path: string, copies: number): ProjectDataExport {
  const bundle = JSON.parse(readFileSync(path, "utf8")) as ProjectDataExport;
  const events = bundle.tables.work_events;
  const added = events.filter(({ id }) => String(id).includes("-extra-"));
  for (let copy = 1; copy <= copies; copy += 1)
    events.push(...added.map((event) => ({ ...event, id: `${String(event.id)}-copy-${copy}` })));
  return bundle;
}

/** Statements that walk a table the file fills, or the open items it asks for by Session, whatever rows they return. */
function walksOfAskedTables(totals: ReadProbeTotals): string[] {
  return totals.unbounded
    .filter(({ steps }) => steps.some((step) => /\bSCAN (?:sessions|work_events|outstanding_items)\b/.test(step)))
    .map(({ sql }) => sql)
    .sort();
}

beforeAll(async () => {
  for (const [name, { sessions, eventCopies }] of Object.entries(FILES)) {
    const directory = makeTemporaryDirectory("work-intelligence-import-work-");
    directories.push(directory);
    const file = join(directory, "export.json");
    writeSyntheticProjectExport(file, sessions, KNOWLEDGE_ROWS);
    const bundle = () => readBundle(file, eventCopies);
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
        measured.set(`${operation}:${name}`, { fileRows, fileSessions: tables.sessions.length, totals });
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

  it.runIf(vmStepsAvailable())(
    "takes a fixed number of SQLite steps for each event and for each Session of the file",
    () => {
      const [small, large] = pair(operation);
      const more = of(operation, "more events");
      expect(more.fileSessions).toBe(small.fileSessions);
      const [events, sessions] = [more.fileRows - small.fileRows, large.fileSessions - small.fileSessions];
      // Measured 29: one more step for each event of the file is too many.
      const perEvent = (more.totals.vmSteps! - small.totals.vmSteps!) / events;
      expect(perEvent).toBeLessThan(30);
      // Measured 78: the walk of the ids, three reads by id, and one search each for the Session's decisions and diagrams
      // here. One more step for each Session is too many.
      const eventsOfSessions = large.fileRows - small.fileRows - sessions;
      expect((large.totals.vmSteps! - small.totals.vmSteps! - perEvent * eventsOfSessions) / sessions).toBeLessThan(79);
    },
  );

  it("holds the write lock for a fixed number of statements", () => {
    const [small, large] = pair(operation);
    expect(large.totals.writeLock).toEqual(small.totals.writeLock);
  });
});
