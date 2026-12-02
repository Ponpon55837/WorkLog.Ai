export type CompletenessState = "complete" | "partial" | "pending";

export type PartialReason = "page_limit" | "response_budget" | "work_budget" | "scan_window";

export type WindowId = string;

export interface UnresumableWindow {
  window: WindowId;
  examined: number;
  limit: number;
}

export type ScanCompleteness =
  | { state: "complete" }
  | {
      state: "partial";
      reason: "scan_window" | "work_budget";
      unresumable: UnresumableWindow;
      alsoUnresumable?: readonly UnresumableWindow[];
    };

export type Completeness =
  | { state: "complete" }
  | {
      state: "partial";
      reason: PartialReason;
      nextCursor: string;
      unresumable?: UnresumableWindow;
      alsoUnresumable?: readonly UnresumableWindow[];
    }
  | {
      state: "partial";
      reason: "scan_window" | "work_budget";
      unresumable: UnresumableWindow;
      alsoUnresumable?: readonly UnresumableWindow[];
    }
  | { state: "pending"; projection: string };

/** A list embedded in a larger result that pages on its own; its `completeness.nextCursor` goes back as `cursor`. */
export interface ListPage<Item> {
  items: Item[];
  completeness: Completeness;
}

export const COMPLETE: { readonly state: "complete" } = Object.freeze({ state: "complete" });

export function isComplete(value: Completeness | undefined): boolean {
  return value === undefined || value.state === "complete";
}

function windowsOf(value: Completeness | ScanCompleteness): UnresumableWindow[] {
  if (value.state !== "partial" || !("unresumable" in value) || value.unresumable === undefined) return [];
  return [value.unresumable, ...(value.alsoUnresumable ?? [])];
}

/** The page's own completeness plus every scan window hit on the way; at most one cursor exists, so this never throws. */
export function combineCompleteness(paged: Completeness, scans: readonly ScanCompleteness[]): Completeness {
  if (paged.state === "pending") return paged;
  const hit = scans.filter((part) => part.state === "partial");
  if (hit.length === 0) return paged;
  const windows = [...windowsOf(paged), ...hit.flatMap(windowsOf)].filter(
    (window, index, all) => all.findIndex((other) => other.window === window.window) === index,
  );
  const [first, ...rest] = windows as [UnresumableWindow, ...UnresumableWindow[]];
  const unresumable = rest.length > 0 ? { unresumable: first, alsoUnresumable: rest } : { unresumable: first };
  if (paged.state === "complete") {
    const scan = hit[0] as Extract<ScanCompleteness, { state: "partial" }>;
    return windows.length === 1 ? scan : { state: "partial", reason: scan.reason, ...unresumable };
  }
  if (windows.length === windowsOf(paged).length) return paged;
  return { ...paged, ...unresumable };
}
