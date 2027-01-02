import { copyFileSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PROJECT_DATA_EXPORT_COLUMNS,
  PROJECT_DATA_CARRIED_TABLES,
  type ProjectDataExport,
  type ProjectDataRow,
  type ProjectDataTable,
  type ProjectDataCarriedTable,
} from "../../packages/core/src/index.js";
import { projectDataColumnDefaults } from "../../packages/schema/src/index.js";
import { ProjectDataTransferError } from "../../packages/storage/src/index.js";
import {
  canonicalJsonColumns,
  CHECKED_JSON,
  unreadableColumns,
} from "../../packages/storage/src/project-data-json-shapes.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, importThrough, type ImportPath } from "../helpers/import-paths.js";
import { seedProjectDataWorld } from "./project-data-world.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// #659: a JSON column of an import file in another shape than its readers need is taken as it is, and only it is unread.
// Synthetic data only.

const FIXTURES = resolve(import.meta.dirname, "../fixtures");
const EXPORT_FILES = [
  "project-data-export-schema-31.json",
  "project-data-export-schema-32.json",
  "time-hashes/export.json",
];
const SAMPLES = readdirSync(join(FIXTURES, "upgrade")).filter((file) => file.endsWith(".sqlite"));

interface ColumnCase {
  /** JSON no reader of the column can read. */
  unread: string[];
  /** Values of an older version, or that every reader takes: stored as they are. */
  taken: string[];
}

const TEXT_LIST: ColumnCase = { unread: ["5", "{}", "null", '"a"', '["a",5]'], taken: ["[]", '["a","a"]'] };
/** More and longer paths than a write takes today: an earlier version stored them. */
const APPLIES_TO: ColumnCase = {
  ...TEXT_LIST,
  taken: [...TEXT_LIST.taken, JSON.stringify(Array(101).fill("a")), JSON.stringify(["a".repeat(4_097)])],
};
const WORK_SUMMARY: ColumnCase = {
  unread: [
    "5",
    "[]",
    "null",
    '"a"',
    '{"outcomes":"a"}',
    '{"scope":{}}',
    '{"decisions":[{"text":"a"}]}',
    '{"nextSteps":[5]}',
  ],
  taken: ["{}", '{"outcomes":["a"]}', '{"verification":null,"retired":5}'],
};
/** The request as sent: up to 1.7 a decision there was `{text, origin}`, and no reader looks inside. */
const UPDATE_LOG_CELL: ColumnCase = {
  unread: ["5", "[]", "null", '"a"'],
  taken: ["{}", '{"decisions":[{"text":"a","origin":"user_requested"}]}', '{"outcomes":"a"}'],
};
const VERIFICATION: ColumnCase = {
  unread: [
    "5",
    "[]",
    "{}",
    '"passed"',
    '{"status":5}',
    '{"status":"passed","summary":5}',
    '{"status":"passed","gaps":"a"}',
    '{"status":"passed","gaps":[5]}',
  ],
  taken: [
    '{"status":"retired_status"}',
    '{"status":"passed","summary":"a","gaps":[],"retired":5}',
    '{"status":"passed","summary":null,"gaps":null}',
  ],
};
/** No reader needs a field of it: the history shows each as it is stored. */
const SNAPSHOTS: ColumnCase = {
  unread: ["5", "[]", '"a"'],
  taken: ["{}", '{"title":"a","tags":[],"kind":"retired_kind","appliesTo":["a"]}', '{"title":5,"references":"a"}'],
};
const PAGE_SECTIONS: ColumnCase = {
  unread: ["5", "{}", "null", '[{"heading":"a"}]', '[{"heading":"a","content":"a","sourceSessionIds":"a"}]'],
  taken: ["[]", JSON.stringify([{ heading: "a".repeat(500), content: "a", sourceSessionIds: ["a"], retired: 5 }])],
};
const nullable = (values: ColumnCase): ColumnCase => ({ ...values, taken: [...values.taken, "null"] });

