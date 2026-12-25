// 取自 p40-import-answer/answer.mjs（claude/p40-import-answer）：題目、回答寫整題。推導三欄改用 p40-reconfirm 的式子（confirm.mjs）。
// What this round adds: a person's answer is written to every row of the question it answers, and the three
// confirmation columns follow from the reports. Only what the product would run; `lab.mjs` calls it.
//   line(w)      w and its earlier and later versions, without the rows on a cycle
//   question(w)  the rows of line(w) with own = 'active' that are held, or that reach a held row of line(w)
//   answer(w)    a local transaction changed own(w) and w was in question(w), read before the write
const JOINED = `k.id, k.status, k.status_overridden AS flag, CASE WHEN k.status_overridden THEN 'active' ELSE k.status END AS own,
  (SELECT p.id FROM knowledge p WHERE p.id = k.supersedes_id AND p.project_id = k.project_id) AS earlier, v.vv`;
const VERSION = "JOIN row_versions v ON v.tbl = 'knowledge' AND v.id = k.id";

/** Every row joined to `ids` by links, O(rows of those chains), one query a level in each direction. The index
 * is named: left to itself SQLite scans the whole table for the later versions. */
export function chainsOf(db, ids) {
  const byId = db.prepare(
    `SELECT ${JOINED} FROM json_each(?) ids CROSS JOIN knowledge k ON k.id = ids.value ${VERSION}`,
  );
  const later = db.prepare(
    `SELECT ${JOINED} FROM json_each(?) ids CROSS JOIN knowledge k INDEXED BY idx_knowledge_supersedes ON k.supersedes_id = ids.value ${VERSION}`,
  );
  const rows = new Map();
  const add = (found) => found.filter((row) => !rows.has(row.id) && rows.set(row.id, row));
  for (let level = ids; level.length > 0;)
    level = add(byId.all(JSON.stringify(level))).flatMap(({ earlier }) => earlier ?? []);
  for (let level = [...rows.keys()]; level.length > 0;)
    level = add(later.all(JSON.stringify(level)).filter(({ earlier }) => earlier !== null)).map(({ id }) => id);
  return rows;
}

const pathFrom = (rows, id) => {
  const path = [];
  for (let at = rows.get(id)?.earlier; at && rows.has(at) && !path.includes(at); at = rows.get(at).earlier)
    path.push(at);
  return path;
};

/** The rows of the question `w` belongs to, or none. */
export function questionOf(rows, w) {
  const reach = new Map([...rows.keys()].map((id) => [id, pathFrom(rows, id)]));
  const line = [...rows.keys()].filter(
    (id) => id === w || ((reach.get(w).includes(id) || reach.get(id).includes(w)) && !reach.get(id).includes(id)),
  );
  const held = new Set(line.filter((id) => rows.get(id).flag));
  const asked = line.filter(
    (id) => rows.get(id).own === "active" && (held.has(id) || reach.get(id).some((each) => held.has(each))),
  );
  return asked.includes(w) ? asked : [];
}

/**
 * After a local write: `before` are the chains as they were. Gives a version to the other rows of every question the
 * write answered, and returns them. `wrong` names a wrong version of the step.
 */
export function answered(db, before, allocate, wrong) {
  const now = chainsOf(db, [...before.keys()]);
  const asked = wrong === "asked after the write" ? now : before;
  const others = new Set();
  for (const [id, row] of before) {
    if (!now.has(id) || now.get(id).own === row.own) continue;
    for (const each of questionOf(asked, id)) if (each !== id && now.has(each)) others.add(each);
  }
  if (wrong === "no other row") others.clear();
  if (wrong === "only the freed row")
    for (const id of others) if (!(before.get(id).flag && !now.get(id).flag)) others.delete(id);
  const give = db.prepare(`UPDATE row_versions SET vv = ${allocate} WHERE tbl = 'knowledge' AND id = ?`);
  for (const id of others) give.run(id);
  return [...others];
}
