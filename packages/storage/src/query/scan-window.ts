import type { ScanCompleteness, WindowId } from "@work-intelligence/core";

/** A fixed window of WINDOW_REGISTRY that cut a read; the answer is partial and cannot be resumed by a cursor. */
export function windowHit(
  window: WindowId,
  examined: number,
  limit: number,
  reason: "scan_window" | "work_budget" = "scan_window",
): ScanCompleteness {
  return { state: "partial", reason, unresumable: { window, examined, limit } };
}
