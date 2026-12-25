// Taken from docs/experiments/p30-feedback-backfill/feedback.mjs at ff497a90 with ruling 1 as the rule.
// The prototype rule. `replica.mjs` copies this file into a copy of the built storage package, where the migration, the
// import and the writers call it; nothing here is loaded by the product. `is(name)` switches one wrong version on.
import { createHash, randomUUID } from "node:crypto";
import { readInstant } from "@work-intelligence/core";

const is = (mutant) => globalThis.p30Mutant !== undefined && globalThis.p30Mutant.split(" + ").includes(mutant);

/* ---------------------------------------------------------------- reading */

/** valid(f): not reversed, and a person's or a stored, unvoided Session's. */
export const validSql = (f) =>
  [
    ...(is("reversed counts") ? [] : [`${f}.reversed_at IS NULL`]),
    `(${f}.session_id IS NULL OR EXISTS (SELECT 1 FROM sessions source INDEXED BY sqlite_autoindex_sessions_1
      WHERE source.id = ${f}.session_id ${is("voided counts") ? "" : "AND source.voided_at IS NULL"}))`,
  ].join(" AND ");

/** The other kind of the same Session is live too (its Session is the same, so `validSql` of one is that of both). */
export const conflictedSql = (f) =>
  is("no conflict rule")
    ? "0"
    : `(${f}.session_id IS NOT NULL AND EXISTS (SELECT 1 FROM knowledge_feedback other
        INDEXED BY idx_knowledge_feedback_session
        WHERE other.knowledge_id = ${f}.knowledge_id AND other.session_id = ${f}.session_id
          AND other.kind <> ${f}.kind AND other.reversed_at IS NULL))`;

const reportsOf = (k, f) =>
  `knowledge_feedback ${f} INDEXED BY idx_knowledge_feedback_knowledge_occurred_walk WHERE ${f}.knowledge_id = ${k}.id`;

/** The time of a Session's report: its Session's completion, read where it is kept, so no copy has to agree. */
export const atSql = (f) =>
  is("a report keeps its own time")
    ? `${f}.occurred_at`
    : `COALESCE((SELECT done.completed_at FROM sessions done INDEXED BY sqlite_autoindex_sessions_1 WHERE done.id = ${f}.session_id), ${f}.occurred_at)`;

const lastConfirmation = (k, column) => `(SELECT ${column === "occurred_at" ? atSql("c") : `c.${column}`} FROM ${reportsOf(k, "c")}
  AND c.kind <> 'contradicted' AND ${validSql("c")} AND NOT ${conflictedSql("c")}
  ORDER BY ${atSql("c")} DESC, c.session_id IS NOT NULL, c.session_id LIMIT 1)`;

/**
 * The rule: a contradiction is settled by a person who saw it, or by another Session that used
 * the item at its time or later. A confirmation from before the column saw what is not later than it.
 * So one time and one set, each read once for the item, decide every contradiction of it. Asking for each
 * contradiction whether something settles it, or joining it to the set, costs the square of the reports (`run-one-item.mjs`).
 */
const fence = (k) => `(SELECT COALESCE(MAX(CASE WHEN a.session_id IS NULL THEN CASE WHEN a.seen_json IS NULL THEN a.occurred_at END ELSE ${atSql("a")} END), '') AS at
  FROM ${reportsOf(k, "a")} AND ${validSql("a")} AND (a.session_id IS NULL OR (a.kind = 'applied' AND NOT ${conflictedSql("a")}))) fence`;
/** A person's confirmation in one insert: the Sessions whose contradictions counted then are what the person saw. */
export function confirmByPerson(db, { id, knowledge, project, at }) {
  db.prepare(`INSERT INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at, seen_json)
    SELECT ?, ?, ?, NULL, 'manual_confirm', ?, json_group_array(x.session_id) FROM (SELECT x.session_id FROM knowledge_feedback x
      WHERE x.knowledge_id = ? AND x.kind = 'contradicted' AND ${validSql("x")} ORDER BY x.session_id) x`).run(
    id, knowledge, project, at, knowledge);
}

