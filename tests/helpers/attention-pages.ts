import type { AttentionItem, AttentionPage, AttentionQuery } from "../../packages/core/src/index.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

/** The cursor of the page after `page`, or none at the end of the list. */
export function nextAttentionCursor({ completeness }: AttentionPage): string | undefined {
  return "nextCursor" in completeness ? completeness.nextCursor : undefined;
}

export function attentionPage(store: WorkIntelligenceStore, query: AttentionQuery): AttentionPage {
  const page = store.getAttention(query);
  if (page.outcome !== "attention") throw new Error(`Expected the attention list, not ${page.outcome}.`);
  return page;
}

/** The reminders of every page, in the order they are listed. */
export function everyReminder(store: WorkIntelligenceStore, query: Omit<AttentionQuery, "cursor">): AttentionItem[] {
  const items: AttentionItem[] = [];
  let cursor: string | undefined;
  do {
    const page = attentionPage(store, { limit: 50, ...query, cursor });
    items.push(...page.items);
    cursor = nextAttentionCursor(page);
  } while (cursor !== undefined);
  return items;
}
