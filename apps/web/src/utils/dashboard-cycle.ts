import type { KnowledgePageRecord, TimelineTotals } from "@work-intelligence/core";
import { toDateInputValue } from "./format";

export interface WeekCycleCounts {
  created: number;
  confirmed: number;
  contradicted: number;
}

export function countKnowledgeEvents(totals: TimelineTotals): WeekCycleCounts {
  const { created, confirmed, contradicted } = totals.knowledgeEvents;
  return { created, confirmed, contradicted };
}

/** A page counts once however many versions it gained: the list carries only the last write, and reading every page's versions would cost one request each. */
export function countRevisedPages(pages: readonly KnowledgePageRecord[], from: string, to: string): number {
  return pages.filter((page) => {
    if (page.version <= 0 || !page.sourcedThrough) return false;
    const day = toDateInputValue(new Date(page.sourcedThrough));
    return day >= from && day <= to;
  }).length;
}
