import {
  COMPLETE,
  OVER_WRITE_LIMITS_ID_LIMIT,
  type OverWriteLimits,
  type ScanCompleteness,
} from "@work-intelligence/core";
import { APPLIES_TO_SCAN_LIMIT, type AppliesToBudget } from "../applies-to-match.js";

const APPLIES_TO_WINDOW_ID = "knowledge.appliesTo.scan";

/** Bound to the LIMIT of every "newest Knowledge with appliesTo" read: the row past the window only tells that it cut. */
export const APPLIES_TO_FETCH_ROWS = APPLIES_TO_SCAN_LIMIT + 1;

/**
 * Counts the rows an appliesTo scan examined and whether the newest-N window left rows unread (#612), and names the
 * rows whose stored entries over the write limits were skipped: that cause belongs to the row, not to the query, so it
 * is told apart from a spent match budget.
 */
export class AppliesToScanWindow {
  public examined = 0;
  public cut = false;
  private readonly overWriteLimitIds: string[] = [];
  private current?: { id: string; skippedBefore: number };

  public constructor(private readonly budget: AppliesToBudget) {}

  /** Yields at most APPLIES_TO_SCAN_LIMIT rows of a read bound to APPLIES_TO_FETCH_ROWS. */
  public *rows<Row extends { id: string }>(rows: Iterable<Row>): Generator<Row> {
    for (const row of rows) {
      this.settle();
      if (this.examined === APPLIES_TO_SCAN_LIMIT) {
        this.cut = true;
        return;
      }
      this.examined += 1;
      this.current = { id: row.id, skippedBefore: this.budget.skippedEntries };
      yield row;
    }
    this.settle();
  }

  /**
   * Partial `scan_window` when the window cut the read, `work_budget` when the match budget ran out, and the Knowledge
   * whose entries over the write limits were skipped, alone (`over_write_limits`) or beside either.
   */
  public completeness(): ScanCompleteness {
    this.settle();
    const ids = this.overWriteLimitIds;
    const overWriteLimits: OverWriteLimits | undefined =
      ids.length > 0
        ? { knowledgeIds: ids.slice(0, OVER_WRITE_LIMITS_ID_LIMIT), more: ids.length > OVER_WRITE_LIMITS_ID_LIMIT }
        : undefined;
    const withRows = overWriteLimits ? { overWriteLimits } : {};
    if (this.cut || this.budget.exhausted) {
      return {
        state: "partial",
        reason: this.cut ? "scan_window" : "work_budget",
        unresumable: { window: APPLIES_TO_WINDOW_ID, examined: this.examined, limit: APPLIES_TO_SCAN_LIMIT },
        ...withRows,
      };
    }
    return overWriteLimits ? { state: "partial", reason: "over_write_limits", overWriteLimits } : COMPLETE;
  }

  private settle(): void {
    if (this.current && this.budget.skippedEntries > this.current.skippedBefore) {
      this.overWriteLimitIds.push(this.current.id);
    }
    this.current = undefined;
  }
}
