import { afterEach, describe, expect, it, vi } from "vitest";
import {
  activityQuerySchema,
  databaseBackupFileNameSchema,
  resolveOutstandingItemsInputSchema,
  timelineQuerySchema,
  updateProjectInputSchema,
  reportQuerySchema,
  searchQuerySchema,
  saveKnowledgePageInputSchema,
  updateKnowledgePageInputSchema,
  saveKnowledgePageInputSchemaBase,
  knowledgePageContextQuerySchema,
  staticFileRequestPathSchema,
  reportExportQuerySchema,
  createReportSynthesisRequestInputSchema,
  reportSynthesisRequestQuerySchema,
  finalizeSessionInputSchema,
  updateSessionVerificationInputSchema,
  verificationSchema,
  graphQuerySchema,
  insightAvailabilitySchema,
  insightEvaluationSchema,
  insightProviderDescriptorSchema,
  insightQuestionSchema,
  mcpCreateMetadataBackfillRequestInputSchema,
  mcpCreateReportSynthesisRequestInputSchema,
  mcpFinalizeSessionInputSchema,
  mcpKnowledgeQuerySchema,
  knowledgeQuerySchema,
  mcpListSessionsInputSchema,
  metadataBackfillApplyInputSchema,
  projectStatusQuerySchema,
  contextQuerySchema,
  decideKnowledgeCandidateInputSchema,
  knowledgeCandidateContextQuerySchema,
  submitKnowledgeCandidatesInputSchema,
  recallQuerySchema,
  setEvidenceVoidInputSchema,
  setSessionVoidInputSchema,
  sessionDetailQuerySchema,
  sessionsQuerySchema,
  updateKnowledgeInputSchema,
  batchUpdateOutstandingItemStatusInputSchema,
  webOutstandingItemListQuerySchema,
  updateSessionMetadataInputSchema,
  updateSessionWorkSummaryInputSchema,
  KNOWLEDGE_ITEMS_PAGE_LIMIT,
  SESSION_DIGESTS_PAGE_LIMIT,
} from "../../packages/schema/src/index.js";

const validFinalizeInput = {
  projectRoot: "C:/tracked/project",
  idempotencyKey: "session-1",
  title: "完成工作",
  summary: "完成一項工作",
  changedFiles: [],
  verification: { status: "not_run" as const },
};

const validStructuredWorkSummary = {
  outcomes: ["完成明確授權的工作紀錄流程。"],
  scope: ["更新 MCP contract 與 SQLite session schema。"],
  decisions: ["保留 Git commit 與工作完成狀態解耦。"],
  verification: ["已執行 schema 與 storage tests。"],
  nextSteps: ["由 Claude 進行複檢。"],
};

