/**
 * What a hidden or snoozed reminder is compared by (#725). `own` is the reminder's own content; `related` names each
 * record it is about, by the part it plays and which occurrence it is: a request by its time, a Session by its completion.
 * Neither holds a count of the project.
 *
 *   suppressed ⟺ own(now) = own(seen) ∧ related(now) ⊆ related(seen)
 *
 * So a record the user has not seen brings the reminder back, and a voided, deleted or settled one does not. The stored
 * text holds a digest per record: a permanent deletion leaves no id of the deleted record in it.
 */
import { createHash, hash } from "node:crypto";
import { compareSqlText } from "./sql-text-order.js";

export interface ReminderFacts {
  own: unknown;
  related: readonly string[];
  /** Records nobody can tell are about it. Not compared, so they never bring a hidden reminder back. */
  undetermined?: number;
}

/** The start of a stored revision of this form; one without it is of a release before 1.8. */
export const SEEN_PREFIX = "2:";
const OWN_LENGTH = 64;
const RECORD_LENGTH = 16;
const RECORDS_START = SEEN_PREFIX.length + OWN_LENGTH + 1;

const ownDigest = (facts: ReminderFacts) => hash("sha256", JSON.stringify(facts.own));
const recordDigest = (record: string) => hash("sha256", record).slice(0, RECORD_LENGTH);

/** The exact state a client saw, for the check that nothing changed before its choice arrived. */
export function sourceRevisionOf(itemId: string, facts: ReminderFacts): string {
  const digest = createHash("sha256").update(JSON.stringify([itemId, facts.own]));
  for (const record of [...new Set(facts.related)].sort(compareSqlText)) digest.update("\n").update(record);
  return digest.digest("hex");
}

export function seenRevisionOf(facts: ReminderFacts): string {
  const records = [...new Set(facts.related.map(recordDigest))].sort();
  return `${SEEN_PREFIX}${ownDigest(facts)}:${records.join("")}`;
}

/** Whether nothing in `facts` is new to who stored `seen`. */
export function isSeen(seen: string, facts: ReminderFacts): boolean {
  if (!seen.startsWith(`${SEEN_PREFIX}${ownDigest(facts)}:`)) return false;
  const records = new Set<string>();
  for (let at = RECORDS_START; at < seen.length; at += RECORD_LENGTH) records.add(seen.slice(at, at + RECORD_LENGTH));
  return facts.related.every((record) => records.has(recordDigest(record)));
}
