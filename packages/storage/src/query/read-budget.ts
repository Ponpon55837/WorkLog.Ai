import type { ReadProbeTotals } from "./read-probe.js";

export interface ReadBudget {
  readonly rowsPerItem: number;
  readonly rowsFixed: number;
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
  // A later page of one project's pending list: per item a candidate row. Fixed: the database id, the tracked check, the
  // exact total, the open requests and the look-ahead row (the backlog counts are cached per data revision). Measured
  // 15 rows and 2,395 bytes for 10 items at 40 and 400 candidates; times 1.5.
  "candidates.list": { rowsPerItem: 1, rowsFixed: 13, bytesPerItem: 300, bytesFixed: 600 },
  // A later page of one project's standing Agent verdicts: per item the verdict row and its Knowledge row. Fixed: the
  // scope check, the database id, the exact total, the trust counts and the look-ahead rows. Measured 25 rows and 4,222
  // bytes for 10 items at 40 and 400 Sessions of history; times 1.5. (The fixture's Knowledge has no appliesTo, so the
  // staleness read of later Sessions, a window of its own, is not part of this path.)
  "agentReview.reviewedKnowledge": { rowsPerItem: 2, rowsFixed: 18, bytesPerItem: 500, bytesFixed: 1400 },
  // A later page of the timeline stream of one tracked project: per item a stream row. Fixed: the project list, the
  // database id and up to one look-ahead row per source (four per project); links among the page's Sessions. Measured
  // 13 rows and 1,646 bytes for 10 items at 40 and 400 Sessions; times 1.5.
  timeline: { rowsPerItem: 1, rowsFixed: 10, bytesPerItem: 150, bytesFixed: 1000 },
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
): ReadBudgetViolation | undefined {
  const budget: ReadBudget = READ_BUDGETS[name];
  const allowedRows = items * budget.rowsPerItem + budget.rowsFixed;
  const allowedBytes = items * budget.bytesPerItem + budget.bytesFixed;
  const violation: ReadBudgetViolation = {};
  if (totals.rows > allowedRows) violation.rows = { used: totals.rows, allowed: allowedRows };
  if (totals.bytes > allowedBytes) violation.bytes = { used: totals.bytes, allowed: allowedBytes };
  return violation.rows || violation.bytes ? violation : undefined;
}
