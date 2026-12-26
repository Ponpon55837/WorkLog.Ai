import type { ContextOutstandingItem, ContextResult, ProjectScopedItem } from "@work-intelligence/core";

export const PENDING_COLUMN_SIZE = 5;

const SECTION = "pendingOutstandingItems";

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
 * The fixed column of pending items of a context. Its fields are derived from the candidates and the size the budget
 * allows, so `show` recomputes them after any change to the answer and no step keeps a count of its own.
 */
export class PendingColumn {
  private size = PENDING_COLUMN_SIZE;

  public constructor(
    private readonly candidates: ProjectScopedItem<ContextOutstandingItem>[],
    private readonly total: number,
  ) {}

  public show(context: ContextResult): void {
    const items = this.candidates.slice(0, this.size);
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
