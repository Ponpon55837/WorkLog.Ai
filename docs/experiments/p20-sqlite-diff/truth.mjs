// rebuild(F) by the plainest loops over a snapshot's facts. It knows no projection, no SQL and no code of a driver.

function exactPath(stored) {
  let path = stored.split("\\").join("/");
  while (path.includes("//")) path = path.split("//").join("/");
  while (path.startsWith("./")) path = path.slice(2);
  while (path.endsWith("/")) path = path.slice(0, -1);
  return path;
}

export const rowKey = (owner, path) => JSON.stringify([owner, path]);
export const rowText = (row) => `${row.value}/${row.label}`;

/** { rows: Map<rowKey, rowText>, incomplete: sorted group ids }; a path listed twice keeps its greatest value. */
export function truthOf({ groups, sources }, maxRows) {
  const rows = new Map();
  const incomplete = new Set();
  for (const source of sources) {
    const group = groups.find((candidate) => candidate.id === source.group);
    if (source.voided || !group || group.label === null) continue;
    const own = new Map();
    for (const { path, value } of source.items) {
      const exact = exactPath(path);
      if (exact !== "" && !(own.get(exact) >= value)) own.set(exact, value);
    }
    if (own.size > maxRows) incomplete.add(group.id);
    else for (const [path, value] of own) rows.set(rowKey(source.id, path), rowText({ value, label: group.label }));
  }
  return { rows, incomplete: [...incomplete].sort() };
}

/** The projection of a snapshot in the same shape. */
export function projectedOf({ rows, incomplete }) {
  return { rows: new Map(rows.map((row) => [rowKey(row.owner, row.path), rowText(row)])), incomplete };
}

/** Row by row differences, `only` limiting them to owners it accepts; an empty list means equal. */
export function differences(actual, expected, only = () => true) {
  const found = [];
  for (const key of new Set([...actual.rows.keys(), ...expected.rows.keys()])) {
    const [has, wants] = [actual.rows.get(key), expected.rows.get(key)];
    if (has !== wants && only(JSON.parse(key)[0])) found.push(`${key} is ${has ?? "absent"}, not ${wants ?? "absent"}`);
  }
  return found;
}

/** The same, with the groups marked incomplete. */
export function allDifferences(actual, expected) {
  const found = differences(actual, expected);
  if (actual.incomplete.join() !== expected.incomplete.join())
    found.push(`incomplete groups are [${actual.incomplete}], not [${expected.incomplete}]`);
  return found;
}
