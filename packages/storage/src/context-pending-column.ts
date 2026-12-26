import type {
  ContextOutstandingItem,
  ContextResult,
  OutstandingItem,
  ProjectScopedItem,
} from "@work-intelligence/core";
import { DIGEST_OPEN_ITEMS } from "./digest.js";

export const PENDING_COLUMN_SIZE = 5;

const SECTION = "pendingOutstandingItems";

/** The pending items a Session's summary lists under it. */
export function openItemsShownUnder(sessionId: string, pendingItems: readonly OutstandingItem[]): OutstandingItem[] {
  return pendingItems.filter((item) => item.sourceSessionId === sessionId).slice(0, DIGEST_OPEN_ITEMS);
}

/** The ids of the items listed under the summaries of `sessions`, given each Session's pending items. */
export function listedItemIds(
  sessions: ReadonlyArray<{ id: string }>,
  pendingBySession: ReadonlyMap<string, readonly OutstandingItem[]>,
): Set<string> {
  return new Set(
    sessions.flatMap(({ id }) => openItemsShownUnder(id, pendingBySession.get(id) ?? []).map((item) => item.id)),
  );
}

/** Says in `omitted` what the column leaves out or cuts short, and takes the note back when it does neither. */
function annotateOmission(context: ContextResult): void {
  const { pendingOutstandingItemsOmitted: omitted, pendingOutstandingItemsTruncated: truncated } = context;
  if (omitted === 0 && truncated === 0) return;
  context.omitted ??= [];
  let omission = context.omitted.find((item) => item.section === SECTION);
  if (!omission) {
    omission = { section: SECTION, count: 0, readWith: "work_list_outstanding_items" };
    context.omitted.push(omission);
  }
  omission.count = omitted + truncated;
  const reason = `待結項省略 ${omitted} 筆，文字截短 ${truncated} 筆`;
  omission.reasons = (omission.reasons ?? []).filter((entry) => !entry.startsWith("待結項省略 "));
  if (!omission.reasons.includes(reason)) omission.reasons.push(reason);
}

/**
 * The fixed column of pending items of a context. With L = the items listed under the Session summaries the answer
 * shows, the column is the first `size` of (candidates in list order) \ L: no item is in both places, and an item in
 * neither ranks after the column's last. Trimming only shrinks L, so the first size + |L at the start| items of the
 * list, given as candidates, always hold the column. `show` recomputes the fields after any change to the answer.
 */
export class PendingColumn {
  private size = PENDING_COLUMN_SIZE;

  public constructor(
    private readonly candidates: ProjectScopedItem<ContextOutstandingItem>[],
    private readonly total: number,
    private readonly pendingBySession: ReadonlyMap<string, readonly OutstandingItem[]> = new Map(),
  ) {}

  public show(context: ContextResult): void {
    const summaries = [...context.recentSessions, ...(context.relevant?.sessions ?? [])];
    const listed = listedItemIds(summaries, this.pendingBySession);
    const items = this.candidates.filter((item) => !listed.has(item.id)).slice(0, this.size);
    context.pendingOutstandingItems = items;
    context.pendingOutstandingItemsTotal = this.total;
    context.pendingOutstandingItemsOmitted = this.total - items.length;
    context.pendingOutstandingItemsTruncated = items.filter((item) => item.textTruncated).length;
    annotateOmission(context);
  }

  /** Gives up the last item shown to the budget. */
  public giveUpLast(context: ContextResult): ProjectScopedItem<ContextOutstandingItem> | undefined {
    const last = context.pendingOutstandingItems.at(-1);
    if (last) this.size = context.pendingOutstandingItems.length - 1;
    return last;
  }
}