describe("schema input boundaries", () => {
  it("accepts explicit in-progress verification without treating arbitrary states as valid", () => {
    for (const status of ["passed", "failed", "in_progress", "not_run"]) {
      expect(
        finalizeSessionInputSchema.safeParse({
          ...validFinalizeInput,
          workSummary: validStructuredWorkSummary,
          verification: { status },
        }).success,
      ).toBe(true);
    }
    for (const status of ["not_supplied", "running", "__proto__", "<script>"]) {
      expect(
        finalizeSessionInputSchema.safeParse({
          ...validFinalizeInput,
          workSummary: validStructuredWorkSummary,
          verification: { status },
        }).success,
      ).toBe(false);
    }
  });
  describe("verification gaps", () => {
    const finalizeWith = (verification: unknown) =>
      finalizeSessionInputSchema.safeParse({
        ...validFinalizeInput,
        workSummary: validStructuredWorkSummary,
        verification,
      });

    it("accepts gaps with passed or failed and keeps omitted and empty lists distinct", () => {
      for (const status of ["passed", "failed"]) {
        expect(verificationSchema.parse({ status, gaps: ["  Windows 未測  "] })).toEqual({
          status,
          gaps: ["Windows 未測"],
        });
      }
      expect(verificationSchema.parse({ status: "passed", gaps: [] })).toEqual({ status: "passed", gaps: [] });
      expect(verificationSchema.parse({ status: "passed" })).not.toHaveProperty("gaps");
      expect(finalizeWith({ status: "passed", summary: "ok", gaps: ["實機未測"] }).success).toBe(true);
    });

    it("accepts gaps with in_progress or not_run, so no status has to be misreported to keep them", () => {
      for (const status of ["in_progress", "not_run"]) {
        expect(finalizeWith({ status, gaps: ["x"] }).success).toBe(true);
        expect(verificationSchema.parse({ status, gaps: [] })).toEqual({ status, gaps: [] });
      }
    });

    it("bounds the item count, item length, and blank items", () => {
      const gaps = (count: number) => Array.from({ length: count }, (_, index) => `gap ${index}`);
      expect(verificationSchema.safeParse({ status: "passed", gaps: gaps(10) }).success).toBe(true);
      expect(verificationSchema.safeParse({ status: "passed", gaps: gaps(11) }).success).toBe(false);
      expect(verificationSchema.safeParse({ status: "passed", gaps: ["a".repeat(300)] }).success).toBe(true);
      expect(verificationSchema.safeParse({ status: "passed", gaps: ["a".repeat(301)] }).success).toBe(false);
      expect(verificationSchema.safeParse({ status: "passed", gaps: [""] }).success).toBe(false);
      expect(verificationSchema.safeParse({ status: "passed", gaps: ["   "] }).success).toBe(false);
      expect(verificationSchema.safeParse({ status: "passed", gaps: [1] }).success).toBe(false);
    });

    it("applies the same rules to the verification update and metadata inputs", () => {
      for (const status of ["passed", "not_run"]) {
        const input = { sessionId: "s1", verification: { status, gaps: ["x"] } };
        expect(updateSessionVerificationInputSchema.safeParse(input).success).toBe(true);
        expect(updateSessionMetadataInputSchema.safeParse(input).success).toBe(true);
      }
    });
  });

  it("validates root-relative static file request paths", () => {
    expect(staticFileRequestPathSchema.safeParse("/assets/app-12345678.js").success).toBe(true);
    expect(staticFileRequestPathSchema.safeParse("assets/app-12345678.js").success).toBe(false);
    expect(staticFileRequestPathSchema.safeParse(`/${"a".repeat(4_096)}`).success).toBe(false);
  });

  it("mirrors the frozen InsightProvider contracts", () => {
    expect(
      insightProviderDescriptorSchema.safeParse({
        id: "jev",
        execution: "external",
        model: "jev-default",
      }).success,
    ).toBe(true);
    expect(insightAvailabilitySchema.safeParse("policy_denied").success).toBe(true);
    expect(insightAvailabilitySchema.safeParse("denied").success).toBe(false);
    expect(
      insightQuestionSchema.safeParse({
        type: "noul",
        instructions: "Is this meaningful?",
      }).success,
    ).toBe(true);
    expect(
      insightQuestionSchema.safeParse({
        type: "null",
        instructions: "Is this meaningful?",
      }).success,
    ).toBe(false);
    expect(
      insightEvaluationSchema.safeParse({
        provider: "jev",
        model: "jev-default",
        results: { impact: { value: 0.8, confidence: 0.9 } },
        latencyMs: 120,
        evaluatedAt: "2026-09-22T00:00:00.000Z",
      }).success,
    ).toBe(true);
  });

  it("requires stable work summary sections at the MCP boundary", () => {
    expect(mcpFinalizeSessionInputSchema.safeParse(validFinalizeInput).success).toBe(false);
    expect(
      mcpFinalizeSessionInputSchema.safeParse({
        ...validFinalizeInput,
        workSummary: validStructuredWorkSummary,
      }).success,
    ).toBe(true);
  });

  it("validates finalized workSummary replace and patch semantics", () => {
    const replace = updateSessionWorkSummaryInputSchema.safeParse({
      sessionId: "session-1",
      idempotencyKey: "work-summary-update-1",
      mode: "replace",
      workSummary: validStructuredWorkSummary,
    });
    expect(replace.success).toBe(true);

    const patch = updateSessionWorkSummaryInputSchema.safeParse({
      sessionId: "session-1",
      idempotencyKey: "work-summary-update-2",
      mode: "patch",
      workSummary: { nextSteps: [] },
    });
    expect(patch.success).toBe(true);
    expect(
      updateSessionWorkSummaryInputSchema.safeParse({
        sessionId: "session-1",
        idempotencyKey: "work-summary-update-3",
        mode: "replace",
        workSummary: { nextSteps: [] },
      }).success,
    ).toBe(false);
    expect(
      updateSessionWorkSummaryInputSchema.safeParse({
        sessionId: "session-1",
        idempotencyKey: "work-summary-update-4",
        mode: "patch",
        workSummary: {},
      }).success,
    ).toBe(false);
  });

  it("keeps the REST/store schema backward compatible for legacy finalize callers", () => {
    expect(finalizeSessionInputSchema.safeParse(validFinalizeInput).success).toBe(true);
  });

  it("validates superseded outstanding item IDs for REST/store and MCP finalize inputs", () => {
    const ids = Array.from({ length: 200 }, (_, index) => `outstanding-${index}`);
    const rest = finalizeSessionInputSchema.safeParse({
      ...validFinalizeInput,
      resolvedOutstandingItemIds: ["shared-item"],
      supersededOutstandingItemIds: [" shared-item ", ...ids.slice(1)],
    });
    expect(rest.success).toBe(true);
    expect(rest.success && rest.data.supersededOutstandingItemIds?.[0]).toBe("shared-item");

    const mcp = mcpFinalizeSessionInputSchema.safeParse({
      ...validFinalizeInput,
      workSummary: validStructuredWorkSummary,
      supersededOutstandingItemIds: ids,
    });
    expect(mcp.success).toBe(true);
    expect(
      finalizeSessionInputSchema.safeParse({
        ...validFinalizeInput,
        supersededOutstandingItemIds: Array.from({ length: 201 }, (_, index) => `outstanding-${index}`),
      }).success,
    ).toBe(false);
    expect(
      finalizeSessionInputSchema.safeParse({
        ...validFinalizeInput,
        supersededOutstandingItemIds: ["   "],
      }).success,
    ).toBe(false);
    expect(
      finalizeSessionInputSchema.safeParse({
        ...validFinalizeInput,
        supersededOutstandingItemIds: ["x".repeat(201)],
      }).success,
    ).toBe(false);
  });

  it("stores work timestamps as UTC, accepts offsets, and rejects times after the server clock", () => {
    const withOffset = finalizeSessionInputSchema.safeParse({
      ...validFinalizeInput,
      startedAt: "2026-09-27T09:10:00+08:00",
      completedAt: "2026-09-27T09:52:48+08:00",
    });
    expect(withOffset.success && withOffset.data).toMatchObject({
      startedAt: "2026-09-27T01:10:00.000Z",
      completedAt: "2026-09-27T01:52:48.000Z",
    });

    const future = new Date(Date.now() + 8 * 3_600_000).toISOString();
    const rejected = finalizeSessionInputSchema.safeParse({ ...validFinalizeInput, completedAt: future });
    expect(rejected.success).toBe(false);
    const message = rejected.success ? "" : (rejected.error.issues[0]?.message ?? "");
    expect(message).toContain("after the server time");
    expect(message).toContain("Omit completedAt");

    const withinSkew = new Date(Date.now() + 60_000).toISOString();
    expect(finalizeSessionInputSchema.safeParse({ ...validFinalizeInput, completedAt: withinSkew }).success).toBe(true);
    expect(
      finalizeSessionInputSchema.safeParse({
        ...validFinalizeInput,
        events: [{ type: "execution", summary: "Future event.", occurredAt: future }],
      }).success,
    ).toBe(false);
    expect(
      updateSessionMetadataInputSchema.safeParse({ sessionId: "session-1", changedFiles: [], completedAt: future })
        .success,
    ).toBe(false);
  });

  it("accepts completedAtNow alone and rejects it together with completedAt", () => {
    expect(updateSessionMetadataInputSchema.safeParse({ sessionId: "session-1", completedAtNow: true }).success).toBe(
      true,
    );
    expect(updateSessionMetadataInputSchema.safeParse({ sessionId: "session-1", completedAtNow: false }).success).toBe(
      false,
    );
    const both = updateSessionMetadataInputSchema.safeParse({
      sessionId: "session-1",
      completedAtNow: true,
      completedAt: "2020-01-01T00:00:00.000Z",
    });
    expect(both.success).toBe(false);
    expect(both.error?.issues[0]?.message).toContain("mutually exclusive");
    expect(
      metadataBackfillApplyInputSchema.safeParse({
        updates: [{ sessionId: "session-1", completedAtNow: true, completedAt: "2020-01-01T00:00:00.000Z" }],
      }).success,
    ).toBe(false);
  });

  it("takes Knowledge feedback on a metadata update but not in a metadata backfill", () => {
    const update = updateSessionMetadataInputSchema.safeParse({
      sessionId: "session-1",
      appliedKnowledgeIds: [" knowledge-1 "],
      contradictedKnowledgeIds: ["knowledge-2"],
    });
    expect(update.success && update.data).toMatchObject({
      appliedKnowledgeIds: ["knowledge-1"],
      contradictedKnowledgeIds: ["knowledge-2"],
    });
    const tooMany = Array.from({ length: 31 }, (_, index) => `knowledge-${index}`);
    expect(updateSessionMetadataInputSchema.safeParse({ sessionId: "s", appliedKnowledgeIds: tooMany }).success).toBe(
      false,
    );
    expect(updateSessionMetadataInputSchema.safeParse({ sessionId: "s", contradictedKnowledgeIds: [""] }).success).toBe(
      false,
    );
    const backfill = metadataBackfillApplyInputSchema.safeParse({
      updates: [{ sessionId: "session-1", appliedKnowledgeIds: ["knowledge-1"] }],
    });
    expect(backfill.success && backfill.data.updates[0]).not.toHaveProperty("appliedKnowledgeIds");
  });

  it("accepts an optional changed-file baseline when finalizing", () => {
    expect(
      finalizeSessionInputSchema.safeParse({
        ...validFinalizeInput,
        baselineChangedFiles: ["src/pre-existing.ts"],
      }).success,
    ).toBe(true);
  });

  it("accepts an optional list of re-edited baseline files and caps it at 200", () => {
    expect(
      finalizeSessionInputSchema.safeParse({
        ...validFinalizeInput,
        baselineChangedFiles: ["src/pre-existing.ts"],
        baselineReEditedFiles: ["src/pre-existing.ts"],
      }).success,
    ).toBe(true);
    expect(
      finalizeSessionInputSchema.safeParse({
        ...validFinalizeInput,
        baselineReEditedFiles: Array.from({ length: 201 }, (_, index) => `src/file-${index}.ts`),
      }).success,
    ).toBe(false);
  });

  it("rejects more than 200 changed files in finalize", () => {
    const result = finalizeSessionInputSchema.safeParse({
      ...validFinalizeInput,
      changedFiles: Array.from({ length: 201 }, (_, index) => `src/file-${index}.ts`),
    });

    expect(result.success).toBe(false);
  });

  it("rejects more than 200 baseline changed files in finalize", () => {
    const result = finalizeSessionInputSchema.safeParse({
      ...validFinalizeInput,
      baselineChangedFiles: Array.from({ length: 201 }, (_, index) => `src/file-${index}.ts`),
    });

    expect(result.success).toBe(false);
  });

  it("rejects more than 200 changed files in metadata updates", () => {
    const result = updateSessionMetadataInputSchema.safeParse({
      sessionId: "session-1",
      changedFiles: Array.from({ length: 201 }, (_, index) => `src/file-${index}.ts`),
    });

    expect(result.success).toBe(false);
  });

  it("rejects more than 200 changed-file provenance entries in finalize", () => {
    const result = finalizeSessionInputSchema.safeParse({
      ...validFinalizeInput,
      changedFilesProvenance: Array.from({ length: 201 }, (_, index) => ({
        path: `src/file-${index}.ts`,
        sources: ["agent"],
      })),
    });

    expect(result.success).toBe(false);
  });

  it("rejects more than 200 changed-file lifecycle entries in finalize", () => {
    const result = finalizeSessionInputSchema.safeParse({
      ...validFinalizeInput,
      changedFileChanges: Array.from({ length: 201 }, (_, index) => ({
        path: `src/file-${index}.ts`,
        status: "modified",
      })),
    });

    expect(result.success).toBe(false);
  });

  it("rejects more than 200 changed-file provenance entries in metadata updates", () => {
    const result = updateSessionMetadataInputSchema.safeParse({
      sessionId: "session-1",
      changedFiles: [],
      changedFilesProvenance: Array.from({ length: 201 }, (_, index) => ({
        path: `src/file-${index}.ts`,
        sources: ["agent"],
      })),
    });

    expect(result.success).toBe(false);
  });

  it("rejects more than 200 changed-file lifecycle entries in metadata updates", () => {
    const result = updateSessionMetadataInputSchema.safeParse({
      sessionId: "session-1",
      changedFiles: [],
      changedFileChanges: Array.from({ length: 201 }, (_, index) => ({
        path: `src/file-${index}.ts`,
        status: "modified",
      })),
    });

    expect(result.success).toBe(false);
  });

  it("rejects more than 100 metadata backfill updates", () => {
    const result = metadataBackfillApplyInputSchema.safeParse({
      updates: Array.from({ length: 101 }, (_, index) => ({
        sessionId: `session-${index}`,
        changedFiles: [],
      })),
    });

    expect(result.success).toBe(false);
  });

  it("requires previousPath when a changed file is renamed", () => {
    expect(
      finalizeSessionInputSchema.safeParse({
        ...validFinalizeInput,
        changedFileChanges: [{ path: "src/new.ts", status: "renamed" }],
      }).success,
    ).toBe(false);
    expect(
      finalizeSessionInputSchema.safeParse({
        ...validFinalizeInput,
        changedFileChanges: [{ path: "src/new.ts", status: "renamed", previousPath: "src/old.ts" }],
      }).success,
    ).toBe(true);
  });

  it("rejects reversed session date ranges", () => {
    expect(sessionsQuerySchema.safeParse({ from: "2026-09-22", to: "2026-09-21" }).success).toBe(false);
    expect(sessionsQuerySchema.safeParse({ from: "2026-09-21", to: "2026-09-22" }).success).toBe(true);
  });

  it("validates strict outstanding-item batch requests and calendar-date filters", () => {
    expect(
      batchUpdateOutstandingItemStatusInputSchema.safeParse({ itemIds: ["item-1"], status: "completed" }).success,
    ).toBe(true);
    expect(
      batchUpdateOutstandingItemStatusInputSchema.safeParse({
        itemIds: Array.from({ length: 100 }, (_, index) => `item-${index}`),
        status: "not_needed",
        expectedStatus: "pending",
      }).success,
    ).toBe(true);
    expect(batchUpdateOutstandingItemStatusInputSchema.safeParse({ itemIds: [], status: "completed" }).success).toBe(
      false,
    );
    expect(
      batchUpdateOutstandingItemStatusInputSchema.safeParse({
        itemIds: ["item-1", "item-1"],
        status: "completed",
      }).success,
    ).toBe(false);
    expect(
      batchUpdateOutstandingItemStatusInputSchema.safeParse({
        itemIds: Array.from({ length: 101 }, (_, index) => `item-${index}`),
        status: "completed",
      }).success,
    ).toBe(false);
    expect(
      batchUpdateOutstandingItemStatusInputSchema.safeParse({
        itemIds: ["item-1"],
        status: "completed",
        unexpected: true,
      }).success,
    ).toBe(false);

    expect(webOutstandingItemListQuerySchema.safeParse({ from: "2026-09-01", to: "2026-09-30" }).success).toBe(true);
    expect(webOutstandingItemListQuerySchema.safeParse({ from: "2026-02-30" }).success).toBe(false);
    expect(webOutstandingItemListQuerySchema.safeParse({ from: "2026-9-01" }).success).toBe(false);
    expect(webOutstandingItemListQuerySchema.safeParse({ from: "2026-09-30", to: "2026-09-01" }).success).toBe(false);
  });

  it("accepts bounded graph cursor pages and rejects oversized pages", () => {
    expect(graphQuerySchema.safeParse({ pageSize: 500, cursor: "cursor-1" }).success).toBe(true);
    expect(graphQuerySchema.safeParse({ pageSize: 501 }).success).toBe(false);
  });

  it("requires at least one Knowledge field when updating", () => {
    expect(
      updateKnowledgeInputSchema.safeParse({
        projectRoot: "C:/tracked/project",
        knowledgeId: "knowledge-1",
      }).success,
    ).toBe(false);
    expect(
      updateKnowledgeInputSchema.safeParse({
        projectRoot: "C:/tracked/project",
        knowledgeId: "knowledge-1",
        title: "Updated title",
      }).success,
    ).toBe(true);
  });
});

