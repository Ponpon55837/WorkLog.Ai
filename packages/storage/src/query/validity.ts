/**
 * Kept-state definitions: a row that a person's decision took out of use stays in its table with a state, so an import
 * from another computer cannot add it back. Every reader that counts or lists such rows uses these definitions;
 * `tests/storage/validity.test.ts` checks that each SQL form and its in-memory form agree.
 */

type StateValue = string | number | null | undefined;

/** A decision still in its Session's summary (`retired_at` is set when a rewrite no longer contains a reviewed one). */
export function LIVE_DECISION_SQL(alias: string): string {
  return `${alias}.retired_at IS NULL`;
}

export function isLiveDecision(row: { retired_at?: StateValue }): boolean {
  return row.retired_at === null || row.retired_at === undefined;
}

/** A Knowledge confirmation or contradiction that still counts (`reversed_at` is set when a person withdraws it). */
export function LIVE_FEEDBACK_SQL(alias: string): string {
  return `${alias}.reversed_at IS NULL`;
}

export function isLiveFeedback(row: { reversed_at?: StateValue }): boolean {
  return row.reversed_at === null || row.reversed_at === undefined;
}

/** A Session link a person has not removed (`removed_at` is set by an unlink; a later link clears it). */
export function LIVE_LINK_SQL(alias: string): string {
  return `${alias}.removed_at IS NULL`;
}

export function isLiveLink(row: { removed_at?: StateValue }): boolean {
  return row.removed_at === null || row.removed_at === undefined;
}
