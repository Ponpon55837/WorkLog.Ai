export type CompletenessState = "complete" | "partial" | "pending";

export type PartialReason = "page_limit" | "response_budget" | "work_budget" | "scan_window";

export type WindowId = string;

export interface UnresumableWindow {
  window: WindowId;
  examined: number;
  limit: number;
}

/** Why an answer may not reflect the facts yet, the most severe first: a merge of several keeps the first of these. */
export const PENDING_REASONS = ["newer_version", "rebuilding", "behind", "skipped"] as const;

export type PendingReason = (typeof PENDING_REASONS)[number];

/** A derived copy of the facts that does not provably hold them all, and why. */
export interface PendingProjection {
  projection: string;
  reason: PendingReason;
  /** Of a search, with the reason `skipped`: how many records its index could not read whole. */
  skippedRecords?: number;
}

/** The most severe of the projections behind an answer, any others beside it; the cuts and cursor of the read stay. */
export interface PendingCompleteness extends PendingProjection {
  state: "pending";
  alsoPending?: readonly PendingProjection[];
  nextCursor?: string;
  unresumable?: UnresumableWindow;
  alsoUnresumable?: readonly UnresumableWindow[];
}

export type ScanCompleteness =
  | { state: "complete" }
  | PendingCompleteness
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
  | PendingCompleteness;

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

/** A page that says, when it is the list's first, how many items all its pages hold. */
export interface CountedPage<Item> extends Page<Item> {
  total?: number;
}

export const COMPLETE: { readonly state: "complete" } = Object.freeze({ state: "complete" });

export function isComplete(value: Completeness | undefined): boolean {
  return value === undefined || value.state === "complete";
}

function windowsOf(value: Completeness | ScanCompleteness): UnresumableWindow[] {
  if (value.state === "complete" || !("unresumable" in value) || value.unresumable === undefined) return [];
  return [value.unresumable, ...(value.alsoUnresumable ?? [])];
}

/** Each window once, the first cut of it kept. */
function distinctWindows(parts: readonly (Completeness | ScanCompleteness)[]): UnresumableWindow[] {
  return parts
    .flatMap(windowsOf)
    .filter((window, index, all) => all.findIndex((other) => other.window === window.window) === index);
}

function windowFields([first, ...rest]: [UnresumableWindow, ...UnresumableWindow[]]) {
  return rest.length > 0 ? { unresumable: first, alsoUnresumable: rest } : { unresumable: first };
}

/** The cut of one window in this completeness, or undefined when that window did not cut the read. */
export function windowCut(
  value: Completeness | ScanCompleteness | undefined,
  window: WindowId,
): UnresumableWindow | undefined {
  return value === undefined ? undefined : windowsOf(value).find((cut) => cut.window === window);
}

function combinePending(
  parts: readonly (Completeness | ScanCompleteness)[],
  pending: readonly PendingCompleteness[],
): PendingCompleteness {
  const severity = ({ reason }: PendingProjection): number => PENDING_REASONS.indexOf(reason);
  const [worst, ...others] = pending
    .flatMap(({ projection, reason, skippedRecords, alsoPending = [] }) => [
      { projection, reason, ...(skippedRecords === undefined ? {} : { skippedRecords }) },
      ...alsoPending,
    ])
    .sort((a, b) => severity(a) - severity(b))
    .filter(({ projection }, index, all) => all.findIndex((other) => other.projection === projection) === index) as [
    PendingProjection,
    ...PendingProjection[],
  ];
  const [nextCursor] = parts.flatMap((part) => ("nextCursor" in part && part.nextCursor ? [part.nextCursor] : []));
  const windows = distinctWindows(parts);
  return {
    state: "pending",
    ...worst,
    ...(others.length > 0 ? { alsoPending: others } : {}),
    ...(nextCursor ? { nextCursor } : {}),
    ...(windows.length > 0 ? windowFields(windows as [UnresumableWindow, ...UnresumableWindow[]]) : {}),
  };
}

/**
 * The page's own completeness plus every scan on the way: complete only when every part is, pending when any part is.
 * At most one cursor exists, so this never throws.
 */
export function combineCompleteness(paged: Completeness, scans: readonly ScanCompleteness[]): Completeness {
  const parts = [paged, ...scans];
  const pending = parts.filter((part) => part.state === "pending");
  if (pending.length > 0) return combinePending(parts, pending);
  const hit = scans.filter((part) => part.state === "partial");
  if (hit.length === 0) return paged;
  const windows = distinctWindows([paged, ...hit]);
  const unresumable = windowFields(windows as [UnresumableWindow, ...UnresumableWindow[]]);
  if (paged.state === "complete") {
    const scan = hit[0] as Extract<ScanCompleteness, { state: "partial" }>;
    return windows.length === 1 ? scan : { state: "partial", reason: scan.reason, ...unresumable };
  }
  if (windows.length === windowsOf(paged).length) return paged;
  return { ...(paged as Extract<Completeness, { state: "partial" }>), ...unresumable };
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
  ["changes"],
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
