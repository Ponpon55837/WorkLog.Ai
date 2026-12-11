import { describe, expect, it } from "vitest";
import type { EvidenceRecord, ReportEvidence } from "../../../packages/core/src/index.js";
import { evidenceFocusState, reportEvidenceTarget } from "../../../apps/web/src/utils/evidence-focus.js";

function evidence(id: string, extra: Partial<EvidenceRecord> = {}): EvidenceRecord {
  // Two attachments with the same kind, reference and summary: only the id tells them apart.
  return {
    id,
    sessionId: "session-1",
    projectId: "project-1",
    kind: "test",
    reference: "artifacts/boundary.txt",
    summary: "Boundary check.",
    capturedAt: "2031-03-01T00:00:00.000Z",
    ...extra,
  };
}

describe("the attachment a report selected, in its Session", () => {
  const list = [evidence("evidence-before"), evidence("evidence-after")];

  it("is found by its id, so attachments with the same name and kind stay apart", () => {
    expect(evidenceFocusState(list, "evidence-before")).toMatchObject({ state: "shown", index: 0, item: list[0] });
    expect(evidenceFocusState(list, "evidence-after")).toMatchObject({ state: "shown", index: 1, item: list[1] });
  });

  it("says a voided attachment is voided, with its reason, and still points at it", () => {
    const voided = [
      list[0]!,
      evidence("evidence-after", { voided: { reason: "Wrong build.", at: "2031-03-02T00:00:00.000Z" } }),
    ];
    expect(evidenceFocusState(voided, "evidence-after")).toMatchObject({
      state: "voided",
      index: 1,
      reason: "Wrong build.",
    });
  });

  it("says an attachment the Session no longer holds is missing, and asks nothing without a selection", () => {
    expect(evidenceFocusState(list, "evidence-removed")).toEqual({ state: "missing" });
    expect(evidenceFocusState([], "evidence-removed")).toEqual({ state: "missing" });
    expect(evidenceFocusState(list, null)).toEqual({ state: "none" });
  });
});

describe("where a report's evidence row opens", () => {
  const row = (extra: Partial<ReportEvidence>): ReportEvidence => ({
    sessionId: "session-1",
    sessionTitle: "Boundary",
    kind: "attached",
    label: "Evidence · test",
    detail: "Boundary check.",
    ...extra,
  });

  it("names an attachment by its id, so two rows with the same label open two attachments", () => {
    expect(reportEvidenceTarget(row({ evidenceId: "evidence-before" }))).toEqual({
      sessionId: "session-1",
      evidenceId: "evidence-before",
    });
    expect(reportEvidenceTarget(row({ evidenceId: "evidence-after" }))).toEqual({
      sessionId: "session-1",
      evidenceId: "evidence-after",
    });
  });

  it("opens the Session alone for the other kinds of evidence", () => {
    expect(reportEvidenceTarget(row({ kind: "verification", label: "Verification Passed" }))).toEqual({
      sessionId: "session-1",
    });
  });
});
