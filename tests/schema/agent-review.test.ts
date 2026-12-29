import { describe, expect, it } from "vitest";
import {
  agentReviewContextQuerySchema,
  agentReviewedKnowledgeQuerySchema,
  agentReviewRequestQuerySchema,
  createAgentReviewRequestInputSchema,
  overturnAgentReviewInputSchema,
  requestAgentReviewInputSchema,
  sessionDecisionListQuerySchema,
  knowledgeCandidateListQuerySchema,
  outstandingCleanupContextQuerySchema,
  submitAgentReviewVerdictsInputSchema,
} from "../../packages/schema/src/index.js";

const decisionVerdict = {
  itemKind: "decision",
  itemId: "decision-1",
  seen: "s1",
  verdict: "confirm",
  reason: "Matches the diff.",
};
const candidateVerdict = {
  itemKind: "candidate",
  itemId: "candidate-1",
  seen: "s1",
  verdict: "accept",
  reason: "Quotes the fix.",
};
const knowledgeVerdict = {
  itemKind: "knowledge",
  itemId: "knowledge-1",
  seen: "s1",
  verdict: "confirm",
  reason: "Still true.",
};
const submission = (verdicts: unknown[], extra: Record<string, unknown> = {}) => ({
  requestId: "request-1",
  idempotencyKey: "submit-1",
  verdicts,
  ...extra,
});

