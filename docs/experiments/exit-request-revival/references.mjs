// What cites a request, and what an import does with it when the request stays behind. Pure: nothing imports the product.
//
//   completed(r)    = status is completed, or some row has request_id = r (a candidate, a summary),
//                     or r is a review with items and every one of them is judged
//   completed_at    = max(time of those rows) - 1 ms     candidate_count = how many there are
//                     (before every real completion, which is never earlier than its rows); a cancelled review stays
//   available(x)    = x is on this machine, or this import writes it
//   sameVerdict(l, r) = same status, time, reviewer and Knowledge
//   ref'            = available(row.ref) ? row.ref : sameVerdict(local, row) ? local.ref : NULL
//   CASCADE         = the row goes with its request: not carried, counted with it, no conflict
//
// Within one verdict ref only goes from empty to set, so it is a join (max over NULL < id) and every order of imports
// that ends with the closed request on both machines ends with the reference on both. O(1) per row.
import { holdsLevel } from "../exit-open-requests/merge.mjs";

/** Every foreign key that leads to a request table, or to a row that goes with one, and the rule that covers it. */
export const REFERENCES = [
  ["session_decisions", "review_request_id", "agent_review_requests", "SET NULL", "emptied"],
  ["knowledge_candidates", "review_request_id", "agent_review_requests", "SET NULL", "emptied"],
  ["knowledge_candidates", "request_id", "knowledge_candidate_requests", "CASCADE", "completes"],
  ["report_summaries", "request_id", "report_synthesis_requests", "CASCADE", "completes"],
  ["agent_review_submissions", "request_id", "agent_review_requests", "CASCADE", "goes along"],
  ["agent_review_request_items", "request_id", "agent_review_requests", "CASCADE", "goes along"],
  ["outstanding_cleanup_submissions", "request_id", "outstanding_cleanup_requests", "CASCADE", "goes along"],
  ["outstanding_cleanup_request_items", "request_id", "outstanding_cleanup_requests", "CASCADE", "goes along"],
  ["outstanding_cleanup_proposals", "request_id", "outstanding_cleanup_requests", "CASCADE", "goes along"],
  ["outstanding_item_events", "cleanup_request_id", "outstanding_cleanup_requests", "CASCADE", "goes along"],
  // One step further: these cite a row that goes along.
  [
    "outstanding_cleanup_request_items",
    "examined_submission_id",
    "outstanding_cleanup_submissions",
    "CASCADE",
    "goes along",
  ],
  ["outstanding_cleanup_proposals", "request_item_id", "outstanding_cleanup_request_items", "CASCADE", "goes along"],
  ["outstanding_cleanup_proposals", "submission_id", "outstanding_cleanup_submissions", "CASCADE", "goes along"],
  ["outstanding_cleanup_proposal_evidence", "proposal_id", "outstanding_cleanup_proposals", "CASCADE", "goes along"],
  ["outstanding_item_events", "cleanup_proposal_id", "outstanding_cleanup_proposals", "CASCADE", "goes along"],
].map(([table, column, parent, onDelete, rule]) => ({ table, column, parent, onDelete, rule }));

/**
 * Per request table, the rows that prove the completion: `at` their time, `counts` the column of the request that holds
 * their number, `answered` the column that must be set in every one of them (a review: all judged).
 */
export const PROOFS = {
  knowledge_candidate: { child: "knowledge_candidates", at: "created_at", counts: "candidate_count" },
  report_synthesis: { child: "report_summaries", at: "created_at" },
  agent_review: { child: "agent_review_request_items", at: "decided_at", answered: "outcome" },
};

/** One millisecond before `time`: what an inferred completion is dated. */
export const before = (time) => new Date(Date.parse(time) - 1).toISOString();

/** The request as it is once its children speak for it; `row` itself when there is nothing to add. `times`: of the rows that prove it. */
export function completedBy(row, times, { counts, answered } = {}) {
  if (row.status === "completed" || times.length === 0 || (answered && row.status === "cancelled")) return row;
  const done = { status: "completed", completed_at: before(times.toSorted().at(-1)), failure_reason: null };
  return { ...row, ...done, ...(counts && { [counts]: times.length }) };
}

