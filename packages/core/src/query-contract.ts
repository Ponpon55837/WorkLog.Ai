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

/**
 * One shape for every page. A result that is one list carries the list and its `completeness` at the top; a result
 * about a record (or with several lists) embeds each list that pages as a `Page` under its own name, and its top-level
 * `completeness`, when it has one, speaks only for the scans behind the whole answer. A cursor call answers with the
 * list it continues and nothing else. `completeness.nextCursor` goes back as `cursor`.
 */
export interface Page<Item> {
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

/** An embedded list page `{ items, completeness }` (for example Knowledge history and feedback). */
function isPage(value: unknown): value is Page<unknown> {
  return typeof value === "object" && value !== null && Array.isArray((value as { items?: unknown }).items);
}

/**
 * The Agent's form of a result (decision D3): a completeness appears only when it is not complete, at the top and inside
 * each embedded page; no field means complete. Storage and REST always carry it. MCP answers in this form, and a
 * response budget that measures what the Agent receives measures this form.
 */
export function omitWhenComplete<T extends object>(result: T): T {
  const rest = { ...result } as Record<string, unknown>;
  let changed = false;
  for (const [field, value] of Object.entries(rest)) {
    if (field === "completeness" && (value as Completeness | undefined)?.state === "complete") {
      delete rest[field];
      changed = true;
    } else if (isPage(value) && value.completeness?.state === "complete") {
      const { completeness: _complete, ...page } = value;
      rest[field] = page;
      changed = true;
    }
  }
  return changed ? (rest as T) : result;
}
