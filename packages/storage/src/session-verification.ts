import type {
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

/** partiallyVerified ⟺ passed ∧ gaps: a pass that names no gap, and every other status, gets no mark. */
export function markedVerification(status: ReportVerificationStatus, withGaps: boolean): RecordedVerification {
  return { verificationStatus: status, ...(status === "passed" && withGaps ? { partiallyVerified: true } : {}) };
}

export function recordedVerification(verification: VerificationSummary | undefined): RecordedVerification {
  return markedVerification(verification?.status ?? "not_supplied", listsGaps(verification));
}

/** What a row of `STORED_VERIFICATION_SQL` answers. */
export type StoredVerificationState = SessionVerificationFilter | "unreadable";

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