describe("Agent review inputs", () => {
  it("accepts decision and candidate verdicts and trims the reason", () => {
    const parsed = submitAgentReviewVerdictsInputSchema.safeParse(
      submission([{ ...decisionVerdict, reason: "  Matches the diff.  " }, candidateVerdict]),
    );
    expect(parsed.success).toBe(true);
    expect(parsed.data?.verdicts[0]?.reason).toBe("Matches the diff.");
  });

  it("requires knowledge to promote, and only then", () => {
    const knowledge = { title: "Pin the base image", body: "Builds drift without a pin." };
    expect(
      submitAgentReviewVerdictsInputSchema.safeParse(submission([{ ...decisionVerdict, verdict: "promote" }])).success,
    ).toBe(false);
    expect(
      submitAgentReviewVerdictsInputSchema.safeParse(
        submission([{ ...decisionVerdict, verdict: "promote", knowledge }]),
      ).success,
    ).toBe(true);
    expect(
      submitAgentReviewVerdictsInputSchema.safeParse(submission([{ ...decisionVerdict, knowledge }])).success,
    ).toBe(false);
  });

  it("allows edits only when accepting a candidate", () => {
    const edits = { title: "A sharper title" };
    expect(submitAgentReviewVerdictsInputSchema.safeParse(submission([{ ...candidateVerdict, edits }])).success).toBe(
      true,
    );
    expect(
      submitAgentReviewVerdictsInputSchema.safeParse(submission([{ ...candidateVerdict, verdict: "reject", edits }]))
        .success,
    ).toBe(false);
  });

  it("rejects verdicts that mix kinds, unknown keys, missing reasons and repeated items", () => {
    for (const invalid of [
      submission([{ ...decisionVerdict, verdict: "accept" }]),
      submission([{ ...candidateVerdict, verdict: "promote" }]),
      submission([{ ...decisionVerdict, extra: true }]),
      submission([{ ...decisionVerdict, reason: "   " }]),
      submission([decisionVerdict, decisionVerdict]),
      submission([decisionVerdict], { surprise: true }),
      submission(Array.from({ length: 51 }, (_, index) => ({ ...decisionVerdict, itemId: `decision-${index}` }))),
    ]) {
      expect(submitAgentReviewVerdictsInputSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it("accepts the same id once per kind and an empty list only when completing", () => {
    expect(
      submitAgentReviewVerdictsInputSchema.safeParse(
        submission([decisionVerdict, { ...candidateVerdict, itemId: decisionVerdict.itemId }]),
      ).success,
    ).toBe(true);
    expect(submitAgentReviewVerdictsInputSchema.safeParse(submission([])).success).toBe(false);
    expect(submitAgentReviewVerdictsInputSchema.safeParse(submission([], { complete: true })).success).toBe(true);
  });

  it("validates the request, context, list and overturn inputs", () => {
    expect(requestAgentReviewInputSchema.safeParse({ projectRoot: "/tmp/orchard", idempotencyKey: "k" }).success).toBe(
      true,
    );
    expect(requestAgentReviewInputSchema.safeParse({ projectRoot: "", idempotencyKey: "k" }).success).toBe(false);
    expect(createAgentReviewRequestInputSchema.safeParse({ projectId: "project-1", idempotencyKey: "k" }).success).toBe(
      true,
    );
    expect(agentReviewContextQuerySchema.safeParse({}).success).toBe(false);
    expect(agentReviewContextQuerySchema.parse({ requestId: "request-1" })).toEqual({ requestId: "request-1" });
    expect(agentReviewContextQuerySchema.safeParse({ requestId: "request-1", cursor: "c".repeat(8) }).success).toBe(
      true,
    );
    // The page is cut by the answer budget: the page-number keys are gone, not ignored.
    expect(agentReviewContextQuerySchema.safeParse({ requestId: "request-1", page: 2 }).success).toBe(false);
    expect(agentReviewContextQuerySchema.safeParse({ requestId: "request-1", pageSize: 5 }).success).toBe(false);
    expect(outstandingCleanupContextQuerySchema.safeParse({ requestId: "r", cursor: "c".repeat(8) }).success).toBe(
      true,
    );
    for (const key of ["itemPage", "sessionPage", "itemPageSize", "sessionPageSize"]) {
      expect(outstandingCleanupContextQuerySchema.safeParse({ requestId: "r", [key]: 1 }).success, key).toBe(false);
    }
    expect(agentReviewRequestQuerySchema.parse({})).toMatchObject({ pageSize: 5 });
    expect(agentReviewRequestQuerySchema.safeParse({ status: "unknown" }).success).toBe(false);
    expect(
      overturnAgentReviewInputSchema.safeParse({
        projectRoot: "/tmp/orchard",
        itemKind: "decision",
        itemId: "d-1",
        expectedRequestId: "r-1",
      }).success,
    ).toBe(true);
    expect(
      overturnAgentReviewInputSchema.safeParse({ projectRoot: "/tmp/orchard", itemKind: "decision", itemId: "d-1" })
        .success,
    ).toBe(true);
    // The Knowledge list always names the request, and only the request says what to put back.
    expect(
      overturnAgentReviewInputSchema.safeParse({
        projectRoot: "/tmp/orchard",
        itemKind: "knowledge",
        itemId: "k-1",
        expectedKnowledgeRevision: "1",
      }).success,
    ).toBe(false);
    expect(
      overturnAgentReviewInputSchema.safeParse({ projectRoot: "/tmp/orchard", itemKind: "report", itemId: "d-1" })
        .success,
    ).toBe(false);
  });

  it("lists Agent-reviewed decisions and candidates", () => {
    expect(sessionDecisionListQuerySchema.safeParse({ status: "agent_reviewed" }).success).toBe(true);
    expect(knowledgeCandidateListQuerySchema.safeParse({ reviewedBy: "agent" }).success).toBe(true);
    expect(knowledgeCandidateListQuerySchema.safeParse({ reviewedBy: "user" }).success).toBe(false);
  });

  it("accepts knowledge verdicts and requires a draft to supersede, and only then", () => {
    const knowledge = { title: "Smoke every hive", body: "Smoke every hive first." };
    for (const verdict of ["confirm", "archive"]) {
      expect(
        submitAgentReviewVerdictsInputSchema.safeParse(submission([{ ...knowledgeVerdict, verdict }])).success,
      ).toBe(true);
      expect(
        submitAgentReviewVerdictsInputSchema.safeParse(submission([{ ...knowledgeVerdict, verdict, knowledge }]))
          .success,
      ).toBe(false);
    }
    expect(
      submitAgentReviewVerdictsInputSchema.safeParse(submission([{ ...knowledgeVerdict, verdict: "supersede" }]))
        .success,
    ).toBe(false);
    for (const draft of [knowledge, { ...knowledge, kind: "gotcha", tags: ["hive"], appliesTo: ["src/hives/**"] }]) {
      expect(
        submitAgentReviewVerdictsInputSchema.safeParse(
          submission([{ ...knowledgeVerdict, verdict: "supersede", knowledge: draft }]),
        ).success,
      ).toBe(true);
    }
  });

  it("keeps knowledge verdicts strict and apart from the decision and candidate verdicts", () => {
    const knowledge = { title: "Smoke every hive", body: "Smoke every hive first." };
    for (const invalid of [
      submission([{ ...knowledgeVerdict, extra: true }]),
      submission([{ ...knowledgeVerdict, verdict: "reject" }]),
      submission([{ ...knowledgeVerdict, verdict: "promote" }]),
      submission([{ ...knowledgeVerdict, reason: "   " }]),
      submission([{ ...knowledgeVerdict, verdict: "supersede", knowledge: { ...knowledge, surprise: true } }]),
      submission([knowledgeVerdict, knowledgeVerdict]),
      submission([{ ...decisionVerdict, verdict: "archive" }]),
      submission([{ ...candidateVerdict, verdict: "supersede" }]),
    ]) {
      expect(submitAgentReviewVerdictsInputSchema.safeParse(invalid).success).toBe(false);
    }
    expect(
      submitAgentReviewVerdictsInputSchema.safeParse(
        submission([decisionVerdict, { ...knowledgeVerdict, itemId: decisionVerdict.itemId }]),
      ).success,
    ).toBe(true);
  });

  it("overturns knowledge items and lists Agent-reviewed Knowledge by project root", () => {
    expect(
      overturnAgentReviewInputSchema.safeParse({
        projectRoot: "/tmp/orchard",
        itemKind: "knowledge",
        itemId: "k-1",
        expectedRequestId: "r-1",
        expectedKnowledgeRevision: "42",
      }).success,
    ).toBe(true);
    const withoutRevision = overturnAgentReviewInputSchema.safeParse({
      projectRoot: "/tmp/orchard",
      itemKind: "knowledge",
      itemId: "k-1",
      expectedRequestId: "r-1",
    });
    expect(withoutRevision.success).toBe(false);
    expect(withoutRevision.error?.issues.map((issue) => issue.path)).toEqual([["expectedKnowledgeRevision"]]);
    expect(agentReviewedKnowledgeQuerySchema.safeParse({}).success).toBe(true);
    expect(agentReviewedKnowledgeQuerySchema.parse({ projectRoot: " /tmp/orchard " })).toEqual({
      projectRoot: "/tmp/orchard",
      limit: 50,
    });
    expect(agentReviewedKnowledgeQuerySchema.parse({ limit: "200", cursor: "abc" })).toEqual({
      limit: 200,
      cursor: "abc",
    });
    expect(agentReviewedKnowledgeQuerySchema.safeParse({ limit: 201 }).success).toBe(false);
    expect(agentReviewedKnowledgeQuerySchema.safeParse({ projectRoot: "" }).success).toBe(false);
    expect(agentReviewedKnowledgeQuerySchema.safeParse({ extra: true }).success).toBe(false);
  });
});
