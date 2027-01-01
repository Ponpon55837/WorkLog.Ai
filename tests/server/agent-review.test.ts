import type { IncomingMessage, ServerResponse } from "node:http";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { createApiHandler, type ApiHandler } from "../../apps/server/src/server.js";
import { buildProjections } from "../helpers/build-projections.js";
import { asRead } from "../helpers/submit-as-read.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const resources: Array<{ handler: ApiHandler; store: WorkIntelligenceStore; root: string }> = [];

afterEach(() => {
  vi.useRealTimers();
  for (const resource of resources.splice(0)) {
    resource.handler.closeEventStreams();
    resource.store.close();
    rmSync(resource.root, { recursive: true, force: true });
  }
});

function startApi(store: WorkIntelligenceStore): ApiHandler {
  return createApiHandler(store);
}

async function requestJson<T>(
  handler: ApiHandler,
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<{ status: number; body: T }> {
  const request = Readable.from(
    options.body === undefined ? [] : [JSON.stringify(options.body)],
  ) as unknown as IncomingMessage;
  Object.assign(request, {
    headers: { host: "127.0.0.1", "content-type": "application/json" },
    method: options.method ?? "GET",
    url: path,
  });
  const result = {
    statusCode: 0,
    headersSent: false,
    writableEnded: false,
    payload: "",
    writeHead(statusCode: number) {
      this.statusCode = statusCode;
      this.headersSent = true;
      return this;
    },
    end(payload?: string | Uint8Array) {
      this.payload = payload === undefined ? "" : Buffer.from(payload).toString("utf8");
      this.writableEnded = true;
      return this;
    },
    setHeader() {
      return this;
    },
  };
  await handler(request, result as unknown as ServerResponse);
  return { status: result.statusCode, body: JSON.parse(result.payload || "null") as T };
}

function createFixture(name: string) {
  const root = makeTemporaryDirectory("work-intelligence-agent-review-api-");
  const store = new WorkIntelligenceStore(":memory:");
  const project = store.addProject(name, root);
  store.updateProject(project.id, { status: "tracked" });
  buildProjections(store);
  return { root, store, project };
}

function finalizeDecisions(store: WorkIntelligenceStore, root: string, key: string, decisions: string[]) {
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: key,
    title: `Session ${key}`,
    summary: `Fictional summary for ${key}.`,
    completedAt: "2026-10-01T09:00:00.000Z",
    workSummary: {
      outcomes: [`Outcome of ${key}`],
      scope: [],
      decisions: decisions.map((text) => ({ text, origin: "agent_autonomous" as const })),
      verification: [],
      nextSteps: [],
    },
    changedFiles: [],
    verification: { status: "passed" },
  });
  if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
  return (store.getSessionDetail(result.session.id)?.decisions ?? []).map((decision) => decision.id);
}

function createStaleKnowledge(store: WorkIntelligenceStore, root: string, key: string): string {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-01T08:00:00.000Z"));
  const recorded = store.recordKnowledge(
    {
      projectRoot: root,
      idempotencyKey: `${key}-knowledge`,
      kind: "gotcha",
      title: `Fictional rule for ${key}`,
      body: "Keep the fictional lease file in step with its docs.",
      appliesTo: ["packages/fictional/lease.ts"],
    },
    "agent",
  );
  if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected recorded Knowledge.");
  vi.setSystemTime(new Date("2026-10-03T08:00:00.000Z"));
  const finalized = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: `${key}-session`,
    title: `Session ${key}`,
    summary: `Fictional summary for ${key}.`,
    completedAt: "2026-10-02T09:00:00.000Z",
    workSummary: { outcomes: [`Outcome of ${key}`], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: ["packages/fictional/lease.ts"],
    verification: { status: "passed" },
  });
  if (finalized.outcome !== "finalized") throw new Error("Expected a finalized Session.");
  return recorded.knowledge.id;
}

