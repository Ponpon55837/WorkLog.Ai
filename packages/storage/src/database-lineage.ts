import { createHash } from "node:crypto";

/** What the one read needs of a connection, so a read-only wrapper over one serves too. */
interface LineageReader {
  prepare(sql: string): { get(): unknown };
}

/**
 * lineage(x), the one definition: the `schema_migrations` row of the lowest version, written once when the database was
 * made and kept by copies, upgrades and restores, so it names the database and not the file. `null` (⊥) when there is no
 * table or no row. A failed read throws; the caller says what that means.
 */
export function readDatabaseLineageId(database: LineageReader): string | null {
  const table = database.prepare(
    "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
  );
  if (!table.get()) return null;
  const row = database
    .prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC LIMIT 1")
    .get() as { version: number | bigint; name: string; applied_at: string } | undefined;
  if (!row) return null;
  return createHash("sha256").update(`${row.version}|${row.name}|${row.applied_at}`).digest("hex");
}
