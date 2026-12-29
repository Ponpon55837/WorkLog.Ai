/**
 * The rows the waiting list shows (#659). A member is a reminder that waits and is not put away:
 *
 *   group(m) = (kind, reason, project) of m, for a kind that is grouped; every other member is a group of its own
 *   place(g) = min key(m), m in g        count(g) = |waits in g| - |put away in g|
 *
 * Members have distinct keys and groups share none, so places are distinct and a page is an interval of one total order.
 */
import {
  ATTENTION_GROUP_PREVIEW,
  isGroupedAttentionKind,
  type AttentionEntry,
  type AttentionItem,
  type AttentionKind,
} from "@work-intelligence/core";
import { attentionItemId } from "./attention-items.js";
import type { AttentionCount, AttentionSources } from "./attention-sources.js";
import type { AttentionRow } from "./attention-streams.js";

/** One row of the list: `members` are those it shows, of `count`. */
interface AttentionPlace {
  readonly head: AttentionRow;
  readonly count: number;
  readonly members: readonly AttentionRow[];
}

const attentionGroupId = ({ kind, reason, projectId }: Pick<AttentionCount, "kind" | "reason" | "projectId">) =>
  `${kind}:${reason}:${projectId}`;

/** The groups of one snapshot, without what is in `away` (by item id). */
export class AttentionGroups {
  private readonly awayCounts = new Map<string, number>();
  /** How many of each group wait, put away or not, of the kinds asked for so far. */
  private readonly waiting = new Map<AttentionKind, ReadonlyMap<string, number>>();

  public constructor(
    private readonly sources: AttentionSources,
    private readonly away: ReadonlyMap<string, AttentionRow>,
  ) {
    for (const row of away.values()) {
      const id = attentionGroupId(row);
      this.awayCounts.set(id, (this.awayCounts.get(id) ?? 0) + 1);
    }
  }

  public readonly isAway = (row: AttentionRow): boolean => this.away.has(attentionItemId(row));

  /** The group `head` is the place of. */
  public of(head: AttentionRow): AttentionPlace {
    const count = isGroupedAttentionKind(head.kind) ? this.count(head) : 1;
    const members = [head];
    if (count > 1) {
      for (const row of this.sources.following(head)) {
        if (!this.isAway(row)) members.push(row);
        if (members.length === ATTENTION_GROUP_PREVIEW) break;
      }
    }
    return { head, count, members };
  }

  private count(head: AttentionRow): number {
    const id = attentionGroupId(head);
    return (this.waitingOf(head.kind).get(id) ?? 0) - (this.awayCounts.get(id) ?? 0);
  }

  private waitingOf(kind: AttentionKind): ReadonlyMap<string, number> {
    const known = this.waiting.get(kind);
    if (known) return known;
    const waiting = new Map(this.sources.counts(kind).map((group) => [attentionGroupId(group), group.count]));
    this.waiting.set(kind, waiting);
    return waiting;
  }
}

/** A group of one is its reminder. */
export function entryOf(
  { head, count, members }: AttentionPlace,
  items: ReadonlyMap<string, AttentionItem>,
): AttentionEntry[] {
  const { kind, reason, projectId, key } = head;
  const preview = members.flatMap((row) => items.get(attentionItemId(row)) ?? []);
  if (count < 2 || projectId === null || !isGroupedAttentionKind(kind)) return preview;
  return [{ id: attentionGroupId(head), kind, reason, projectId, count, updatedAt: key[1], preview }];
}
