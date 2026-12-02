export type CompletenessState = "complete" | "partial" | "pending";

export type PartialReason = "page_limit" | "response_budget" | "work_budget" | "scan_window";

export type WindowId = string;

export interface UnresumableWindow {
  window: WindowId;
  examined: number;
  limit: number;
}

export type ScanCompleteness =
  { state: "complete" } | { state: "partial"; reason: "scan_window" | "work_budget"; unresumable: UnresumableWindow };

export type Completeness =
  | { state: "complete" }
  | { state: "partial"; reason: PartialReason; nextCursor: string; unresumable?: UnresumableWindow }
  | { state: "partial"; reason: "scan_window" | "work_budget"; unresumable: UnresumableWindow }
  | { state: "pending"; projection: string };

export const COMPLETE: { readonly state: "complete" } = Object.freeze({ state: "complete" });

export function isComplete(value: Completeness | undefined): boolean {
  return value === undefined || value.state === "complete";
}

/** The page's own completeness plus the scan windows hit on the way; at most one cursor exists, so this never throws. */
export function combineCompleteness(paged: Completeness, scans: readonly ScanCompleteness[]): Completeness {
  if (paged.state === "pending") return paged;
  const scan = scans.find((part) => part.state === "partial");
  if (scan === undefined) return paged;
  if (paged.state === "complete") return scan;
  if ("unresumable" in paged && paged.unresumable !== undefined) return paged;
  if ("nextCursor" in paged) return { ...paged, unresumable: (scan as { unresumable: UnresumableWindow }).unresumable };
  return paged;
}