const CASES: Partial<Record<ProjectDataCarriedTable, Record<string, ColumnCase>>> = {
  sessions: {
    work_summary_json: WORK_SUMMARY,
    changed_files_json: { unread: ["5", "{}", "null", '"a"'], taken: ["[]", '["a",5,{"a":1}]'] },
    changed_files_provenance_json: {
      unread: [
        "5",
        "{}",
        "null",
        '["a"]',
        '[{"path":"a"}]',
        '[{"sources":[]}]',
        '[{"path":"a","sources":[],"references":5}]',
      ],
      taken: ["[]", '[{"path":"a","sources":["retired_source"],"references":[5],"retired":5}]'],
    },
    changed_file_changes_json: {
      unread: ["5", "{}", "null", '["a"]', '[{"status":"a"}]', '[{"path":"a","status":"renamed","previousPath":5}]'],
      taken: ["[]", '[{"path":"a","status":"retired_status"}]', '[{"path":"a","previousPath":null}]'],
    },
    verification_json: nullable(VERIFICATION),
  },
  work_events: { details_json: { unread: [], taken: ["{}", "null", '[["a"]]', '{"a":[1]}', "5", '"a"'] } },
  session_verification_updates: {
    previous_json: nullable(VERIFICATION),
    resulting_json: { ...VERIFICATION, unread: [...VERIFICATION.unread, "null"] },
  },
  session_work_summary_updates: {
    work_summary_json: UPDATE_LOG_CELL,
    previous_work_summary_json: UPDATE_LOG_CELL,
    resulting_work_summary_json: UPDATE_LOG_CELL,
  },
  knowledge: {
    tags_json: TEXT_LIST,
    references_json: TEXT_LIST,
    applies_to_json: APPLIES_TO,
    review_json: {
      unread: ["5", "[]", '{"at":5}', '{"at":"","sessionId":5}'],
      taken: ["null", "{}", '{"reason":"retired_reason","at":"2026-01-01T00:00:00.000Z"}'],
    },
    convention_withdrawal_json: {
      unread: [
        "5",
        "[]",
        "{}",
        '{"at":"2026-01-01T00:00:00.000Z","by":"system"}',
        '{"at":"2026-01-01T00:00:00.000Z","reason":"unmarked"}',
        '{"at":"2026-01-01T00:00:00.000Z","by":5,"reason":"unmarked"}',
        '{"at":"","by":"system","reason":"unmarked"}',
      ],
      taken: ["null", '{"at":"2026-01-01T00:00:00.000Z","by":"retired_actor","reason":"retired_reason"}'],
    },
  },
  session_decisions: {
    left_json: {
      unread: ["5", "[]", "{}", '{"items":null}', '{"items":["a",5]}', '{"items":[],"rule":false}'],
      taken: ["null", '{"items":[]}', '{"items":["a",null],"rule":true,"retired":5}'],
    },
  },
  knowledge_pages: { sections_json: PAGE_SECTIONS },
  knowledge_page_versions: { sections_json: PAGE_SECTIONS },
  knowledge_audit: {
    before_json: nullable(SNAPSHOTS),
    after_json: { ...SNAPSHOTS, unread: [...SNAPSHOTS.unread, "null"] },
    changed_fields_json: { ...TEXT_LIST, taken: ["[]", '["retired_field"]'] },
  },
  knowledge_feedback: { seen_json: { ...TEXT_LIST, taken: ["[]"] } },
  knowledge_candidate_requests: { source_session_ids_json: TEXT_LIST },
  knowledge_candidates: {
    tags_json: TEXT_LIST,
    references_json: TEXT_LIST,
    applies_to_json: APPLIES_TO,
    overlaps_json: { unread: ["5", "{}", "null", '["a"]'], taken: ["[]"] },
  },
  agent_review_requests: {
    completion_pages_json: {
      unread: [
        "5",
        "{}",
        '["a"]',
        '[{"slug":"a","title":"a"}]',
        '[{"slug":"a","title":5,"reasons":[]}]',
        '{"total":1,"items":["a"]}',
        '{"items":[]}',
        '{"total":0,"items":[{"slug":"a","title":"a","reasons":[]}]}',
      ],
      taken: [
        "[]",
        "null",
        '[{"slug":"a","title":"a","reasons":["retired_reason"]}]',
        '{"total":13,"items":[{"slug":"a","title":"a","reasons":["retired_reason"]}],"retired":5}',
      ],
    },
  },
  agent_review_submissions: {
    results_json: {
      unread: ["5", "{}", "null", '["a"]', '[{"itemKind":"a"}]', '[{"itemKind":"a","itemId":5}]'],
      taken: ["[]", '[{"itemKind":"retired_kind","itemId":"a","outcome":"retired_outcome","retired":5}]'],
    },
  },
};

