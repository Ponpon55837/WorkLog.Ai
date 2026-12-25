// What a file history read must answer, from the `sessions` and `outstanding_items` rows alone by the plainest loops:
// no index, no path table, no product code. `pathExact`, `pathKey` and a Session's path rows are p26-file-history's.
import { Buffer } from "node:buffer";
import { pathExact, pathKey, rowsOf, truthOf } from "../p26-file-history/truth.mjs";

export const SPELLINGS_SHOWN = 5;
const bytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

export function factsOf(db) {
  return {
    projects: db.prepare("SELECT id AS name, status FROM projects").all(),
    outstanding: db.prepare("SELECT source_session_id AS session, status FROM outstanding_items").all(),
    sessions: db
      .prepare(
        `SELECT id, project_id AS project, completed_at AS completedAt, walk_seq AS walkSeq, voided_at IS NOT NULL AS voided,
           verification_json AS verification, changed_files_json AS filesJson, changed_file_changes_json AS changesJson
         FROM sessions`,
      )
      .all()
      .map((row) => ({ ...row, status: JSON.parse(row.verification ?? "{}").status ?? "not_supplied" })),
  };
}

/** S(k): every recorded spelling of the key with the Sessions that hold it, the most used first. */
function recorded(facts, project, key) {
  const counts = new Map();
  for (const session of facts.sessions) {
    if (session.project !== project || session.voided) continue;
    for (const exact of rowsOf(session).keys())
      if (pathKey(exact) === key) counts.set(exact, (counts.get(exact) ?? 0) + 1);
  }
  return [...counts]
    .map(([path, sessions]) => ({ path, sessions }))
    .sort((a, b) => b.sessions - a.sessions || bytes(a.path, b.path));
}

/** `told` = |S(k) ∪ A| > 1, where A is the asked spelling in `exact` and empty in `key`. */
export function expected(facts, { project, path, mode }) {
  const base = truthOf(facts, { project, path, mode, maxRows: 2_000 });
  const exact = pathExact(path);
  const all = recorded(facts, project, pathKey(exact));
  const named = new Set(all.map((row) => row.path));
  if (mode === "exact") named.add(exact);
  const told = all.length > 0 && named.size > 1;
  return {
    members: base.members,
    verification: base.verification,
    pending: base.pending,
    attention: base.attention,
    hints: Object.fromEntries(
      Object.entries(base.hints).map(([id, { previousPaths, uncertain }]) => [
        id,
        { previousPaths: [...previousPaths].sort(bytes), uncertain },
      ]),
    ),
    spellings: told ? all.slice(0, SPELLINGS_SHOWN) : [],
    moreSpellings: told && all.length > SPELLINGS_SHOWN,
    recorded: all,
  };
}
