import type { FinalizedSessionResult, InvalidLinkCode, OutstandingItemRejectionCode } from "@work-intelligence/core";
import { readUpdateLogEntry, updateLogEntryOf, type UpdateLogEntry } from "./session-text-writes.js";
import type { TimeWarning } from "./work-timestamps.js";

/** A link not written: its place in `requestedLinks` and why. */
export type RefusedLink = readonly [position: number, code: InvalidLinkCode | "removed_by_person"];
/** An outstanding item left as it was: its place in the request's list, why, and the cleanup request that holds it. */
export type RefusedItem = readonly [position: number, code: OutstandingItemRejectionCode | null, requestId?: string];

/**
 * What only the call that wrote a Session knows, as codes, counts and places in the lists of its request. A repeat
 * sends the same lists (they are in the print as sent), so no id the request names is kept a second time. The ids kept
 * are those of rows that leave the database with this Session or its project, never before it: the Session's own items
 * and a cleanup request of the project.
 */
export interface FirstWrite {
  /** Absent for a start the request gave: it was applied unless `times` says it was not. */
  startedAtSource?: Exclude<FinalizedSessionResult["startedAtSource"], "reported">;
  gitOmitted?: FinalizedSessionResult["gitOmitted"];
  observedChanges?: number;
  baseline?: FinalizedSessionResult["baselineChangedFiles"];
  times?: readonly TimeWarning[];
  links?: readonly RefusedLink[];
  knowledge?: { applied?: readonly number[]; contradicted?: readonly number[] };
  pages?: readonly number[];
  resolved?: readonly RefusedItem[];
  superseded?: readonly RefusedItem[];
  supersededNow?: readonly number[];
  notNeeded?: readonly string[];
}

/** The update log's entry (`UpdateLogEntry`), with the parts only a finalize has. */
export interface FinalizeLogEntry extends UpdateLogEntry {
  first?: FirstWrite;
}

/** What `sessions.request_fingerprint` says of the call that wrote the row. */
export interface StoredCall {
  fingerprint: string | null;
  /** Absent for a row written before the first write was kept: what it left out is unknown, not none. */
  entry?: FinalizeLogEntry;
}

function isEmpty(value: unknown): boolean {
  return value === undefined || (typeof value === "object" && value !== null && Object.keys(value).length === 0);
}

/** The cell of a finalize: a part with nothing to say is left out, so an ordinary save keeps its print alone. */
export function finalizeCellOf({ redactions, first, ...entry }: FinalizeLogEntry): string {
  const said = Object.fromEntries(Object.entries(first ?? {}).filter(([, value]) => !isEmpty(value)));
  const kept: FinalizeLogEntry = {
    ...entry,
    ...(redactions?.total ? { redactions } : {}),
    ...(isEmpty(said) ? {} : { first: said }),
  };
  return updateLogEntryOf(kept);
}

/** The one reading of the cell. A cell that is no entry is the bare print an earlier build wrote. */
export function readFinalizeCell(cell: string | null): StoredCall {
  if (cell === null) return { fingerprint: null };
  const entry: FinalizeLogEntry = readUpdateLogEntry(cell);
  return entry.fingerprint === undefined ? { fingerprint: cell } : { fingerprint: entry.fingerprint, entry };
}