describe("MCP-only input schemas", () => {
  it("offers the compact Knowledge view to Agents only, with the full view as the default", () => {
    expect(mcpKnowledgeQuerySchema.parse({}).view).toBeUndefined();
    expect(mcpKnowledgeQuerySchema.parse({ view: "compact" }).view).toBe("compact");
    expect(mcpKnowledgeQuerySchema.parse({ view: "full" }).view).toBe("full");
    expect(mcpKnowledgeQuerySchema.safeParse({ view: "summary" }).success).toBe(false);
    expect(knowledgeQuerySchema.parse({ view: "compact" })).not.toHaveProperty("view");
  });

  it("reads Agent Knowledge by cursor only, with limit capped at the lightest-item page", () => {
    expect(mcpKnowledgeQuerySchema.safeParse({ page: 2 }).success).toBe(false);
    expect(mcpKnowledgeQuerySchema.safeParse({ pageSize: 5 }).success).toBe(false);
    expect(mcpKnowledgeQuerySchema.safeParse({ limit: KNOWLEDGE_ITEMS_PAGE_LIMIT }).success).toBe(true);
    expect(mcpKnowledgeQuerySchema.safeParse({ limit: KNOWLEDGE_ITEMS_PAGE_LIMIT + 1 }).success).toBe(false);
    // The REST query keeps its page numbers.
    expect(knowledgeQuerySchema.parse({ page: 2, pageSize: 5 })).toMatchObject({ page: 2, pageSize: 5 });
  });

  it("requires a projectRoot for project status and defaults raw snapshots off", () => {
    expect(projectStatusQuerySchema.safeParse({}).success).toBe(false);
    expect(projectStatusQuerySchema.safeParse({ projectRoot: "C:/tracked/project" }).success).toBe(true);
    expect(sessionDetailQuerySchema.parse({ sessionId: "session-1" })).toEqual({
      sessionId: "session-1",
      includeRawSnapshots: false,
    });
  });

  it("bounds the MCP session list and rejects reversed date ranges", () => {
    expect(mcpListSessionsInputSchema.parse({})).toEqual({ voided: "exclude" });
    expect(mcpListSessionsInputSchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(mcpListSessionsInputSchema.safeParse({ limit: SESSION_DIGESTS_PAGE_LIMIT }).success).toBe(true);
    expect(mcpListSessionsInputSchema.safeParse({ limit: SESSION_DIGESTS_PAGE_LIMIT + 1 }).success).toBe(false);
    // Cursor only: the page-number keys are unknown keys now.
    expect(mcpListSessionsInputSchema.safeParse({ page: 2 }).success).toBe(false);
    expect(mcpListSessionsInputSchema.safeParse({ pageSize: 5 }).success).toBe(false);
    expect(mcpListSessionsInputSchema.safeParse({ from: "2026-09-01", to: "2026-09-30" }).success).toBe(true);
    const reversed = mcpListSessionsInputSchema.safeParse({ from: "2026-09-30", to: "2026-09-01" });
    expect(reversed.success).toBe(false);
    expect(reversed.error?.issues[0]?.path).toEqual(["to"]);
  });

  it("accepts a projectRoot scope for Agent-created requests", () => {
    expect(
      mcpCreateReportSynthesisRequestInputSchema.parse({ projectRoot: "C:/tracked/project", period: "month" }),
    ).toMatchObject({ projectRoot: "C:/tracked/project", period: "month" });
    expect(mcpCreateReportSynthesisRequestInputSchema.parse({})).toMatchObject({ period: "week" });
    expect(mcpCreateMetadataBackfillRequestInputSchema.safeParse({ projectRoot: "" }).success).toBe(false);
    expect(mcpCreateMetadataBackfillRequestInputSchema.safeParse({ projectId: "project-1" }).success).toBe(true);
  });

  it("requires q or paths for recall and bounds context focus", () => {
    expect(recallQuerySchema.safeParse({ q: "cache" }).success).toBe(true);
    expect(recallQuerySchema.safeParse({ paths: ["src/a.ts"] }).success).toBe(true);
    expect(recallQuerySchema.safeParse({ projectRoot: "/tmp/p" }).success).toBe(false);
    expect(recallQuerySchema.safeParse({ q: "x", limit: 31 }).success).toBe(false);
    expect(contextQuerySchema.safeParse({ task: "fix", paths: ["src/a.ts"] }).success).toBe(true);
    expect(contextQuerySchema.safeParse({ paths: Array.from({ length: 21 }, () => "a.ts") }).success).toBe(false);
    expect(
      contextQuerySchema.safeParse({ task: "fix", linkedSessionIds: [" s1 ", "s2"] }).data?.linkedSessionIds,
    ).toEqual(["s1", "s2"]);
    expect(contextQuerySchema.safeParse({ linkedSessionIds: ["s1", "s1"] }).success).toBe(false);
    expect(
      contextQuerySchema.safeParse({ linkedSessionIds: Array.from({ length: 21 }, (_, index) => `s${index}`) }).success,
    ).toBe(false);
  });

  it("requires a reason to void but not to restore", () => {
    expect(setSessionVoidInputSchema.safeParse({ sessionId: "s1" }).success).toBe(false);
    expect(setSessionVoidInputSchema.parse({ sessionId: "s1", reason: "test" })).toMatchObject({ voided: true });
    expect(setSessionVoidInputSchema.safeParse({ sessionId: "s1", voided: false }).success).toBe(true);
    expect(setEvidenceVoidInputSchema.safeParse({ evidenceId: "e1", voided: true }).success).toBe(false);
    expect(setEvidenceVoidInputSchema.safeParse({ evidenceId: "e1", voided: false }).success).toBe(true);
    expect(sessionsQuerySchema.parse({}).voided).toBe("exclude");
    expect(sessionsQuerySchema.safeParse({ voided: "all" }).success).toBe(false);
  });

  it("validates Knowledge candidate requests, submissions, and decisions", () => {
    expect(knowledgeCandidateContextQuerySchema.safeParse({}).success).toBe(false);
    expect(knowledgeCandidateContextQuerySchema.safeParse({ projectRoot: "/tmp/p" }).success).toBe(true);
    const candidate = { sourceSessionId: "s1", kind: "gotcha", title: "T", body: "B", rationale: "R" };
    expect(submitKnowledgeCandidatesInputSchema.safeParse({ requestId: "r1", candidates: [candidate] }).success).toBe(
      true,
    );
    expect(
      submitKnowledgeCandidatesInputSchema.safeParse({ requestId: "r1", candidates: [{ ...candidate, rationale: "" }] })
        .success,
    ).toBe(false);
    expect(decideKnowledgeCandidateInputSchema.safeParse({ candidateId: "c1", decision: "maybe" }).success).toBe(false);
  });
});

describe("custom report ranges", () => {
  it("accepts an ordered from/to pair of up to 366 days", () => {
    expect(reportQuerySchema.safeParse({ from: "2030-01-01", to: "2030-01-14" }).success).toBe(true);
    expect(reportQuerySchema.safeParse({ from: "2030-01-01", to: "2031-01-01" }).success).toBe(true);
    expect(reportExportQuerySchema.safeParse({ from: "2030-01-01", to: "2030-01-01", format: "json" }).success).toBe(
      true,
    );
  });

  it("rejects a lone bound, a reversed range, and a range longer than 366 days", () => {
    expect(reportQuerySchema.safeParse({ from: "2030-01-01" }).success).toBe(false);
    expect(reportQuerySchema.safeParse({ from: "2030-01-14", to: "2030-01-01" }).success).toBe(false);
    expect(reportQuerySchema.safeParse({ from: "2030-01-01", to: "2031-01-02" }).success).toBe(false);
    expect(reportExportQuerySchema.safeParse({ to: "2030-01-01" }).success).toBe(false);
  });

  it("accepts custom synthesis requests and filters only for a valid exact range", () => {
    expect(
      createReportSynthesisRequestInputSchema.parse({
        period: "custom",
        from: "2030-01-01",
        to: "2030-01-14",
      }),
    ).toMatchObject({ period: "custom", from: "2030-01-01", to: "2030-01-14" });
    expect(
      mcpCreateReportSynthesisRequestInputSchema.parse({
        projectRoot: "/tracked/project",
        period: "custom",
        from: "2030-01-01",
        to: "2030-01-14",
      }),
    ).toMatchObject({ projectRoot: "/tracked/project", period: "custom" });
    expect(createReportSynthesisRequestInputSchema.safeParse({ period: "custom" }).success).toBe(false);
    expect(createReportSynthesisRequestInputSchema.safeParse({ period: "custom", from: "2030-01-01" }).success).toBe(
      false,
    );
    expect(
      createReportSynthesisRequestInputSchema.safeParse({
        period: "custom",
        from: "2030-01-14",
        to: "2030-01-01",
      }).success,
    ).toBe(false);
    expect(
      reportSynthesisRequestQuerySchema.safeParse({ period: "custom", from: "2030-01-01", to: "2030-01-14" }).success,
    ).toBe(true);
    expect(reportSynthesisRequestQuerySchema.safeParse({ period: "custom", from: "2030-01-01" }).success).toBe(false);
  });
});

describe("Knowledge page schemas", () => {
  const base = { projectRoot: "/tmp/apiary", slug: "pitfalls", idempotencyKey: "page-1" };

  it("accepts a review-only read alone and rejects it with query or headings", () => {
    const read = { projectRoot: "/tmp/apiary", slug: "pitfalls" };
    expect(knowledgePageContextQuerySchema.safeParse({ ...read, reviewOnly: true }).success).toBe(true);
    expect(knowledgePageContextQuerySchema.safeParse({ ...read, reviewOnly: false, query: "frost" }).success).toBe(
      true,
    );
    for (const focus of [{ query: "frost" }, { headings: ["Winter care"] }]) {
      const parsed = knowledgePageContextQuerySchema.safeParse({ ...read, reviewOnly: true, ...focus });
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues[0]).toMatchObject({ path: ["reviewOnly"] });
    }
  });

  it("accepts a Knowledge page read's cursor alone only", () => {
    const read = { projectRoot: "/workspace/orchard", slug: "architecture", cursor: "kpr3.abc" };
    expect(knowledgePageContextQuerySchema.safeParse(read).success).toBe(true);
    for (const other of [
      { query: "hive" },
      { headings: ["Hive"] },
      { reviewOnly: true },
      { sessionsSeenIn: "kpr3.a" },
    ]) {
      expect(knowledgePageContextQuerySchema.safeParse({ ...read, ...other }).success).toBe(false);
    }
  });

  it("accepts sessionsSeenIn as a bounded string, with or without reviewOnly", () => {
    const read = { projectRoot: "/tmp/apiary", slug: "pitfalls" };
    expect(knowledgePageContextQuerySchema.safeParse({ ...read, sessionsSeenIn: "kpr1.abc" }).success).toBe(true);
    expect(
      knowledgePageContextQuerySchema.safeParse({ ...read, reviewOnly: true, sessionsSeenIn: "kpr1.abc" }).success,
    ).toBe(true);
    expect(knowledgePageContextQuerySchema.safeParse({ ...read, sessionsSeenIn: "x".repeat(1_001) }).success).toBe(
      false,
    );
    expect(knowledgePageContextQuerySchema.safeParse({ ...read, sessionsSeenIn: 7 }).success).toBe(false);
  });

  it("requires cited Sessions unless a section says 資料不足", () => {
    const cited = { heading: "Build", content: "Build shared first.", sourceSessionIds: ["session-1"] };
    const insufficient = { heading: "Deploy", content: "資料不足", sourceSessionIds: [] };
    expect(saveKnowledgePageInputSchema.safeParse({ ...base, sections: [cited, insufficient] }).success).toBe(true);
    expect(
      saveKnowledgePageInputSchema.safeParse({ ...base, sections: [{ ...cited, sourceSessionIds: [] }] }).success,
    ).toBe(false);
    expect(saveKnowledgePageInputSchema.safeParse({ ...base, slug: "Pitfalls!", sections: [cited] }).success).toBe(
      false,
    );
  });

  it("bounds a page to 12 sections and 8,000 characters", () => {
    const section = (content: string) => ({ heading: "H", content, sourceSessionIds: ["session-1"] });
    expect(
      saveKnowledgePageInputSchema.safeParse({ ...base, sections: Array.from({ length: 13 }, () => section("x")) })
        .success,
    ).toBe(false);
    expect(
      saveKnowledgePageInputSchema.safeParse({
        ...base,
        sections: [section("x".repeat(4_000)), section("y".repeat(4_000))],
      }).success,
    ).toBe(true);
    expect(
      saveKnowledgePageInputSchema.safeParse({
        ...base,
        sections: [section("x".repeat(4_000)), section("y".repeat(4_000)), section("z")],
      }).success,
    ).toBe(false);
  });

  it("points a page over its limits to a custom page", () => {
    const section = (content: string) => ({ heading: "H", content, sourceSessionIds: ["session-1"] });
    const messages = (sections: unknown[]) => {
      const parsed = saveKnowledgePageInputSchema.safeParse({ ...base, sections });
      return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
    };
    expect(messages(Array.from({ length: 13 }, () => section("x")))).toEqual([
      "A page holds at most 12 sections; move sections to a custom page instead of merging them.",
    ]);
    expect(messages([section("x".repeat(4_000)), section("y".repeat(4_000)), section("z")])).toEqual([
      "A page holds at most 8,000 characters of section content; move sections to a custom page instead of shortening them.",
    ]);
  });

  it("accepts up to 200 source ids per section from an Agent and keeps 20 for the Web editor", () => {
    const sources = (count: number) => Array.from({ length: count }, (_, index) => `session-${index}`);
    const section = (count: number) => ({
      heading: "Build",
      content: "Build shared first.",
      sourceSessionIds: sources(count),
    });
    expect(saveKnowledgePageInputSchema.safeParse({ ...base, sections: [section(200)] }).success).toBe(true);
    expect(saveKnowledgePageInputSchema.safeParse({ ...base, sections: [section(201)] }).success).toBe(false);
    expect(
      saveKnowledgePageInputSchema.safeParse({ ...base, reviewToken: "kpr1.token", upsertSections: [section(200)] })
        .success,
    ).toBe(true);
    expect(updateKnowledgePageInputSchema.safeParse({ pageId: "page-1", sections: [section(20)] }).success).toBe(true);
    expect(updateKnowledgePageInputSchema.safeParse({ pageId: "page-1", sections: [section(21)] }).success).toBe(false);
  });

  describe("section updates", () => {
    const section = (heading: string) => ({ heading, content: "Build shared first.", sourceSessionIds: ["session-1"] });
    const update = { ...base, reviewToken: "kpr1.token" };
    const issuePaths = (input: unknown) => {
      const result = saveKnowledgePageInputSchema.safeParse(input);
      return result.success ? [] : result.error.issues.map((issue) => issue.path.join("."));
    };

    it("accepts checkedThroughSessionId with a section update only", () => {
      const checked = { checkedThroughSessionId: "session-9" };
      expect(
        saveKnowledgePageInputSchema.safeParse({ ...update, upsertSections: [section("Build")], ...checked }).success,
      ).toBe(true);
      expect(issuePaths({ ...base, sections: [section("Build")], ...checked })).toEqual(["checkedThroughSessionId"]);
      expect(
        saveKnowledgePageInputSchema.safeParse({ ...update, removeHeadings: ["Deploy"], checkedThroughSessionId: "" })
          .success,
      ).toBe(false);
    });

    it("accepts upsertSections, removeHeadings, or both with a reviewToken", () => {
      expect(saveKnowledgePageInputSchema.safeParse({ ...update, upsertSections: [section("Build")] }).success).toBe(
        true,
      );
      expect(saveKnowledgePageInputSchema.safeParse({ ...update, removeHeadings: ["Deploy"] }).success).toBe(true);
      expect(
        saveKnowledgePageInputSchema.safeParse({
          ...update,
          upsertSections: [section("Build")],
          removeHeadings: ["Deploy"],
        }).success,
      ).toBe(true);
    });

    it("needs exactly one of sections or a section update, and a reviewToken for the update", () => {
      expect(issuePaths({ ...update, sections: [section("Build")], removeHeadings: ["Deploy"] })).toEqual(["sections"]);
      expect(issuePaths(update)).toEqual(["upsertSections"]);
      expect(issuePaths({ ...base, removeHeadings: ["Deploy"] })).toEqual(["reviewToken"]);
      expect(saveKnowledgePageInputSchema.safeParse({ ...base, sections: [section("Build")] }).success).toBe(true);
    });

    it("rejects headings repeated within a list or present in both, ignoring case", () => {
      expect(issuePaths({ ...update, upsertSections: [section("Build"), section("build")] })).toEqual([
        "upsertSections.1.heading",
      ]);
      expect(issuePaths({ ...update, removeHeadings: ["Deploy", "deploy"] })).toEqual(["removeHeadings.1"]);
      expect(issuePaths({ ...update, upsertSections: [section("Build")], removeHeadings: ["BUILD"] })).toEqual([
        "removeHeadings.0",
      ]);
    });

    it("bounds each list to 1 to 12 entries and checks the merged page's size at runtime", () => {
      const headings = (count: number) => Array.from({ length: count }, (_, index) => `Heading ${index}`);
      expect(issuePaths({ ...update, removeHeadings: [] })).toContain("removeHeadings");
      expect(issuePaths({ ...update, removeHeadings: headings(13) })).toContain("removeHeadings");
      expect(issuePaths({ ...update, upsertSections: headings(13).map(section) })).toContain("upsertSections");
      expect(
        saveKnowledgePageInputSchema.safeParse({
          ...update,
          upsertSections: [4_000, 4_000, 1].map((length, index) => ({
            ...section(`Heading ${index}`),
            content: "x".repeat(length),
          })),
        }).success,
      ).toBe(true);
    });

    it("exposes the unrefined object schema for the advertised shape", () => {
      expect(Object.keys(saveKnowledgePageInputSchemaBase.shape)).toEqual([
        "projectRoot",
        "slug",
        "idempotencyKey",
        "sections",
        "upsertSections",
        "removeHeadings",
        "reviewToken",
        "checkedThroughSessionId",
      ]);
    });
  });
});

