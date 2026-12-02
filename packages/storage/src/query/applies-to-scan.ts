import { COMPLETE, type ScanCompleteness } from "@work-intelligence/core";
import { APPLIES_TO_SCAN_LIMIT, appliesToScanIncomplete, type AppliesToBudget } from "../applies-to-match.js";
import { windowHit } from "./scan-window.js";

const APPLIES_TO_WINDOW_ID = "knowledge.appliesTo.scan";

/** Bound to the LIMIT of every "newest Knowledge with appliesTo" read: the row past the window only tells that it cut. */
export const APPLIES_TO_FETCH_ROWS = APPLIES_TO_SCAN_LIMIT + 1;

/** Counts the rows an appliesTo scan examined and whether the newest-N window left rows unread (#612). */
export class AppliesToScanWindow {
  public examined = 0;
  public cut = false;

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

  /** Partial when the window cut the read, or when the match budget left entries uncompared. */
  public completeness(budget?: AppliesToBudget): ScanCompleteness {
    if (this.cut) return windowHit(APPLIES_TO_WINDOW_ID, this.examined, APPLIES_TO_SCAN_LIMIT);
    if (budget && appliesToScanIncomplete(budget))
      return windowHit(APPLIES_TO_WINDOW_ID, this.examined, APPLIES_TO_SCAN_LIMIT, "work_budget");
    return COMPLETE;
  }
}
