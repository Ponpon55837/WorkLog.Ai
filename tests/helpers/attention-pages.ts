import {
  isAttentionItemGroup,
  type AttentionEntry,
  type AttentionItem,
  type AttentionPage,
  type AttentionQuery,
} from "../../packages/core/src/index.js";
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

/** The reminders a page shows, those of a group in its place. */
export function shownReminders(entries: readonly AttentionEntry[]): AttentionItem[] {
  return entries.flatMap((entry) => (isAttentionItemGroup(entry) ? entry.preview : [entry]));
}

/** The rows of every page, in the order they are listed. */
function everyEntry(store: WorkIntelligenceStore, query: Omit<AttentionQuery, "cursor">): AttentionEntry[] {
  const entries: AttentionEntry[] = [];
  let cursor: string | undefined;
  do {
    const page = attentionPage(store, { limit: 50, ...query, cursor });
    entries.push(...page.items);
    cursor = nextAttentionCursor(page);
  } while (cursor !== undefined);
  return entries;
}

/** Every reminder in the order of the list, all members of a group in its place: they are read from its own list. */
export function everyReminder(store: WorkIntelligenceStore, query: Omit<AttentionQuery, "cursor">): AttentionItem[] {
  return everyEntry(store, query).flatMap((entry) => {
    if (!isAttentionItemGroup(entry)) return [entry];
    const { projectId, kind, reason } = entry;
    return shownReminders(everyEntry(store, { projectId, kind })).filter((item) => item.reason === reason);
  });
}
