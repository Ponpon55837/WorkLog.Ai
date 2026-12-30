import type { DatabaseSync } from "node:sqlite";
import { PROJECT_DATA_EXPORT_COLUMNS, PROJECT_DATA_TABLES } from "../../packages/core/src/index.js";

/**
 * Runs `read` with the export column lists cut to the columns `db` has, as the exporter of the release that wrote
 * such a database named them. A test that rewinds a database to an older schema and then exports it would otherwise
 * name a column the schema does not have yet; the product exporter is not changed, since no release exports before its
 * own migrations. The lists are put back afterwards, and a file written this way has no such column, as a real older
 * file has none (an import then reads its default).
 *
 * The exporter also stops a page's position and lowers its section times by columns that the older schema may lack. They
 * stand empty while `read` runs: a page without a position keeps it, as the older exporter left every page. So does the
 * table of update requests, which an older file has in its pages instead, and `status_overridden` of a Knowledge item,
 * which holds 0: the item's own status, as the older schema stored it.
 */
export function withExportColumnsOf<T>(db: DatabaseSync, read: () => T): T {
  const lists = PROJECT_DATA_EXPORT_COLUMNS as unknown as Record<string, string[]>;
  const original = new Map<string, string[]>();
  const hasTable = (name: string) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(name));
  const noRequests = !hasTable("knowledge_page_update_requests");
  if (noRequests)
    db.exec(`CREATE TABLE knowledge_page_update_requests (${lists.knowledge_page_update_requests!.join(", ")})`);
  for (const table of PROJECT_DATA_TABLES) {
    const present = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(({ name }) => name),
    );
    const kept = lists[table]!.filter((column) => present.has(column));
    if (kept.length !== lists[table]!.length) {
      original.set(table, lists[table]!);
      lists[table] = kept;
    }
  }
  const pageColumns = new Set(
    (db.prepare("PRAGMA table_info(knowledge_pages)").all() as Array<{ name: string }>).map(({ name }) => name),
  );
  if (pageColumns.has("update_requested_at")) {
    if (!original.has("knowledge_pages")) original.set("knowledge_pages", lists.knowledge_pages!);
    lists.knowledge_pages = [...lists.knowledge_pages!, "update_requested_at"];
  }
  const added = [
    "covered_through_completed_at",
    "covered_through_session_id",
    "review_basis_json",
    "source_marks_json",
  ].filter((column) => !pageColumns.has(column));
  for (const column of added) db.exec(`ALTER TABLE knowledge_pages ADD COLUMN ${column} TEXT`);
  const noOverride = !db.prepare("SELECT 1 FROM pragma_table_info('knowledge') WHERE name = 'status_overridden'").get();
  if (noOverride) db.exec("ALTER TABLE knowledge ADD COLUMN status_overridden INTEGER NOT NULL DEFAULT 0");
  const noRecord = !hasTable("cleared_refs");
  if (noRecord) db.exec("CREATE TABLE cleared_refs (tbl TEXT, id TEXT, col TEXT, value TEXT)");
  try {
    const file = read();
    // The release of that schema wrote its own version, which an import goes by.
    if (file && typeof file === "object" && "schemaVersion" in file) {
      file.schemaVersion = (
        db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number }
      ).version;
    }
    return file;
  } finally {
    if (noRecord) db.exec("DROP TABLE cleared_refs");
    if (noOverride) db.exec("ALTER TABLE knowledge DROP COLUMN status_overridden");
    if (noRequests) db.exec("DROP TABLE knowledge_page_update_requests");
    for (const column of added) db.exec(`ALTER TABLE knowledge_pages DROP COLUMN ${column}`);
    for (const [table, columns] of original) lists[table] = columns;
  }
}
