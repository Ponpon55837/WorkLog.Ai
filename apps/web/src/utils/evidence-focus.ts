import type { EvidenceRecord, ReportEvidence } from "@work-intelligence/core";

/**
 * What a Session shows for the attachment a report selected. The attachment is found by its id alone, never by kind,
 * reference or summary, so two attachments with the same name and kind stay apart. A selected id the Session no longer
 * holds (removed, or not readable) is `missing`, and a voided one is `voided`: both are said out loud, never skipped.
 */
export type EvidenceFocusState =
  | { state: "none" }
  | { state: "shown"; index: number; item: EvidenceRecord }
  | { state: "voided"; index: number; item: EvidenceRecord; reason: string }
  | { state: "missing" };

export function evidenceFocusState(
  evidence: readonly EvidenceRecord[],
  evidenceId: string | null | undefined,
): EvidenceFocusState {
  if (!evidenceId) return { state: "none" };
  const index = evidence.findIndex((item) => item.id === evidenceId);
  const item = evidence[index];
  if (!item) return { state: "missing" };
  return item.voided ? { state: "voided", index, item, reason: item.voided.reason } : { state: "shown", index, item };
}

/** Where a report's evidence row opens: its Session, at the attachment itself when the row is one (its stable id). */
export function reportEvidenceTarget(evidence: ReportEvidence): { sessionId: string; evidenceId?: string } {
  return evidence.evidenceId
    ? { sessionId: evidence.sessionId, evidenceId: evidence.evidenceId }
    : { sessionId: evidence.sessionId };
}
