import type {
  FinalizedSessionResult,
  FinalizeLinkRefusal,
  OutstandingItemRejectionCode,
  SessionLinkDirection,
} from "@work-intelligence/core";
import { readUpdateLogEntry, updateLogEntryOf, type UpdateLogEntry } from "./session-text-writes.js";
import type { TimeWarning } from "./work-timestamps.js";

/** A link not written: its place in `requestedLinks`, why, and the relation the pair has instead. */
export type RefusedLink =
  | readonly [position: number, code: Exclude<FinalizeLinkRefusal["code"], "linked_otherwise">]
  | readonly [position: number, code: "linked_otherwise", relation: SessionLinkDirection];
/** An outstanding item left as it was: its place in the request's list, why, and the cleanup request that holds it. */
export type RefusedItem = readonly [position: number, code: OutstandingItemRejectionCode | null, requestId?: string];

/** Places in the request's two lists of Knowledge ids. */
export interface ReportPlaces {
  applied?: readonly number[];
  contradicted?: readonly number[];
}

/**
 * What only the call that wrote a Session knows, as codes, counts and places in the lists of its request. A repeat
 * sends the same lists (they are in the print as sent), so no id the request names is kept a second time. The ids kept
 * are those of rows that leave the database with this Session or its project, never before it: the Session's own items
 * and a cleanup request of the project.
 */
export interface FirstWrite {
  gitOmitted?: FinalizedSessionResult["gitOmitted"];
  handoffMaskedWhole?: true;
  observedChanges?: number;
  baseline?: FinalizedSessionResult["baselineChangedFiles"];
  times?: readonly TimeWarning[];
  links?: readonly RefusedLink[];
  knowledge?: ReportPlaces;
  /** Reports the record took back before this call completed it: a withdrawal never ends, so no later call saves them. */
  corrected?: ReportPlaces;
  /** Conventions it took the mark from (`contradicted`), and those a report it took back left without (`applied`). */
  conventions?: ReportPlaces;
  /** The pages it confirmed, and those it did not because nobody can read their sections. */
  pages?: readonly number[];
  pagesUnreadable?: readonly number[];
  resolved?: readonly RefusedItem[];
  superseded?: readonly RefusedItem[];
  supersededNow?: readonly number[];
  notNeeded?: readonly string[];
  /** How many items the list left out that stayed pending. */
  held?: number;
  /** How many of them a cleanup request holds; absent in an entry from before the two were told apart. */
  heldForReview?: number;
}

export function refusedLink(position: number, refusal: FinalizeLinkRefusal): RefusedLink {
  return refusal.code === "linked_otherwise" ? [position, refusal.code, refusal.relation] : [position, refusal.code];
}

export function linkRefusalOf(kept: RefusedLink): FinalizeLinkRefusal {
  return kept[1] === "linked_otherwise" ? { code: kept[1], relation: kept[2] } : { code: kept[1] };
}

/** The update log's entry (`UpdateLogEntry`), with the parts only a finalize has. */
export interface FinalizeLogEntry extends UpdateLogEntry {
  first?: FirstWrite;
}

/** What `sessions.request_fingerprint` says of the call that wrote the row: an entry with its print, or nothing. */
export type StoredCall =
  | { readonly fingerprint: string; readonly entry: FinalizeLogEntry }
  | { readonly fingerprint: null; readonly entry?: undefined };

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

/** The one reading of the cell. A cell that is no entry keeps no print. */
export function readFinalizeCell(cell: string | null): StoredCall {
  const entry: FinalizeLogEntry | undefined = cell === null ? undefined : readUpdateLogEntry(cell);
  return entry?.fingerprint === undefined ? { fingerprint: null } : { fingerprint: entry.fingerprint, entry };
}
