import { describe, expect, it } from "vitest";
import { toFinalizeReceipt } from "../../apps/mcp/src/finalize-receipt.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { refusal } from "../../packages/storage/src/policy-helper.js";

type FinalizeResult = ReturnType<WorkIntelligenceStore["finalizeSession"]>;
type Finalized = Extract<FinalizeResult, { outcome: "finalized" }>;

const SESSION: Finalized["session"] = {
  id: "session-receipt-1",
  projectId: "project-receipt",
  idempotencyKey: "receipt-key",
  title: "Fictional submitted title",
  summary: "Fictional submitted summary.",
  workSummary: { outcomes: ["Fictional outcome."], scope: [], decisions: [], verification: [], nextSteps: [] },
  status: "finalized",
  executionStatus: "completed",
  startedAt: "2026-06-01T08:00:00.000Z",
  completedAt: "2026-06-01T09:00:00.000Z",
  createdAt: "2026-06-01T09:00:00.000Z",
  updatedAt: "2026-06-01T09:00:00.000Z",
  commitSha: "0123456789abcdef0123456789abcdef01234567",
  checkout: "main",
  gitBranch: "feature/fictional",
  changedFiles: ["src/ledger.ts"],
  changedFilesProvenance: [],
  changedFileChanges: [],
  verification: { status: "passed", summary: "Fictional checks passed." },
};

function finalized(overrides: Partial<Finalized> = {}): Finalized {
  return {
    outcome: "finalized",
    duplicate: false,
    session: SESSION,
    redactions: { total: 0, byKind: {} },
    resolvedOutstandingItemIds: [],
    supersededOutstandingItemIds: [],
    ...overrides,
  };
}