describe("recall date ranges", () => {
  it("accepts calendar dates in order and rejects reversed or malformed ranges", () => {
    expect(recallQuerySchema.safeParse({ q: "valve", from: "2031-06-01", to: "2031-06-30" }).success).toBe(true);
    expect(recallQuerySchema.safeParse({ q: "valve", from: "2031-07-01", to: "2031-06-30" }).success).toBe(false);
    expect(searchQuerySchema.safeParse({ q: "valve", from: "June" }).success).toBe(false);
    expect(searchQuerySchema.safeParse({ q: "valve", to: "2031-06-30" }).success).toBe(true);
  });
});

describe("activity ranges", () => {
  it("accepts an ordered range up to 400 days and rejects reversed, longer, or unknown input", () => {
    expect(activityQuerySchema.safeParse({ from: "2031-01-01", to: "2032-02-04" }).success).toBe(true);
    expect(activityQuerySchema.safeParse({ from: "2031-01-01", to: "2032-02-05" }).success).toBe(false);
    expect(activityQuerySchema.safeParse({ from: "2031-06-30", to: "2031-06-01" }).success).toBe(false);
    expect(activityQuerySchema.safeParse({ from: "2031-06-01" }).success).toBe(false);
    expect(activityQuerySchema.safeParse({ from: "2031-06-01", to: "2031-06-30", extra: 1 }).success).toBe(false);
  });
});

