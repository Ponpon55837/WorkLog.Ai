// The candidate rules. Each reads the database of one computer and what the report kept, and answers for every cited
// source: "changed", "same" or "unknown". None of them sees the history.
import { createHash } from "node:crypto";

/** What a source says, as stored. `voided_at` counts as a state: when it was voided is no part of what it says. */
export const CONTENT_COLUMNS = [
  "title",
  "summary",
  "work_summary_json",
  "completed_at",
  "started_at",
  "commit_sha",
  "git_branch",
  "changed_files_json",
  "changed_file_changes_json",
  "verification_json",
  "voided_at",
];

/**
 * The prototype of a receipt order that only content moves, beside the product's tables and never in them. It moves the
 * counter itself and takes the new value, as the product's `void_audit` stamp triggers do, so the order in which SQLite
 * runs the triggers of one event does not matter: a reader that took the counter before the write holds a smaller value,
 * and one that takes it after the commit holds one at least as large.
 */
export function createContentStamp(db, columns = CONTENT_COLUMNS) {
  db.exec(`DROP TRIGGER IF EXISTS p27_content_insert; DROP TRIGGER IF EXISTS p27_content_update;
    DROP TABLE IF EXISTS p27_content_seq;`);
  const stamp = `UPDATE change_revisions SET data_revision = data_revision + 1 WHERE singleton = 1;
    INSERT INTO p27_content_seq (session_id, seq)
      VALUES (NEW.id, (SELECT data_revision FROM change_revisions WHERE singleton = 1))
      ON CONFLICT(session_id) DO UPDATE SET seq = excluded.seq;`;
  db.exec(`CREATE TABLE p27_content_seq (session_id TEXT PRIMARY KEY, seq INTEGER NOT NULL) WITHOUT ROWID;
    CREATE TRIGGER p27_content_insert AFTER INSERT ON sessions BEGIN ${stamp} END;
    CREATE TRIGGER p27_content_update AFTER UPDATE OF ${columns.join(", ")} ON sessions
      WHEN ${columns.map((column) => `NEW.${column} IS NOT OLD.${column}`).join(" OR ")} BEGIN ${stamp} END;`);
}

const T_OF_SOURCE = "COALESCE(s.content_updated_at, s.updated_at)";
const idList = (ids) => JSON.stringify(ids);

/** One statement for all the sources: `value` of each, null for a source that is not here. */
export function valuesSql(value, join = "") {
  return `SELECT j.value AS id, s.id IS NOT NULL AS here, ${value} AS value
    FROM json_each(?) j LEFT JOIN sessions s ON s.id = j.value ${join}`;
}

export const SQL = {
  time: valuesSql(T_OF_SOURCE),
  rowStamp: valuesSql("s.change_seq"),
  receipt: valuesSql("s.receipt_revision"),
  contentStamp: valuesSql("c.seq", "LEFT JOIN p27_content_seq c ON c.session_id = s.id"),
  content: valuesSql(
    `json_array(${CONTENT_COLUMNS.map((column) => (column === "voided_at" ? "s.voided_at IS NOT NULL" : `s.${column}`)).join(", ")})`,
  ),
};

export const digest = (text) => createHash("sha256").update(text).digest("hex");

function read(db, sql, ids) {
  return new Map(
    db
      .prepare(sql)
      .all(idList(ids))
      .map((row) => [row.id, row]),
  );
}

const titleAndSummary = (text) => JSON.stringify(JSON.parse(text).slice(0, 2));

/** Taken once, when the reading starts. A product would read it in the transaction that writes `started_at`. */
export function evidenceAtStart(db) {
  const { revision } = db.prepare("SELECT data_revision AS revision FROM change_revisions").get();
  return { revision, times: {}, prints: {}, titles: {} };
}

/** Taken with each page of sources the Agent is given. */
export function evidenceOfRead(db, evidence, ids) {
  for (const [id, { value }] of read(db, SQL.time, ids)) evidence.times[id] = value;
  for (const [id, { value }] of read(db, SQL.content, ids)) {
    evidence.prints[id] = digest(value);
    evidence.titles[id] = titleAndSummary(value);
  }
}

