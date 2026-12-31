/* What differs between two readings of the records, apart from derived rows, logs and clocks. */
import type { DatabaseSync } from "node:sqlite";
import { DERIVED } from "./write-world.js";

/** The row's own clocks and counters, and derived tables of the projects. */
const CLOCKS =
  /^((content_)?updated_at|(change|content)_seq|vv|receipt_revision|(state_)?changed_at|request_fingerprint|.*_provenance_json|changed_files_confirmed)$/u;
/** Kept of every write, as its own history: the audit is of what the row beside it says. */
const HISTORY =
  /^(projects|open_sessions|session_path_sets|void_audit|knowledge_audit|outstanding_item_events|session_(summary|work_summary|verification)_updates|agent_review_submissions|outstanding_cleanup_submissions)$/u;

/** Counters that every write moves on, what is made from them, and the counts of an import or a statistic. */
export const COUNTED =
  / walk_seq$|^knowledge_pages source_marks_json$|^(graph_file_totals|project_data_import_audits) /u;

export type Rows = ReadonlyMap<string, Record<string, unknown>>;

/** Every row that is neither derived nor a log, by table and key. */
export function rowsOf(db: DatabaseSync): ReadonlyMap<string, Rows> {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%'")
    .all() as Array<{ name: string }>;
  const kept = tables.filter(({ name }) => !DERIVED.test(name) && !HISTORY.test(name) && !name.startsWith("sqlite_"));
  return new Map(
    kept.map(({ name }) => {
      const key = db.prepare("SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk").all(name);
      const rows = db.prepare(`SELECT * FROM "${name}"`).all() as Array<Record<string, unknown>>;
      return [name, new Map(rows.map((row) => [JSON.stringify(key.map((column) => row[String(column.name)])), row]))];
    }),
  );
}

/** What moved between two readings, as `table.column`, `table +` and `table -`. */
export function changesBetween(before: ReadonlyMap<string, Rows>, after: ReadonlyMap<string, Rows>): string[] {
  const found = new Set<string>();
  for (const [table, rows] of after) {
    const old = before.get(table)!;
    for (const [key, row] of rows) {
      const was = old.get(key);
      if (!was) found.add(`${table} +`);
      else
        for (const column of Object.keys(row))
          if (row[column] !== was[column] && !CLOCKS.test(column)) found.add(`${table} ${column}`);
    }
    if ([...old.keys()].some((key) => !rows.has(key))) found.add(`${table} -`);
  }
  return [...found].sort();
}
