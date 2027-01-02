import type {
  Read,
  RecordedVerification,
  ReportVerificationStatus,
  SessionVerificationFilter,
  Unreadable,
  VerificationSummary,
} from "@work-intelligence/core";

/** Whether a stored verification names something it did not cover, as `SESSION_VERIFICATION_SQL` counts it. */
export function listsGaps(verification: VerificationSummary | undefined): boolean {
  return Array.isArray(verification?.gaps) && verification.gaps.length > 0;
}

/** The gaps a reader can read: any text of a stored list but a blank one, with whatever status it was recorded. */
export const shownGaps = ({ gaps }: Pick<VerificationSummary, "gaps">): string[] =>
  (gaps ?? []).filter((gap) => gap.trim() !== "");

/** partiallyVerified ⟺ passed ∧ gaps: a pass that names no gap, and every other status, gets no mark. */
export function markedVerification(status: ReportVerificationStatus, withGaps: boolean): RecordedVerification {
  return { verificationStatus: status, ...(status === "passed" && withGaps ? { partiallyVerified: true } : {}) };
}

export function recordedVerification(verification: VerificationSummary | undefined): RecordedVerification {
  return markedVerification(verification?.status ?? "not_supplied", listsGaps(verification));
}

/** What a row of `SESSION_VERIFICATION_SQL` answers. */
export type StoredVerificationState = SessionVerificationFilter | "unreadable";

/** `SESSION_VERIFICATION_SQL` for a report in memory: what a reader that has the row asks, and no statement is longer. */
export function verificationState(read: Read<VerificationSummary>): StoredVerificationState {
  if (read.kind === "unreadable") return "unreadable";
  if (read.kind === "absent") return "not_supplied";
  return read.value.status === "passed" && listsGaps(read.value) ? "partial" : read.value.status;
}

/** What a state is to the readers that take several alike. */
interface StateMeaning {
  /** Counted among the passes. */
  passes: boolean;
  /** A thread still owes it; what nobody can read may be. */
  owes: boolean;
  /** Metadata backfill asks for it. */
  toBackfill: boolean;
  /** The Session told a result, which is evidence. */
  reported: boolean;
  /** What a later record of the same work has to see to. */
  unfinished: boolean;
}

/** One line per state, so a state nobody placed does not compile. */
export const STATE_MEANINGS: Readonly<Record<StoredVerificationState, StateMeaning>> = {
  passed: { passes: true, owes: false, toBackfill: false, reported: true, unfinished: false },
  partial: { passes: true, owes: false, toBackfill: false, reported: true, unfinished: false },
  failed: { passes: false, owes: true, toBackfill: false, reported: true, unfinished: true },
  in_progress: { passes: false, owes: true, toBackfill: false, reported: true, unfinished: true },
  not_run: { passes: false, owes: true, toBackfill: true, reported: true, unfinished: false },
  not_supplied: { passes: false, owes: false, toBackfill: true, reported: false, unfinished: false },
  // `readReportWorks` says itself that one of these may have failed.
  unreadable: { passes: false, owes: true, toBackfill: true, reported: false, unfinished: false },
};

/** The states with a meaning, as the list of an SQL `IN`. */
export function statesSql(meaning: keyof StateMeaning): string {
  const states = Object.entries(STATE_MEANINGS).filter(([, means]) => means[meaning]);
  return `(${states.map(([state]) => `'${state}'`).join(", ")})`;
}

/** The state of a record a reader has whole. */
export function stateOfRecord(record: {
  verification?: VerificationSummary;
  unreadable?: readonly string[];
}): StoredVerificationState {
  if (record.unreadable?.includes("verification")) return "unreadable";
  const { verification } = record;
  return verificationState(verification ? { kind: "value", value: verification } : { kind: "absent" });
}

/** The state a screen shows, and the mark where nobody can read one. */
export function shownState(state: StoredVerificationState): {
  verification: SessionVerificationFilter;
  marks: Unreadable<"verification">;
} {
  return state === "unreadable"
    ? { verification: "not_supplied", marks: { unreadable: ["verification"] } }
    : { verification: state, marks: {} };
}

/** The same as the fields of a record. */
export function shownVerification(
  state: StoredVerificationState,
): { verification: SessionVerificationFilter } & Unreadable<"verification"> {
  const { verification, marks } = shownState(state);
  return { verification, ...marks };
}

/** The recorded status behind the state a screen shows, where a pass with gaps is `partial`. */
export function recordedState(shown: SessionVerificationFilter): RecordedVerification {
  return shown === "partial" ? markedVerification("passed", true) : markedVerification(shown, false);
}
