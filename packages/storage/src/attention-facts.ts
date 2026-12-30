/**
 * What a hidden or snoozed reminder is compared by (#725). `own` is the reminder's own content; `related` names each
 * record it is about, by the part it plays and which occurrence it is: a request by its id, a Session by its completion.
 * Neither holds a count of the project.
 *
 *   suppressed ⟺ own(now) = own(seen) ∧ related(now) ⊆ related(seen)
 *
 * So a record the user has not seen brings the reminder back, and a voided, deleted or settled one does not. The stored
 * text holds a digest per record: a permanent deletion leaves no id of the deleted record in it.
 */
import { hash } from "node:crypto";
import type { UndeterminedCount } from "@work-intelligence/core";

export interface ReminderFacts {
  own: unknown;
  related: readonly string[];
  /** Records nobody can tell are about it. Not compared, so they never bring a hidden reminder back. */
  undetermined?: UndeterminedCount;
}

/** The start of a stored revision of this form; one without it is of a release before 1.8. */
export const SEEN_PREFIX = "2:";
const OWN_LENGTH = 64;
const RECORD_LENGTH = 16;
const RECORDS_START = SEEN_PREFIX.length + OWN_LENGTH + 1;

const ownDigest = (facts: ReminderFacts) => hash("sha256", JSON.stringify(facts.own));
const recordDigest = (record: string) => hash("sha256", record).slice(0, RECORD_LENGTH);

/**
 * What a client sends back with its choice: `parts` is what changes when anything the reminder is about does, taken
 * without reading what it is about.
 */
export function sourceRevisionOf(itemId: string, parts: unknown): string {
  return hash("sha256", JSON.stringify([itemId, parts]));
}

export function seenRevisionOf(facts: ReminderFacts): string {
  const records = [...new Set(facts.related.map(recordDigest))].sort();
  return `${SEEN_PREFIX}${ownDigest(facts)}:${records.join("")}`;
}

/** The digest of a record, worked out once however many reminders of one read are about it. */
export function digestsOfOneRead(): (record: string) => string {
  const digests = new Map<string, string>();
  return (record) => {
    const known = digests.get(record);
    if (known !== undefined) return known;
    const digest = recordDigest(record);
    digests.set(record, digest);
    return digest;
  };
}

/** Whether nothing in `facts` is new to who stored `seen`. */
export function isSeen(seen: string, facts: ReminderFacts, digestOf = recordDigest): boolean {
  if (!seen.startsWith(`${SEEN_PREFIX}${ownDigest(facts)}:`)) return false;
  const records = new Set<string>();
  for (let at = RECORDS_START; at < seen.length; at += RECORD_LENGTH) records.add(seen.slice(at, at + RECORD_LENGTH));
  return facts.related.every((record) => records.has(digestOf(record)));
}

/**
 * How many records tell `seen` from what there is: it holds `n` of them, so among `n + 1` one is new (pigeonhole), and
 * which others there are changes nothing.
 */
export function tellingRecords(seen: string): number {
  return Math.max(0, (seen.length - RECORDS_START) / RECORD_LENGTH) + 1;
}
