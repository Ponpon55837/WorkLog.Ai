import { describe, expect, it } from "vitest";
import { ID_RULE } from "../../apps/mcp/src/agent-form.js";
import {
  toSessionMetadataReceipt,
  toSessionSummaryReceipt,
  toSessionTitleReceipt,
  toSessionWorkSummaryReceipt,
} from "../../apps/mcp/src/session-update-receipt.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { refusal } from "../../packages/storage/src/policy-helper.js";

type MetadataResult = ReturnType<WorkIntelligenceStore["updateSessionMetadata"]>;
type Session = Extract<MetadataResult, { outcome: "updated" }>["session"];

const WORK_SUMMARY = {
  outcomes: ["Fictional outcome."],
  scope: ["Fictional scope."],
  decisions: ["Fictional decision."],
  verification: ["Fictional check."],
  nextSteps: [],
};

const SESSION: Session = {
  id: "session-update-receipt-1",
  projectId: "project-update-receipt",
  idempotencyKey: "update-receipt-key",
  title: "Fictional stored title",
  summary: "Fictional stored summary.",
  workSummary: WORK_SUMMARY,
  status: "finalized",
  executionStatus: "completed",
  completedAt: "2026-06-01T09:00:00.000Z",
  createdAt: "2026-06-01T09:00:00.000Z",
  updatedAt: "2026-06-02T09:00:00.000Z",
  changedFiles: ["src/ledger.ts", "src/panel.ts"],
  changedFilesProvenance: [],
  changedFileChanges: [],
  verification: { status: "failed", summary: "Fictional checks failed." },
};

const AROUND = {};
const RECEIPT_SESSION = {
  id: SESSION.id,
  executionStatus: "completed",
  completedAt: SESSION.completedAt,
  updatedAt: SESSION.updatedAt,
  verificationStatus: "failed",
  changedFilesCount: 2,
};

const NO_REDACTIONS = { total: 0, byKind: {} };
const ONE_REDACTION = { total: 1, byKind: { github_token: 1 } };

