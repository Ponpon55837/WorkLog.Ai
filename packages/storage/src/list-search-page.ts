import { combineCompleteness, type Completeness, type ScanCompleteness } from "@work-intelligence/core";
import { listSearchOverBoundWarning, type ListSearchScan } from "./list-search-scan.js";
import { countedOnFirstPage } from "./query/keyset.js";
import { windowHit } from "./query/scan-window.js";

/** The matches of a search, and the records it left out for their size in the same pass. */
export interface SearchCount {
  readonly count: number;
  readonly overBound: number;
}

/** What a list's search is called where it left a record out. */
export interface SearchCap {
  /** The window of the per-record size cap. */
  readonly window: string;
  /** The read that finds what the search left out, as the warning's last sentence. */
  readonly next?: string;
}

export interface SearchedPage {
  readonly cursor: string | undefined;
  readonly page: { readonly items: readonly unknown[]; readonly completeness: Completeness };
  /** The page's own scan; none without words. */
  readonly scan: ListSearchScan | undefined;
  /** Counts the whole list, for one that has a total. */
  readonly count: (() => SearchCount) | undefined;
  /** What the words themselves are warned of. */
  readonly warnings: readonly string[];
  readonly scans?: readonly ScanCompleteness[];
}

/**
 * What a page by cursor says beside its items. `skipped`, the records too long to search, is of the same records as
 * `total`, so that "none" can be told from "none among those searched":
 *
 *   first page with a total:  total and skipped of the whole list, from one count
 *   any other page:           skipped of the page
 */
export function searchedPageFields({ cursor, page, scan, count, warnings, scans = [] }: SearchedPage, cap: SearchCap) {
  const ofPage = { count: page.items.length, overBound: scan?.overBound ?? 0 };
  const ofList = count && countedOnFirstPage(cursor, page, () => ofPage, count);
  const { overBound } = ofList ?? ofPage;
  const skipped = scan && overBound > 0 ? { overBound, maxRowBytes: scan.maxRowBytes } : undefined;
  const isOnlyPage = cursor === undefined && page.completeness.state === "complete";
  const counted = isOnlyPage ? undefined : ofList ? "list" : "page";
  const said = skipped ? [...warnings, listSearchOverBoundWarning(skipped, cap.next, counted)!] : [...warnings];
  const cuts = skipped ? [windowHit(cap.window, overBound, skipped.maxRowBytes, "work_budget")] : [];
  return {
    completeness: combineCompleteness(page.completeness, [...scans, ...cuts]),
    ...(ofList ? { total: ofList.count } : {}),
    ...(said.length > 0 ? { warnings: said } : {}),
    ...(skipped ? { searchSkippedRecords: overBound } : {}),
  };
}
