// Copied from docs/experiments/p27-report-source-change/rules.mjs at 81663446aba2d3f872d041a05bdcfabf3c58ad40. What
// differs: 2c reads the column of the copy, R comes from the request's row, and a wrong stamp is the copy's own trigger
// with another condition.
//
// The candidate rules. Each reads the database of one computer and what the report kept, and answers for every cited
// source: "changed", "same" or "unknown". None of them sees the history.
import { createHash } from "node:crypto";

/** What rule 3 prints: written here by hand, apart from the copy's own class table. `voided_at` counts as a state: when it was voided is no part of what it says. */
const CONTENT_COLUMNS = [
  "title",
  "summary",
  "work_summary_json",
  "completed_at",
  "started_at",
  "commit_sha",
  "git_branch",
  "changed_files_json",
  "changed_files_confirmed",
  "changed_file_changes_json",
  "verification_json",
  "voided_at",
];

/** Rebuilds the product's own stamp trigger of the copy with another content condition: a wrong version. */
export function restampContent(db, condition) {
  const name = "trg_queue_sessions_update";
  const { sql } = db.prepare("SELECT sql FROM sqlite_schema WHERE name = ?").get(name);
  const start = sql.indexOf("content_seq = CASE WHEN ") + "content_seq = CASE WHEN ".length;
  const end = sql.indexOf(" THEN ", start);
  if (start < 100 || end < 0) throw new Error("The copy's trigger is not the expected one");
  db.exec(`DROP TRIGGER ${name}; ${sql.slice(0, start)}${condition(sql.slice(start, end))}${sql.slice(end)}`);
}

/** The condition without the comparison of these columns. */
export const forget = (columns) => (condition) =>
  condition
    .split(" OR ")
    .filter((term) => !columns.some((column) => term.includes(`NEW.${column} `)))
    .join(" OR ");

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
  contentStamp: valuesSql("s.content_seq"),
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

/** R is the product's own (`read_revision`); what rule 3 keeps is taken here. */
export const evidenceAtStart = () => ({ prints: {}, titles: {} });

/** Taken with each page of sources the Agent is given. */
export function evidenceOfRead(db, evidence, ids) {
  for (const [id, { value }] of read(db, SQL.content, ids)) {
    evidence.prints[id] = digest(value);
    evidence.titles[id] = titleAndSummary(value);
  }
}

/** A counter means nothing in another database; a fingerprint of the text does. */
export function evidenceThatTravels({ prints }) {
  return prints ? { prints } : {};
}

function startOf({ db, requestId }) {
  const row = db
    .prepare("SELECT COALESCE(started_at, requested_at) AS at FROM report_synthesis_requests WHERE id = ?")
    .get(requestId);
  return row?.at;
}

const readRevisionOf = ({ db, requestId }) =>
  db.prepare("SELECT read_revision AS revision FROM report_synthesis_requests WHERE id = ?").get(requestId)?.revision ??
  null;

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
  const revision = question.revision ?? readRevisionOf(question);
  return revision === null ? without(question) : answer(question, sql, (value) => verdict(value > revision));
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

export const RULES = {
  "1 time": { text: "t(s) ≥ T", flag: byTime },
  "2b change_seq": { text: "change_seq(s) > R", flag: (q) => byOrder(q, SQL.rowStamp) },
  "2c content_seq": { text: "content_seq(s) > R", flag: (q) => byOrder(q, SQL.contentStamp, timeOrUnknown) },
  "3 fingerprint": { text: "h(s) ≠ h₀(s)", flag: (q) => byKept(q, SQL.content, q.evidence.prints, digest) },
};

/** Wrong versions, each of the rule before the colon. A run must see every one of them fail. */
export const WRONG = {
  "1 time: later only": { flag: (q) => byTime(q, (value, start) => value > start) },
  "2c content_seq: R taken now": {
    flag: (q) => {
      const { revision } = q.db.prepare("SELECT data_revision AS revision FROM change_revisions").get();
      return byOrder({ ...q, revision }, SQL.contentStamp);
    },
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
