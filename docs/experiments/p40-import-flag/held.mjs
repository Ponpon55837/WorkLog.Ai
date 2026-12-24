// The rule under test: `status` says what this computer shows, `status_overridden` says that an active replacement, not a
// person, archived the row. `settle` is what the product would run; `mismatches` is a second, separate reading of the
// formula over the whole table, so a mistake in the walk cannot hide itself.
//   own(x)  = status_overridden(x) ? 'active' : status(x)
//   held(x) = own(x) = 'active' and an item outside every cycle, own = 'active', reaches x along supersedes_id
export const own = (alias = "") => `CASE WHEN ${alias}status_overridden THEN 'active' ELSE ${alias}status END`;

/** The column, and the version trigger over `own` in place of `status`. `raw`: a wrong version that keeps `status`. */
export function install(db, content, allocate, { raw = false } = {}) {
  db.exec(`ALTER TABLE knowledge ADD COLUMN status_overridden INTEGER NOT NULL DEFAULT 0
    CHECK (status_overridden = 0 OR (status_overridden = 1 AND status = 'archived'))`);
  if (raw) return;
  const side = (name) => (column) => (column === "status" ? `(${own(`${name}.`)})` : `${name}.${column}`);
  db.exec(`DROP TRIGGER trg_version_knowledge_update;
    CREATE TRIGGER trg_version_knowledge_update AFTER UPDATE OF ${content.contentColumns("knowledge").join(", ")}, status_overridden ON knowledge
      WHEN ${content.changedSql("knowledge", { next: side("NEW"), past: side("OLD") })} BEGIN
      UPDATE row_versions SET vv = ${allocate} WHERE tbl = 'knowledge' AND id = NEW.id;
    END`);
}

const COLUMNS = `k.id, k.project_id AS project, k.status, k.status_overridden AS flag, ${own("k.")} AS own, k.supersedes_id AS earlier`;

/**
 * Makes the stored value of every row whose `held` the rows `ids` can change equal the formula. `ids`: rows written, and
 * what a written or deleted row replaced before. Those rows are `ids` and all they reach; whether one is held depends on
 * every row that reaches it, so the walk goes down from `ids` and then up: O(rows of the touched chains), one query a
 * level. Returns the rows changed. `wrong` names a wrong version of one step.
 */
export function settle(db, ids, wrong) {
  if (wrong === "never" || ids.length === 0) return { changed: [], walked: 0 };
  const byId = db.prepare(`SELECT ${COLUMNS} FROM json_each(?) ids CROSS JOIN knowledge k ON k.id = ids.value`);
  const later = db.prepare(`SELECT ${COLUMNS} FROM json_each(?) ids CROSS JOIN knowledge k INDEXED BY idx_knowledge_supersedes ON k.supersedes_id = ids.value`);
  const rows = new Map();
  const grow = (statement, from, joins) => {
    for (let level = from; level.length > 0; ) {
      const found = statement.all(JSON.stringify(level)).filter((row) => !rows.has(row.id) && joins(row));
      for (const row of found) rows.set(row.id, row);
      level = statement === byId ? found.flatMap(({ earlier }) => (earlier !== null && !rows.has(earlier) ? [earlier] : [])) : found.map(({ id }) => id);
    }
  };
  // A link to another project is no replacement, but its row can be loaded: `previous` below ends there.
  grow(byId, [...new Set(ids)], () => true);
  const reach = [...rows.keys()];
  if (wrong !== "written only") grow(later, reach, (row) => rows.get(row.earlier)?.project === row.project);
  const previous = (id) => {
    const row = rows.get(id);
    const next = row.earlier === null ? undefined : rows.get(row.earlier);
    return next?.project === row.project ? next.id : undefined;
  };
  const cyclic = new Set();
  const done = new Set();
  for (const start of rows.keys()) {
    const path = [];
    const at = new Map();
    let id = start;
    for (; id !== undefined && !done.has(id) && !at.has(id); id = previous(id)) at.set(id, path.push(id) - 1);
    if (id !== undefined && at.has(id) && wrong !== "cycles count") for (const each of path.slice(at.get(id))) cyclic.add(each);
    for (const each of path) done.add(each);
  }
  const behind = new Set();
  for (const { id, own: state } of rows.values()) {
    if (state !== "active" || cyclic.has(id)) continue;
    for (let each = previous(id); each !== undefined && !behind.has(each); each = wrong === "one step" ? undefined : previous(each)) behind.add(each);
  }
  const write = db.prepare("UPDATE knowledge SET status = ?, status_overridden = ? WHERE id = ?");
  const changed = [];
  for (const id of wrong === "written only" ? ids.filter((each) => rows.has(each)) : reach) {
    const { status, flag, own: state } = rows.get(id);
    const held = state === "active" && behind.has(id);
    const [nextStatus, nextFlag] = held ? ["archived", 1] : [state, 0];
    if (status === nextStatus && flag === nextFlag) continue;
    write.run(nextStatus, nextFlag, id);
    changed.push(id);
  }
  return { changed, walked: rows.size };
}

const FORMULA = `WITH RECURSIVE
  link(id, earlier) AS (SELECT k.id, p.id FROM knowledge k JOIN knowledge p ON p.id = k.supersedes_id AND p.project_id = k.project_id),
  reaches(y, x) AS (SELECT id, earlier FROM link UNION SELECT r.y, l.earlier FROM reaches r JOIN link l ON l.id = r.x),
  cyclic(id) AS (SELECT y FROM reaches WHERE y = x),
  held(id) AS (SELECT DISTINCT r.x FROM reaches r JOIN knowledge y ON y.id = r.y
    WHERE ${own("y.")} = 'active' AND r.y NOT IN (SELECT id FROM cyclic))`;
/** Rows whose stored value is not what the formula gives, over the whole table. */
export const mismatches = (db) =>
  db.prepare(`${FORMULA} SELECT k.id, k.title, k.status, k.status_overridden AS flag FROM knowledge k
    WHERE (${own("k.")} = 'active' AND k.id IN (SELECT id FROM held)) IS NOT (k.status_overridden = 1)
      OR (k.status_overridden = 1 AND k.status <> 'archived')`).all();

/** The list of open questions: every row an active replacement holds, with the rows that hold it. */
export function pending(db) {
  const rows = db.prepare("SELECT id FROM knowledge WHERE status_overridden = 1 ORDER BY id").all();
  const heads = db.prepare(`WITH RECURSIVE later(id) AS (SELECT id FROM knowledge WHERE supersedes_id = ?1
      UNION SELECT k.id FROM later JOIN knowledge k ON k.supersedes_id = later.id)
    SELECT id FROM later JOIN knowledge USING (id) WHERE ${own()} = 'active' AND id <> ?1 ORDER BY id`);
  return new Map(rows.map(({ id }) => [id, heads.all(id).map((row) => row.id)]));
}
