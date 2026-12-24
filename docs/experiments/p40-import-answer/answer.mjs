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
  const byId = db.prepare(`SELECT ${JOINED} FROM json_each(?) ids CROSS JOIN knowledge k ON k.id = ids.value ${VERSION}`);
  const later = db.prepare(`SELECT ${JOINED} FROM json_each(?) ids CROSS JOIN knowledge k INDEXED BY idx_knowledge_supersedes ON k.supersedes_id = ids.value ${VERSION}`);
  const rows = new Map();
  const add = (found) => found.filter((row) => !rows.has(row.id) && rows.set(row.id, row));
  for (let level = ids; level.length > 0; ) level = add(byId.all(JSON.stringify(level))).flatMap(({ earlier }) => earlier ?? []);
  for (let level = [...rows.keys()]; level.length > 0; ) level = add(later.all(JSON.stringify(level)).filter(({ earlier }) => earlier !== null)).map(({ id }) => id);
  return rows;
}

const pathFrom = (rows, id) => {
  const path = [];
  for (let at = rows.get(id)?.earlier; at && rows.has(at) && !path.includes(at); at = rows.get(at).earlier) path.push(at);
  return path;
};

/** The rows of the question `w` belongs to, or none. */
export function questionOf(rows, w) {
  const reach = new Map([...rows.keys()].map((id) => [id, pathFrom(rows, id)]));
  const line = [...rows.keys()].filter((id) => id === w || ((reach.get(w).includes(id) || reach.get(id).includes(w)) && !reach.get(id).includes(id)));
  const held = new Set(line.filter((id) => rows.get(id).flag));
  const asked = line.filter((id) => rows.get(id).own === "active" && (held.has(id) || reach.get(id).some((each) => held.has(each))));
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
  if (wrong === "only the freed row") for (const id of others) if (!(before.get(id).flag && !now.get(id).flag)) others.delete(id);
  const give = db.prepare(`UPDATE row_versions SET vv = ${allocate} WHERE tbl = 'knowledge' AND id = ?`);
  for (const id of others) give.run(id);
  return [...others];
}

/** Rows whose flag moved between two readings, with whether their version moved too. */
export const flips = (before, now) =>
  [...now.values()].filter(({ id, flag }) => (before.get(id)?.flag ?? 0) !== flag).map(({ id, vv }) => ({ id, gave: before.get(id)?.vv !== vv }));

const REPORTS = `SELECT f.knowledge_id AS id, f.session_id AS session, f.kind, f.occurred_at AS at FROM json_each(?) ids
  CROSS JOIN knowledge_feedback f ON f.knowledge_id = ids.value LEFT JOIN sessions s ON s.id = f.session_id
  WHERE COALESCE(f.reversed_at, '') = '' AND (f.session_id IS NULL OR (s.id IS NOT NULL AND s.voided_at IS NULL))`;
const latest = (list) => [...list].sort((x, y) => (x.at === y.at ? ((x.session ?? "") < (y.session ?? "") ? -1 : 1) : x.at > y.at ? -1 : 1))[0];

/** The three columns of one item from its valid reports. `reports`: { session, kind, at }. */
export function confirmationOf(reports) {
  const kinds = new Map();
  for (const { session, kind } of reports) if (session) kinds.set(session, (kinds.get(session) ?? new Set()).add(kind));
  const alone = ({ session }) => session === null || kinds.get(session).size === 1;
  const confirmed = latest(reports.filter((each) => each.kind !== "contradicted" && alone(each)));
  const against = latest(reports.filter((each) => each.kind === "contradicted" && alone(each)));
  const both = latest(reports.filter((each) => each.kind === "contradicted" && !alone(each)));
  const doubt = against && (!confirmed || against.at > confirmed.at) ? against : both;
  return {
    at: confirmed?.at ?? null,
    session: confirmed?.session ?? null,
    review: doubt ? JSON.stringify({ reason: "contradicted", sessionId: doubt.session, at: doubt.at }) : null,
  };
}

