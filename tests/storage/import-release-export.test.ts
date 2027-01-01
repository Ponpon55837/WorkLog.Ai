import { readdirSync, readFileSync, rmSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  PROJECT_DATA_CARRIED_TABLES,
  PROJECT_DATA_EXPORT_COLUMNS,
  PROJECT_DATA_TABLES_NOT_CARRIED,
  type ProjectDataCarriedTable,
  type ProjectDataExport,
  type ProjectDataRow,
} from "../../packages/core/src/index.js";
import { ProjectDataTransferError } from "../../packages/storage/src/index.js";
import { IN_DOUBT_SQL } from "../../packages/storage/src/knowledge-feedback.js";
import { OLDEST_IMPORTABLE_EXPORT_SCHEMA_VERSION } from "../../packages/storage/src/project-data-transfer.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough, type ImportPath } from "../helpers/import-paths.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// #659: written(v, c) ⊆ shape(c), with files a release wrote and exported itself (`release-export/seed.mjs`). A shape
// that takes one form less than the release wrote fails here. Synthetic data only.

const FILES = resolve(import.meta.dirname, "../fixtures/release-export");
const RELEASES = readdirSync(FILES).filter((name) => name.endsWith(".json"));
/** An import makes this value from the usage reports of the file. */
const COMPUTED = "knowledge.review_json";
/** The columns 1.7.36 did not have. */
const LATER_COLUMNS = ["session_decisions.left_json", "knowledge_feedback.seen_json"];

const directory = makeTemporaryDirectory("work-intelligence-release-export-");
const stores: WorkIntelligenceStore[] = [];

afterAll(() => {
  for (const store of stores) store.close();
  rmSync(directory, { recursive: true, force: true });
});

const readRelease = (name: string): ProjectDataExport =>
  JSON.parse(readFileSync(join(FILES, name), "utf8")) as ProjectDataExport;

function emptyStore(): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(join(directory, `${stores.length}.sqlite`));
  stores.push(store);
  return store;
}

const jsonColumns: Array<[ProjectDataCarriedTable, string]> = PROJECT_DATA_CARRIED_TABLES.flatMap((table) =>
  PROJECT_DATA_EXPORT_COLUMNS[table]
    .filter((column) => column.endsWith("_json"))
    .map((column): [ProjectDataCarriedTable, string] => [table, column]),
);
const place = ([table, column]: [ProjectDataCarriedTable, string]) => `${table}.${column}`;

/** Every value of a JSON column by its row, parsed. A release exports no table it did not have. */
function values(rows: readonly ProjectDataRow[] | undefined, column: string): Record<string, unknown> {
  return Object.fromEntries(
    (rows ?? []).map((row) => {
      const value = row[column];
      return [String(row.id ?? row.summary_id ?? row.session_id), typeof value === "string" ? JSON.parse(value) : null];
    }),
  );
}

function refusal(path: ImportPath, file: ProjectDataExport): string | undefined {
  try {
    importThrough(path, emptyStore(), file);
  } catch (error) {
    if (error instanceof ProjectDataTransferError) return error.code;
    throw error;
  }
  return undefined;
}

describe.each(RELEASES)("%s, written and exported by its release", (name) => {
  const file = readRelease(name);

  it.runIf(name === "release-1.7.36.json")("has a value in every JSON column of its version", () => {
    const empty = jsonColumns.filter(([table, column]) => !file.tables[table].some((row) => row[column] != null));
    expect(empty.map(place)).toEqual(LATER_COLUMNS);
    const decisions = file.tables.session_work_summary_updates.map(
      (row) => (JSON.parse(String(row.work_summary_json)) as { decisions: unknown[] }).decisions[0],
    );
    expect(decisions, "the form a stored summary does not have").toContainEqual({
      text: "Keep the hose reel by the gate because the path floods.",
      origin: "user_requested",
    });
  });

  it.runIf(file.schemaVersion >= OLDEST_IMPORTABLE_EXPORT_SCHEMA_VERSION).each(IMPORT_PATHS)(
    "imports with every JSON value as it was, and a second time as nothing new (%s)",
    (path) => {
      const store = emptyStore();
      const result = importThrough(path, store, file);
      expect(result.additions.sessions).toBe(file.tables.sessions.length);
      const left = PROJECT_DATA_TABLES_NOT_CARRIED.map((table) => [table, file.tables[table]?.length ?? 0] as const);
      expect(result.notCarried).toEqual(Object.fromEntries(left.filter(([, count]) => count > 0)));
      const stored = store.exportProjectData(everyProject(store));
      for (const [table, column] of jsonColumns.filter((entry) => place(entry) !== COMPUTED))
        expect(values(stored.tables[table], column), `${table}.${column}`).toEqual(values(file.tables[table], column));

      for (const again of [importThrough(path, store, file), importThrough(path, store, stored)])
        for (const counts of [again.additions, again.updates, again.conflicts])
          expect(Object.entries(counts).filter(([, count]) => count > 0)).toEqual([]);
      const other = emptyStore();
      importThrough(path, other, stored);
      expect(other.exportProjectData(everyProject(other)).tables).toEqual(stored.tables);
    },
  );

  it.runIf(name === "release-1.7.36.json").each(IMPORT_PATHS)(
    "keeps what its uses settled: they say nothing of what they saw, and nothing is added to them (%s)",
    (path) => {
      const used = structuredClone(file);
      const against = used.tables.knowledge_feedback.find((row) => row.kind === "contradicted")!;
      const at = (id: unknown) => String(used.tables.sessions.find((row) => row.id === id)!.completed_at);
      const sameTime = used.tables.sessions.find((row) => row.id !== against.session_id)!;
      sameTime.completed_at = at(against.session_id);
      used.tables.knowledge_feedback.push({
        ...against,
        id: "00000000-0000-4000-8000-000000000001",
        session_id: sameTime.id!,
        kind: "applied",
      });
      used.tables.knowledge.find((row) => row.id === against.knowledge_id)!.review_json = null;
      const doubts = [file, used].map((each) => {
        const store = emptyStore();
        importThrough(path, store, each);
        const stored = store.exportProjectData(everyProject(store)).tables;
        expect(stored.knowledge_feedback.map((row) => row.seen_json ?? null)).toEqual(
          each.tables.knowledge_feedback.map(() => null),
        );
        const { db } = store as unknown as { db: DatabaseSync };
        return db
          .prepare(`SELECT ${IN_DOUBT_SQL("k")} AS doubt FROM knowledge k WHERE k.id = ?`)
          .get(against.knowledge_id!);
      });
      expect(doubts).toEqual([{ doubt: 1 }, { doubt: 0 }]);
    },
  );

  it.runIf(file.schemaVersion < OLDEST_IMPORTABLE_EXPORT_SCHEMA_VERSION).each(IMPORT_PATHS)(
    "is refused for its version (%s)",
    (path) => expect(refusal(path, file)).toBe("unsupported_schema"),
  );
});
