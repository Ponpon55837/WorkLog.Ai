import { createHash } from "node:crypto";

export interface PlanDigestEntry {
  table: string;
  id: string;
  action: string;
  /** The local row's version at planning time; leave it out for a row the plan adds. */
  localVersion?: string;
}

export interface PlanDigestInput {
  /** Identifies what the plan was made from, such as the source digest, strategy and remap. */
  source: string;
  entries: readonly PlanDigestEntry[];
  /** Plan-wide facts that rows do not carry (renumbered versions, project mapping). */
  extra?: unknown;
}

function compareEntries(left: PlanDigestEntry, right: PlanDigestEntry): number {
  if (left.table !== right.table) return left.table < right.table ? -1 : 1;
  if (left.id !== right.id) return left.id < right.id ? -1 : 1;
  return left.action < right.action ? -1 : left.action > right.action ? 1 : 0;
}

/**
 * Binds a confirmation to the plan the user saw: two plans share a digest only when they act on the same rows the
 * same way against the same local versions, so equal counts over different rows still differ.
 */
export function computePlanDigest({ source, entries, extra }: PlanDigestInput): string {
  const hash = createHash("sha256");
  hash.update(JSON.stringify([source, extra ?? null]));
  for (const entry of [...entries].sort(compareEntries)) {
    hash.update(`\n${JSON.stringify([entry.table, entry.id, entry.action, entry.localVersion ?? null])}`);
  }
  return hash.digest("hex");
}
