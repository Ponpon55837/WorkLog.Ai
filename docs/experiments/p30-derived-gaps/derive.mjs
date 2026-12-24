// The rule under test, in SQL, with the switches the wrong versions flip; and the deterministic id of a backfilled row.
import { createHash } from "node:crypto";

export function derivedSql({ voided = true, tie = ">", bothKinds = true, manual = true, reversed = true } = {}) {
  const live = [
    ...(reversed ? ["f.reversed_at IS NULL"] : []),
    `(${manual ? "f.session_id IS NULL OR " : ""}EXISTS (SELECT 1 FROM sessions s WHERE s.id = f.session_id
       ${voided ? "AND s.voided_at IS NULL" : ""}))`,
  ].join(" AND ");
  return `WITH live AS (SELECT f.* FROM knowledge_feedback f WHERE f.knowledge_id = @id AND ${live}),
    last AS (SELECT MAX(occurred_at) FILTER (WHERE kind <> 'contradicted') AS confirmed,
                    MAX(occurred_at) FILTER (WHERE kind = 'contradicted') AS contradicted FROM live)
    SELECT confirmed AS at,
      (SELECT session_id FROM live WHERE kind <> 'contradicted' ORDER BY occurred_at DESC, session_id IS NOT NULL,
         session_id LIMIT 1) AS session,
      COALESCE(contradicted ${tie} COALESCE(confirmed, ''), 0) ${
        bothKinds
          ? `OR EXISTS (SELECT 1 FROM live a JOIN live c ON c.session_id = a.session_id
               WHERE a.kind = 'applied' AND c.kind = 'contradicted')`
          : ""
      } AS review
    FROM last`;
}

export const derived = (db, id, options) => {
  const row = db.prepare(derivedSql(options)).get({ id });
  return { at: row.at, session: row.session, review: row.review === 1 };
};
export const columns = (db, id) => {
  const row = db.prepare("SELECT * FROM knowledge WHERE id = ?").get(id);
  return { at: row.last_confirmed_at, session: row.last_confirmed_session_id, review: Boolean(row.review_json) };
};

/** id(k, s, kind, t) = UUIDv8 of the first 128 bits of SHA-256 over the row's own facts; no clock, machine or project. */
export function backfillId({ knowledge, session, kind, at }) {
  const hex = createHash("sha256")
    .update(JSON.stringify(["knowledge-feedback-backfill/1", knowledge, session, kind, at]))
    .digest("hex");
  const variant = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * A row for each column that no report of the same fact stands behind. Natural keys: (knowledge, session, kind) of a
 * Session's report (the table's own unique index), (knowledge, time) of a person's. A review whose Session is gone is
 * no valid report under the rule and gets no row.
 */
export function backfill(db, idOf = backfillId) {
  const rows = db.prepare("SELECT * FROM knowledge ORDER BY id").all();
  const has = db.prepare(`SELECT 1 FROM knowledge_feedback WHERE knowledge_id = ? AND kind = ?
    AND session_id IS ? AND (session_id IS NOT NULL OR occurred_at = ?)`);
  const sessionOf = db.prepare("SELECT 1 FROM sessions WHERE id = ? AND project_id = ?");
  const insert =
    db.prepare(`INSERT INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at)
    VALUES (?, ?, ?, ?, ?, ?)`);
  let written = 0;
  let orphaned = 0;
  for (const row of rows) {
    const review = row.review_json ? JSON.parse(row.review_json) : undefined;
    const wanted = [
      ...(row.last_confirmed_at
        ? [
            {
              session: row.last_confirmed_session_id,
              kind: row.last_confirmed_session_id ? "applied" : "manual_confirm",
              at: row.last_confirmed_at,
            },
          ]
        : []),
      ...(review ? [{ session: review.sessionId ?? null, kind: "contradicted", at: review.at }] : []),
    ];
    for (const fact of wanted) {
      if (has.get(row.id, fact.kind, fact.session, fact.at)) continue;
      if (fact.kind !== "manual_confirm" && !(fact.session && sessionOf.get(fact.session, row.project_id))) {
        orphaned += 1;
        continue;
      }
      const id = idOf({ knowledge: row.id, ...fact });
      insert.run(id, row.id, row.project_id, fact.session, fact.kind, fact.at);
      written += 1;
    }
  }
  return { written, orphaned };
}
