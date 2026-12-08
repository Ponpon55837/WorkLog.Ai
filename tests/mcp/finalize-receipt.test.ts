import { describe, expect, it } from "vitest";
import { toFinalizeReceipt } from "../../apps/mcp/src/finalize-receipt.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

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
    ) as { verificationGapsHint?: string; session: Record<string, unknown> };

    expect(receipt.verificationGapsHint).toBe("Fictional gaps hint.");
    expect(JSON.stringify(receipt)).not.toContain("Fictional gap.");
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
      },
    });
  });

  it("omits executionStatus and adds a completion hint while verification is in_progress", () => {
    const receipt = toFinalizeReceipt(
      { changedFiles: [] },
      finalized({ session: { ...SESSION, verification: { status: "in_progress" } } }),
    ) as { session: Record<string, unknown>; hint?: string };
    expect(receipt.session).not.toHaveProperty("executionStatus");
    expect(receipt.session).toMatchObject({ verificationStatus: "in_progress" });
    expect(receipt.hint).toContain("same idempotencyKey");
    expect(toFinalizeReceipt({ changedFiles: [] }, finalized())).not.toHaveProperty("hint");
  });

  it("reports what the server derived: stored files, Git metadata, start time, masking, and transitions", () => {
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
        changedFiles: ["src/ledger.ts"],
        commitSha: SESSION.commitSha,
        gitBranch: SESSION.gitBranch,
      },
      redactions: { total: 2, byKind: { github_token: 2 } },
      resolvedOutstandingItemIds: [],
      supersededOutstandingItemIds: ["item-recovered"],
      knowledgeToReview: [{ id: "knowledge-1", path: "src/ledger.ts" }],
      relatedOutstandingItems: {
        items: [{ id: "item-1", sourceSessionId: "session-source", text: "Fictional follow-up." }],
        total: 1,
      },
    });
    expect(JSON.stringify(receipt)).not.toContain("Fictional submitted");
    expect(JSON.stringify(receipt)).not.toContain("sourceSessionTitle");
  });

  it("passes nextStepsRewrite through and omits it when nothing was closed", () => {
    const nextStepsRewrite = { notNeededIds: ["item-2"], message: "Fictional rewrite message." };
    expect(toFinalizeReceipt({ changedFiles: [] }, finalized({ nextStepsRewrite }))).toMatchObject({
      nextStepsRewrite,
    });
    expect(toFinalizeReceipt({ changedFiles: [] }, finalized())).not.toHaveProperty("nextStepsRewrite");
  });

  it("keeps possibleDuplicateOf on related items and tells the Agent how to close a duplicate", () => {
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
    ) as { relatedOutstandingItems: { items: Array<Record<string, unknown>>; hint: string } };
    expect(receipt.relatedOutstandingItems.items[0]).toMatchObject({ id: "item-1", possibleDuplicateOf: 0 });
    expect(receipt.relatedOutstandingItems.items[1]).not.toHaveProperty("possibleDuplicateOf");
    expect(receipt.relatedOutstandingItems.hint).toContain("supersededOutstandingItemIds");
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

  it("asks for evidence only when no start was stored and the request had no completedAt", () => {
    const noStart = { ...SESSION, startedAt: undefined };
    const missing = toFinalizeReceipt({ changedFiles: [] }, finalized({ session: noStart })) as Record<string, unknown>;
    const backfill = toFinalizeReceipt(
      { changedFiles: [], completedAt: "2026-05-01T09:00:00.000Z" },
      finalized({ session: noStart }),
    );

    expect(missing.startedAtFollowUp).toEqual(expect.stringContaining("Never estimate"));
    expect(missing.suggestedCall).toEqual({
      tool: "work_update_session_metadata",
      arguments: { sessionId: SESSION.id },
    });
    expect(String(missing.startedAtFollowUp).length).toBeLessThan(600);
    expect(backfill).not.toHaveProperty("startedAtFollowUp");
  });

  it("passes other outcomes through unchanged", () => {
    const skipped: FinalizeResult = {
      outcome: "skipped",
      projectRoot: "/fictional",
      projectStatus: "unregistered",
      reason: "Not tracked.",
    };
    expect(toFinalizeReceipt({}, skipped)).toBe(skipped);
  });

  it("compacts the change-status follow-up and merges it into one suggested call", () => {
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
    expect(unstated.changedFileChangesFollowUp).toEqual({
      required: true,
      missingCount: 1,
      message: expect.any(String),
    });
    expect(unstated.suggestedCall).toEqual({
      tool: "work_update_session_metadata",
      arguments: { sessionId: SESSION.id, changedFilesMode: "merge" },
    });

    const filled = toFinalizeReceipt(
      { changedFiles: ["src/ledger.ts", "src/panel.ts"], startedAt: SESSION.startedAt },
      finalized({
        changedFileChangesFollowUp: followUp,
        changedFileChangesSource: { serverObservedGit: 1 },
      }),
    ) as Record<string, unknown>;
    expect(filled.changedFileChangesFollowUp).toMatchObject({ missingPaths: ["src/ledger.ts"] });
    expect(filled.changedFileChangesSource).toEqual({ serverObservedGit: 1 });

    const both = toFinalizeReceipt(
      { changedFiles: ["src/ledger.ts"] },
      finalized({ session: { ...SESSION, startedAt: undefined }, changedFileChangesFollowUp: followUp }),
    ) as Record<string, unknown>;
    expect(both.startedAtFollowUp).toEqual(expect.any(String));
    expect(both.suggestedCall).toEqual({
      tool: "work_update_session_metadata",
      arguments: { sessionId: SESSION.id, changedFilesMode: "merge" },
    });
  });

  it("names unreported Knowledge with how to report it, and the total only when more were read", () => {
    const items = [
      { id: "knowledge-b", title: "Fictional rule b" },
      { id: "knowledge-c", title: "Fictional rule c" },
    ];
    const listed = toFinalizeReceipt(
      { changedFiles: [], startedAt: SESSION.startedAt },
      finalized({ knowledgeFeedback: { applied: 1, contradicted: 0 }, unreportedKnowledge: { items, total: 2 } }),
    ) as Record<string, unknown>;
    expect(listed.knowledgeFeedback).toEqual({ applied: 1, contradicted: 0 });
    expect(listed.unreportedKnowledge).toEqual({
      items,
      hint: expect.stringContaining("work_update_session_metadata"),
    });
    expect(String((listed.unreportedKnowledge as { hint: string }).hint)).toContain("appliedKnowledgeIds");
    expect(String((listed.unreportedKnowledge as { hint: string }).hint)).toContain("contradictedKnowledgeIds");

    const capped = toFinalizeReceipt(
      { changedFiles: [], startedAt: SESSION.startedAt },
      finalized({ unreportedKnowledge: { items, total: 7 } }),
    );
    expect(capped).toMatchObject({ unreportedKnowledge: { items, total: 7 } });

    const none = toFinalizeReceipt({ changedFiles: [], startedAt: SESSION.startedAt }, finalized());
    expect(none).not.toHaveProperty("unreportedKnowledge");
    expect(none).not.toHaveProperty("knowledgeFeedback");
  });

  it("passes the transient nextSteps warning through", () => {
    const nextStepsWarnings = {
      items: [{ index: 1, category: "not_pushed" as const }],
      message: "Fictional warning.",
    };
    expect(toFinalizeReceipt({ changedFiles: [] }, finalized({ nextStepsWarnings }))).toMatchObject({
      nextStepsWarnings,
    });
  });
});
