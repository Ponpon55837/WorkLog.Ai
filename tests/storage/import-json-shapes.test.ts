import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PROJECT_DATA_EXPORT_COLUMNS,
  PROJECT_DATA_TABLES,
  type ProjectDataExport,
  type ProjectDataRow,
  type ProjectDataTable,
} from "../../packages/core/src/index.js";
import { projectDataColumnDefaults } from "../../packages/schema/src/index.js";
import { ProjectDataTransferError } from "../../packages/storage/src/index.js";
import { jsonShapeIssue } from "../../packages/storage/src/project-data-json-shapes.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, importThrough, type ImportPath } from "../helpers/import-paths.js";
import { seedProjectDataWorld } from "./project-data-world.js";

// #659: every JSON column of an import file is in the shape its readers need, or nothing of the file is written.
// Synthetic data only.

const FIXTURES = resolve(import.meta.dirname, "../fixtures");
const EXPORT_FILES = [
  "project-data-export-schema-31.json",
  "project-data-export-schema-32.json",
  "time-hashes/export.json",
];
const SAMPLES = readdirSync(join(FIXTURES, "upgrade")).filter((file) => file.endsWith(".sqlite"));

interface ColumnCase {
  /** Valid JSON a reader of the column fails on, or silently takes for empty. */
  refused: string[];
  /** Values of an older version, or that every reader takes: stored as they are. */
  taken: string[];
}