/** Every column the database lets be SQL NULL. */
const NULLABLE = new Set<string>();
/** JSON null in a column that may be SQL NULL is stored as that; in the others it stays, and is read as absent. */
const storedValue = (table: string, column: string, value: string): string | null =>
  value === "null" && NULLABLE.has(`${table}.${column}`) ? null : value;

/** An import computes this column from the usage reports of the file, so it does not keep the file's value. */
const COMPUTED = "knowledge.review_json";
/** Absent only with its whole table: a row of it always has its results. */
const REQUIRED = "agent_review_submissions.results_json";

const COLUMNS = Object.entries(CASES).flatMap(([table, columns]) =>
  Object.entries(columns).map(([column, values]) => ({
    place: `${table}.${column}`,
    table: table as ProjectDataCarriedTable,
    column,
    ...values,
  })),
);

const directory = makeTemporaryDirectory("work-intelligence-json-shapes-");
const stores: WorkIntelligenceStore[] = [];
let world: ProjectDataExport;

function open(): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return store;
}

function rowsOf(bundle: ProjectDataExport, table: ProjectDataCarriedTable): ProjectDataRow[] {
  return bundle.tables[table];
}

/** The file with one value in the table's last row, so that a check of the first row alone does not see it. */
function withLast(
  table: ProjectDataCarriedTable,
  column: string,
  value: string,
): { bundle: ProjectDataExport; index: number } {
  const bundle = structuredClone(world);
  const index = rowsOf(bundle, table).length - 1;
  rowsOf(bundle, table)[index]![column] = value;
  return { bundle, index };
}

function refusal(run: () => unknown): { code: string; message: string } | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof ProjectDataTransferError) return { code: error.code, message: error.message };
    throw error;
  }
  return undefined;
}

beforeAll(() => {
  const { store } = seedProjectDataWorld(directory);
  stores.push(store);
  world = store.exportProjectData(everyProject(store));
  const db = (store as unknown as { db: DatabaseSync }).db;
  for (const { table, column } of COLUMNS)
    if (db.prepare(`SELECT 1 FROM pragma_table_info(?) WHERE name = ? AND "notnull" = 0`).get(table, column))
      NULLABLE.add(`${table}.${column}`);
});

afterAll(() => {
  for (const store of stores) store.close();
  rmSync(directory, { recursive: true, force: true });
});

describe("the shape of every JSON column of an import (#659)", () => {
  it("has a case for each exported JSON column, and a row to put it in", () => {
    const exported = PROJECT_DATA_CARRIED_TABLES.flatMap((table) =>
      PROJECT_DATA_EXPORT_COLUMNS[table].filter((column) => column.endsWith("_json")).map((column) => [table, column]),
    );
    expect(COLUMNS.map(({ table, column }) => [table, column]).sort()).toEqual(exported.sort());
    for (const { table } of COLUMNS) expect(rowsOf(world, table).length, table).toBeGreaterThan(0);
    expect(rowsOf(world, "sessions").length).toBeGreaterThan(1);
  });

  it("has a shape to refuse for each column but the one that takes any JSON", () => {
    expect(COLUMNS.flatMap(({ place, unread }) => (unread.length === 0 ? [place] : []))).toEqual([
      "work_events.details_json",
    ]);
  });

  it.each(COLUMNS.flatMap((entry) => (entry.unread.length > 0 ? [[entry.place, entry] as const] : [])))(
    "takes %s in another shape as it is, and says how many it took",
    (place, { table, column, unread }) => {
      for (const value of unread)
        for (const path of IMPORT_PATHS) {
          const { bundle, index } = withLast(table, column, value);
          const store = open();
          const name = `${path} of ${value.slice(0, 80)}`;
          // What this computer works out again by itself is not one the file brings.
          const told = place === COMPUTED ? undefined : 1;
          expect(store.previewProjectDataImport(importInputThrough(path, bundle)).unreadableCells, name).toBe(told);
          expect(importThrough(path, store, bundle).unreadableCells, name).toBe(told);
          if (place === COMPUTED) continue;
          const { id } = rowsOf(bundle, table)[index]!;
          const db = (store as unknown as { db: DatabaseSync }).db;
          expect(db.prepare(`SELECT ${column} AS value FROM ${table} WHERE id = ?`).get(id!), name).toEqual({ value });
          const exported = store.exportProjectData(everyProject(store));
          expect(
            refusal(() => importThrough(path, open(), exported)),
            `${name} exported`,
          ).toBeUndefined();
        }
    },
    120_000,
  );

  it.each(IMPORT_PATHS)("stores what an older version may hold as it is (%s)", (path: ImportPath) => {
    const most = Math.max(...COLUMNS.map(({ taken }) => taken.length));
    for (let turn = 0; turn < most; turn += 1) {
      const bundle = structuredClone(world);
      const placed: Array<{ table: ProjectDataCarriedTable; id: string; column: string; value: string }> = [];
      for (const { place, table, column, taken } of COLUMNS) {
        const value = taken[turn];
        if (value === undefined) continue;
        const target = rowsOf(bundle, table).at(-1)!;
        target[column] = value;
        if (place !== COMPUTED) placed.push({ table, id: String(target.id), column, value });
      }
      const store = open();
      importThrough(path, store, bundle);
      const db = (store as unknown as { db: DatabaseSync }).db;
      for (const { table, id, column, value } of placed)
        expect(
          { table, column, ...db.prepare(`SELECT ${column} AS value FROM ${table} WHERE id = ?`).get(id) },
          `turn ${turn}`,
        ).toEqual({ table, column, value: storedValue(table, column, value) });
    }
  });

  it.each(IMPORT_PATHS)("takes a file whose rows lack the JSON columns its version did not have (%s)", (path) => {
    const bundle = structuredClone(world);
    let removed = 0;
    for (const { place, table, column } of COLUMNS) {
      const defaulted = Object.hasOwn(projectDataColumnDefaults[table] ?? {}, column);
      if (!defaulted || place === REQUIRED) continue;
      removed += 1;
      for (const row of rowsOf(bundle, table)) delete row[column];
    }
    expect(removed).toBeGreaterThan(0);
    expect(refusal(() => importThrough(path, open(), bundle))).toBeUndefined();
  });
});