describe("outstanding item closing inputs", () => {
  it("resolves or supersedes at least one distinct item for a Session", () => {
    const sessionId = "session-1";
    expect(
      resolveOutstandingItemsInputSchema.safeParse({ sessionId, resolvedOutstandingItemIds: ["a", "b"] }).success,
    ).toBe(true);
    expect(
      resolveOutstandingItemsInputSchema.safeParse({ sessionId, supersededOutstandingItemIds: ["c"] }).success,
    ).toBe(true);
    expect(
      resolveOutstandingItemsInputSchema.safeParse({
        sessionId,
        resolvedOutstandingItemIds: ["a"],
        supersededOutstandingItemIds: ["c"],
      }).success,
    ).toBe(true);
    expect(resolveOutstandingItemsInputSchema.safeParse({ sessionId }).success).toBe(false);
    expect(resolveOutstandingItemsInputSchema.safeParse({ sessionId, resolvedOutstandingItemIds: [] }).success).toBe(
      false,
    );
    expect(
      resolveOutstandingItemsInputSchema.safeParse({ sessionId, resolvedOutstandingItemIds: ["a", "a"] }).success,
    ).toBe(false);
    expect(
      resolveOutstandingItemsInputSchema.safeParse({ sessionId, resolvedOutstandingItemIds: ["a"], extra: 1 }).success,
    ).toBe(false);
  });

  it("reads closedBy as a comma-separated list or an array, only for closed items", () => {
    const fromText = webOutstandingItemListQuerySchema.safeParse({
      status: "completed",
      closedBy: "later_session,user",
    });
    expect(fromText.success && fromText.data.closedBy).toEqual(["later_session", "user"]);
    const fromList = webOutstandingItemListQuerySchema.safeParse({
      status: "not_needed",
      closedBy: ["source_session"],
    });
    expect(fromList.success && fromList.data.closedBy).toEqual(["source_session"]);
    expect(webOutstandingItemListQuerySchema.safeParse({ status: "completed", closedBy: "someone_else" }).success).toBe(
      false,
    );
    expect(webOutstandingItemListQuerySchema.safeParse({ status: "completed", closedBy: "" }).success).toBe(false);
    expect(webOutstandingItemListQuerySchema.safeParse({ status: "pending", closedBy: "user" }).success).toBe(false);
    expect(webOutstandingItemListQuerySchema.safeParse({ status: "completed", closedBy: "user" }).success).toBe(true);
  });
});