function confirmKnowledgeVerdict(store: WorkIntelligenceStore, projectId: string, root: string, key: string) {
  const knowledgeId = createStaleKnowledge(store, root, key);
  const request = store.createAgentReviewRequest({ projectId, idempotencyKey: `${key}-request` });
  if (request.outcome !== "agent_review_request") throw new Error("Expected a request.");
  const context = store.getAgentReviewContext({ requestId: request.request.id });
  if (context.outcome !== "agent_review_context") throw new Error("Expected context.");
  const submitted = store.submitAgentReviewVerdicts(
    asRead(store, {
      requestId: request.request.id,
      idempotencyKey: `${key}-submit`,
      verdicts: [
        { itemKind: "knowledge", itemId: knowledgeId, verdict: "confirm", reason: "Still true after the change." },
      ],
      complete: true,
    }),
  );
  if (submitted.outcome !== "agent_review_verdicts_submitted") throw new Error("Expected submitted verdicts.");
  return { knowledgeId, request: request.request };
}

describe("Agent review REST routes", () => {
  it("creates, lists, and cancels requests, then overturns an Agent verdict", async () => {
    const { root, store, project } = createFixture("Agent review REST fixture");
    const handler = startApi(store);
    resources.push({ handler, store, root });
    const [decisionId, userDecisionId] = finalizeDecisions(store, root, "agent-review-rest", [
      "Keep the retry budget small.",
      "Name the queue after the team.",
    ]);

    const created = await requestJson<{
      outcome: string;
      duplicate: boolean;
      request: { id: string; status: string; itemCount: number };
    }>(handler, "/api/agent-review-requests", {
      method: "POST",
      body: { projectId: project.id, idempotencyKey: "agent-review-rest-request" },
    });
    expect(created).toMatchObject({
      status: 201,
      body: { outcome: "agent_review_request", duplicate: false, request: { status: "pending", itemCount: 2 } },
    });
    const requestId = created.body.request.id;

    const listed = await requestJson<{ outcome: string; requests: Array<{ id: string }> }>(
      handler,
      `/api/agent-review-requests?projectId=${encodeURIComponent(project.id)}&status=pending`,
    );
    expect(listed).toMatchObject({
      status: 200,
      body: { outcome: "agent_review_requests", requests: [expect.objectContaining({ id: requestId })] },
    });

    const submitted = store.submitAgentReviewVerdicts(
      asRead(store, {
        requestId,
        idempotencyKey: "agent-review-rest-submit",
        verdicts: [
          { itemKind: "decision", itemId: decisionId!, verdict: "confirm", reason: "The Session confirms it." },
        ],
        complete: true,
      }),
    );
    expect(submitted.outcome).toBe("agent_review_verdicts_submitted");

    const agentReviewed = await requestJson<{ items: Array<{ id: string; reviewedBy: string }> }>(
      handler,
      `/api/session-decisions?projectRoot=${encodeURIComponent(root)}&status=agent_reviewed`,
    );
    expect(agentReviewed.body.items).toEqual([expect.objectContaining({ id: decisionId, reviewedBy: "agent" })]);

    const refused = await requestJson<{ code: string; details: { reason: string } }>(
      handler,
      `/api/session-decisions/${userDecisionId}/overturn`,
      { method: "POST", body: { projectRoot: root, expectedRequestId: requestId } },
    );
    expect(refused).toMatchObject({
      status: 409,
      body: { code: "conflict", details: { reason: "not_agent_reviewed" } },
    });

    const overturned = await requestJson<{ outcome: string; decision: { reviewStatus: string } }>(
      handler,
      `/api/session-decisions/${decisionId}/overturn`,
      { method: "POST", body: { projectRoot: root, expectedRequestId: requestId } },
    );
    expect(overturned).toMatchObject({
      status: 200,
      body: { outcome: "agent_review_overturned", decision: { reviewStatus: "pending" } },
    });

    const missing = await requestJson<{ outcome: string }>(
      handler,
      "/api/knowledge/candidates/missing-candidate/overturn",
      { method: "POST", body: { projectRoot: root, expectedRequestId: requestId } },
    );
    expect(missing).toMatchObject({ status: 200, body: { outcome: "not_found" } });

    const cancelled = await requestJson<{ code: string; details: { reason: string } }>(
      handler,
      `/api/agent-review-requests/${requestId}/cancel`,
      { method: "POST", body: {} },
    );
    expect(cancelled).toMatchObject({ status: 409, body: { code: "conflict", details: { reason: "request_closed" } } });

    const candidates = await requestJson<{ outcome: string }>(
      handler,
      `/api/knowledge/candidates?projectRoot=${encodeURIComponent(root)}&reviewedBy=agent&status=accepted`,
    );
    expect(candidates).toMatchObject({ status: 200, body: { outcome: "knowledge_candidates" } });
  });

  it("lists the Knowledge pages of completed requests only, with their current state", async () => {
    const { root, store, project } = createFixture("Agent review REST pages fixture");
    const handler = startApi(store);
    resources.push({ handler, store, root });
    const [decisionId] = finalizeDecisions(store, root, "agent-review-rest-pages", ["Keep the retry budget small."]);
    const queued = store.requestKnowledgePageUpdate({
      projectRoot: root,
      slug: "operations",
      title: "Operations",
      question: "How is the service run?",
    });
    expect(queued.outcome).toBe("knowledge_page_update_requested");
    const created = await requestJson<{ request: { id: string } }>(handler, "/api/agent-review-requests", {
      method: "POST",
      body: { projectId: project.id, idempotencyKey: "agent-review-rest-pages-request" },
    });
    const listPath = `/api/agent-review-requests?projectId=${encodeURIComponent(project.id)}`;

    const open = await requestJson<{ requests: Array<Record<string, unknown>> }>(handler, listPath);
    expect(open.body.requests[0]).not.toHaveProperty("knowledgePages");

    store.submitAgentReviewVerdicts(
      asRead(store, {
        requestId: created.body.request.id,
        idempotencyKey: "agent-review-rest-pages-submit",
        verdicts: [
          { itemKind: "decision", itemId: decisionId!, verdict: "confirm", reason: "The Session confirms it." },
        ],
        complete: true,
      }),
    );
    const completed = await requestJson<{ requests: Array<Record<string, unknown>> }>(handler, listPath);
    expect(completed.body.requests[0]).toMatchObject({
      status: "completed",
      knowledgePages: [{ slug: "operations", title: "Operations", reasons: ["queued_for_update"], state: "pending" }],
      knowledgePagesTotal: 1,
    });
  });

  it("lists Knowledge the Agent confirmed and overturns the confirmation", async () => {
    const { root, store, project } = createFixture("Agent review REST knowledge fixture");
    const handler = startApi(store);
    resources.push({ handler, store, root });
    const { knowledgeId, request } = confirmKnowledgeVerdict(store, project.id, root, "agent-review-rest-knowledge");
    vi.useRealTimers();
    expect(request.knowledgeCount).toBe(1);

    const listed = await requestJson<{
      outcome: string;
      items: Array<{
        knowledge: { id: string };
        verdict: string;
        reason: string;
        requestId: string;
        knowledgeRevision: string;
      }>;
    }>(handler, `/api/agent-review-knowledge?projectRoot=${encodeURIComponent(root)}`);
    expect(listed).toMatchObject({
      status: 200,
      body: {
        outcome: "agent_reviewed_knowledge",
        items: [{ knowledge: { id: knowledgeId }, verdict: "confirm", reason: "Still true after the change." }],
        completeness: { state: "complete" },
        total: 1,
      },
    });
    const paged = await requestJson<{ total: number }>(
      handler,
      `/api/agent-review-knowledge?projectRoot=${encodeURIComponent(root)}&limit=1`,
    );
    expect(paged).toMatchObject({ status: 200, body: { total: 1, items: { length: 1 } } });
    const foreignCursor = await requestJson<{ outcome: string }>(
      handler,
      `/api/agent-review-knowledge?cursor=${encodeURIComponent("not-a-cursor")}`,
    );
    expect(foreignCursor).toMatchObject({ status: 200, body: { outcome: "invalid_cursor" } });
    const noLimit = await requestJson<{ code: string }>(handler, "/api/agent-review-knowledge?limit=0");
    expect(noLimit).toMatchObject({ status: 400, body: { code: "invalid_input" } });

    const seen = listed.body.items[0]!;
    const tokens = { expectedRequestId: seen.requestId, expectedKnowledgeRevision: seen.knowledgeRevision };
    const stale = await requestJson<{ code: string; details: { reason: string } }>(
      handler,
      `/api/knowledge/${knowledgeId}/overturn`,
      { method: "POST", body: { projectRoot: root, ...tokens, expectedKnowledgeRevision: "0" } },
    );
    expect(stale).toMatchObject({ status: 409, body: { code: "conflict", details: { reason: "knowledge_changed" } } });
    const untokened = await requestJson<{ code: string }>(handler, `/api/knowledge/${knowledgeId}/overturn`, {
      method: "POST",
      body: { projectRoot: root, expectedRequestId: seen.requestId },
    });
    expect(untokened).toMatchObject({ status: 400, body: { code: "invalid_input" } });

    const overturned = await requestJson<{
      outcome: string;
      reviewedKnowledge: { knowledge: { id: string }; action: string };
    }>(handler, `/api/knowledge/${knowledgeId}/overturn`, { method: "POST", body: { projectRoot: root, ...tokens } });
    expect(overturned).toMatchObject({
      status: 200,
      body: {
        outcome: "agent_review_overturned",
        reviewedKnowledge: { knowledge: { id: knowledgeId }, action: "confirmation_withdrawn" },
      },
    });

    const after = await requestJson<{ items: unknown[] }>(handler, "/api/agent-review-knowledge");
    expect(after).toMatchObject({ status: 200, body: { items: [] } });
    const again = await requestJson<{ outcome: string; duplicate: boolean }>(
      handler,
      `/api/knowledge/${knowledgeId}/overturn`,
      { method: "POST", body: { projectRoot: root, ...tokens } },
    );
    expect(again).toMatchObject({ status: 200, body: { outcome: "agent_review_overturned", duplicate: true } });
  });

  it("answers a conflict naming the rule a person took over since the verdict created it", async () => {
    const { root, store, project } = createFixture("Agent review REST kept rule fixture");
    const handler = startApi(store);
    resources.push({ handler, store, root });
    const knowledgeId = createStaleKnowledge(store, root, "agent-review-rest-kept");
    vi.useRealTimers();
    const request = store.createAgentReviewRequest({ projectId: project.id, idempotencyKey: "kept-request" });
    if (request.outcome !== "agent_review_request") throw new Error("Expected a request.");
    const submitted = store.submitAgentReviewVerdicts(
      asRead(store, {
        requestId: request.request.id,
        idempotencyKey: "kept-submit",
        verdicts: [
          {
            itemKind: "knowledge",
            itemId: knowledgeId,
            verdict: "supersede",
            reason: "The lease file moved.",
            knowledge: {
              kind: "gotcha",
              title: "Fictional newer lease rule",
              body: "Keep the lease file beside its docs.",
            },
          },
        ],
        complete: true,
      }),
    );
    expect(submitted.outcome).toBe("agent_review_verdicts_submitted");
    const listed = await requestJson<{
      items: Array<{ requestId: string; knowledgeRevision: string; successor: { id: string } }>;
    }>(handler, "/api/agent-review-knowledge");
    const item = listed.body.items[0]!;
    const created = item.successor;
    store.updateKnowledge(
      { projectRoot: root, knowledgeId: created.id, body: "A person rewrote the newer rule." },
      "agent",
    );

    const kept = await requestJson<unknown>(handler, `/api/knowledge/${knowledgeId}/overturn`, {
      method: "POST",
      body: {
        projectRoot: root,
        expectedRequestId: item.requestId,
        expectedKnowledgeRevision: item.knowledgeRevision,
      },
    });
    expect(kept).toMatchObject({
      status: 409,
      body: { code: "conflict", details: { reason: "created_knowledge_kept", knowledgeId: created.id } },
    });
  });

  it("keeps candidate overturn routed to candidates beside the Knowledge overturn", async () => {
    const { root, store } = createFixture("Agent review REST routing fixture");
    const handler = startApi(store);
    resources.push({ handler, store, root });
    const candidate = await requestJson<{ outcome: string }>(
      handler,
      "/api/knowledge/candidates/missing-candidate/overturn",
      { method: "POST", body: { projectRoot: root, expectedRequestId: "request" } },
    );
    expect(candidate).toMatchObject({ status: 200, body: { outcome: "not_found" } });
    const knowledge = await requestJson<{ outcome: string }>(handler, "/api/knowledge/missing-knowledge/overturn", {
      method: "POST",
      body: { projectRoot: root, expectedRequestId: "request", expectedKnowledgeRevision: "1" },
    });
    expect(knowledge).toMatchObject({ status: 200, body: { outcome: "not_found" } });
  });

  it("cancels an open request and reports nothing to review quietly", async () => {
    const { root, store, project } = createFixture("Agent review REST cancel fixture");
    const handler = startApi(store);
    resources.push({ handler, store, root });
    const empty = await requestJson<{ outcome: string }>(handler, "/api/agent-review-requests", {
      method: "POST",
      body: { projectId: project.id, idempotencyKey: "agent-review-rest-empty" },
    });
    expect(empty).toMatchObject({ status: 200, body: { outcome: "agent_review_not_needed" } });

    finalizeDecisions(store, root, "agent-review-rest-cancel", ["Pin the toolchain."]);
    const created = await requestJson<{ request: { id: string } }>(handler, "/api/agent-review-requests", {
      method: "POST",
      body: { projectId: project.id, idempotencyKey: "agent-review-rest-cancel-request" },
    });
    const cancelled = await requestJson<{ outcome: string; request: { status: string } }>(
      handler,
      `/api/agent-review-requests/${created.body.request.id}/cancel`,
      { method: "POST", body: {} },
    );
    expect(cancelled).toMatchObject({
      status: 200,
      body: { outcome: "agent_review_request_cancelled", request: { status: "cancelled" } },
    });
  });

  it("rejects invalid input and skips untracked projects", async () => {
    const { root, store, project } = createFixture("Agent review REST policy fixture");
    const handler = startApi(store);
    resources.push({ handler, store, root });

    const invalid = await requestJson<{ code: string }>(handler, "/api/agent-review-requests", {
      method: "POST",
      body: { projectId: project.id },
    });
    expect(invalid).toMatchObject({ status: 400, body: { code: "invalid_input" } });
    const unknownField = await requestJson<{ code: string }>(handler, "/api/session-decisions/x/overturn", {
      method: "POST",
      body: { projectRoot: root, itemKind: "candidate", extra: true },
    });
    expect(unknownField.status).toBe(400);
    const invalidKnowledge = await requestJson<{ code: string }>(handler, "/api/knowledge/x/overturn", {
      method: "POST",
      body: { projectRoot: root, extra: true },
    });
    expect(invalidKnowledge).toMatchObject({ status: 400, body: { code: "invalid_input" } });
    const missingRoot = await requestJson<{ code: string }>(handler, "/api/knowledge/x/overturn", {
      method: "POST",
      body: {},
    });
    expect(missingRoot.status).toBe(400);
    const invalidQuery = await requestJson<{ code: string }>(
      handler,
      `/api/agent-review-knowledge?projectRoot=${"a".repeat(1_001)}`,
    );
    expect(invalidQuery).toMatchObject({ status: 400, body: { code: "invalid_input" } });

    const paused = store.addProject("Agent review REST paused fixture", join(root, "paused"));
    store.updateProject(paused.id, { status: "paused" });
    const skipped = await requestJson<{ outcome: string }>(handler, "/api/agent-review-requests", {
      method: "POST",
      body: { projectId: paused.id, idempotencyKey: "agent-review-rest-paused" },
    });
    expect(skipped).toMatchObject({ status: 200, body: { outcome: "skipped" } });
    const pausedRoot = join(root, "paused");
    const listSkipped = await requestJson<{ outcome: string }>(
      handler,
      `/api/agent-review-knowledge?projectRoot=${encodeURIComponent(pausedRoot)}`,
    );
    expect(listSkipped).toMatchObject({ status: 200, body: { outcome: "skipped" } });
    const overturnSkipped = await requestJson<{ outcome: string }>(handler, "/api/knowledge/x/overturn", {
      method: "POST",
      body: { projectRoot: pausedRoot, expectedRequestId: "request", expectedKnowledgeRevision: "1" },
    });
    expect(overturnSkipped).toMatchObject({ status: 200, body: { outcome: "skipped" } });
  });

  it("counts pending items per tracked project and leaves out projects with nothing to review", async () => {
    const { root, store } = createFixture("Agent review pending fixture");
    const handler = startApi(store);
    resources.push({ handler, store, root });
    const quietRoot = makeTemporaryDirectory("work-intelligence-agent-review-quiet-");
    store.updateProject(store.addProject("Agent review quiet fixture", quietRoot).id, { status: "tracked" });
    finalizeDecisions(store, root, "agent-review-pending", ["Keep the retry budget small.", "Name the queue."]);

    const pending = await requestJson<{ outcome: string; projects: unknown[] }>(handler, "/api/agent-review-pending");
    expect(pending).toMatchObject({
      status: 200,
      body: {
        outcome: "agent_review_pending",
        projects: [
          {
            projectName: "Agent review pending fixture",
            decisionCount: 2,
            candidateCount: 0,
            knowledgeCount: 0,
          },
        ],
      },
    });
    expect(pending.body.projects).toHaveLength(1);
    rmSync(quietRoot, { recursive: true, force: true });
  });

  it("counts per project exactly what a request snapshot would hold", () => {
    const first = createFixture("Agent review snapshot fixture A");
    const secondRoot = makeTemporaryDirectory("work-intelligence-agent-review-second-");
    const second = first.store.addProject("Agent review snapshot fixture B", secondRoot);
    first.store.updateProject(second.id, { status: "tracked" });
    resources.push({ handler: startApi(first.store), store: first.store, root: first.root });
    createStaleKnowledge(first.store, first.root, "snapshot-a");
    finalizeDecisions(first.store, first.root, "snapshot-a-decisions", ["Keep the retry budget small."]);
    finalizeDecisions(first.store, secondRoot, "snapshot-b-decisions", ["Name the queue.", "Skip the flaky run."]);
    vi.useRealTimers();

    const pending = first.store.listAgentReviewPending();
    expect(pending.projects).toHaveLength(2);
    for (const project of pending.projects) {
      const created = first.store.createAgentReviewRequest({
        projectId: project.projectId,
        idempotencyKey: `snapshot-${project.projectId}`,
      });
      if (created.outcome !== "agent_review_request") throw new Error("Expected a request.");
      expect({
        decisionCount: project.decisionCount,
        candidateCount: project.candidateCount,
        knowledgeCount: project.knowledgeCount,
      }).toEqual({
        decisionCount: created.request.decisionCount,
        candidateCount: created.request.candidateCount,
        knowledgeCount: created.request.knowledgeCount,
      });
    }
    expect(pending.projects.map((project) => project.knowledgeCount)).toEqual([1, 0]);
    rmSync(secondRoot, { recursive: true, force: true });
  });

  it("masks internal errors", async () => {
    const { root, store } = createFixture("Agent review REST error fixture");
    const handler = startApi(store);
    resources.push({ handler, store, root });
    vi.spyOn(store, "listAgentReviewRequests").mockImplementation(() => {
      throw new Error("private database path and SQL details");
    });
    const masked = await requestJson<{ error: string; code: string }>(handler, "/api/agent-review-requests");
    expect(masked).toMatchObject({ status: 500, body: { error: "Internal server error.", code: "internal_error" } });
    expect(JSON.stringify(masked.body)).not.toContain("private database path");
    vi.spyOn(store, "listAgentReviewedKnowledge").mockImplementation(() => {
      throw new Error("private database path and SQL details");
    });
    vi.spyOn(store, "listAgentReviewPending").mockImplementation(() => {
      throw new Error("private database path and SQL details");
    });
    const maskedPending = await requestJson<{ code: string }>(handler, "/api/agent-review-pending");
    expect(maskedPending).toMatchObject({ status: 500, body: { code: "internal_error" } });
    const maskedKnowledge = await requestJson<{ code: string }>(handler, "/api/agent-review-knowledge");
    expect(maskedKnowledge).toMatchObject({ status: 500, body: { code: "internal_error" } });
  });
});
