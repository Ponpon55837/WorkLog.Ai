// 再確認（取自 p40-reconfirm/formula.mjs）：三個推導欄的唯一寫入者。讀回報列，不讀版本。
export const latest = (list) =>
  list.toSorted((x, y) => (x.at === y.at ? ((x.session ?? "") < (y.session ?? "") ? -1 : 1) : x.at > y.at ? -1 : 1))[0];

/** `reports`：有效的回報 { id, session, kind, at, seen }。 */
export function derive(reports, wrong = new Set()) {
  const against = reports.filter(({ kind }) => kind === "contradicted");
  const n = new Set(against.map(({ session }) => session));
  const used = reports.filter(({ kind, session }) => kind === "applied" && !n.has(session));
  const confirms = reports.filter(({ kind }) => kind === "manual_confirm");
  const lists = new Map(confirms.filter(({ seen }) => seen !== null).map((c) => [c, new Set(JSON.parse(c.seen))]));
  const saw = (c, x) =>
    wrong.has("confirm: time compares") || c.seen === null ? x.at <= c.at : lists.get(c).has(x.session);
  const settled = (x) => confirms.some((c) => saw(c, x)) || used.some(({ at }) => at >= x.at);
  const open = latest(against.filter((x) => !settled(x)));
  const confirmed = latest([...confirms, ...used]);
  return {
    at: confirmed?.at ?? null,
    session: confirmed?.session ?? null,
    review: open ? JSON.stringify({ reason: "contradicted", sessionId: open.session, at: open.at }) : null,
  };
}
const LIVE =
  "f.reversed_at IS NULL AND (f.session_id IS NULL OR EXISTS (SELECT 1 FROM sessions s WHERE s.id = f.session_id AND s.voided_at IS NULL))";
export const validReports = (db, id) =>
  db
    .prepare(
      `SELECT f.id, f.session_id AS session, f.kind, f.occurred_at AS at, f.seen_json AS seen FROM knowledge_feedback f WHERE f.knowledge_id = ? AND ${LIVE}`,
    )
    .all(id);

export function rederive(db, ids, wrong) {
  const read = db.prepare(
    "SELECT last_confirmed_at AS at, last_confirmed_session_id AS session, review_json AS review, convention_confirmed_at AS mark FROM knowledge WHERE id = ?",
  );
  const write = db.prepare(
    "UPDATE knowledge SET last_confirmed_at = ?, last_confirmed_session_id = ?, review_json = ? WHERE id = ?",
  );
  const unmark = db.prepare(
    "UPDATE knowledge SET convention_confirmed_at = NULL, convention_withdrawal_json = ? WHERE id = ?",
  );
  let changed = 0;
  for (const id of new Set(ids)) {
    const now = read.get(id);
    if (!now) continue;
    const next = derive(validReports(db, id), wrong);
    if (now.at !== next.at || now.session !== next.session || now.review !== next.review) {
      changed += 1;
      write.run(next.at, next.session, next.review, id);
    }
    if (next.review && now.mark)
      unmark.run(JSON.stringify({ at: JSON.parse(next.review).at, by: "system", reason: "needs_review" }), id);
  }
  return changed;
}
/** 確認寫下的「看過的反駁」：這時有效的全部。 */
export const seenNow = (db, id) =>
  JSON.stringify(
    [
      ...new Set(
        validReports(db, id)
          .filter(({ kind }) => kind === "contradicted")
          .map(({ session }) => session),
      ),
    ].sort(),
  );
