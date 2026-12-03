import type { ReadProbeTotals } from "./read-probe.js";

export interface ReadBudget {
  readonly rowsPerItem: number;
  readonly rowsFixed: number;
  /** Rows per merged partition: the one head row a lazy merge reads from each partition it does not take a row from. */
  readonly rowsPerPartition?: number;
  readonly bytesPerItem: number;
  readonly bytesFixed: number;
}

/** Page-linear read limits. A key is the path name used by tests, benches and docs/testing.md; limits are the S-tier scale bench measurement (packages/storage/bench/scale.bench.mjs) times 1.5, rounded up. */
export const READ_BUDGETS = {
  "sessions.list": { rowsPerItem: 1, rowsFixed: 12, bytesPerItem: 3500, bytesFixed: 500 },
  "sessions.cursor": { rowsPerItem: 1, rowsFixed: 12, bytesPerItem: 3500, bytesFixed: 500 },
  "sessions.cursor (all projects, voided only)": { rowsPerItem: 1, rowsFixed: 12, bytesPerItem: 3500, bytesFixed: 500 },
  "sessions.cursor (all projects, one Agent)": { rowsPerItem: 1, rowsFixed: 12, bytesPerItem: 3500, bytesFixed: 500 },
  "sessions.cursor (all projects, commit)": { rowsPerItem: 1, rowsFixed: 12, bytesPerItem: 3500, bytesFixed: 500 },
  // Per item one 36-byte id. Fixed: the two project-row reads of the scope check (about 121 bytes plus the root path
  // each; the test fixture pins the root at 96 characters), the 32-byte database id and the look-ahead id. Times 1.5.
  "outstanding.ids": { rowsPerItem: 1, rowsFixed: 12, bytesPerItem: 54, bytesFixed: 760 },
  "outstanding.list": { rowsPerItem: 1, rowsFixed: 15, bytesPerItem: 400, bytesFixed: 500 },
  "agentReads.list": { rowsPerItem: 1, rowsFixed: 12, bytesPerItem: 200, bytesFixed: 500 },
  // Per item a revision, its time and its actor. Fixed: the report row and its source check, the database id and the
  // look-ahead row. Measured 15 rows and 1,088 bytes for 10 items at 40 and 400 revisions; times 1.5.
  "report.presentationHistory": { rowsPerItem: 1, rowsFixed: 8, bytesPerItem: 60, bytesFixed: 1100 },
  // Items are audit and feedback rows together (a page of each). An audit row holds two Knowledge snapshots, a feedback
  // row only ids; the fixed part is the Knowledge row, the scope check, the database id and the two look-ahead rows.
  // Measured 27 rows and 10,848 bytes for 10 + 10 items at 40 and 400 rows of history; times 1.5.
  "knowledge.history": { rowsPerItem: 1, rowsFixed: 11, bytesPerItem: 750, bytesFixed: 1500 },
  // A later page of one project's pending list: per item a candidate row. Fixed: the database id, the tracked check and
  // the look-ahead row (a cursor call answers with its list alone: the exact total, the open requests and the backlog
  // come with the first page). Measured 13 rows and 2,339 bytes for 10 items at 40 and 400 candidates (15 rows with the
  // total and the open requests on every page).
  "candidates.list": { rowsPerItem: 1, rowsFixed: 13, bytesPerItem: 300, bytesFixed: 600 },
  // A later page of one project's standing Agent verdicts: per item the verdict row and its Knowledge row. Fixed: the
  // scope check, the database id, the trust counts and the look-ahead rows (the exact total comes with the first page).
  // Measured 24 rows and 4,212 bytes for 10 items at 40 and 400 Sessions of history. (The fixture's Knowledge has no
  // appliesTo, so the staleness read of later Sessions, a window of its own, is not part of this path.)
  "agentReview.reviewedKnowledge": { rowsPerItem: 2, rowsFixed: 18, bytesPerItem: 500, bytesFixed: 1400 },
  // A later page of every tracked project's pending candidates (the fixture's five). Per item a candidate row; per
  // partition (project) its head row and its tracked-project row. Fixed: the database id and the look-ahead row.
  // Measured 21 rows and 3,230 bytes for 10 items and 5 projects at 40 and 400 candidates (27 with an exact total per
  // page, 63 with a page per project before the lazy merge); times 1.5 on the fixed part.
  "candidates.list (all projects)": {
    rowsPerItem: 1,
    rowsPerPartition: 2,
    rowsFixed: 4,
    bytesPerItem: 300,
    bytesFixed: 2000,
  },
  // A later page of every tracked project's standing Agent verdicts: per item the verdict row and its Knowledge row; per
  // partition its head row and its tracked-project row. Measured 32 rows and 4,931 bytes for 10 items and 5 projects
  // (37 with an exact total per page, 73 with a page per project); times 1.5 on the fixed part.
  "agentReview.reviewedKnowledge (all projects)": {
    rowsPerItem: 2,
    rowsPerPartition: 2,
    rowsFixed: 4,
    bytesPerItem: 500,
    bytesFixed: 2500,
  },
  // A later page of the timeline stream of every tracked project: per item a stream row; per partition (four sources
  // per project) at most one head row; fixed the project list, the database id, the look-ahead row and links among the
  // page's Sessions. Measured 21 rows and 3,066 bytes for 10 items and 20 partitions at 40 and 400 Sessions (57 rows
  // with a page per partition); times 1.5 on the fixed part.
  timeline: { rowsPerItem: 1, rowsPerPartition: 1, rowsFixed: 8, bytesPerItem: 150, bytesFixed: 2400 },
  "session.detail": { rowsPerItem: 1, rowsFixed: 19, bytesPerItem: 4900, bytesFixed: 500 },
} as const satisfies Record<string, ReadBudget>;