/** Every contradiction of `k` that stands, one of a conflict too: the row `x` with its Session and time. */
export const standingFrom = (k) => `FROM ${fence(k)} CROSS JOIN (SELECT session_id, MAX(at) AS at, MAX(conflicted) AS conflicted, MAX(seen) AS seen FROM (
    SELECT d.session_id, ${atSql("d")} AS at, ${is("a conflict is never settled") ? conflictedSql("d") : "0"} AS conflicted, 0 AS seen
      FROM ${reportsOf(k, "d")} AND d.kind = 'contradicted' AND ${validSql("d")}
    UNION ALL SELECT value, NULL, 0, 1 FROM ${reportsOf(k, "p").replace(" WHERE", " CROSS JOIN json_each(p.seen_json) WHERE")} AND p.session_id IS NULL AND ${validSql("p")}
  ) GROUP BY session_id) x WHERE x.at IS NOT NULL AND ${
    is("the last time decides")
      ? `x.at > COALESCE(${lastConfirmation(k, "occurred_at")}, '')`
      : `(x.conflicted OR (x.seen = 0 AND x.at ${is("a tie is a doubt") ? ">=" : ">"} fence.at))`
  }`;
/** review(k): the latest of them. */
const review = (k) => `(SELECT json_object('reason', 'contradicted', 'sessionId', x.session_id, 'at', x.at) ${standingFrom(k)}
  ORDER BY x.at DESC, x.session_id LIMIT 1)`;

/** The expression that stands for a stored column of the Knowledge row `k`. */
export const derivedColumn = (k, column) =>
  column === "review_json"
    ? review(k)
    : lastConfirmation(k, column === "last_confirmed_at" ? "occurred_at" : "session_id");

/** "k is in doubt" for a filter over many items. */
export const inDoubtSql = (k) => `${review(k)} IS NOT NULL`;

export const DERIVED_COLUMNS = ["last_confirmed_at", "last_confirmed_session_id", "review_json"];

export function derivedOf(db, id) {
  const row = db
    .prepare(
      `SELECT ${DERIVED_COLUMNS.map((column) => `${derivedColumn("k", column)} AS ${column}`).join(", ")},
        (SELECT COUNT(*) FROM ${reportsOf("k", "f")} AND f.kind <> 'contradicted' AND ${validSql("f")}
          AND NOT ${conflictedSql("f")}) AS confirmed,
        (SELECT COUNT(*) FROM ${reportsOf("k", "f")} AND f.kind = 'contradicted' AND ${validSql("f")}
          AND NOT ${conflictedSql("f")}) AS contradicted
       FROM knowledge k WHERE k.id = ?`,
    )
    .get(id);
  return {
    at: row.last_confirmed_at,
    session: row.last_confirmed_session_id,
    review: row.review_json === null ? null : JSON.parse(row.review_json).sessionId,
    confirmed: row.confirmed,
    contradicted: row.contradicted,
  };
}

/* ------------------------------------------- the one conversion of old data */

/** natural(f): a Session's report is one per kind, a person's one per instant. */
export const naturalKey = (row) =>
  JSON.stringify(row.session_id ? [row.knowledge_id, row.session_id, row.kind] : [row.knowledge_id, row.occurred_at]);

const earliest = (left, right) => (left && right ? (left < right ? left : right) : (left ?? right ?? null));

/** Two copies of one report: withdrawn on either is withdrawn, at the earlier time (a semilattice join). */
export const mergedReversal = (left, right) =>
  is("the file's state wins") ? (right ?? null) : earliest(left ?? null, right ?? null);

/** Two copies of a person's confirmation saw what either saw; one from before the column says nothing itself. */
const mergedSeen = (left, right) =>
  is("a seen set is not joined") ? (left ?? null) :
  left && right ? JSON.stringify([...new Set([...JSON.parse(left), ...JSON.parse(right)])].sort()) : (left ?? right ?? null);

