export type CompletenessState = "complete" | "partial" | "pending";

export type PartialReason = "page_limit" | "response_budget" | "work_budget" | "scan_window";

export type WindowId = string;

export type Completeness =
  | { state: "complete" }
  | { state: "partial"; reason: PartialReason; nextCursor: string }
  | {
      state: "partial";
      reason: "scan_window" | "work_budget";
      unresumable: { window: WindowId; examined: number; limit: number };
    }
  | { state: "pending"; projection: string };

export const COMPLETE: Completeness = Object.freeze({ state: "complete" });

export function isComplete(value: Completeness | undefined): boolean {
  return value === undefined || value.state === "complete";
}

/** Worst of several parts: pending > partial > complete. Two cursors, or a cursor next to an unresumable window, cannot be merged and throw. */
export function combineCompleteness(parts: readonly Completeness[]): Completeness {
  const pending = parts.find((part) => part.state === "pending");
  if (pending) return pending;
  const partial = parts.filter((part) => part.state === "partial");
  if (partial.length === 0) return COMPLETE;
  const withCursor = partial.filter((part) => "nextCursor" in part);
  const unresumable = partial.filter((part) => "unresumable" in part);
  if (withCursor.length > 1 || (withCursor.length === 1 && unresumable.length > 0)) {
    throw new Error("Completeness parts with a cursor must be resolved one at a time.");
  }
  return withCursor[0] ?? unresumable[0] ?? COMPLETE;
}
