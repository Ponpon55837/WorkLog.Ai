// Pure: how the answers and the stored rows of two builds differ, as one list of places.

/** Every leaf of an answer: path -> value. List positions are left out of the path, so one rule names all of them. */
function leaves(value, path = "", found = new Map()) {
  if (value !== null && typeof value === "object" && Object.keys(value).length > 0) {
    for (const [name, entry] of Object.entries(value))
      leaves(entry, Array.isArray(value) ? `${path}[]` : `${path}${path && "."}${name}`, found);
    return found;
  }
  found.set(path, [...(found.get(path) ?? []), value]);
  return found;
}

/** `{ place, old, new }` for every path whose values are not the same; a side without the path is undefined. */
function mapDifference(old, now) {
  return [...new Set([...old.keys(), ...now.keys()])]
    .filter((path) => JSON.stringify(old.get(path)) !== JSON.stringify(now.get(path)))
    .map((path) => ({ place: path, old: old.get(path), new: now.get(path) }));
}

export const answerDifference = (old, now) =>
  mapDifference(leaves({ taken: old.ok, answer: old.value }), leaves({ taken: now.ok, answer: now.value }));

/** The rows a write changed: `table.op.column` -> values. `columns` are the ones both builds store. */
function rowLeaves(changes, columns) {
  const found = new Map();
  const add = (path, value) => found.set(path, [...(found.get(path) ?? []), value]);
  for (const { table, op, row, from, to } of changes) {
    if (!columns.has(table)) continue;
    const written = Object.entries(to ?? row).filter(([column]) => columns.get(table).has(column));
    if (written.length === 0) continue;
    add(`file.${table}.${op}`, "a row");
    for (const [column, value] of written) add(`file.${table}.${op}.${column}`, from ? [from[column], value] : value);
  }
  for (const values of found.values()) values.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
  return found;
}
export const fileDifference = (old, now, columns) => mapDifference(rowLeaves(old, columns), rowLeaves(now, columns));

/** What the newer schema adds: `table` for a table, `table.column` for a column of one both have. */
export const schemaDifference = (old, now) =>
  [...now].flatMap(([table, columns]) =>
    old.has(table)
      ? [...columns].filter((column) => !old.get(table).has(column)).map((column) => `${table}.${column}`)
      : [table],
  );
