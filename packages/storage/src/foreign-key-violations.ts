import type { DatabaseSync } from "node:sqlite";

/*
 * V(db): the rows that break a foreign key, as a multiset of what names them in any version of the schema (#665). A
 * rowid and a constraint's number do not: a migration that rebuilds a table renumbers both. So a violation is named by
 * its table, the parent, the columns that refer to it, the value they hold and the row's primary key.
 */

const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;

interface ForeignKeyColumn {
  readonly id: number;
  readonly table: string;
  readonly from: string;
  readonly to: string | null;
}

function primaryKey(db: DatabaseSync, table: string): string[] {
  return (
    db.prepare("SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk").all(table) as Array<{ name: string }>
  ).map((column) => column.name);
}

interface BrokenConstraint {
  readonly columns: ReadonlyArray<{ readonly from: string; readonly to: string | undefined }>;
  /** Over the rows of the table, as `c`: every referring column is set and no row of the parent matches. */
  readonly condition: string;
}

/** The rows that break constraint `id` of `table`, as SQLite's own check finds them. */
export function brokenConstraint(db: DatabaseSync, table: string, parent: string, id: number): BrokenConstraint {
  const columns = (
    db
      .prepare(`SELECT id, "table", "from", "to" FROM pragma_foreign_key_list(?) WHERE id = ? ORDER BY seq`)
      .all(table, id) as unknown as ForeignKeyColumn[]
  ).map((column, position) => ({ from: column.from, to: column.to ?? primaryKey(db, parent)[position] }));
  const parentThere = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(parent);
  const missing = parentThere
    ? ` AND NOT EXISTS (SELECT 1 FROM ${quoted(parent)} p WHERE ${columns
        .map(({ from, to }) => `p.${quoted(to ?? "rowid")} = c.${quoted(from)}`)
        .join(" AND ")})`
    : "";
  return {
    columns,
    condition: `${columns.map(({ from }) => `c.${quoted(from)} IS NOT NULL`).join(" AND ")}${missing}`,
  };
}

export function foreignKeyViolations(db: DatabaseSync): Map<string, number> {
  const found = new Map<string, number>();
  const broken = new Map<string, { table: string; parent: string; id: number; rows: number }>();
  for (const row of db.prepare("PRAGMA foreign_key_check").iterate() as Iterable<{
    table: string;
    parent: string;
    fkid: number;
  }>) {
    const name = `${row.fkid} ${row.table}`;
    const group = broken.get(name) ?? { table: row.table, parent: row.parent, id: row.fkid, rows: 0 };
    group.rows += 1;
    broken.set(name, group);
  }
  for (const { table, parent, id, rows } of broken.values()) {
    const { columns, condition } = brokenConstraint(db, table, parent, id);
    const key = primaryKey(db, table).map((name) => `quote(c.${quoted(name)})`);
    const pairs = columns.map(({ from }) => from).sort();
    const statement = db.prepare(
      `SELECT json_array(${[...pairs.map((from) => `quote(c.${quoted(from)})`), "'|'", ...key].join(", ")}) AS named
       FROM ${quoted(table)} c WHERE ${condition}`,
    );
    const refers = columns
      .map(({ from, to }) => `${from}>${to ?? ""}`)
      .sort()
      .join(",");
    let named = 0;
    for (const row of statement.iterate() as Iterable<{ named: string }>) {
      const violation = `${table} ${parent} ${refers} ${row.named}`;
      found.set(violation, (found.get(violation) ?? 0) + 1);
      named += 1;
    }
    // Both read the same state; a difference means a violation has no name here, and is not to be passed over.
    if (named !== rows) throw new Error(`${table} has ${rows} violations of ${parent} and ${named} were named.`);
  }
  return found;
}

/** after ⊆ before, each counted as often as it occurs. */
export function addsNoViolation(before: ReadonlyMap<string, number>, after: ReadonlyMap<string, number>): boolean {
  for (const [violation, count] of after) if (count > (before.get(violation) ?? 0)) return false;
  return true;
}

export function countViolations(violations: ReadonlyMap<string, number>): number {
  let total = 0;
  for (const count of violations.values()) total += count;
  return total;
}
