import { createHash } from "node:crypto";
import type { OutstandingItem, OutstandingItemSeen, ShownOutstandingItem } from "@work-intelligence/core";

const VERSION_LENGTH = 16;

/**
 * A digest of what a person decides on: the item's text, and its status by the time it was set. Every status write
 * advances `updated_at`, so an item closed and opened again has another version; nothing else moves it.
 */
export function itemVersion({ text, updatedAt }: Pick<OutstandingItem, "text" | "updatedAt">): string {
  const digest = createHash("sha256").update(JSON.stringify([text, updatedAt]));
  return digest.digest("base64url").slice(0, VERSION_LENGTH);
}

export function shownItem(item: OutstandingItem): ShownOutstandingItem {
  return { ...item, version: itemVersion(item) };
}

/**
 * The items a person's screen no longer shows as they are. Asked before an item is answered as already in the status
 * asked for, so a second sending never undoes what somebody else decided after the first.
 */
export function changedItems(
  items: readonly OutstandingItem[],
  { expectedStatus, versions }: OutstandingItemSeen,
): ShownOutstandingItem[] {
  return items
    .map(shownItem)
    .filter(
      ({ id, status, version }) =>
        (expectedStatus !== undefined && status !== expectedStatus) || (versions && versions[id] !== version),
    );
}
