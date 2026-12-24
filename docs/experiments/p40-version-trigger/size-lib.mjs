/** The tables of the user's own data: no search or related-work index, no counter, no log of the database itself. */
const DERIVED = /^(search_|related_work_|sqlite_)|^(schema_migrations|change_revisions|database_maintenance_runs)$/;

/** Stamps of this computer. Deleting a Session's own rows stamps the Session once more before it goes, so its last
 * `change_seq` is no value anyone saw. */
const STAMPS = new Set(["walk_seq", "change_seq"]);

export function storedTables(db) {
  return db
    .prepare("SELECT name FROM main.sqlite_schema WHERE type = 'table' ORDER BY name")
    .all()
    .filter(({ name }) => !DERIVED.test(name))
    .map(({ name: table }) => {
      const info = db.prepare(`SELECT name, pk, "notnull" AS required FROM pragma_table_info('${table}') ORDER BY cid`).all().filter((c) => !STAMPS.has(c.name));
      return {
        table,
        columns: info.map((c) => c.name),
        key: info.filter((c) => c.pk > 0).map((c) => c.name),
        nullable: info.filter((c) => c.pk === 0 && !c.required).map((c) => c.name),
      };
    });
}
export const rowJson = (columns, prefix = "") => `json_object(${columns.map((c) => `'${c}', ${prefix}${c}`).join(", ")})`;