/** Writes the three columns of `ids` where they are not what the reports give: no version, no change to `updated_at`. */
export function rederive(db, ids, { keepMark = false } = {}) {
  const all = new Map([...new Set(ids)].map((id) => [id, []]));
  for (const report of db.prepare(REPORTS).all(JSON.stringify([...all.keys()]))) all.get(report.id).push(report);
  const read = db.prepare("SELECT last_confirmed_at AS at, last_confirmed_session_id AS session, review_json AS review, convention_confirmed_at AS mark FROM knowledge WHERE id = ?");
  const write = db.prepare("UPDATE knowledge SET last_confirmed_at = ?, last_confirmed_session_id = ?, review_json = ? WHERE id = ?");
  // As everywhere in the product: an item in doubt loses its mark, which is this computer's own.
  const unmark = db.prepare("UPDATE knowledge SET convention_confirmed_at = NULL, convention_withdrawal_json = ? WHERE id = ?");
  const changed = [];
  for (const [id, reports] of all) {
    const now = read.get(id);
    if (!now) continue;
    const next = confirmationOf(reports);
    if (now.at !== next.at || now.session !== next.session || now.review !== next.review) {
      write.run(next.at, next.session, next.review, id);
      changed.push({ id, was: { at: now.at, session: now.session, review: now.review }, next });
    }
    if (next.review && now.mark && !keepMark) unmark.run(JSON.stringify({ at: next.at ?? JSON.parse(next.review).at, by: "system", reason: "needs_review" }), id);
  }
  return changed;
}

/** One report on two computers: the earlier time, and the earliest withdrawal. Returns the items it touched. */
export function mergeReports(db, sent) {
  const touched = [];
  const same = db.prepare("SELECT id, knowledge_id AS item, occurred_at AS at, reversed_at AS reversed FROM knowledge_feedback WHERE id = ?1 OR (session_id IS NOT NULL AND knowledge_id = ?2 AND session_id = ?3 AND kind = ?4)");
  const write = db.prepare("UPDATE knowledge_feedback SET occurred_at = ?, reversed_at = ? WHERE id = ?");
  for (const row of sent)
    for (const here of same.all(row.id, row.knowledge_id, row.session_id ?? null, row.kind)) {
      const at = row.occurred_at < here.at ? row.occurred_at : here.at;
      const reversed = [here.reversed, row.reversed_at].filter(Boolean).sort()[0] ?? null;
      touched.push(here.item);
      if (at !== here.at || reversed !== here.reversed) write.run(at, reversed, here.id);
    }
  return touched;
}

// The second reading of the confirmation formula, in SQL over the whole table, so a mistake above cannot hide itself.
const VALID = `valid AS (SELECT f.* FROM knowledge_feedback f WHERE COALESCE(f.reversed_at, '') = ''
    AND (f.session_id IS NULL OR EXISTS (SELECT 1 FROM sessions s WHERE s.id = f.session_id AND s.voided_at IS NULL))),
  both AS (SELECT knowledge_id, session_id FROM valid WHERE session_id IS NOT NULL GROUP BY 1, 2 HAVING COUNT(DISTINCT kind) > 1),
  alone AS (SELECT v.* FROM valid v WHERE NOT EXISTS (SELECT 1 FROM both b WHERE b.knowledge_id = v.knowledge_id AND b.session_id = v.session_id)),
  last AS (SELECT k.id, (SELECT MAX(occurred_at) FROM alone a WHERE a.knowledge_id = k.id AND a.kind <> 'contradicted') AS yes,
    (SELECT MAX(occurred_at) FROM alone a WHERE a.knowledge_id = k.id AND a.kind = 'contradicted') AS no,
    EXISTS (SELECT 1 FROM both b WHERE b.knowledge_id = k.id) AS mixed FROM knowledge k)`;
export const unlikeReports = (db) =>
  db.prepare(`WITH ${VALID} SELECT k.id, k.title FROM knowledge k JOIN last l ON l.id = k.id
    WHERE k.last_confirmed_at IS NOT l.yes OR (k.review_json IS NOT NULL) IS NOT (COALESCE(l.no > COALESCE(l.yes, ''), 0) OR l.mixed)
      OR (k.last_confirmed_session_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM alone a WHERE a.knowledge_id = k.id AND a.session_id = k.last_confirmed_session_id AND a.occurred_at = l.yes AND a.kind = 'applied'))`).all();
/** Marks that take a place, by the rule: marked, own = 'active', not in doubt. `shown`: the wrong reading of `status`. */
export const places = (db, shown = false) =>
  db.prepare(`SELECT COUNT(*) AS n FROM knowledge WHERE COALESCE(convention_confirmed_at, '') <> '' AND review_json IS NULL AND (status = 'active'${shown ? "" : " OR status_overridden = 1"})`).get().n;