const TEXT_LIST: ColumnCase = { refused: ["5", "{}", "null", '"a"', '["a",5]'], taken: ["[]", '["a","a"]'] };
const APPLIES_TO: ColumnCase = {
  refused: [...TEXT_LIST.refused, JSON.stringify(Array(101).fill("a")), JSON.stringify(["a".repeat(4_097)])],
  taken: [...TEXT_LIST.taken, JSON.stringify(["a".repeat(4_096)])],
};
const WORK_SUMMARY: ColumnCase = {
  refused: ["5", "[]", '"a"', '{"outcomes":"a"}', '{"scope":{}}', '{"decisions":[{"text":"a"}]}', '{"nextSteps":[5]}'],
  taken: ["{}", "null", '{"outcomes":["a"]}', '{"verification":null,"retired":5}'],
};
/** The request as sent: up to 1.7 a decision there was `{text, origin}`, and no reader looks inside. */
const UPDATE_LOG_CELL: ColumnCase = {
  refused: ["5", "[]", '"a"'],
  taken: ["{}", "null", '{"decisions":[{"text":"a","origin":"user_requested"}]}', '{"outcomes":"a"}'],
};
const VERIFICATION: ColumnCase = {
  refused: [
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
  refused: ["5", "[]", '"a"'],
  taken: ["{}", '{"title":"a","tags":[],"kind":"retired_kind","appliesTo":["a"]}', '{"title":5,"references":"a"}'],
};
const PAGE_SECTIONS: ColumnCase = {
  refused: ["5", "{}", "null", '[{"heading":"a"}]', '[{"heading":"a","content":"a","sourceSessionIds":"a"}]'],
  taken: ["[]", JSON.stringify([{ heading: "a".repeat(500), content: "a", sourceSessionIds: ["a"], retired: 5 }])],
};
const REPORT_BLOCKS: ColumnCase = {
  refused: ["5", "{}", "null", '["a"]', '[{"title":"a","detail":"a"}]', '[{"title":"a","sourceSessionIds":[]}]'],
  taken: ["[]", JSON.stringify([{ title: "a".repeat(500), detail: "", sourceSessionIds: [], retired: 5 }])],
};
const nullable = (values: ColumnCase): ColumnCase => ({ ...values, taken: [...values.taken, "null"] });

const CASES: Partial<Record<ProjectDataTable, Record<string, ColumnCase>>> = {
  sessions: {
    work_summary_json: WORK_SUMMARY,
    changed_files_json: { refused: ["5", "{}", '"a"'], taken: ["[]", "null", '["a",5,{"a":1}]'] },
    changed_files_provenance_json: {
      refused: ["5", "{}", '["a"]', '[{"path":"a"}]', '[{"sources":[]}]', '[{"path":"a","sources":[],"references":5}]'],
      taken: ["[]", "null", '[{"path":"a","sources":["retired_source"],"references":[5],"retired":5}]'],
    },
    changed_file_changes_json: {
      refused: ["5", "{}", '["a"]', '[{"status":"a"}]', '[{"path":"a","status":"renamed","previousPath":5}]'],
      taken: ["[]", "null", '[{"path":"a","status":"retired_status"}]', '[{"path":"a","previousPath":null}]'],
    },
    verification_json: nullable(VERIFICATION),
  },
  work_events: { details_json: { refused: [], taken: ["{}", "null", '[["a"]]', '{"a":[1]}', "5", '"a"'] } },
  session_verification_updates: {
    previous_json: nullable(VERIFICATION),
    resulting_json: { ...VERIFICATION, refused: [...VERIFICATION.refused, "null"] },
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
      refused: ["5", "[]", '{"at":5}', '{"at":"","sessionId":5}'],
      taken: ["null", "{}", '{"reason":"retired_reason","at":"2026-01-01T00:00:00.000Z"}'],
    },
    convention_withdrawal_json: {
      refused: [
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
  knowledge_pages: { sections_json: PAGE_SECTIONS },
  knowledge_page_versions: { sections_json: PAGE_SECTIONS },
  knowledge_audit: {
    before_json: nullable(SNAPSHOTS),
    after_json: { ...SNAPSHOTS, refused: [...SNAPSHOTS.refused, "null"] },
    changed_fields_json: { ...TEXT_LIST, taken: ["[]", '["retired_field"]'] },
  },
  knowledge_feedback: { seen_json: { ...TEXT_LIST, taken: ["[]"] } },
  knowledge_candidate_requests: { source_session_ids_json: TEXT_LIST },
  knowledge_candidates: {
    tags_json: TEXT_LIST,
    references_json: TEXT_LIST,
    applies_to_json: APPLIES_TO,
    overlaps_json: { refused: ["5", "{}", "null", '["a"]'], taken: ["[]"] },
  },
  report_synthesis_requests: {
    calendar_json: { refused: ["5", "{}", "null", "[]", '["a"]'], taken: [] },
    source_session_ids_json: TEXT_LIST,
  },
  report_presentations: {
    state_json: { refused: ["5", "[]", "{}", "null", '{"hidden":[],"pinned":"a","overrides":[]}'], taken: [] },
  },
  report_summaries: {
    themes_json: REPORT_BLOCKS,
    highlights_json: REPORT_BLOCKS,
    verification_json: REPORT_BLOCKS,
    comparison_json: REPORT_BLOCKS,
    risks_json: REPORT_BLOCKS,
    decisions_json: REPORT_BLOCKS,
    next_steps_json: REPORT_BLOCKS,
    source_session_ids_json: TEXT_LIST,
  },
  metadata_backfill_requests: { source_session_ids_json: TEXT_LIST },
  agent_review_requests: {
    completion_pages_json: {
      refused: ["5", "{}", '["a"]', '[{"slug":"a","title":"a"}]', '[{"slug":"a","title":5,"reasons":[]}]'],
      taken: ["[]", "null", '[{"slug":"a","title":"a","reasons":["retired_reason"]}]'],
    },
  },
  agent_review_submissions: {
    results_json: {
      refused: ["5", "{}", "null", '["a"]', '[{"itemKind":"a"}]', '[{"itemKind":"a","itemId":5}]'],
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
    table: table as ProjectDataTable,
    column,
    ...values,
  })),
);

const directory = mkdtempSync(join(tmpdir(), "work-intelligence-json-shapes-"));
const stores: WorkIntelligenceStore[] = [];
let world: ProjectDataExport;

function open(): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return store;
}

function rowsOf(bundle: ProjectDataExport, table: ProjectDataTable): ProjectDataRow[] {
  return bundle.tables[table];
}

/** The file with one value in the table's last row, so that a check of the first row alone does not see it. */
function withLast(
  table: ProjectDataTable,
  column: string,
  value: string,
): { bundle: ProjectDataExport; index: number } {
  const bundle = structuredClone(world);
  const index = rowsOf(bundle, table).length - 1;
  rowsOf(bundle, table)[index]![column] = value;
  return { bundle, index };
}

/** Every row of every table of the database, project data or not. */
function databaseRows(store: WorkIntelligenceStore): Record<string, unknown[]> {
  const db = (store as unknown as { db: DatabaseSync }).db;
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all();
  return Object.fromEntries(tables.map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]));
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
  world = store.exportProjectData({ type: "all" });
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
    const exported = PROJECT_DATA_TABLES.flatMap((table) =>
      PROJECT_DATA_EXPORT_COLUMNS[table].filter((column) => column.endsWith("_json")).map((column) => [table, column]),
    );
    expect(COLUMNS.map(({ table, column }) => [table, column]).sort()).toEqual(exported.sort());
    for (const { table } of COLUMNS) expect(rowsOf(world, table).length, table).toBeGreaterThan(0);
    expect(rowsOf(world, "sessions").length).toBeGreaterThan(1);
  });

  it.each(COLUMNS.map((entry) => [entry.place, entry] as const))(
    "refuses %s in another shape: names the row, writes nothing",
    (_place, { table, column, refused }) => {
      const store = open();
      const project = store.addProject("Synthetic local project", resolve("/wi-fixture/json-shapes"));
      store.updateProject(project.id, { status: "tracked" });
      const before = databaseRows(store);
      for (const value of refused) {
        const { bundle, index } = withLast(table, column, value);
        const says = new RegExp(`tables\\.${table}\\[${index}\\]\\.${column} .*(必須是|不是有效的|has no )`);
        for (const path of IMPORT_PATHS) {
          const runs = {
            preview: () => store.previewProjectDataImport(importInputThrough(path, bundle)),
            import: () => importThrough(path, store, bundle),
          };
          for (const [name, run] of Object.entries(runs))
            expect(refusal(run), `${path} ${name} of ${value.slice(0, 80)}`).toEqual({
              code: "invalid_input",
              message: expect.stringMatching(says) as string,
            });
        }
      }
      expect(databaseRows(store)).toEqual(before);
    },
  );

  it.each(IMPORT_PATHS)("stores what an older version may hold as it is (%s)", (path: ImportPath) => {
    const most = Math.max(...COLUMNS.map(({ taken }) => taken.length));
    for (let turn = 0; turn < most; turn += 1) {
      const bundle = structuredClone(world);
      const placed: Array<{ table: ProjectDataTable; id: string; column: string; value: string }> = [];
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

describe("no file of an earlier version is refused for a shape (#659)", () => {
  it.each(EXPORT_FILES)("takes every row of %s", (file) => {
    const bundle = JSON.parse(readFileSync(join(FIXTURES, file), "utf8")) as ProjectDataExport;
    const issues = PROJECT_DATA_TABLES.flatMap((table) =>
      (bundle.tables[table] ?? []).map((row) => jsonShapeIssue(table, row)?.column),
    ).filter(Boolean);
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
    for (const table of PROJECT_DATA_TABLES.filter((name) => present.has(name)))
      for (const row of db.prepare(`SELECT * FROM ${table}`).all() as ProjectDataRow[]) {
        checked += 1;
        const issue = jsonShapeIssue(table, row);
        if (issue) issues.push({ table, column: issue.column, value: row[issue.column] });
      }
    db.close();
    expect(checked).toBeGreaterThan(0);
    expect(issues).toEqual([]);

    const upgraded = new WorkIntelligenceStore(path);
    stores.push(upgraded);
    const bundle = upgraded.exportProjectData({ type: "all" });
    for (const importPath of IMPORT_PATHS)
      expect(
        refusal(() => importThrough(importPath, open(), bundle)),
        importPath,
      ).toBeUndefined();
  });
});
