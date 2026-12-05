import { COMPLETE, type ScanCompleteness } from "@work-intelligence/core";
import { APPLIES_TO_SCAN_LIMIT, MAX_STORED_APPLIES_TO_JSON_BYTES, type AppliesToBudget } from "../applies-to-match.js";

const APPLIES_TO_WINDOW_ID = "knowledge.appliesTo.scan";
const APPLIES_TO_ROW_BYTES_WINDOW_ID = "knowledge.appliesToRowBytes";

/** Bound to the LIMIT of every "newest Knowledge with appliesTo" read: the row past the window only tells that it cut. */
export const APPLIES_TO_FETCH_ROWS = APPLIES_TO_SCAN_LIMIT + 1;

/**
 * Counts the rows an appliesTo scan examined and whether the newest-N window left rows unread (#612). Every row a
 * write or an import can store is compared, charged to the match budget; only a row above the load bound (a hand edit
 * or an older version's import) is not, and it is named as its own window.
 */
export class AppliesToScanWindow {
  public examined = 0;
  public cut = false;

  public constructor(private readonly budget: AppliesToBudget) {}

  /** Yields at most APPLIES_TO_SCAN_LIMIT rows of a read bound to APPLIES_TO_FETCH_ROWS. */
  public *rows<Row>(rows: Iterable<Row>): Generator<Row> {
    for (const row of rows) {
      if (this.examined === APPLIES_TO_SCAN_LIMIT) {
        this.cut = true;
        return;
      }
      this.examined += 1;
      yield row;
    }
  }

  /**
   * Partial `scan_window` when the window cut the read and `work_budget` when the match budget ran out; a row
   * above the load bound adds `knowledge.appliesToRowBytes` (`examined` counts such rows).
   */
  public completeness(): ScanCompleteness {
    const unloaded =
      this.budget.unloadedRows > 0
        ? {
            window: APPLIES_TO_ROW_BYTES_WINDOW_ID,
            examined: this.budget.unloadedRows,
            limit: MAX_STORED_APPLIES_TO_JSON_BYTES,
          }
        : undefined;
    if (this.cut || this.budget.exhausted) {
      return {
        state: "partial",
        reason: this.cut ? "scan_window" : "work_budget",
        unresumable: { window: APPLIES_TO_WINDOW_ID, examined: this.examined, limit: APPLIES_TO_SCAN_LIMIT },
        ...(unloaded ? { alsoUnresumable: [unloaded] } : {}),
      };
    }
    return unloaded ? { state: "partial", reason: "work_budget", unresumable: unloaded } : COMPLETE;
  }
}
