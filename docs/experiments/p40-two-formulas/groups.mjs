// Formula two as the product would run it, at the end of an import, in its transaction. Only the g of rows this import
// took from active to not are read: up over the primary key, down over idx_knowledge_supersedes, one query a level,
// O(rows of those g). The rule itself is `emptied.mjs`, the one the model calls.
import { emptied } from "./emptied.mjs";

const OWN = "CASE WHEN k.status_overridden THEN 'active' ELSE k.status END = 'active'";
const COLUMNS = `k.id, k.project_id AS project, k.supersedes_id AS earlier, ${OWN} AS own`;

/** The rows of the file that are here, with whether each is active: read before the import writes. */
export const activeNow = (db, ids) =>
  new Set(db.prepare(`SELECT k.id FROM json_each(?) ids CROSS JOIN knowledge k ON k.id = ids.value WHERE ${OWN}`).all(JSON.stringify(ids)).map(({ id }) => id));

/** `was`: of the file's rows, those active here before (a row the file has not stays as it was, so it is in `after`). `sent`: those active in the file. */
export function groupsEmptied(db, was, sent, wrong) {
  const byId = db.prepare(`SELECT ${COLUMNS} FROM json_each(?) ids CROSS JOIN knowledge k ON k.id = ids.value`);
  const later = db.prepare(`SELECT ${COLUMNS} FROM json_each(?) ids CROSS JOIN knowledge k INDEXED BY idx_knowledge_supersedes ON k.supersedes_id = ids.value`);
  const now = activeNow(db, [...was]);
  const start = wrong === "not compared with before" || wrong === "only the file" ? new Set([...sent, ...was]) : new Set([...was].filter((id) => !now.has(id)));
  // A node is an ID within a project, so a link to another project's row leads to a node that is no row.
  const node = (row) => `${row.project} ${row.id}`;
  const before = (row) => `${row.project} ${row.earlier}`;
  const rows = new Map();
  const nodes = new Set();
  const add = (row) => (rows.set(node(row), row), nodes.add(node(row)));
  for (let ids = [...start]; ids.length > 0; ) {
    const found = byId.all(JSON.stringify(ids)).filter((row) => !rows.has(node(row)) && (start.has(row.id) || nodes.has(node(row))));
    found.forEach(add);
    const up = found.filter((row) => row.earlier !== null && !nodes.has(before(row)));
    for (const row of up) nodes.add(before(row));
    ids = [...new Set(up.map(({ earlier }) => earlier))];
  }
  for (let ids = [...new Set([...nodes].map((each) => each.slice(each.indexOf(" ") + 1)))]; ids.length > 0; ) {
    const found = later.all(JSON.stringify(ids)).filter((row) => !rows.has(node(row)) && nodes.has(before(row)));
    found.forEach(add);
    ids = found.map(({ id }) => id);
  }
  const earlier = new Map([...rows].map(([key, row]) => [key, row.earlier === null ? null : before(row)]));
  const those = (test) => new Set([...rows].filter(([, row]) => test(row)).map(([key]) => key));
  const groups = emptied({ earlier, here: those(({ id }) => was.has(id)), sent: those(({ id }) => sent.has(id)), after: those(({ own }) => own) }, wrong);
  return { groups: groups.map((g) => g.map((key) => rows.get(key).id)), read: rows.size };
}
