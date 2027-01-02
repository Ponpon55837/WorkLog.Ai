import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  PROJECT_DATA_LOCAL_ONLY_COLUMNS,
  PROJECT_DATA_CARRIED_TABLES,
  PROJECT_DATA_TABLES,
  type ProjectDataExport,
} from "../../packages/core/src/index.js";
import {
  projectDataColumnDefaults,
  projectDataExportSchema,
  projectDataExportTableColumns,
} from "../../packages/schema/src/index.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { OLDEST_IMPORTABLE_EXPORT_SCHEMA_VERSION } from "../../packages/storage/src/project-data-transfer.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const FIXTURES = [
  { schemaVersion: 31, file: "project-data-export-schema-31.json", root: "/tmp/wi-fixture-31" },
  { schemaVersion: 32, file: "project-data-export-schema-32.json", root: "/tmp/wi-fixture-32" },
] as const;

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

function loadFixture(file: string): ProjectDataExport {
  return JSON.parse(readFileSync(new URL(`../fixtures/${file}`, import.meta.url), "utf8")) as ProjectDataExport;
}

function columnsOf(db: DatabaseSync): Map<string, Set<string>> {
  const columns = new Map<string, Set<string>>();
  for (const table of PROJECT_DATA_TABLES) {
    const names = (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((c) => c.name);
    if (names.length > 0) columns.set(table, new Set(names));
  }
  return columns;
}

/** Rows of the kinds an import takes; the file's reports are left. */
function counts(tables: Partial<ProjectDataExport["tables"]>): Record<string, number> {
  return Object.fromEntries(PROJECT_DATA_CARRIED_TABLES.map((table) => [table, tables[table]?.length ?? 0]));
}

function total(values: Record<string, number | undefined>): number {
  return Object.values(values).reduce<number>((sum, value) => sum + (value ?? 0), 0);
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("portable import of older exports", () => {
  it("gives every carried column and table added after the import floor an import default", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      const latest = columnsOf(db);
      undoMigrationsAfter(db, OLDEST_IMPORTABLE_EXPORT_SCHEMA_VERSION);
      const floor = columnsOf(db);
      const missing: string[] = [];
      for (const table of PROJECT_DATA_TABLES) {
        const exported = projectDataExportTableColumns[table] as readonly string[];
        const local = PROJECT_DATA_LOCAL_ONLY_COLUMNS[table] ?? [];
        expect({
          table,
          columns: [...(latest.get(table) ?? [])].filter((column) => !local.includes(column)).sort(),
        }).toEqual({
          table,
          columns: [...exported].sort(),
        });
        const carried = (PROJECT_DATA_CARRIED_TABLES as readonly string[]).includes(table);
        for (const column of carried ? exported : []) {
          if (!floor.get(table)?.has(column) && !Object.hasOwn(projectDataColumnDefaults[table] ?? {}, column)) {
            missing.push(`${table}.${column}`);
          }
        }
        if (!floor.has(table)) {
          const bundle = loadFixture(FIXTURES[0].file) as unknown as { tables: Record<string, unknown> };
          delete bundle.tables[table];
          expect({ table, parsed: projectDataExportSchema.safeParse(bundle).success }).toEqual({ table, parsed: true });
        }
      }
      expect(missing).toEqual([]);
    } finally {
      db.close();
    }
  });

  it.each(FIXTURES)(
    "imports the schema-$schemaVersion export with both strategies, without conflicts, and skips it the second time",
    ({ schemaVersion, file, root }) => {
      const bundle = loadFixture(file);
      expect(bundle).toMatchObject({ format: "work-intelligence-export", formatVersion: 1, schemaVersion });
      expect(projectDataExportSchema.safeParse(bundle).success).toBe(true);
      for (const strategy of ["merge", "newer-wins"] as const) {
        const directory = makeTemporaryDirectory("work-intelligence-import-floor-");
        tempDirs.push(directory);
        const store = new WorkIntelligenceStore(join(directory, "target.sqlite"));
        stores.push(store);
        const input = { bundle, remap: [{ from: root, to: join(directory, "projects") }], strategy };

        const preview = store.previewProjectDataImport(input);
        expect(total(preview.conflicts)).toBe(0);
        const result = store.importProjectData(input);
        expect(total(result.conflicts)).toBe(0);
        expect(total(result.additions)).toBe(total(counts(bundle.tables)));
        expect(result.notCarried).toEqual({ report_synthesis_requests: 1, report_summaries: 1 });
        const stored = store.exportProjectData(everyProject(store));
        expect(counts(stored.tables)).toEqual(counts(bundle.tables));
        for (const evidence of bundle.tables.evidence) {
          expect(stored.tables.evidence.find((entry) => entry.id === evidence.id)?.state_changed_at).toBe(
            evidence.captured_at,
          );
        }
        expect(store.listKnowledgeCandidates({ status: "rejected" })).toMatchObject({
          outcome: "knowledge_candidates",
        });

        const again = store.importProjectData(input);
        expect(total(again.additions)).toBe(0);
        expect(total(again.conflicts)).toBe(0);
        expect(counts(store.exportProjectData(everyProject(store)).tables)).toEqual(counts(bundle.tables));
      }
    },
  );

  it("stores key times of a format-1 file as canonical instants, re-imports it as no change and refuses a time without a zone", () => {
    const { file, root } = FIXTURES[0];
    const bundle = loadFixture(file);
    const [first, , , tied] = bundle.tables.sessions;
    expect(first!.completed_at).toBe(tied!.completed_at);
    // The same instants, written with an offset and without milliseconds (as an older or another writer may).
    first!.completed_at = "2026-10-06T17:00:00+08:00";
    first!.started_at = "2026-10-06T16:00+08:00";
    const directory = makeTemporaryDirectory("work-intelligence-import-instants-");
    tempDirs.push(directory);
    const store = new WorkIntelligenceStore(join(directory, "target.sqlite"));
    stores.push(store);
    const input = { bundle, remap: [{ from: root, to: join(directory, "projects") }] };
    const preview = store.previewProjectDataImport(input);
    expect(preview.instantsRewritten).toBe(2);
    expect(total(store.importProjectData(input).conflicts)).toBe(0);
    const db = (store as unknown as { db: DatabaseSync }).db;
    expect(db.prepare("SELECT completed_at, started_at FROM sessions WHERE id = ?").get(String(first!.id))).toEqual({
      completed_at: "2026-10-06T09:00:00.000Z",
      started_at: "2026-10-06T08:00:00.000Z",
    });
    const again = store.importProjectData(input);
    expect(again.changed).toBe(false);
    expect(total(again.updates)).toBe(0);
    // Two Sessions of one instant are listed by arrival here, newest first: no ordering value is made up for them.
    const listed = store.listSessionsPage({ pageSize: 100 }).items.map((item) => item.id);
    const byArrival = (
      db
        .prepare("SELECT id FROM sessions WHERE id IN (?, ?) ORDER BY walk_seq DESC")
        .all(String(first!.id), String(tied!.id)) as Array<{ id: string }>
    ).map((row) => row.id);
    expect(listed.filter((id) => byArrival.includes(id))).toEqual(byArrival);

    const zoneless = loadFixture(file);
    zoneless.tables.sessions[0]!.completed_at = "2026-10-06T09:00:00";
    expect(projectDataExportSchema.safeParse(zoneless).success).toBe(false);
    expect(() => store.previewProjectDataImport({ ...input, bundle: zoneless })).toThrow();
  });

  it("refuses an export from a newer schema with an update message, and one older than the floor", () => {
    const store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    const bundle = loadFixture(FIXTURES[1].file);
    expect(() =>
      store.previewProjectDataImport({ bundle: { ...bundle, schemaVersion: LATEST_SCHEMA_VERSION + 1 } }),
    ).toThrow(/較新的 schema 版本.*請先更新 Work Intelligence/);
    expect(() =>
      store.previewProjectDataImport({
        bundle: { ...bundle, schemaVersion: OLDEST_IMPORTABLE_EXPORT_SCHEMA_VERSION - 1 },
      }),
    ).toThrow(/schema 版本/);
  });
});