describe("finalize receipt", () => {
  it("passes the verification gaps hint through to the receipt without echoing the gaps", () => {
    const session = { ...SESSION, verification: { status: "passed" as const, gaps: ["Fictional gap."] } };
    const receipt = toFinalizeReceipt(
      { changedFiles: ["src/ledger.ts"], startedAt: SESSION.startedAt, git: { branch: "feature/fictional" } },
      finalized({ session, verificationGapsHint: "Fictional gaps hint." }),
    ) as { next?: string[]; session: Record<string, unknown> };

    // The hint is a code: recorded gaps with an empty nextSteps (see also the other code, below).
    expect(receipt.next).toEqual(["gaps_without_next_steps"]);
    expect(receipt).not.toHaveProperty("verificationGapsHint");
    expect(JSON.stringify(receipt)).not.toContain("Fictional gap.");
    expect(JSON.stringify(receipt)).not.toContain("Fictional gaps hint.");
  });

  it("says that the handoff was masked whole, and nothing when it was not", () => {
    const request = { changedFiles: ["src/ledger.ts"], startedAt: SESSION.startedAt };
    expect(toFinalizeReceipt(request, finalized({ handoffMaskedWhole: true }))).toMatchObject({
      notes: { items: [{ code: "handoff_masked_whole" }] },
    });
    expect(toFinalizeReceipt(request, finalized())).not.toHaveProperty("notes");
  });

  it("names the two verification-gap cases by two codes, each with one action", () => {
    const passed = { ...SESSION, verification: { status: "passed" as const, summary: "Fictional summary." } };
    const missing = toFinalizeReceipt(
      { changedFiles: ["src/ledger.ts"], startedAt: SESSION.startedAt },
      finalized({ session: passed, verificationGapsHint: "Fictional hint." }),
    ) as { next?: string[] };
    expect(missing.next).toEqual(["verification_gaps_missing"]);
  });

  it("reports identity, times, and counts without echoing the submitted record", () => {
    const receipt = toFinalizeReceipt(
      { changedFiles: ["src/ledger.ts"], startedAt: SESSION.startedAt, git: { branch: "feature/fictional" } },
      finalized(),
    );
    expect(receipt).toEqual({
      outcome: "finalized",
      duplicate: false,
      session: {
        id: SESSION.id,
        executionStatus: "completed",
        completedAt: SESSION.completedAt,
        updatedAt: SESSION.updatedAt,
        verificationStatus: "passed",
        changedFilesCount: 1,
        checkout: "main",
        // A full object id is shown whether or not the request carried git (the record's HEAD, never an echo).
        commitSha: SESSION.commitSha,
      },
    });
  });

  it("omits executionStatus and adds a completion code while verification is in_progress", () => {
    const open = finalized({ session: { ...SESSION, verification: { status: "in_progress" } } });
    const receipt = toFinalizeReceipt({ changedFiles: [], verification: { status: "in_progress" } }, open) as {
      session: Record<string, unknown>;
      next?: string[];
    };
    // A completion sent again to a record set back to in progress is not asked to complete it once more.
    expect(toFinalizeReceipt({ changedFiles: [], verification: { status: "passed" } }, open)).not.toHaveProperty(
      "next",
    );
    expect(receipt.session).not.toHaveProperty("executionStatus");
    expect(receipt.session).toMatchObject({ verificationStatus: "in_progress" });
    expect(receipt.next).toEqual(["complete_start_record"]);
    expect(receipt).not.toHaveProperty("hint");
    expect(toFinalizeReceipt({ changedFiles: [] }, finalized())).not.toHaveProperty("next");
  });

  it("reports what the server derived: stored-file difference, HEAD, start time, masking, and pointers", () => {
    const receipt = toFinalizeReceipt(
      { changedFiles: ["./src/ledger.ts", "src/baseline.ts"], resolvedOutstandingItemIds: ["item-missing"] },
      finalized({
        redactions: { total: 2, byKind: { github_token: 2 } },
        supersededOutstandingItemIds: ["item-recovered"],
        knowledgeToReview: [{ id: "knowledge-1", title: "Fictional rule", path: "src/ledger.ts" }],
        relatedOutstandingItems: {
          items: [
            {
              id: "item-1",
              sourceSessionId: "session-source",
              sourceSessionTitle: "Fictional source",
              sourceSessionCompletedAt: "2026-05-01T09:00:00.000Z",
              text: "Fictional follow-up.",
            },
          ],
          total: 1,
          omitted: 0,
          completeness: { state: "complete" },
        },
      }),
    );
    expect(receipt).toMatchObject({
      session: {
        startedAt: SESSION.startedAt,
        // The stored list differs from the one sent: a flag and the stored count, not the paths.
        changedFilesCount: 1,
        changedFilesDiffer: true,
        commitSha: SESSION.commitSha,
      },
      counts: { redacted: 2 },
      // Closed ids are not listed (work_list_outstanding_items); a pointer is an id and its source.
      knowledgeToReview: { items: [{ id: "knowledge-1" }] },
      related: { items: [{ id: "item-1", sourceSessionId: "session-source" }] },
    });
    expect(receipt).not.toHaveProperty("resolvedOutstandingItemIds");
    expect(receipt).not.toHaveProperty("supersededOutstandingItemIds");
    expect(JSON.stringify(receipt)).not.toContain("src/ledger.ts");
    expect(JSON.stringify(receipt)).not.toContain("feature/fictional");
    expect(JSON.stringify(receipt)).not.toContain("Fictional follow-up.");
    expect(JSON.stringify(receipt)).not.toContain("Fictional submitted");
    expect(JSON.stringify(receipt)).not.toContain("sourceSessionTitle");
  });

  it("counts what nextSteps closed as not_needed and omits the count when nothing was closed", () => {
    const nextStepsRewrite = { notNeededIds: ["item-2"], message: "Fictional rewrite message." };
    const receipt = toFinalizeReceipt({ changedFiles: [] }, finalized({ nextStepsRewrite }));
    expect(receipt).toMatchObject({ counts: { notNeeded: 1 } });
    expect(receipt).not.toHaveProperty("nextStepsRewrite");
    expect(JSON.stringify(receipt)).not.toContain("item-2");
    expect(toFinalizeReceipt({ changedFiles: [] }, finalized())).not.toHaveProperty("counts");
  });

  it("keeps possibleDuplicateOf on related pointers", () => {
    const item = {
      id: "item-1",
      sourceSessionId: "session-source",
      sourceSessionTitle: "Fictional source",
      sourceSessionCompletedAt: "2026-05-01T09:00:00.000Z",
      text: "Fictional follow-up #7.",
    };
    const receipt = toFinalizeReceipt(
      { changedFiles: [] },
      finalized({
        relatedOutstandingItems: {
          items: [
            { ...item, possibleDuplicateOf: 0 },
            { ...item, id: "item-2" },
          ],
          total: 2,
          omitted: 0,
          completeness: { state: "complete" },
          hint: "stored hint",
        },
      }),
    ) as { related: { items: Array<Record<string, unknown>> } };
    expect(receipt.related.items[0]).toMatchObject({ id: "item-1", possibleDuplicateOf: 0 });
    expect(receipt.related.items[1]).not.toHaveProperty("possibleDuplicateOf");
    // How to close a duplicate is the tool description's (possibleDuplicateOf, supersededOutstandingItemIds), not text here.
    expect(receipt).not.toHaveProperty("relatedOutstandingItems");
  });

  it("labels a start the server filled in and omits the source for a reported one", () => {
    const observed = toFinalizeReceipt({ changedFiles: [] }, finalized({ startedAtSource: "server_observed" }));
    const events = toFinalizeReceipt({ changedFiles: [] }, finalized({ startedAtSource: "events" }));
    const reported = toFinalizeReceipt(
      { changedFiles: [], startedAt: SESSION.startedAt },
      finalized({ startedAtSource: "reported" }),
    );

    expect(observed).toMatchObject({
      session: { startedAt: SESSION.startedAt, startedAtSource: "server_observed" },
    });
    expect(events).toMatchObject({ session: { startedAtSource: "events" } });
    expect(JSON.stringify(reported)).not.toContain("startedAtSource");
    expect(observed).not.toHaveProperty("startedAtSource");
    expect(observed).not.toHaveProperty("startedAtFollowUp");
  });

  it("asks for evidence (a code) only when no start was stored and the request had no completedAt", () => {
    const noStart = { ...SESSION, startedAt: undefined };
    const missing = toFinalizeReceipt({ changedFiles: [] }, finalized({ session: noStart })) as {
      next?: string[];
    };
    const backfill = toFinalizeReceipt(
      { changedFiles: [], completedAt: "2026-05-01T09:00:00.000Z" },
      finalized({ session: noStart }),
    );

    // The call is the tool description's, one line for the code; "never estimate" is the field's own.
    expect(missing.next).toEqual(["started_at_missing"]);
    expect(missing).not.toHaveProperty("startedAtFollowUp");
    expect(missing).not.toHaveProperty("suggestedCall");
    expect(backfill).not.toHaveProperty("next");
  });

  it("gives other outcomes their own bounded form, without the store's text", () => {
    const skipped: FinalizeResult = refusal(
      { projectStatus: "unregistered", reason: "Not tracked." },
      { projectRoot: "/fictional" },
    );
    expect(toFinalizeReceipt({}, skipped)).toEqual({ outcome: "skipped", projectStatus: "unregistered" });
    expect(toFinalizeReceipt({}, skipped, { matchingProjects: 2 })).toEqual({
      outcome: "skipped",
      projectStatus: "unregistered",
      matchingProjects: 2,
    });
  });

  it("counts the paths without a change status, in one code and no call", () => {
    const followUp = {
      required: true as const,
      sessionId: SESSION.id,
      missingPaths: ["src/ledger.ts"],
      missingCount: 1,
      message: "Fictional long storage message.",
    };
    const unstated = toFinalizeReceipt(
      { changedFiles: ["src/ledger.ts"], startedAt: SESSION.startedAt },
      finalized({ changedFileChangesFollowUp: followUp }),
    ) as Record<string, unknown>;
    expect(unstated.next).toEqual(["change_status_missing"]);
    expect(unstated.counts).toEqual({ changeStatusMissing: 1 });
    expect(unstated).not.toHaveProperty("changedFileChangesFollowUp");
    expect(unstated).not.toHaveProperty("suggestedCall");
    expect(JSON.stringify(unstated)).not.toContain("src/ledger.ts");

    const filled = toFinalizeReceipt(
      { changedFiles: ["src/ledger.ts", "src/panel.ts"], startedAt: SESSION.startedAt },
      finalized({
        changedFileChangesFollowUp: followUp,
        changedFileChangesSource: { serverObservedGit: 1 },
      }),
    ) as Record<string, unknown>;
    expect(filled.counts).toEqual({ changeStatusMissing: 1, serverObservedChanges: 1 });
    expect(filled).not.toHaveProperty("changedFileChangesSource");

    // Both reminders at once are two codes, in the order the tool description lists them.
    const both = toFinalizeReceipt(
      { changedFiles: ["src/ledger.ts"] },
      finalized({ session: { ...SESSION, startedAt: undefined }, changedFileChangesFollowUp: followUp }),
    ) as Record<string, unknown>;
    expect(both.next).toEqual(["started_at_missing", "change_status_missing"]);
  });

  it("lists unreported Knowledge by id, and counts what it left out", () => {
    const items = [
      { id: "knowledge-b", title: "Fictional rule b" },
      { id: "knowledge-c", title: "Fictional rule c" },
    ];
    const listed = toFinalizeReceipt(
      { changedFiles: [], startedAt: SESSION.startedAt },
      finalized({ knowledgeFeedback: { applied: 1, contradicted: 0 }, unreportedKnowledge: { items, total: 2 } }),
    ) as Record<string, unknown>;
    expect(listed).not.toHaveProperty("knowledgeFeedback");
    // Titles and the sentence about reporting are not in the receipt: the ids are the pointers.
    expect(listed.unreportedKnowledge).toEqual({ items: [{ id: "knowledge-b" }, { id: "knowledge-c" }] });
    expect(JSON.stringify(listed)).not.toContain("Fictional rule");

    const capped = toFinalizeReceipt(
      { changedFiles: [], startedAt: SESSION.startedAt },
      finalized({ unreportedKnowledge: { items, total: 7 } }),
    );
    expect(capped).toMatchObject({
      unreportedKnowledge: { items: [{ id: "knowledge-b" }, { id: "knowledge-c" }], omitted: 5 },
    });

    const none = toFinalizeReceipt({ changedFiles: [], startedAt: SESSION.startedAt }, finalized());
    expect(none).not.toHaveProperty("unreportedKnowledge");
    expect(none).not.toHaveProperty("knowledgeFeedback");
  });

  it("passes the transient nextSteps flags through as indexes and categories, without the sentence", () => {
    const nextStepsWarnings = {
      items: [{ index: 1, category: "not_pushed" as const }],
      message: "Fictional warning.",
    };
    const receipt = toFinalizeReceipt({ changedFiles: [] }, finalized({ nextStepsWarnings }));
    expect(receipt).toMatchObject({ nextStepsFlags: { items: [{ index: 1, category: "not_pushed" }] } });
    expect(JSON.stringify(receipt)).not.toContain("Fictional warning.");
  });
});