/** A counter means nothing in another database; the time a source carries and a fingerprint of its text do. */
export function evidenceThatTravels({ times, prints }) {
  return { ...(times ? { times } : {}), ...(prints ? { prints } : {}) };
}

function startOf({ db, requestId }) {
  const row = db
    .prepare("SELECT COALESCE(started_at, requested_at) AS at FROM report_synthesis_requests WHERE id = ?")
    .get(requestId);
  return row?.at;
}

/** Answers every id with `test(value, id)`; a source that is not here has changed, whatever the evidence. */
function answer({ db, ids }, sql, test) {
  const rows = read(db, sql, ids);
  return new Map(ids.map((id) => [id, rows.get(id)?.here ? test(rows.get(id).value, id) : "changed"]));
}
const verdict = (changed) => (changed ? "changed" : "same");

/** t(s) >= T */
function byTime(question, later = (value, start) => value >= start) {
  const start = startOf(question);
  return answer(question, SQL.time, (value) => (start === undefined ? "unknown" : verdict(later(value, start))));
}

/** seq(s) > R; without R, `without` */
function byOrder(question, sql, without = (q) => answer(q, sql, () => "unknown")) {
  const { revision } = question.evidence;
  return revision === undefined ? without(question) : answer(question, sql, (value) => verdict(value > revision));
}

/** What the report kept of the source is not what it is now; unknown for a source it kept nothing of. */
function byKept(question, sql, kept, now = (value) => value) {
  return answer(question, sql, (value, id) =>
    kept?.[id] === undefined ? "unknown" : verdict(now(value) !== kept[id]),
  );
}

/** Without R only one half can be proved: a later time says the source was written; an earlier one says nothing. */
function timeOrUnknown(question) {
  return new Map([...byTime(question)].map(([id, value]) => [id, value === "changed" ? value : "unknown"]));
}

function either(left, right) {
  return new Map(
    [...left].map(([id, value]) => {
      const values = [value, right.get(id)];
      return [id, ["changed", "unknown", "same"].find((each) => values.includes(each))];
    }),
  );
}

export const RULES = {
  "1 time": { text: "t(s) ≥ T", flag: byTime },
  "2a receipt_revision": { text: "receipt_revision(s) > R", flag: (q) => byOrder(q, SQL.receipt) },
  "2b change_seq": { text: "change_seq(s) > R", flag: (q) => byOrder(q, SQL.rowStamp) },
  "2c content_seq": { text: "content_seq(s) > R", flag: (q) => byOrder(q, SQL.contentStamp, timeOrUnknown) },
  "3 fingerprint": { text: "h(s) ≠ h₀(s)", flag: (q) => byKept(q, SQL.content, q.evidence.prints, digest) },
  "4a time or change_seq": {
    text: "t(s) ≥ T ∨ change_seq(s) > R",
    flag: (q) => either(byTime(q), byOrder(q, SQL.rowStamp)),
  },
  "4b time or content_seq": {
    text: "t(s) ≥ T ∨ content_seq(s) > R",
    flag: (q) => either(byTime(q), byOrder(q, SQL.contentStamp, timeOrUnknown)),
  },
  "5 kept time": { text: "t(s) ≠ t₀(s)", flag: (q) => byKept(q, SQL.time, q.evidence.times) },
};

/** Wrong versions, each of the rule before the colon. A run must see every one of them fail. */
export const WRONG = {
  "1 time: later only": { flag: (q) => byTime(q, (value, start) => value > start) },
  "2c content_seq: R taken now": {
    flag: (q) => byOrder({ ...q, evidence: evidenceAtStart(q.db) }, SQL.contentStamp),
  },
  "2c content_seq: a gone source is dropped": {
    flag: (q) => {
      const rows = read(q.db, SQL.contentStamp, q.ids);
      return new Map(
        [...byOrder(q, SQL.contentStamp, timeOrUnknown)].map(([id, v]) => [id, rows.get(id).here ? v : "same"]),
      );
    },
  },
  "2c content_seq: no R reads as same": { flag: (q) => byOrder(q, SQL.contentStamp, byTime) },
  "3 fingerprint: title and summary only": {
    flag: (q) => {
      const kept = q.evidence.titles;
      return byKept(q, SQL.content, kept, titleAndSummary);
    },
  },
};
