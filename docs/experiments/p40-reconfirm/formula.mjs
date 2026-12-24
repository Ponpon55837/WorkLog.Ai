// The formula of the brief as the product would run it, and its wrong versions. Reads rows only; the truth is elsewhere.
export const latest = (list) => list.toSorted((x, y) => (x.at === y.at ? ((x.session ?? "") < (y.session ?? "") ? -1 : 1) : x.at > y.at ? -1 : 1))[0];

/** `reports`: the VALID reports of one item, { id, session, kind, at, seen }. */
export function derive(reports, wrong) {
  const against = reports.filter(({ kind }) => kind === "contradicted");
  const n = new Set(against.map(({ session }) => session));
  const used = reports.filter(({ kind, session }) => kind === "applied" && (wrong === "a Session's own use settles" || !n.has(session)));
  const confirms = reports.filter(({ kind }) => kind === "manual_confirm");
  // Read once a confirmation: parsing the list again for every contradiction is quadratic (250 ms at 2,000).
  const lists = new Map(confirms.filter(({ seen }) => seen !== null).map((c) => [c, new Set(JSON.parse(c.seen))]));
  const saw = (c, x) => {
    if (wrong === "time compares") return x.at <= c.at;
    if (c.seen === null) return wrong === "NULL is the empty set" ? false : x.at <= c.at;
    return lists.get(c).has(wrong === "seen holds row IDs" ? x.id : x.session);
  };
  const settled = (x) => {
    if (wrong === "both stays in review" && reports.some(({ kind, session }) => kind === "applied" && session === x.session)) return false;
    if (wrong === "one confirmation covers all" ? confirms.some((c) => against.every((each) => saw(c, each))) : confirms.some((c) => saw(c, x))) return true;
    return used.some(({ at }) => at >= x.at);
  };
  const open = latest(against.filter((x) => !settled(x)));
  const confirmed = latest([...confirms, ...used]);
  return { at: confirmed?.at ?? null, session: confirmed?.session ?? null, review: open ? JSON.stringify({ reason: "contradicted", sessionId: open.session, at: open.at }) : null };
}

const LIVE = "f.reversed_at IS NULL AND (f.session_id IS NULL OR EXISTS (SELECT 1 FROM sessions s WHERE s.id = f.session_id AND s.voided_at IS NULL))";
export const validReports = (db, id, wrong) =>
  db.prepare(`SELECT f.id, f.session_id AS session, f.kind, f.occurred_at AS at, f.seen_json AS seen FROM knowledge_feedback f WHERE f.knowledge_id = ? AND ${wrong === "void still seen" ? "f.reversed_at IS NULL" : LIVE}`).all(id);

export function rederive(db, wrong) {
  let changed = 0;
  for (const now of db.prepare("SELECT id, last_confirmed_at AS at, last_confirmed_session_id AS session, review_json AS review, convention_confirmed_at AS mark FROM knowledge").all()) {
    const next = derive(validReports(db, now.id), wrong);
    if (now.at !== next.at || now.session !== next.session || now.review !== next.review) {
      changed += 1;
      db.prepare("UPDATE knowledge SET last_confirmed_at = ?, last_confirmed_session_id = ?, review_json = ? WHERE id = ?").run(next.at, next.session, next.review, now.id);
    }
    if (next.review && now.mark && wrong !== "mark stays") db.prepare("UPDATE knowledge SET convention_confirmed_at = NULL, convention_withdrawal_json = ? WHERE id = ?").run(JSON.stringify({ at: JSON.parse(next.review).at, by: "system", reason: "needs_review" }), now.id);
  }
  return changed;
}