export type ReadPathName = keyof typeof READ_BUDGETS;

export interface ReadBudgetViolation {
  rows?: { used: number; allowed: number };
  bytes?: { used: number; allowed: number };
}

/** @internal test-only */
export function budgetViolation(
  name: ReadPathName,
  items: number,
  totals: Pick<ReadProbeTotals, "rows" | "bytes">,
  partitions = 1,
): ReadBudgetViolation | undefined {
  const budget: ReadBudget = READ_BUDGETS[name];
  const allowedRows = items * budget.rowsPerItem + budget.rowsFixed + partitions * (budget.rowsPerPartition ?? 0);
  const allowedBytes = items * budget.bytesPerItem + budget.bytesFixed;
  const violation: ReadBudgetViolation = {};
  if (totals.rows > allowedRows) violation.rows = { used: totals.rows, allowed: allowedRows };
  if (totals.bytes > allowedBytes) violation.bytes = { used: totals.bytes, allowed: allowedBytes };
  return violation.rows || violation.bytes ? violation : undefined;
}

/**
 * Plan steps no index bounds (the read probe's `unbounded`) that a budget path may run, each with why its work stays
 * bounded or which phase removes it. Any other such step on a budget path fails the read-budget test, and an entry no
 * path uses fails it too.
 *
 * @internal test-only
 */
export const UNBOUNDED_PLAN_ALLOWANCES: ReadonlyArray<{ step: string; sql: RegExp; reason: string }> = [
  {
    step: "SCAN change_revisions",
    sql: /^SELECT database_id AS databaseId FROM change_revisions LIMIT 1$/,
    reason: "change_revisions holds one row (CHECK singleton = 1): the database id a cursor binds.",
  },
  {
    step: "USE TEMP B-TREE FOR ORDER BY",
    sql: /^SELECT id FROM projects WHERE status = 'tracked' ORDER BY id$/,
    reason:
      "One row per registered project: the partition list of an all-projects merge, the dimension its budget counts.",
  },
  {
    step: "SCAN projects",
    sql: /^SELECT \* FROM projects ORDER BY updated_at DESC, name ASC$/,
    reason: "One row per registered project: the timeline's project list, the dimension its budget counts.",
  },
  {
    step: "USE TEMP B-TREE FOR ORDER BY",
    sql: /^SELECT \* FROM projects ORDER BY updated_at DESC, name ASC$/,
    reason: "Sorts the project list above.",
  },
  {
    step: "USE TEMP B-TREE FOR ORDER BY",
    sql: /WHERE .*s\.rowid IN \(SELECT rowid FROM sessions WHERE commit_sha >= \? AND commit_sha < \?/,
    reason:
      "The Sessions of one commit prefix, sought through idx_sessions_commit_sha, are sorted before the LIMIT; the probe counts the sorted rows (`sortedRows`) against the budget.",
  },
  {
    step: "USE TEMP B-TREE FOR ORDER BY",
    sql: /^SELECT \* FROM raw_snapshots WHERE session_id = \? ORDER BY captured_at ASC$/,
    reason: "The raw snapshots of one Session, every one of which the detail returns.",
  },
  {
    step: "USE TEMP B-TREE FOR ORDER BY",
    sql: /^SELECT l\.session_id, l\.relation, s\.id AS other_id, .* FROM session_links l /,
    reason: "The links of one Session, every one of which the detail returns.",
  },
  {
    step: "SCAN a",
    sql: /^SELECT DISTINCT a\.agent_client AS agent_client FROM agent_read_audit a /,
    reason:
      "Known unbounded read (Phase 3, counters): the Agent filter options read every audit row for its distinct clients. Returned rows stay one per client, so the scale gates do not see it; the 1.8.0 notes list it.",
  },
  {
    step: "USE TEMP B-TREE FOR DISTINCT",
    sql: /^SELECT DISTINCT a\.agent_client AS agent_client FROM agent_read_audit a /,
    reason: "The same read as above.",
  },
];
