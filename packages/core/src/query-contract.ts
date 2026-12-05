export type CompletenessState = "complete" | "partial" | "pending";

export type PartialReason = "page_limit" | "response_budget" | "work_budget" | "scan_window" | "over_write_limits";

export type WindowId = string;

export interface UnresumableWindow {
  window: WindowId;
  examined: number;
  limit: number;
}

/** At most this many Knowledge IDs are named in `overWriteLimits`; `more` tells that others exist. */
export const OVER_WRITE_LIMITS_ID_LIMIT = 5;

/**
 * Knowledge whose stored appliesTo has entries over the write limits (imported or older data): those entries are never
 * compared, whatever the query, until the Knowledge is updated within the limits. Not a window: nothing was left unread.
 */
export interface OverWriteLimits {
  knowledgeIds: string[];
  more: boolean;
}

export type ScanCompleteness =
  | { state: "complete" }
  | {
      state: "partial";
      reason: "scan_window" | "work_budget";
      unresumable: UnresumableWindow;
      alsoUnresumable?: readonly UnresumableWindow[];
      overWriteLimits?: OverWriteLimits;
    }
  | { state: "partial"; reason: "over_write_limits"; overWriteLimits: OverWriteLimits };

export type Completeness =
  | { state: "complete" }
  | {
      state: "partial";
      reason: PartialReason;
      nextCursor: string;
      unresumable?: UnresumableWindow;
      alsoUnresumable?: readonly UnresumableWindow[];
      overWriteLimits?: OverWriteLimits;
    }
  | {
      state: "partial";
      reason: "scan_window" | "work_budget";
      unresumable: UnresumableWindow;
      alsoUnresumable?: readonly UnresumableWindow[];
      overWriteLimits?: OverWriteLimits;
    }
  | { state: "partial"; reason: "over_write_limits"; overWriteLimits: OverWriteLimits }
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

/** The cut of one window in this completeness, or undefined when that window did not cut the read. */
export function windowCut(
  value: Completeness | ScanCompleteness | undefined,
  window: WindowId,
): UnresumableWindow | undefined {
  return value === undefined ? undefined : windowsOf(value).find((cut) => cut.window === window);
}

function overWriteLimitsOf(value: Completeness | ScanCompleteness): OverWriteLimits | undefined {
  return value.state === "partial" && "overWriteLimits" in value ? value.overWriteLimits : undefined;
}

/** One list of the Knowledge over the write limits named by several reads, still capped at OVER_WRITE_LIMITS_ID_LIMIT. */
export function mergeOverWriteLimits(parts: readonly (OverWriteLimits | undefined)[]): OverWriteLimits | undefined {
  const present = parts.filter((part): part is OverWriteLimits => part !== undefined);
  if (present.length === 0) return undefined;
  const ids = [...new Set(present.flatMap((part) => part.knowledgeIds))];
  return {
    knowledgeIds: ids.slice(0, OVER_WRITE_LIMITS_ID_LIMIT),
    more: ids.length > OVER_WRITE_LIMITS_ID_LIMIT || present.some((part) => part.more),
  };
}

function sameOverWriteLimits(left: OverWriteLimits | undefined, right: OverWriteLimits): boolean {
  return (
    left !== undefined &&
    left.more === right.more &&
    left.knowledgeIds.length === right.knowledgeIds.length &&
    left.knowledgeIds.every((id, index) => id === right.knowledgeIds[index])
  );
}

function withWindows(paged: Completeness, hit: readonly ScanCompleteness[]): Completeness {
  const windows = [...windowsOf(paged), ...hit.flatMap(windowsOf)].filter(
    (window, index, all) => all.findIndex((other) => other.window === window.window) === index,
  );
  const [first, ...rest] = windows;
  if (first === undefined) return paged;
  const unresumable = rest.length > 0 ? { unresumable: first, alsoUnresumable: rest } : { unresumable: first };
  if (paged.state === "complete") {
    const scan = hit.find((part) => windowsOf(part).length > 0) as Extract<
      ScanCompleteness,
      { reason: "scan_window" | "work_budget" }
    >;
    if (windows.length === 1) return scan;
    return { state: "partial", reason: scan.reason, ...unresumable };
  }
  if (windows.length === windowsOf(paged).length) return paged;
  return { ...paged, ...unresumable } as Completeness;
}

/**
 * The page's own completeness plus every scan hit on the way; at most one cursor exists, so this never throws. The
 * reason is the first window's (a cause another query can change); Knowledge over the write limits rides beside it, and
 * is the reason only when nothing else made the answer partial.
 */
export function combineCompleteness(paged: Completeness, scans: readonly ScanCompleteness[]): Completeness {
  if (paged.state === "pending") return paged;
  const hit = scans.filter((part) => part.state === "partial");
  if (hit.length === 0) return paged;
  const onlyRows = paged.state === "partial" && paged.reason === "over_write_limits";
  const combined = withWindows(onlyRows ? COMPLETE : paged, hit);
  const rows = mergeOverWriteLimits([overWriteLimitsOf(paged), ...hit.map(overWriteLimitsOf)]);
  if (rows === undefined || sameOverWriteLimits(overWriteLimitsOf(combined), rows)) return combined;
  if (combined.state === "complete") return { state: "partial", reason: "over_write_limits", overWriteLimits: rows };
  return { ...combined, overWriteLimits: rows } as Completeness;
}

function isCompleteState(value: unknown): boolean {
  return typeof value === "object" && value !== null && (value as { state?: unknown }).state === "complete";
}

/**
 * Where a result can hold a completeness: the result itself and its embedded pages and lists, each named by its field
 * path (`*` is each element of a list). Only these places are touched, so a stored record that happens to hold a field
 * named `completeness` (an event's `details`, for example) is returned as it was saved.
 */
const COMPLETENESS_PATHS: readonly (readonly string[])[] = [
  [],
  ["links"],
  ["recent"],
  ["files", "*", "recent"],
  ["history"],
  ["feedback"],
  ["versions"],
  ["report"],
  ["relatedOutstandingItems"],
  ["continuedOutstandingItems"],
  ["relevant", "outstandingItems"],
  ["relevant", "continuedOutstandingItems"],
];

function withoutCompleteAt(value: unknown, path: readonly string[]): unknown {
  const [field, ...rest] = path;
  if (Array.isArray(value)) {
    if (field !== "*") return value;
    const next = value.map((element: unknown) => withoutCompleteAt(element, rest));
    return next.every((element, index) => element === value[index]) ? value : next;
  }
  if (typeof value !== "object" || value === null || field === "*") return value;
  const record = value as Record<string, unknown>;
  if (field === undefined) {
    if (!isCompleteState(record.completeness)) return value;
    const { completeness: _complete, ...kept } = record;
    return kept;
  }
  const next = withoutCompleteAt(record[field], rest);
  return next === record[field] ? value : { ...record, [field]: next };
}

/**
 * The Agent's form of a result (decision D3): a completeness appears only when it is not complete; no field means
 * complete. Only the places in COMPLETENESS_PATHS are looked at, copying the objects on the way to a dropped field.
 * Storage and REST always carry it. MCP answers in this form, and a response budget that measures what the Agent
 * receives measures this form.
 */
export function omitWhenComplete<T extends object>(result: T): T {
  return COMPLETENESS_PATHS.reduce<unknown>((shaped, path) => withoutCompleteAt(shaped, path), result) as T;
}
