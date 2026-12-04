import { COMPLETE, type ScanCompleteness, type WindowId } from "@work-intelligence/core";

/** A fixed window of WINDOW_REGISTRY that cut a read; the answer is partial and cannot be resumed by a cursor. */
export function windowHit(
  window: WindowId,
  examined: number,
  limit: number,
  reason: "scan_window" | "work_budget" = "scan_window",
): ScanCompleteness {
  return { state: "partial", reason, unresumable: { window, examined, limit } };
}

/** A window read with LIMIT + 1 (or measured by an exact count): `seen` above `limit` means it cut the read. */
export function windowScan(
  window: WindowId,
  seen: number,
  limit: number,
  reason: "scan_window" | "work_budget" = "scan_window",
): ScanCompleteness {
  return seen > limit ? windowHit(window, limit, limit, reason) : COMPLETE;
}