describe("project and backup inputs", () => {
  it("accepts an https repository URL or an empty value and rejects credentials or other schemes", () => {
    expect(updateProjectInputSchema.safeParse({ repositoryUrl: "https://example.test/acme/widgets" }).success).toBe(
      true,
    );
    expect(updateProjectInputSchema.safeParse({ repositoryUrl: "" }).success).toBe(true);
    expect(updateProjectInputSchema.safeParse({ repositoryUrl: "https://user:token@example.test/acme" }).success).toBe(
      false,
    );
    expect(updateProjectInputSchema.safeParse({ repositoryUrl: "ssh://example.test/acme" }).success).toBe(false);
  });

  it("accepts a plain .sqlite backup name and rejects parent-directory sequences", () => {
    expect(databaseBackupFileNameSchema.safeParse("backup-2031-01-01.sqlite").success).toBe(true);
    expect(databaseBackupFileNameSchema.safeParse("backup..2031.sqlite").success).toBe(false);
    expect(databaseBackupFileNameSchema.safeParse("../backup.sqlite").success).toBe(false);
  });
});

describe("timeline ranges", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("fills a missing end from 30 days ending today and checks the filled range: in order, at most 366 days", () => {
    vi.useFakeTimers({ now: Date.parse("2031-06-15T12:00:00Z"), toFake: ["Date"] });
    const parse = (query: object) => timelineQuerySchema.safeParse({ timeZone: "UTC", ...query }).success;
    expect(parse({})).toBe(true);
    expect(parse({ from: "2031-01-01" })).toBe(true);
    expect(parse({ from: "2030-06-15" })).toBe(true);
    expect(parse({ from: "2030-06-14" })).toBe(false);
    expect(parse({ from: "2031-06-16" })).toBe(false);
    expect(parse({ to: "2031-01-01" })).toBe(true);
    expect(parse({ from: "2031-01-01", to: "2032-01-01" })).toBe(true);
    expect(parse({ from: "2031-01-01", to: "2032-01-02" })).toBe(false);
  });

  it("refuses a continued page without the range its first page resolved", () => {
    expect(timelineQuerySchema.safeParse({ cursor: "abc" }).success).toBe(false);
    expect(timelineQuerySchema.safeParse({ cursor: "abc", from: "2031-01-01", to: "2031-01-30" }).success).toBe(true);
  });

  it("takes the viewer's zone as an IANA name, never a fixed offset", () => {
    expect(timelineQuerySchema.safeParse({ timeZone: "Asia/Taipei" }).success).toBe(true);
    expect(timelineQuerySchema.safeParse({ timeZone: "UTC" }).success).toBe(true);
    expect(timelineQuerySchema.safeParse({ timeZone: "+08:00" }).success).toBe(false);
    expect(timelineQuerySchema.safeParse({ timeZone: "Mars/Base" }).success).toBe(false);
    expect(timelineQuerySchema.safeParse({ utcOffsetMinutes: 480 }).success).toBe(false);
  });
});
