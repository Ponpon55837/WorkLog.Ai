// Many synthetic rows, by copying one row the product wrote.
export function copyRows(db, table, id, count, edit) {
  const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
  const names = Object.keys(row).filter((name) => name !== "walk_seq" && name !== "change_seq"); // The database's own.
  const insert = db.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`);
  db.exec("BEGIN IMMEDIATE");
  for (let index = 0; index < count; index += 1) {
    const next = { ...row, ...edit(index) };
    insert.run(...names.map((name) => next[name]));
  }
  db.exec("COMMIT");
}
export const uuid = (kind, index) =>
  `${kind.toString(16).padStart(8, "0")}-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