/** UUIDv8 of the fact's own words: no clock, machine or project. */
export function contentId({ knowledge, session, kind, at }) {
  if (is("random ids")) return randomUUID();
  const hex = createHash("sha256")
    .update(JSON.stringify(["knowledge-feedback-backfill/1", knowledge, session, kind, at]))
    .digest("hex");
  const variantDigit = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variantDigit}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const instant = (text) => {
  if (is("times compared as text")) return typeof text === "string" ? text : undefined;
  const read = typeof text === "string" ? readInstant(text) : undefined;
  return read?.kind === "instant" ? read.value : undefined;
};
const parsed = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** What an audit row says was reported at its own time: the fact v17 read from it, compared as instants. */
function auditedFact(row) {
  const at = instant(row.occurred_at);
  const after = parsed(row.after_json);
  const changed = parsed(row.changed_fields_json);
  if (at === undefined || !after || !Array.isArray(changed)) return [];
  const facts = [];
  if (changed.includes("lastConfirmedAt") && instant(after.lastConfirmedAt) === at) {
    const session = after.lastConfirmedSessionId ?? null;
    facts.push({ id: row.id, session, kind: session ? "applied" : "manual_confirm", at });
  }
  if (changed.includes("review") && after.review?.sessionId && instant(after.review.at) === at) {
    facts.push({ id: row.id, session: after.review.sessionId, kind: "contradicted", at });
  }
  return facts;
}

/**
 * The conversion of one Knowledge item, for the upgrade and for a file alike. `reports` are its stored report rows,
 * `audits` its audit rows, `completed` the completion time of a Session of its project (undefined when there is none). Answers the rows to keep (one per
 * natural key), the ids merged away, the rows added, and each fact of the columns that no row can hold.
 */
export function convertReports(item, reports, audits, completed) {
  const kept = new Map();
  const dropped = [];
  let merged = 0;
  for (const row of [...reports].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const key = naturalKey(row);
    const first = kept.get(key);
    if (!first) kept.set(key, { ...row, reversed_at: row.reversed_at ?? null });
    else {
      first.reversed_at = mergedReversal(first.reversed_at, row.reversed_at);
      first.seen_json = mergedSeen(first.seen_json, row.seen_json);
      dropped.push(row.id);
      merged += 1;
    }
  }
  const lost = [];
  const added = [];
  const doubt = item.review_json ? (parsed(item.review_json) ?? {}) : undefined;
  const confirmedBy = item.last_confirmed_session_id ?? null;
  const wanted = [
    ...(item.last_confirmed_at
      ? [{ session: confirmedBy, kind: confirmedBy ? "applied" : "manual_confirm", said: item.last_confirmed_at }]
      : []),
    ...(doubt ? [{ session: doubt.sessionId ?? null, kind: "contradicted", said: doubt.at }] : []),
  ];
  const facts = wanted.length > 0 ? audits.flatMap(auditedFact) : [];
  const usedIds = new Set(reports.map((row) => row.id));
  for (const { session, kind, said } of wanted) {
    // A Session's report happened when the Session completed, so an unreadable time of one is still known.
    const at = instant(said) ?? (session ? completed(session) : undefined);
    if (at === undefined) {
      lost.push({ kind, reason: "unreadable time" });
      continue;
    }
    const row = { knowledge_id: item.id, project_id: item.project_id, session_id: session, kind, occurred_at: at };
    if (kept.has(naturalKey(row))) {
      if (!is("a reversed row is no row") || !kept.get(naturalKey(row)).reversed_at) continue;
    }
    if (kind !== "manual_confirm" && !(session && completed(session) !== undefined)) {
      lost.push({ kind, reason: "its Session is gone" });
      continue;
    }
    const sameTime = facts.filter((fact) => fact.at === at && fact.kind !== "contradicted");
    // Until 1.8 a permanent deletion cleared the Session and left its time, which then reads as a person's.
    if (
      kind === "manual_confirm" &&
      !is("a deleted Session's time is a person's") &&
      sameTime.length > 0 &&
      sameTime.every((fact) => fact.session !== null)
    ) {
      lost.push({ kind: "applied", reason: "its Session is gone" });
      continue;
    }
    const id = facts
      .filter((fact) => fact.at === at && fact.kind === kind && fact.session === session && !usedIds.has(fact.id))
      .map((fact) => fact.id)
      .sort()[0];
    const chosen =
      id === undefined || is("audit ids ignored") ? contentId({ knowledge: item.id, session, kind, at }) : id;
    usedIds.add(chosen);
    const full = { id: chosen, ...row, reversed_at: null, seen_json: null };
    kept.set(is("a reversed row is no row") ? `${naturalKey(row)}again` : naturalKey(row), full);
    added.push(full);
  }
  return { rows: [...kept.values()], dropped, added, merged, lost };
}

/* --------------------------------------------------------------- the upgrade */