it("holds as a JSON text what is no JSON, in just the columns whose CHECK takes JSON alone", () => {
  const tables = open().databaseHandle.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'table'").all();
  const checked = tables.flatMap(({ name, sql }) =>
    [...String(sql).matchAll(/CHECK\s*\((\w+) IS NULL OR json_valid\(\1\)\)|json_valid/gu)].map(
      ([, column]) => `${String(name)}.${String(column)}`,
    ),
  );
  expect(checked.sort()).toEqual([...CHECKED_JSON].sort());
  for (const place of CHECKED_JSON) {
    const [table, column] = place.split(".") as [ProjectDataTable, string];
    const once = canonicalJsonColumns(table, { [column]: "{bad" });
    expect(once).toEqual({ [column]: '"{bad"' });
    expect(canonicalJsonColumns(table, once)).toBe(once);
    expect(unreadableColumns(table, once).map((cell) => cell.column)).toEqual([column]);
  }
});

describe("every cell of an earlier version reads (#659)", () => {
  it.each(EXPORT_FILES)("takes every row of %s", (file) => {
    const bundle = JSON.parse(readFileSync(join(FIXTURES, file), "utf8")) as ProjectDataExport;
    const issues = PROJECT_DATA_CARRIED_TABLES.flatMap((table) =>
      (bundle.tables[table] ?? []).flatMap((row) => unreadableColumns(table, row).map(({ column }) => column)),
    );
    expect(issues).toEqual([]);
  });

  // The rows as the older version left them, before any upgrade could rewrite one.
  it.each(SAMPLES)("takes every row of %s as it stands, and its export", (file) => {
    const path = join(directory, file);
    copyFileSync(join(FIXTURES, "upgrade", file), path);
    const db = new DatabaseSync(path);
    const present = new Set(
      db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
        .all()
        .map(({ name }) => String(name)),
    );
    const issues: unknown[] = [];
    let checked = 0;
    for (const table of PROJECT_DATA_CARRIED_TABLES.filter((name) => present.has(name)))
      for (const row of db.prepare(`SELECT * FROM ${table}`).all() as ProjectDataRow[]) {
        checked += 1;
        for (const { column } of unreadableColumns(table, row)) issues.push({ table, column, value: row[column] });
      }
    db.close();
    expect(checked).toBeGreaterThan(0);
    expect(issues).toEqual([]);

    const upgraded = new WorkIntelligenceStore(path);
    stores.push(upgraded);
    const bundle = upgraded.exportProjectData(everyProject(upgraded));
    for (const importPath of IMPORT_PATHS)
      expect(
        refusal(() => importThrough(importPath, open(), bundle)),
        importPath,
      ).toBeUndefined();
  });
});