describe("Session update receipts", () => {
  it("a metadata update that completed a start record says why no HEAD was stored, as a finalize receipt does (#706 M-4)", () => {
    const receipt = toSessionMetadataReceipt(
      {},
      { outcome: "updated", session: SESSION, redactions: NO_REDACTIONS, gitOmitted: "multiple_worktrees" },
      AROUND,
    );
    expect(receipt.gitOmitted).toBe("multiple_worktrees");
  });

  it("omits executionStatus and adds a completion hint while verification is in_progress", () => {
    const inProgress: Session = { ...SESSION, verification: { status: "in_progress" } };
    const receipt = toSessionMetadataReceipt(
      {},
      { outcome: "updated", session: inProgress, redactions: NO_REDACTIONS },
      AROUND,
    );
    expect(receipt.session).not.toHaveProperty("executionStatus");
    expect(receipt.hint).toContain("same idempotencyKey");
  });

  it("answers a metadata update with identity, counts, and codes, and says when the stored list differs", () => {
    const result: MetadataResult = { outcome: "updated", session: SESSION, redactions: NO_REDACTIONS };
    expect(toSessionMetadataReceipt({ changedFiles: SESSION.changedFiles }, result, AROUND)).toEqual({
      outcome: "updated",
      session: RECEIPT_SESSION,
    });

    const merged = toSessionMetadataReceipt(
      { changedFiles: ["src/panel.ts"] },
      {
        ...result,
        session: {
          ...SESSION,
          startedAt: "2026-06-01T08:00:00.000Z",
          voided: { at: "2026-06-03T09:00:00.000Z", reason: "Test" },
        },
        redactions: ONE_REDACTION,
        timestampWarnings: ["startedAt was not applied."],
        timestampWarningCodes: ["started_after_completed"],
      },
      AROUND,
    );
    expect(merged).toEqual({
      outcome: "updated",
      session: {
        ...RECEIPT_SESSION,
        startedAt: "2026-06-01T08:00:00.000Z",
        voidedAt: "2026-06-03T09:00:00.000Z",
        changedFilesDiffer: true,
      },
      redactions: ONE_REDACTION,
      timestampWarnings: ["started_after_completed"],
      notes: { items: [{ code: "voided", say: expect.stringContaining("no list shows it") }] },
    });
  });

  it("counts the changed files without a status in a metadata receipt", () => {
    const receipt = toSessionMetadataReceipt(
      { changedFiles: ["src/ledger.ts", "src/panel.ts"] },
      {
        outcome: "updated",
        session: SESSION,
        changedFileChangesFollowUp: {
          required: true,
          sessionId: SESSION.id,
          missingPaths: ["src/panel.ts"],
          missingCount: 1,
          message: "Fictional long storage message.",
        },
      },
      AROUND,
    );
    expect(receipt.changedFileChangesFollowUp).toEqual({ code: "change_status_missing", missingCount: 1 });
  });

  it("says the summary was masked only when the text stored is not the one sent, on a first answer and a replay alike", () => {
    const updated = {
      outcome: "summary_updated" as const,
      duplicate: false,
      session: SESSION,
      idempotencyKey: "summary-key",
      mode: "replace" as const,
      previousSummary: "Fictional earlier summary.",
      appliedSummary: "Fictional stored summary.",
      maskedRequest: "Fictional stored summary.",
    };
    const plain = { outcome: "summary_updated", duplicate: false, session: RECEIPT_SESSION };
    expect(toSessionSummaryReceipt({ summary: "Fictional stored summary." }, updated, AROUND)).toEqual(plain);
    expect(
      toSessionSummaryReceipt(
        { summary: "Fictional follow-up." },
        {
          ...updated,
          mode: "append",
          appliedSummary: "Fictional earlier summary.\n\nFictional follow-up.",
          maskedRequest: "Fictional follow-up.",
        },
        AROUND,
      ),
    ).toEqual(plain);
    const masked = {
      ...updated,
      appliedSummary: "Fictional summary with [REDACTED].",
      maskedRequest: "Fictional summary with [REDACTED].",
      redactions: ONE_REDACTION,
    };
    const first = toSessionSummaryReceipt({ summary: "Fictional summary with sk-secret." }, masked, AROUND);
    expect(first).toEqual({ ...plain, masked: true, redactions: ONE_REDACTION });
    // A replay after a later write: the field holds another text, and the receipt says the same of this request.
    const replay = toSessionSummaryReceipt(
      { summary: "Fictional summary with sk-secret." },
      { ...masked, duplicate: true, appliedSummary: "Fictional later text." },
      AROUND,
    );
    expect(replay).toEqual({ ...first, duplicate: true });
    // An append is compared by the text appended, not by the whole field.
    expect(
      toSessionSummaryReceipt(
        { summary: "Fictional follow-up with sk-secret." },
        {
          ...updated,
          mode: "append",
          appliedSummary: "Fictional earlier summary.\n\nFictional follow-up with [REDACTED].",
          maskedRequest: "Fictional follow-up with [REDACTED].",
        },
        AROUND,
      ),
    ).toMatchObject({ masked: true });
  });

  it("keeps the previous title and returns the stored title only when it differs", () => {
    const updated = {
      outcome: "title_updated" as const,
      duplicate: false,
      session: SESSION,
      previousTitle: "Fictional misleading title",
    };
    expect(toSessionTitleReceipt({ title: SESSION.title }, updated, AROUND)).toEqual({
      outcome: "title_updated",
      duplicate: false,
      previousTitle: "Fictional misleading title",
      session: RECEIPT_SESSION,
    });
    expect(
      toSessionTitleReceipt(
        { title: "Fictional title with sk-secret" },
        { ...updated, redactions: ONE_REDACTION },
        AROUND,
      ),
    ).toMatchObject({ title: SESSION.title, redactions: ONE_REDACTION });
  });

  it("names the places of the workSummary items that are not stored as sent", () => {
    const updated = {
      outcome: "work_summary_updated" as const,
      duplicate: false,
      session: SESSION,
      idempotencyKey: "work-summary-key",
      mode: "patch" as const,
      previousWorkSummary: { ...WORK_SUMMARY, outcomes: [] },
      appliedWorkSummary: WORK_SUMMARY,
      maskedRequest: { outcomes: ["Fictional outcome."], decisions: ["Fictional decision."] },
    };
    const plain = { outcome: "work_summary_updated", duplicate: false, session: RECEIPT_SESSION };
    expect(
      toSessionWorkSummaryReceipt(
        {
          workSummary: {
            outcomes: ["Fictional outcome."],
            decisions: [{ text: "Fictional decision." }],
          },
        },
        updated,
        AROUND,
      ),
    ).toEqual(plain);
    // Nothing of this request was masked, so its replay names nothing either, though a later write changed a section.
    expect(
      toSessionWorkSummaryReceipt(
        { workSummary: { outcomes: ["Fictional outcome."] } },
        {
          ...updated,
          duplicate: true,
          appliedWorkSummary: { ...WORK_SUMMARY, outcomes: ["Fictional later outcome."] },
        },
        AROUND,
      ),
    ).toEqual({ ...plain, duplicate: true });
    const request = {
      workSummary: {
        outcomes: ["Fictional first outcome.", "Fictional outcome with sk-secret."],
        scope: ["Fictional scope."],
      },
    };
    const masked = {
      ...updated,
      maskedRequest: {
        outcomes: ["Fictional first outcome.", "Fictional outcome with [REDACTED]."],
        scope: ["Fictional scope."],
      },
      redactions: ONE_REDACTION,
    };
    const first = { ...plain, masked: { outcomes: [1] }, redactions: ONE_REDACTION };
    expect(toSessionWorkSummaryReceipt(request, masked, AROUND)).toEqual(first);
    // A replay after a later write says the same of this request, whatever the sections hold now.
    expect(
      toSessionWorkSummaryReceipt(
        request,
        {
          ...masked,
          duplicate: true,
          appliedWorkSummary: { ...WORK_SUMMARY, outcomes: ["Fictional later outcome."] },
        },
        AROUND,
      ),
    ).toEqual({ ...first, duplicate: true });
  });

  it("names the nextSteps items that look transient by category and place", () => {
    const receipt = toSessionWorkSummaryReceipt(
      { workSummary: { nextSteps: ["CI 執行中"] } },
      {
        outcome: "work_summary_updated",
        duplicate: false,
        session: SESSION,
        idempotencyKey: "work-summary-warning-key",
        mode: "patch",
        appliedWorkSummary: { ...WORK_SUMMARY, nextSteps: ["CI 執行中"] },
        maskedRequest: { nextSteps: ["CI 執行中"] },
        nextStepsWarnings: { items: [{ index: 0, category: "ci_running" }], message: "Fictional warning." },
      },
      AROUND,
    );
    expect(receipt).toMatchObject({ nextStepsWarnings: { ci_running: [0] } });
  });

  it("answers every other outcome with its own codes, without the ids, key or sentence", () => {
    const skipped = refusal({ projectStatus: "paused", reason: "Paused." }, { sessionId: "s" });
    const notFound = { outcome: "not_found" as const, sessionId: "s" };
    const conflict = {
      outcome: "summary_update_idempotency_conflict" as const,
      sessionId: "s",
      idempotencyKey: "k",
      cause: "content_differs" as const,
      reason: "Different payload.",
    };
    const workConflict = { ...conflict, outcome: "work_summary_update_idempotency_conflict" as const };
    expect(toSessionMetadataReceipt({ changedFiles: [] }, skipped, AROUND)).toEqual({
      outcome: "skipped",
      projectStatus: "paused",
    });
    expect(toSessionSummaryReceipt({ summary: "x" }, conflict, AROUND)).toEqual({
      outcome: "summary_update_idempotency_conflict",
      cause: "content_differs",
    });
    expect(toSessionTitleReceipt({ title: "x" }, notFound, AROUND)).toEqual({ outcome: "not_found", idRule: ID_RULE });
    expect(toSessionWorkSummaryReceipt({ workSummary: {} }, workConflict, AROUND)).toEqual({
      outcome: "work_summary_update_idempotency_conflict",
      cause: "content_differs",
    });
  });
});