export const PERSON_INDEX = `CREATE UNIQUE INDEX idx_knowledge_feedback_person ON knowledge_feedback(knowledge_id, occurred_at)
  WHERE session_id IS NULL`;

/** Migration body: convert every item, then the unique index, then the columns say nothing. One item in memory. */
export function migrateReports(db, stamped) {
  const report = { added: 0, merged: 0, lost: {} };
  if (is("the index before the merge")) db.exec(PERSON_INDEX);
  const items = db.prepare(`SELECT id, project_id, last_confirmed_at, last_confirmed_session_id, review_json
    FROM knowledge WHERE last_confirmed_at IS NOT NULL OR review_json IS NOT NULL
      OR id IN (SELECT knowledge_id FROM knowledge_feedback) ORDER BY id`);
  const reportsOfItem = db.prepare(
    "SELECT id, knowledge_id, project_id, session_id, kind, occurred_at, reversed_at FROM knowledge_feedback WHERE knowledge_id = ?",
  );
  const auditsOfItem = db.prepare(
    "SELECT id, occurred_at, after_json, changed_fields_json FROM knowledge_audit WHERE knowledge_id = ? AND occurred_at = ?",
  );
  const session = db.prepare("SELECT completed_at FROM sessions WHERE id = ? AND project_id = ?");
  const drop = db.prepare("DELETE FROM knowledge_feedback WHERE id = ?");
  const reverse = db.prepare("UPDATE knowledge_feedback SET reversed_at = ? WHERE id = ? AND reversed_at IS NOT ?");
  const insert = db.prepare(`INSERT INTO knowledge_feedback
    (id, knowledge_id, project_id, session_id, kind, occurred_at, reversed_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  // Read first: the loop writes the tables it reads from.
  for (const item of items.all()) {
    const times = new Set(
      [item.last_confirmed_at, parsed(item.review_json)?.at].map(instant).filter((at) => at !== undefined),
    );
    const audits = [...times].flatMap((at) => auditsOfItem.all(item.id, at));
    const result = convertReports(
      item,
      reportsOfItem.all(item.id),
      audits,
      (id) => session.get(id, item.project_id)?.completed_at,
    );
    const added = new Set(result.added);
    for (const id of result.dropped) drop.run(id);
    for (const row of result.rows)
      if (!added.has(row)) reverse.run(row.reversed_at, row.id, row.reversed_at);
      else
        insert.run(
          row.id,
          row.knowledge_id,
          row.project_id,
          row.session_id,
          row.kind,
          row.occurred_at,
          row.reversed_at,
        );
    report.added += result.added.length;
    report.merged += result.merged;
    for (const { reason } of result.lost) report.lost[reason] = (report.lost[reason] ?? 0) + 1;
  }
  if (!is("the index before the merge")) db.exec(PERSON_INDEX);
  db.exec("ALTER TABLE knowledge_feedback ADD COLUMN seen_json TEXT");
  // The guard of a stamp names every column, so the table's triggers are written again with the new one.
  db.exec(stamped(db));
  db.exec(
    "UPDATE knowledge SET last_confirmed_at = NULL, last_confirmed_session_id = NULL, review_json = NULL WHERE last_confirmed_at IS NOT NULL OR last_confirmed_session_id IS NOT NULL OR review_json IS NOT NULL",
  );
  return report;
}

/* ---------------------------------------------------------------- the import */

/**
 * The same conversion over a file's rows, judged by the file's own Sessions, before anything reads this database. A
 * streamed file leaves columns the planner does not name out of its rows (a report's kind and time among them), so
 * every row the conversion reads is filled in first.
 */
export function convertFile(tables, hydrate) {
  if (is("a file is not converted")) return;
  const full = is("a streamed row is read as it is") ? (row) => row : hydrate;
  const group = (rows) => Map.groupBy(rows, (row) => String(row.knowledge_id));
  const reports = group(tables.knowledge_feedback);
  const audits = group(tables.knowledge_audit);
  const sessions = new Map(tables.sessions.map((row) => [String(row.id), row]));
  const converted = [];
  tables.knowledge = tables.knowledge.map((slim) => {
    const item = hydrate(slim);
    const speaks = Boolean(item.last_confirmed_at || item.last_confirmed_session_id || item.review_json);
    const own = (reports.get(String(item.id)) ?? []).map((row) => full(row));
    reports.delete(String(item.id));
    const result = convertReports(
      item,
      own,
      speaks ? (audits.get(String(item.id)) ?? []).map((row) => full(row)) : [],
      (id) => (sessions.get(id)?.project_id === item.project_id ? sessions.get(id).completed_at : undefined),
    );
    converted.push(...result.rows);
    return speaks ? { ...item, last_confirmed_at: null, last_confirmed_session_id: null, review_json: null } : slim;
  });
  // Reports of an item the file does not carry stay for the planner to refuse.
  tables.knowledge_feedback = [...converted, ...[...reports.values()].flat()];
}

/** A file does not bring back the id of a Session this computer deleted for good in what a confirmation saw. */
export function dropDeletedSeen(db, rows) {
  if (is("a deleted Session comes back in a seen set")) return;
  const deleted = db.prepare(`SELECT json_group_array(value) AS ids FROM json_each(?) WHERE value IN (SELECT session_id FROM session_deletion_audit)
    AND value NOT IN (SELECT id FROM sessions)`);
  for (const row of rows) {
    if (!row.seen_json) continue;
    const gone = JSON.parse(deleted.get(row.seen_json).ids);
    if (gone.length) row.seen_json = JSON.stringify(JSON.parse(row.seen_json).filter((id) => !gone.includes(id)));
  }
}

const REPORT_COLUMNS = ["id", "knowledge_id", "project_id", "session_id", "kind", "occurred_at", "reversed_at", "seen_json"];
/** Two rows of one id are one report when they say the same thing; anything else stays for the planner to refuse. */
export const isSameReport = (local, row) =>
  !is("a copy's seen set is compared") &&
  ["knowledge_id", "project_id", "session_id", "kind"].every((column) => (local[column] ?? null) === (row[column] ?? null));

/** The local row that is the same report as an imported row with another id. */
export function sameReport(db, row) {
  const columns = REPORT_COLUMNS.join(", ");
  if (row.session_id)
    return db
      .prepare(`SELECT ${columns} FROM knowledge_feedback WHERE knowledge_id = ? AND session_id = ? AND kind = ?`)
      .get(row.knowledge_id, row.session_id, row.kind);
  if (is("a person's report has no natural key")) return undefined;
  return db
    .prepare(
      `SELECT ${columns} FROM knowledge_feedback WHERE knowledge_id = ? AND occurred_at = ? AND session_id IS NULL`,
    )
    .get(row.knowledge_id, row.occurred_at);
}

/**
 * How such a pair is planned: the local row with the joined state, written only when that changes it. The time is part
 * of the join: a Session whose completion time was corrected between two computers' reports has said it at two times,
 * and without a common choice both keep their own for good.
 */
export function planSameReport(local, row, addPlan) {
  const own = Object.fromEntries(REPORT_COLUMNS.map((column) => [column, local[column] ?? null]));
  const joined = is("a second id is skipped")
    ? own
    : {
        ...own,
        reversed_at: mergedReversal(local.reversed_at, row.reversed_at),
        seen_json: mergedSeen(local.seen_json, row.seen_json),
        occurred_at: is("the time is not joined") ? local.occurred_at : earliest(local.occurred_at, row.occurred_at),
      };
  const changed =
    (local.reversed_at ?? null) !== joined.reversed_at ||
    (local.seen_json ?? null) !== (joined.seen_json ?? null) || local.occurred_at !== joined.occurred_at;
  addPlan("knowledge_feedback", joined, changed ? "update" : "skip");
}

/* --------------------------------------------------------------- the writers */

/** Now, or the first free millisecond after it: the time is a person's natural key, so two of one item never share it. */
export function personsTime(db, knowledgeId, now) {
  if (is("two confirmations share a time")) return now;
  const taken = db.prepare("SELECT 1 FROM knowledge_feedback WHERE knowledge_id = ? AND occurred_at = ? AND session_id IS NULL");
  let at = now;
  while (taken.get(knowledgeId, at)) at = new Date(Date.parse(at) + 1).toISOString();
  return at;
}

/**
 * The marks of the items a write put in doubt are withdrawn, by the one derived answer. Every writer that can add or
 * bring back a contradiction, or take a settling answer away, calls it. A mark is this computer's own, so no version moves.
 */
export function withdrawConventionsInDoubt(db, ids, at, write) {
  if (is("only a report withdraws a mark") && write !== "report") return [];
  const rows = db.prepare(`SELECT k.id FROM json_each(?) ids CROSS JOIN knowledge k ON k.id = ids.value
    WHERE k.convention_confirmed_at IS NOT NULL AND k.convention_confirmed_at <> '' AND ${inDoubtSql("k")}`).all(JSON.stringify([...new Set(ids)]));
  const mark = db.prepare(`UPDATE knowledge SET convention_confirmed_at = NULL, convention_withdrawal_json = ? WHERE id = ?`);
  for (const { id } of rows) mark.run(JSON.stringify({ at, by: "system", reason: "needs_review" }), id);
  return rows.map(({ id }) => id);
}
export const reportedItems = (db, sessionIds) =>
  db.prepare(`SELECT DISTINCT f.knowledge_id AS id FROM json_each(?) s CROSS JOIN knowledge_feedback f
    INDEXED BY idx_knowledge_feedback_session_occurred ON f.session_id = s.value`).all(JSON.stringify(sessionIds)).map(({ id }) => id);

/**
 * The same answer in memory, for the plan of an import: the reports and Sessions as they will be. The items are those
 * written, those a written report names and those a written Session reported.
 */
export function plannedDoubts(db, { knowledge, feedback, sessions }) {
  const ids = [...new Set([...knowledge.keys(), ...[...feedback.values()].map((row) => String(row.knowledge_id)), ...reportedItems(db, [...sessions.keys()])])].sort();
  const reports = new Map(db.prepare("SELECT f.* FROM json_each(?) ids CROSS JOIN knowledge_feedback f ON f.knowledge_id = ids.value").all(JSON.stringify(ids)).map((row) => [row.id, row]));
  for (const [id, row] of feedback) reports.set(id, row);
  const stored = db.prepare("SELECT voided_at, completed_at FROM sessions WHERE id = ?");
  const byItem = Map.groupBy(reports.values(), (row) => String(row.knowledge_id));
  return new Set(ids.filter((id) => {
    const valid = (byItem.get(id) ?? []).flatMap((row) => {
      const session = row.session_id ? (sessions.get(String(row.session_id)) ?? stored.get(row.session_id)) : undefined;
      if (row.reversed_at || (row.session_id && (!session || session.voided_at))) return [];
      return [{ ...row, at: session?.completed_at ?? row.occurred_at }];
    });
    const clean = valid.filter((row) => !row.session_id || !valid.some((o) => o.session_id === row.session_id && o.kind !== row.kind));
    return valid.some((x) => x.kind === "contradicted" && !clean.some((c) =>
      c.session_id ? c.kind === "applied" && c.at >= x.at
        : c.seen_json ? JSON.parse(c.seen_json).includes(x.session_id) : c.kind !== "contradicted" && c.occurred_at >= x.at));
  }));
}

/**
 * A Session's report. Answers what the receipt has to say:
 * "recorded", "repeated", "corrected" (the other kind is withdrawn) or "used" (this kind was withdrawn before by a
 * correction: a reversal never ends, so the Session cannot report it again and nothing is written).
 */
export function reportOfSession(db, { id, knowledge, project, session, kind, at, now }) {
  const own = db.prepare(
    "SELECT id, kind, reversed_at FROM knowledge_feedback WHERE knowledge_id = ? AND session_id = ?",
  );
  const rows = own.all(knowledge, session);
  const same = rows.find((row) => row.kind === kind);
  const other = rows.find((row) => row.kind !== kind && row.reversed_at === null);
  if (same?.reversed_at && !is("silent third report")) return "used";
  if (other && !is("both stay live"))
    db.prepare("UPDATE knowledge_feedback SET reversed_at = ? WHERE id = ?").run(now, other.id);
  if (!same)
    db.prepare(
      `INSERT INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(id, knowledge, project, session, kind, at);
  return other ? "corrected" : same ? "repeated" : "recorded";
}

export const USED_SENTENCE =
  "this Session already corrected this report once, so it cannot be changed back; nothing was written. Ask the user to confirm the Knowledge, or report it from another Session.";
export const CORRECTED_SENTENCE = "the Session's earlier opposite report was withdrawn; this one counts.";
