// History: the product's rule is packages/core/src/request-statuses.ts and packages/storage/src/request-merge.ts now. These
// statuses and this merge are the copy the experiment was run with; it has no status for another computer's requests.
//
// The one merge of every request table, and the one consolidation of an upgrade. Both folders and every model use these;
// nothing here imports the product.
//
//   key(r)      = (level(status), rank, STATUS_ORDER(status), text of the row)
//   rank(r)     = max(requested_at, started_at, completed_at)
//   level       : open < {failed, cancelled} < completed
//   holdsPlace(r) = level(r) = 0
//   canRetry(r)   = some local step under the same id leads from r to level 0
//   the contract  : each scope has at most one r with holdsPlace(r), also after any r with canRetry(r) was retried
//   merge(l, r) = the one with the larger key: max over a total order, so commutative, associative and idempotent
//   consolidate : of the open requests of a scope the one created last stays, the others get a status with level > 0
//
// A row is { id, projectId, status, requestedAt, startedAt, completedAt, reason, ... }; times are canonical ISO text, so
// text order is time order.

/** Per table, the statuses of level 0: they hold the place of their scope. A failed review or candidate does too. */
export const OPEN_STATUSES = {
  metadata_backfill: ["pending", "processing"],
  agent_review: ["pending", "processing", "failed"],
  outstanding_cleanup: ["pending", "awaiting_review"],
  knowledge_candidate: ["pending", "processing", "failed"],
  report_synthesis: ["pending", "processing"],
};

/** What an upgrade gives the open requests it does not keep. It must be closed in that table: level > 0. */
export const CONSOLIDATED_STATUS = { metadata_backfill: "failed", knowledge_candidate: "cancelled" };
export const CONSOLIDATED = "another open request of this scope was kept by the upgrade";

/** Lowest first; it decides only between two copies of one level and one rank. */
export const STATUS_ORDER = ["pending", "awaiting_review", "processing", "failed", "cancelled", "completed"];

export const levelOf = (open, status) => (open.includes(status) ? 0 : status === "completed" ? 2 : 1);
/** The request takes the one place its scope has. */
export const holdsLevel = (open, status) => levelOf(open, status) === 0;
/** The status a local step under the same id leads to that holds the place, if there is one. */
export const retriedAs = (open, transitions, status) =>
  transitions.find(([from, to]) => from === status && holdsLevel(open, to))?.[1];
export const rankOf = (row) => [row.requestedAt, row.startedAt ?? "", row.completedAt ?? ""].sort().at(-1);
export const keyOf = (open, row) => [
  levelOf(open, row.status),
  rankOf(row),
  STATUS_ORDER.indexOf(row.status),
  JSON.stringify(row),
];

export function compareKeys(left, right) {
  const at = left.findIndex((part, index) => part !== right[index]);
  return at < 0 ? 0 : left[at] < right[at] ? -1 : 1;
}

/** The row to store when a file holds `theirs` and this machine `ours`; `ours` itself when nothing changes. */
export const merge = (open, ours, theirs, key = keyOf) =>
  compareKeys(key(open, theirs), key(open, ours)) > 0 ? { ...theirs } : ours;

/** null and a project named "null" must not share a scope. */
export const scopeOf = (row) => JSON.stringify(row.projectId);
const createdLast = (row) => [row.requestedAt, row.id];

/** Of the rows alone, no clock: two machines with the same rows write the same result. O(n). */
export function consolidate(open, status, rows, order = createdLast) {
  const kept = new Map();
  for (const row of rows.filter((entry) => open.includes(entry.status))) {
    const held = kept.get(scopeOf(row));
    if (!held || compareKeys(order(row), order(held)) > 0) kept.set(scopeOf(row), row);
  }
  return rows.map((row) =>
    !open.includes(row.status) || kept.get(scopeOf(row)) === row
      ? row
      : { ...row, status, completedAt: null, reason: CONSOLIDATED },
  );
}