/** `completedBy` over a whole database, before the consolidation of an upgrade. O(open requests + their children). */
export const completionSql = (table, { child, at, counts, answered }) => {
  const of = `FROM ${child} x WHERE x.request_id = ${table}.id`;
  return `
  UPDATE ${table} SET status = 'completed', failure_reason = NULL,
    completed_at = (SELECT strftime('%Y-%m-%dT%H:%M:%fZ', MAX(x.${at}), '-0.001 seconds') ${of})${counts ? `, ${counts} = (SELECT COUNT(*) ${of})` : ""}
  WHERE status <> 'completed'${answered ? " AND status <> 'cancelled'" : ""} AND EXISTS (SELECT 1 ${of})${answered ? ` AND NOT EXISTS (SELECT 1 ${of} AND x.${answered} IS NULL)` : ""}`;
};

/**
 * For a review or a cleanup, whose items are written while it is open: nothing is left to judge. The product completes a
 * request with its last item, so a completed cleanup always reads so. A review can also be completed with items left
 * (`complete: true`), and those rows are the ones of a request that was never completed: no formula over them tells.
 */
export const allJudged = (items) => items.length > 0 && items.every(({ outcome }) => outcome !== null);

const VERDICT = ["status", "at", "by", "knowledge"];
export const sameVerdict = (left, right) => VERDICT.every((column) => left[column] === right[column]);
const equalButRef = (left, right) =>
  [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) => key === "ref" || left[key] === right[key]);

export const REFERENCE_RULES = {
  /** The reference the stored row gets. */
  ref: (local, row, available) => (available(row.ref) ? row.ref : local && sameVerdict(local, row) ? local.ref : null),
  /** A row without its request is taken; `false` would be a conflict. */
  takes: () => true,
  /** Whether a row that differs in the reference alone sets it. */
  fills: (local, row) => local.ref === null && row.ref !== null,
};

/**
 * The reviewed row `row` of a file meets `local` (undefined: not here). `newer(row, local)` is the product's own order
 * of two copies. -> [the row to keep, "added" | "updated" | "skipped" | "conflict"]
 */
export function bringReviewed(local, row, { available, newer, strategy }, rules = REFERENCE_RULES) {
  if (!rules.takes(row, available)) return [local, "conflict"];
  const next = { ...row, ref: rules.ref(local, row, available) };
  if (!local) return [next, "added"];
  if (equalButRef(local, next)) {
    return strategy === "newer-wins" && rules.fills(local, next) ? [next, "updated"] : [local, "skipped"];
  }
  if (!newer(next, local)) return [local, "skipped"];
  return strategy === "newer-wins" ? [next, "updated"] : [local, "conflict"];
}

/**
 * The tables of a file without its open requests and what goes along: the closure over REFERENCES, one pass per table
 * in the order parents come first. References that are emptied stay as they are; the rule above needs the id to judge
 * whether the request is on the other machine. O(rows).
 */
export function withoutOpen(tables, openOf) {
  const gone = {};
  const left = { ...tables };
  for (const [table, open] of Object.entries(openOf)) {
    gone[table] = new Set(tables[table].filter((row) => holdsLevel(open, row.status)).map((row) => row.id));
    left[table] = tables[table].filter((row) => !gone[table].has(row.id));
  }
  for (const table of [...new Set(REFERENCES.map((reference) => reference.table))]) {
    const by = REFERENCES.filter((reference) => reference.table === table && reference.onDelete === "CASCADE");
    const goes = (row) => by.some(({ column, parent }) => gone[parent]?.has(row[column]));
    gone[table] = new Set(tables[table].filter(goes).map((row) => row.id));
    left[table] = tables[table].filter((row) => !gone[table].has(row.id));
  }
  return { tables: left, gone };
}
