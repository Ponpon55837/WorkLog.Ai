import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { projectDataExportSchema } from "../../packages/schema/src/index.js";
import { AGENT_ANSWER_CHARACTERS } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore, LATEST_SCHEMA_VERSION } from "../../packages/storage/src/index.js";
import { insertShared } from "../helpers/shared-request.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { pageReadToken, RELEASE_FILES, sectionFile, seedSectionedPage } from "../helpers/knowledge-page-fixture.js";
import { buildProjections, builtBeforeReads } from "../helpers/build-projections.js";

interface ConnectedFixture {
  client: Client;
  projectId: string;
  projectRoot: string;
  sessionIds: string[];
  store: WorkIntelligenceStore;
}

interface SerializedMcpPayload {
  length: number;
  /** UTF-8 bytes of the text the Agent receives. */
  bytes: number;
  value: unknown;
}

const cleanups: Array<() => Promise<void> | void> = [];
const query = "agent context retrieval budget";
const retrievalQuery = "agent context retrieval budget gotcha";
const RESPONSE_BUDGETS = {
  contextWithoutTask: 16_000,
  contextWithTask: 10_000,
  contextWithoutTaskAndConventions: 16_700,
  contextWithTaskAndConventions: 10_700,
  finalizeReceipt: 2_000,
  sessionUpdateReceipt: 1_200,
  outstandingItemsPage: AGENT_ANSWER_CHARACTERS,
  outstandingCleanupContext: 24_000,
  contextWithOutstandingCleanup: 10_000,
  outstandingCleanupRequestPage: 8_000,
  outstandingCleanupProposalPage: 30_000,
  agentReviewContext: 24_000,
  candidateSubmitWithNext: 1_800,
  candidateContext: 1_600,
  contextRelatedOutstandingItems: 2_200,
  recallDefault: 3_500,
  // Recall hits carry no links (1.8.0, review MF1-c), so a hit's size does not follow its degree; back to 2,400.
  recallFive: 2_400,
  searchDefault: 8_000,
  contextOmitted: 1_300,
  knowledgeSearchEmpty: 450,
  knowledgeSearchRelaxed: 3_000,
  knowledgeSearchCompactPage: 12_000,
  sessionListScoped: 9_000,
  knowledgePageNotFound: 700,
  fileHistoryOnePath: 4_000,
  fileHistoryThreePaths: 10_000,
  knowledgePageContext: 10_000,
  knowledgePageFocused: 1_500,
  knowledgePageReviewOnly: 3_500,
  knowledgePageReviewOnlyIdle: 1_200,
  // The reviewToken carries the read's start time (#697): +41 characters, 7,494 → 7,535 on this fixture.
  // What a later write is checked against: vi +59, qd +32, g +96, rs +0 (a written page has none) characters,
  // 7,535 → 7,722.
  knowledgePageReviewOnlyReleaseShaped: 7_800,
  sessionHandoffThirtyFiles: 6_500,
} as const;
const CONTEXT_ITEM_KEYS = new Set(["id", "sourceSessionId", "text", "textTruncated"]);
const POINTER_KEYS = new Set(["id", "sourceSessionId", "possiblyDone", "possibleDuplicateOf"]);
const sharedPlan = [
  "## Historical proposal: Agent context retrieval budget",
  "The old plan proposes returning every recent Session, decision, Knowledge page, and raw handoff excerpt together.",
  "It repeats the same planning passage across imported Sessions and does not distinguish completed work from open ideas.",
  "A focused Agent should keep the verified decision, implementation trap, and source id available while leaving full text one read away.",
].join("\n");
const longSummary = [
  "Completed the retrieval-budget decision: preserve the confirmed implementation and its constraints while keeping repetitive planning detail out of the first response.",
].join(" ");
const longDecision =
  "Keep Agent context focused on the completed implementation; preserve its source id and verified decision, and read the full Session when more evidence is needed.";
const longOpenItem = "Check one more verified example before changing the persistent Agent context guidance.";
const pageContent = `${"Agent context retrieval budget: preserve the decision, trap, source, and verification details; keep repeated plans out of the first response. ".repeat(2)}`;

afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

async function connectWithSyntheticHistory(
  getRestartStatus?: Parameters<typeof createWorkIntelligenceMcpServer>[4],
): Promise<ConnectedFixture> {
  const projectRoot = mkdtempSync(join(tmpdir(), "work-intelligence-response-size-"));
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  buildProjections(store);
  const project = store.addProject("Synthetic Cedar", projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 8, 1));

  const sessionIds: string[] = [];
  for (let index = 0; index < 20; index += 1) {
    vi.setSystemTime(Date.now() + 60_000);
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: `response-size-session-${index}`,
      title: `Agent context retrieval budget ${index.toString().padStart(2, "0")}`,
      summary: longSummary,
      workSummary: {
        outcomes: [`Completed the retrieval-budget implementation for fixture ${index}.`],
        scope: [`Synthetic storage and MCP response measurement fixture ${index}.`],
        decisions: index < 8 ? [longDecision] : [],
        verification: [`The fictional test fixture ${index} preserves source and verification metadata.`],
        nextSteps: index < 4 ? [longOpenItem] : [],
      },
      changedFiles: [`packages/example-${index}/src/context.ts`],
      ...(index < 10 ? { handoffContent: sharedPlan } : {}),
      verification: { status: "passed", summary: "Synthetic fixture verification passed." },
    });
    if (result.outcome !== "finalized") {
      throw new Error(`Expected synthetic Session ${index} to finalize; received ${result.outcome}.`);
    }
    sessionIds.push(result.session.id);
  }

  for (let index = 0; index < 4; index += 1) {
    for (let relatedIndex = 4; relatedIndex < 7; relatedIndex += 1) {
      const linked = store.linkSessions(
        {
          sessionId: sessionIds[index]!,
          relatedSessionId: sessionIds[relatedIndex]!,
          relation: "related",
          linked: true,
        },
        "agent",
      );
      if (linked.outcome !== "session_link_updated") {
        throw new Error(`Expected a synthetic Session link; received ${linked.outcome}.`);
      }
    }
  }

  for (let index = 0; index < 4; index += 1) {
    const result = store.recordKnowledge(
      {
        projectRoot,
        idempotencyKey: `response-size-knowledge-${index}`,
        kind: index % 2 === 0 ? "pattern" : "gotcha",
        title: `Agent context retrieval budget ${index % 2 === 0 ? "pattern" : "gotcha"} ${index}`,
        body: `${longDecision} Trap: do not let repeated old handoff plans outrank the verified implementation. ${"Synthetic Knowledge detail retained for the response-size fixture. ".repeat(8)}`,
        tags: ["agent", "context", "retrieval", "budget"],
      },
      "agent",
    );
    if (result.outcome !== "knowledge_recorded") {
      throw new Error(`Expected synthetic Knowledge ${index} to record; received ${result.outcome}.`);
    }
  }

  const pages = [
    { slug: "architecture", title: undefined, question: undefined },
    { slug: "pitfalls", title: undefined, question: undefined },
    { slug: "response-budget", title: "Agent response budget", question: "Which verified details belong in context?" },
  ];
  for (const page of pages) {
    store.requestKnowledgePageUpdate({ projectRoot, ...page });
    const saved = store.saveKnowledgePage({
      projectRoot,
      slug: page.slug,
      idempotencyKey: `response-size-page-${page.slug}`,
      reviewToken: pageReadToken(store, projectRoot, page.slug),
      sections: [
        { heading: "Agent context retrieval budget", content: pageContent, sourceSessionIds: [sessionIds[0]!] },
      ],
    });
    if (saved.outcome !== "knowledge_page_saved") {
      throw new Error(`Expected synthetic Knowledge page ${page.slug} to save; received ${saved.outcome}.`);
    }
  }

  const server = createWorkIntelligenceMcpServer(
    store,
    "0.1.0-test",
    LATEST_SCHEMA_VERSION,
    undefined,
    getRestartStatus,
  );
  const client = new Client({ name: "response-size-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(
    () => rmSync(projectRoot, { recursive: true, force: true }),
    () => store.close(),
    () => client.close(),
  );
  return { client, projectId: project.id, projectRoot, sessionIds, store };
}

async function serializedMcpPayload(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  dispatcher = "work_read",
): Promise<SerializedMcpPayload> {
  const result = await client.callTool({ name: dispatcher, arguments: { operation: name, arguments: args } });
  expect(result.isError, name).not.toBe(true);
  const content = result.content as Array<{ type: string; text?: string }>;
  const text = content.find((item) => item.type === "text")?.text;
  expect(text, `${name} must return a text payload`).toBeTypeOf("string");
  return { length: text!.length, bytes: Buffer.byteLength(text!), value: JSON.parse(text!) as unknown };
}

/** Every page of an Agent review context through MCP, with the longest answer; each must fit the budget. */
async function agentReviewContextPages(
  client: Client,
  projectRoot: string,
): Promise<{
  pages: Array<Record<string, unknown> & { items: unknown[]; truncated: boolean }>;
  maxLength: number;
  maxBytes: number;
}> {
  const pages: Array<Record<string, unknown> & { items: unknown[]; truncated: boolean }> = [];
  let maxLength = 0;
  let maxBytes = 0;
  for (let cursor: string | undefined, first = true; first || cursor; first = false) {
    const payload = await serializedMcpPayload(
      client,
      "work_get_agent_review_context",
      { projectRoot, ...(cursor ? { cursor } : {}) },
      "work_write_idempotent",
    );
    expect(payload.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.agentReviewContext);
    maxLength = Math.max(maxLength, payload.length);
    maxBytes = Math.max(maxBytes, payload.bytes);
    const page = payload.value as Record<string, unknown> & {
      outcome: string;
      items: unknown[];
      truncated: boolean;
      completeness?: { state: string; nextCursor?: string };
    };
    expect(page.outcome).toBe("agent_review_context");
    pages.push(page);
    // A complete answer carries no completeness through MCP.
    cursor = page.completeness?.state === "partial" ? page.completeness.nextCursor : undefined;
  }
  return { pages, maxLength, maxBytes };
}

async function serializedFinalizePayload(client: Client, args: Record<string, unknown>): Promise<SerializedMcpPayload> {
  const result = await client.callTool({
    name: "work_write_idempotent",
    arguments: { operation: "work_finalize_session", arguments: args },
  });
  expect(result.isError, "work_finalize_session").not.toBe(true);
  const content = result.content as Array<{ type: string; text?: string }>;
  const text = content.find((item) => item.type === "text")?.text;
  expect(text, "work_finalize_session must return a text payload").toBeTypeOf("string");
  return { length: text!.length, bytes: Buffer.byteLength(text!), value: JSON.parse(text!) as unknown };
}

describe("synthetic MCP response-size baseline", () => {
  it("keeps context within budget while it offers the Knowledge candidate backlog", async () => {
    const { client, projectRoot } = await connectWithSyntheticHistory();
    const taskArgs = { projectRoot, task: query };
    const contextWithoutTask = await serializedMcpPayload(client, "work_get_context", { projectRoot });
    const contextWithTask = await serializedMcpPayload(client, "work_get_context", taskArgs);
    for (const payload of [contextWithoutTask, contextWithTask]) {
      expect((payload.value as { pendingRequests: { knowledgeBacklog?: unknown } }).pendingRequests).toMatchObject({
        knowledgeBacklog: {
          uncoveredSessions: 20,
          highValueSessions: expect.any(Number),
          requestWith: "work_request_knowledge_candidates",
        },
      });
    }
    expect(contextWithoutTask.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.contextWithoutTask);
    expect(contextWithTask.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.contextWithTask);
  });

  it("keeps everything but the conventions block unchanged, however Knowledge backfills the recent list", async () => {
    const { client, projectRoot, store } = await connectWithSyntheticHistory();
    const taskArgs = { projectRoot, task: query };
    const record = (key: string, extra: Record<string, unknown>) => {
      vi.setSystemTime(Date.now() + 60_000);
      const recorded = store.recordKnowledge(
        {
          projectRoot,
          idempotencyKey: key,
          kind: "pattern",
          title: `Agent context retrieval budget ${key}`,
          body: `${longDecision} ${"Filler detail that keeps the context near its limit. ".repeat(20)}`,
          tags: ["agent", "context", "retrieval", "budget"],
          ...extra,
        },
        "agent",
      );
      if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
      return recorded.knowledge.id;
    };
    for (let index = 0; index < 5; index += 1) record(`stale-${index}`, { appliesTo: ["src/stale/**"] });
    for (let index = 0; index < 7; index += 1) record(`filler-${index}`, {});
    const ids = Array.from({ length: 5 }, (_, index) =>
      record(`convention-${index}`, { title: `${"規則".repeat(35)}${index}`, body: "Fictional convention body." }),
    );
    vi.setSystemTime(Date.now() + 60_000);
    store.finalizeSession({
      projectRoot,
      idempotencyKey: "touch-stale",
      title: "Touch stale",
      summary: "Changed a file that older Knowledge covers.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: ["src/stale/file.ts"],
      verification: { status: "passed" },
    });

    const read = async () => ({
      noTask: await serializedMcpPayload(client, "work_get_context", { projectRoot }),
      task: await serializedMcpPayload(client, "work_get_context", taskArgs),
    });
    const unflagged = await read();
    for (const id of ids) {
      expect(store.setKnowledgeConvention({ projectRoot, knowledgeId: id, confirmed: true }).outcome).toBe(
        "knowledge_updated",
      );
    }
    const flagged = await read();

    type Shape = {
      conventions: unknown;
      relevant?: unknown;
      omitted?: Array<{ section: string; count: number; ids?: string[]; entries?: Array<{ id: string }> }>;
      recentKnowledge: Array<{ id: string }>;
    };
    const blockLength = (payload: SerializedMcpPayload) =>
      `,"conventions":${JSON.stringify((payload.value as Shape).conventions)}`.length;
    const omittedWithout = (payload: SerializedMcpPayload, section: string) =>
      (payload.value as Shape).omitted?.filter((omission) => omission.section !== section);

    expect(JSON.stringify((unflagged.task.value as Shape).omitted)).toContain("預算限制");
    for (const [key, limit, base] of [
      ["noTask", RESPONSE_BUDGETS.contextWithoutTaskAndConventions, RESPONSE_BUDGETS.contextWithoutTask],
      ["task", RESPONSE_BUDGETS.contextWithTaskAndConventions, RESPONSE_BUDGETS.contextWithTask],
    ] as const) {
      expect(unflagged[key].length).toBeLessThanOrEqual(base);
      expect(flagged[key].length).toBeLessThanOrEqual(limit);
      expect(flagged[key].length).toBeLessThanOrEqual(unflagged[key].length + blockLength(flagged[key]));
      expect(blockLength(flagged[key])).toBeLessThanOrEqual(700 + ',"conventions":'.length);
      expect((flagged[key].value as Shape).relevant).toEqual((unflagged[key].value as Shape).relevant);
      expect((flagged[key].value as Shape).recentKnowledge.map((item) => item.id)).toEqual(
        (unflagged[key].value as Shape).recentKnowledge.map((item) => item.id).filter((id) => !ids.includes(id)),
      );
      for (const omission of (flagged[key].value as Shape).omitted ?? []) {
        expect(omission.count).toBeGreaterThanOrEqual((omission.ids?.length ?? 0) + (omission.entries?.length ?? 0));
        expect(JSON.stringify(omission)).not.toMatch(new RegExp(ids.join("|")));
      }
      expect(
        omittedWithout(flagged[key], "recentKnowledge")?.filter((o) => o.section !== "relevant.knowledge"),
      ).toEqual(omittedWithout(unflagged[key], "recentKnowledge")?.filter((o) => o.section !== "relevant.knowledge"));
    }
  });

  it("measures context with and without a task, default recall, and default search", async () => {
    const { client, projectRoot, store } = await connectWithSyntheticHistory();
    const contextWithoutTask = await serializedMcpPayload(client, "work_get_context", { projectRoot });
    const contextWithTask = await serializedMcpPayload(client, "work_get_context", { projectRoot, task: query });
    const outstandingItemsPage = await serializedMcpPayload(client, "work_list_outstanding_items", { projectRoot });
    const recallDefault = await serializedMcpPayload(client, "work_recall", { projectRoot, q: retrievalQuery });
    const recallFive = await serializedMcpPayload(client, "work_recall", {
      projectRoot,
      q: retrievalQuery,
      limit: 5,
    });
    const searchDefault = await serializedMcpPayload(client, "work_search", { projectRoot, q: retrievalQuery });
    const recallFivePayload = recallFive.value as {
      hits: Array<{
        title: string;
        excerpt: string;
        truncated?: boolean;
        related?: unknown;
      }>;
    };
    const searchResponse = searchDefault.value as {
      outcome: string;
      confidence: string;
      hits: Array<{
        id?: string;
        title?: string;
        date?: string;
        matchedIn?: string;
        excerpt?: string;
        verificationStatus?: string;
        session?: unknown;
      }>;
    };
    const searchPayload = searchResponse.hits;
    const defaultContext = contextWithoutTask.value as {
      pendingOutstandingItems: Array<{
        id: string;
        sourceSessionId: string;
        sourceSessionTitle: string;
        sourceSessionCompletedAt: string;
        text: string;
        status: string;
        textTruncated?: boolean;
      }>;
      pendingOutstandingItemsTotal: number;
      pendingOutstandingItemsOmitted: number;
      pendingOutstandingItemsTruncated: number;
      omitted?: Array<{ section: string; readWith: string }>;
    };
    const outstandingPage = outstandingItemsPage.value as {
      status: string;
      items: Array<{ sourceSessionId: string; text: string }>;
      total: number;
    };
    const sourceSessionIds = new Set(store.listSessions().map((session) => session.id));

    const taskContext = store.getContext(projectRoot, { task: query });
    expect(taskContext.outcome).toBe("context");
    if (taskContext.outcome !== "context") throw new Error("Expected scoped task context.");
    expect(taskContext.knowledgePages).toHaveLength(0);
    expect(taskContext.relevant?.knowledgePages).toHaveLength(1);
    const relevantDecisionKeys = new Set(
      taskContext.relevant?.decisions.map((decision) => `${decision.sessionId}\u0000${decision.text}`),
    );
    expect(
      taskContext.recentDecisions.some((decision) =>
        relevantDecisionKeys.has(`${decision.sessionId}\u0000${decision.text}`),
      ),
    ).toBe(false);
    expect(taskContext.relevant?.decisions.length).toBeGreaterThan(0);
    expect(taskContext.relevant?.sessions.some((hit) => hit.title.endsWith("00"))).toBe(true);
    expect(taskContext.relevant?.sessions[0]?.excerpt).toContain("Check one more verified example");
    expect(taskContext.relevant?.knowledge.some((hit) => hit.title.includes("gotcha"))).toBe(true);
    expect(
      taskContext.relevant?.knowledgePages?.every((page) =>
        page.sections.every((section) => section.sourceSessionIds.length > 0),
      ),
    ).toBe(true);
    expect(taskContext.recentSessions).toEqual([]);
    expect(taskContext.knowledgePages).toEqual([]);
    expect(defaultContext.pendingOutstandingItemsTotal).toBe(4);
    expect(defaultContext.pendingOutstandingItems.length).toBeLessThanOrEqual(5);
    expect(defaultContext.pendingOutstandingItemsOmitted).toBe(
      defaultContext.pendingOutstandingItemsTotal - defaultContext.pendingOutstandingItems.length,
    );
    expect(defaultContext.pendingOutstandingItemsTruncated).toBe(0);
    expect(
      defaultContext.pendingOutstandingItems.every(
        (item) =>
          item.status === "pending" &&
          sourceSessionIds.has(item.sourceSessionId) &&
          item.sourceSessionTitle.length > 0 &&
          item.sourceSessionCompletedAt.length > 0 &&
          item.text.length <= 500,
      ),
    ).toBe(true);
    expect(defaultContext.pendingOutstandingItems.every((item) => !item.textTruncated)).toBe(true);
    expect(outstandingPage.total).toBe(4);
    expect(outstandingPage.items).toHaveLength(4);
    expect(outstandingPage.status).toBe("pending");
    expect(outstandingPage.items.every((item) => item.text === longOpenItem)).toBe(true);
    expect(outstandingItemsPage.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.outstandingItemsPage);
    expect(recallDefault.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.recallDefault);
    expect(recallFive.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.recallFive);
    for (const context of [contextWithoutTask, contextWithTask]) {
      const omitted = JSON.stringify((context.value as { omitted?: unknown }).omitted ?? []);
      expect(omitted.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.contextOmitted);
    }

    console.info(
      `Synthetic MCP response sizes (characters, bytes): ${JSON.stringify({
        contextWithoutTask: contextWithoutTask.length,
        contextWithoutTaskBytes: contextWithoutTask.bytes,
        contextWithTask: contextWithTask.length,
        contextWithTaskBytes: contextWithTask.bytes,
        contextWithTaskOmitted: JSON.stringify((contextWithTask.value as { omitted?: unknown }).omitted ?? []).length,
        contextWithTaskOmittedBytes: Buffer.byteLength(
          JSON.stringify((contextWithTask.value as { omitted?: unknown }).omitted ?? []),
        ),
        outstandingItemsPage: outstandingItemsPage.length,
        outstandingItemsPageBytes: outstandingItemsPage.bytes,
        recallDefault: recallDefault.length,
        recallDefaultBytes: recallDefault.bytes,
        recallFive: recallFive.length,
        recallFiveBytes: recallFive.bytes,
        searchDefault: searchDefault.length,
        searchDefaultBytes: searchDefault.bytes,
      })}`,
    );
    expect(contextWithoutTask.length).toBeGreaterThan(0);
    expect(contextWithTask.length).toBeLessThan(contextWithoutTask.length);
    expect(recallDefault.length).toBeGreaterThan(0);
    expect(searchDefault.length).toBeGreaterThan(recallDefault.length);
    expect(recallFivePayload.hits).toHaveLength(5);
    expect(recallFivePayload.hits.some((hit) => hit.title.includes("03"))).toBe(true);
    expect(recallFivePayload.hits.some((hit) => hit.title.includes("gotcha"))).toBe(true);
    expect(recallFivePayload.hits.every((hit) => !("related" in hit))).toBe(true);
    expect(recallFive.value).toMatchObject({ project: { id: expect.any(String), name: expect.any(String) } });
    expect(Object.keys((recallFive.value as { project: object }).project)).toEqual(["id", "name"]);
    expect(recallFivePayload.hits.every((hit) => !("projectId" in hit) && !("projectName" in hit))).toBe(true);
    expect(searchResponse).toMatchObject({ outcome: "search", confidence: "low" });
    expect(searchPayload).toHaveLength(20);
    expect(
      searchPayload.every((hit) => !hit.session && typeof hit.id === "string" && typeof hit.title === "string"),
    ).toBe(true);
    expect(
      searchPayload.every(
        (hit) =>
          typeof hit.date === "string" &&
          typeof hit.matchedIn === "string" &&
          typeof hit.excerpt === "string" &&
          typeof hit.verificationStatus === "string",
      ),
    ).toBe(true);
    expect(searchPayload.every((hit) => hit.excerpt!.length <= 110)).toBe(true);
    expect(searchPayload.some((hit) => hit.title?.includes("03"))).toBe(true);
    expect(searchPayload.some((hit) => hit.excerpt?.includes("preserve the confirmed implementation"))).toBe(true);
    expect(recallFivePayload.hits.every((hit) => hit.excerpt.length <= 112)).toBe(true);
    expect(contextWithoutTask.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.contextWithoutTask);
    expect(contextWithTask.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.contextWithTask);
    expect(recallDefault.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.recallDefault);
    expect(recallFive.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.recallFive);
    expect(searchDefault.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.searchDefault);
  });

  it("bounds pending context items and points to the complete paged MCP list", async () => {
    const projectRoot = mkdtempSync(join(tmpdir(), "work-intelligence-outstanding-response-size-"));
    cleanups.push(() => rmSync(projectRoot, { recursive: true, force: true }));
    const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
    buildProjections(store);
    cleanups.push(() => store.close());
    const project = store.addProject("Synthetic Pending Project", projectRoot);
    store.updateProject(project.id, { status: "tracked" });
    const fullText = "Check this verified source-linked item before closing its work. "
      .repeat(100)
      .slice(0, 4_000)
      .trimEnd();

    // One Session with nine steps: its summary lists the first three, which leaves enough for a full fixed column.
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: "outstanding-response-session",
      title: "Synthetic pending source",
      summary: "Saved fictional source Session.",
      workSummary: {
        outcomes: ["Saved fictional source Session."],
        scope: [],
        decisions: [],
        verification: ["The synthetic response fixture is valid."],
        nextSteps: Array.from({ length: 9 }, () => fullText),
      },
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") {
      throw new Error(`Expected synthetic pending source; received ${result.outcome}.`);
    }
    const pendingBeforeUpdate = store.listOutstandingItems({ projectRoot });
    if (pendingBeforeUpdate.outcome !== "outstanding_items") {
      throw new Error("Expected pending synthetic items before status setup.");
    }
    const completedItemId = pendingBeforeUpdate.items[0]?.id;
    if (!completedItemId) throw new Error("Expected a pending synthetic item to complete.");
    expect(store.updateOutstandingItemStatus(completedItemId, "completed", "web").outcome).toBe(
      "outstanding_item_updated",
    );

    const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
    const client = new Client({ name: "outstanding-response-size-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(() => client.close());

    const context = await serializedMcpPayload(client, "work_get_context", { projectRoot });
    const contextValue = context.value as {
      pendingOutstandingItems: Array<{
        id: string;
        sourceSessionId: string;
        sourceSessionTitle: string;
        sourceSessionCompletedAt: string;
        text: string;
        status: string;
        textTruncated?: boolean;
      }>;
      pendingOutstandingItemsTotal: number;
      pendingOutstandingItemsOmitted: number;
      pendingOutstandingItemsTruncated: number;
      omitted?: Array<{ section: string; readWith: string }>;
    };
    const fullListPage = await serializedMcpPayload(client, "work_list_outstanding_items", {
      projectRoot,
      limit: 5,
    });
    const fullList = fullListPage.value as {
      status: string;
      items: Array<{ id: string; sourceSessionId: string; text: string }>;
      total: number;
    };
    const defaultListPage = await serializedMcpPayload(client, "work_list_outstanding_items", { projectRoot });
    const defaultList = defaultListPage.value as {
      items: Array<{ id: string }>;
      total: number;
      completeness: { state: string; reason?: string };
    };
    const completedListPage = await serializedMcpPayload(client, "work_list_outstanding_items", {
      projectRoot,
      status: "completed",
    });
    const completedList = completedListPage.value as {
      status: string;
      items: Array<{ id: string; text: string }>;
      total: number;
    };

    expect(context.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.contextWithoutTask);
    expect(contextValue.pendingOutstandingItemsTotal).toBe(8);
    expect(contextValue.pendingOutstandingItems).toHaveLength(5);
    expect(contextValue.pendingOutstandingItemsOmitted).toBe(3);
    expect(contextValue.pendingOutstandingItemsTruncated).toBe(5);
    expect(
      contextValue.pendingOutstandingItems.every(
        (item) =>
          item.status === "pending" &&
          item.sourceSessionId.length > 0 &&
          item.sourceSessionTitle.length > 0 &&
          item.sourceSessionCompletedAt.length > 0 &&
          item.text.length <= 500 &&
          item.textTruncated === true,
      ),
    ).toBe(true);
    expect(contextValue.pendingOutstandingItems.some((item) => item.id === completedItemId)).toBe(false);
    expect(contextValue.omitted?.some((section) => section.section === "pendingOutstandingItems")).toBe(true);
    expect(contextValue.omitted?.some((section) => section.readWith === "work_list_outstanding_items")).toBe(true);
    expect(fullText.length).toBeGreaterThanOrEqual(3_900);
    expect(fullList.total).toBe(8);
    expect(fullList.items).toHaveLength(5);
    expect(fullList.status).toBe("pending");
    expect(fullList.items.every((item) => item.text === fullText)).toBe(true);
    expect(fullList.items.every((item) => item.sourceSessionId.length > 0)).toBe(true);
    console.info(
      `Max MCP outstanding-item page size: ${fullListPage.length} UTF-16 code units, ${fullListPage.bytes} bytes`,
    );
    expect(fullListPage.length).toBeGreaterThan(20_000);
    expect(fullListPage.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.outstandingItemsPage);
    // Without a limit the page holds what the answer fits: five 4,000-character items, then the budget cuts it.
    expect(defaultList.total).toBe(8);
    expect(defaultList.items).toHaveLength(5);
    expect(defaultList.completeness).toMatchObject({ state: "partial", reason: "response_budget" });
    expect(defaultListPage.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.outstandingItemsPage);
    expect(completedList).toMatchObject({
      status: "completed",
      total: 1,
      items: [expect.objectContaining({ id: completedItemId, text: fullText })],
    });
  });

  it("keeps focused context and finalize related pointers bounded with many long pending items", async () => {
    const { client, projectRoot, store } = await connectWithSyntheticHistory();
    const phrase = "Quartz zephyr fixture";
    const longTail = "Synthetic quartz zephyr fixture remains open pending verification. ".repeat(45);
    const expectedItemCount = 12 * 5;

    for (let sourceIndex = 0; sourceIndex < 12; sourceIndex += 1) {
      vi.setSystemTime(Date.now() + 60_000);
      const nextSteps = Array.from(
        { length: 5 },
        (_, itemIndex) => `${phrase} source ${sourceIndex + 1} item ${itemIndex + 1}. ${longTail}`,
      );
      const longSourceTitle = `${phrase} source ${sourceIndex + 1} ${"synthetic session title details ".repeat(5)}`;
      const source = store.finalizeSession({
        projectRoot,
        idempotencyKey: `response-size-long-outstanding-${sourceIndex}`,
        title: longSourceTitle,
        summary: `Created long synthetic ${phrase.toLocaleLowerCase()} items for source ${sourceIndex + 1}.`,
        workSummary: {
          outcomes: ["Created fictional long outstanding-item fixtures."],
          scope: [],
          decisions: [],
          verification: ["The response-budget fixture is synthetic."],
          nextSteps,
        },
        changedFiles: [],
        verification: { status: "passed", summary: "Synthetic fixture verification passed." },
      });
      if (source.outcome !== "finalized") {
        throw new Error(`Expected long synthetic source ${sourceIndex}; received ${source.outcome}.`);
      }
    }

    const context = await serializedMcpPayload(client, "work_get_context", {
      projectRoot,
      task: phrase.toLocaleLowerCase(),
    });
    const contextValue = context.value as {
      relevant?: {
        outstandingItems?: {
          items: Array<{ id: string; sourceSessionId: string; text: string; textTruncated?: boolean }>;
          total: number;
          omitted: number;
          hint?: string;
        };
      };
    };
    const contextItems = contextValue.relevant?.outstandingItems;
    expect(context.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.contextWithTask);
    expect(contextItems?.total).toBeGreaterThanOrEqual(expectedItemCount);
    expect(contextItems?.items).toHaveLength(5);
    expect(contextItems?.omitted).toBe((contextItems?.total ?? 0) - 5);
    expect(contextItems?.hint).toContain("仍未處理");
    expect(contextItems?.items.every((item) => item.text.length <= 240 && item.textTruncated === true)).toBe(true);
    expect(contextItems?.items.every((item) => Object.keys(item).every((key) => CONTEXT_ITEM_KEYS.has(key)))).toBe(
      true,
    );
    expect(JSON.stringify(contextItems).length).toBeLessThanOrEqual(RESPONSE_BUDGETS.contextRelatedOutstandingItems);

    const pending = store.listOutstandingItems({ projectRoot, status: "pending", pageSize: 100 });
    if (pending.outcome !== "outstanding_items") throw new Error("Expected pending response-budget fixture items.");
    const supersededItem = pending.items.find((item) => item.text.startsWith(`${phrase} source `));
    if (!supersededItem) throw new Error("Expected a long pending item to supersede in the finalize fixture.");

    const newNextStep = `${phrase} new follow-up for the next verification pass.`;
    vi.setSystemTime(Date.now() + 60_000);
    const finalized = await serializedFinalizePayload(client, {
      projectRoot,
      idempotencyKey: "response-size-finalize-with-related-outstanding-items",
      title: `${phrase} replacement`,
      summary: `Replaced one old ${phrase.toLocaleLowerCase()} item after verification.`,
      workSummary: {
        outcomes: ["Recorded one verified replacement."],
        scope: [],
        decisions: [],
        verification: ["The synthetic replacement was verified."],
        nextSteps: [newNextStep],
      },
      changedFiles: [],
      verification: { status: "passed", summary: "Synthetic replacement verification passed." },
      supersededOutstandingItemIds: [supersededItem.id],
    });
    const finalizeValue = finalized.value as {
      session: { id: string };
      related: { items: Array<{ id: string; sourceSessionId: string }>; omitted?: number };
    };
    const related = finalizeValue.related;
    // The receipt is one finite shape; the old per-field budgets (4,000 and 3,000) are retired.
    expect(finalized.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.finalizeReceipt);
    expect(finalizeValue).not.toHaveProperty("supersededOutstandingItemIds");
    expect(related.items.length).toBeGreaterThan(0);
    expect(related.items.every((item) => Object.keys(item).every((key) => POINTER_KEYS.has(key)))).toBe(true);
    expect(related.items.map((item) => item.id)).not.toContain(supersededItem.id);
    expect(related.items.every((item) => item.sourceSessionId !== finalizeValue.session.id)).toBe(true);
    expect(JSON.stringify(finalizeValue)).not.toContain(newNextStep);
  });

  it("keeps the finalize receipt within budget when many long pending items are possible duplicates", async () => {
    const { client, projectRoot, store } = await connectWithSyntheticHistory();
    const longTail = "Synthetic read volume work remains open pending verification. ".repeat(45);

    for (let sourceIndex = 0; sourceIndex < 12; sourceIndex += 1) {
      vi.setSystemTime(Date.now() + 60_000);
      const source = store.finalizeSession({
        projectRoot,
        idempotencyKey: `response-size-duplicate-source-${sourceIndex}`,
        title: `Duplicate fixture source ${sourceIndex + 1}`,
        summary: `Created long synthetic duplicate items for source ${sourceIndex + 1}.`,
        workSummary: {
          outcomes: ["Created fictional long outstanding-item fixtures."],
          scope: [],
          decisions: [],
          verification: ["The response-budget fixture is synthetic."],
          nextSteps: Array.from(
            { length: 5 },
            (_, itemIndex) => `#474 read volume item ${sourceIndex + 1}.${itemIndex + 1}. ${longTail}`,
          ),
        },
        changedFiles: [],
        verification: { status: "passed", summary: "Synthetic fixture verification passed." },
      });
      if (source.outcome !== "finalized") throw new Error(`Expected synthetic source; received ${source.outcome}.`);
    }

    vi.setSystemTime(Date.now() + 60_000);
    const finalized = await serializedFinalizePayload(client, {
      projectRoot,
      idempotencyKey: "response-size-finalize-possible-duplicates",
      title: "Duplicate fixture follow-up",
      summary: "Wrote one next step that repeats pending work.",
      workSummary: {
        outcomes: ["Recorded one synthetic next step."],
        scope: [],
        decisions: [],
        verification: ["The synthetic next step was recorded."],
        nextSteps: ["Plan the unrelated cleanup.", "#474 read volume improvement."],
      },
      changedFiles: [],
      verification: { status: "passed", summary: "Synthetic verification passed." },
    });
    const related = (
      finalized.value as { related: { items: Array<{ possibleDuplicateOf?: number }>; omitted?: number } }
    ).related;
    expect(related.items.length).toBeGreaterThan(0);
    expect(related.items.every((item) => item.possibleDuplicateOf === 1)).toBe(true);
    expect(related.items.length + (related.omitted ?? 0)).toBeGreaterThanOrEqual(5);
    expect(finalized.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.finalizeReceipt);
  });

  it("keeps focused context and recall within budget when many Knowledge records match through appliesTo", async () => {
    const { client, projectRoot, store } = await connectWithSyntheticHistory();
    const guidance = "Synthetic guidance for the fictional tidal gate retains its calibration notes. ".repeat(8);
    for (let index = 0; index < 14; index += 1) {
      const recorded = store.recordKnowledge(
        {
          projectRoot,
          idempotencyKey: `response-size-applies-to-${index}`,
          kind: index % 2 === 0 ? "pattern" : "gotcha",
          title: `Tidal gate calibration rule ${index}`,
          body: `${guidance}${index}`,
          appliesTo: ["packages/example-3/**", "packages/example-3/src/context.ts"],
        },
        "agent",
      );
      if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected synthetic appliesTo Knowledge.");
    }
    const paths = ["packages/example-3/src/context.ts"];

    const context = await serializedMcpPayload(client, "work_get_context", { projectRoot, task: "tidal gate", paths });
    const contextValue = context.value as { relevant?: { knowledge: Array<{ id: string; title: string }> } };
    expect(context.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.contextWithTask);
    expect(contextValue.relevant?.knowledge.length ?? 0).toBeGreaterThanOrEqual(1);
    expect(contextValue.relevant?.knowledge.length ?? 0).toBeLessThanOrEqual(5);
    console.info(
      `appliesTo context (characters, bytes): ${JSON.stringify({ taskAndPaths: context.length, taskAndPathsBytes: context.bytes })}`,
    );

    const pathsOnly = await serializedMcpPayload(client, "work_get_context", { projectRoot, paths });
    const pathsOnlyValue = pathsOnly.value as { relevant?: { knowledge: Array<{ title: string }> } };
    expect(pathsOnly.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.contextWithTask);
    expect(pathsOnlyValue.relevant?.knowledge.some((item) => item.title.startsWith("Tidal gate"))).toBe(true);

    const recall = await serializedMcpPayload(client, "work_recall", { projectRoot, paths });
    const recallValue = recall.value as { hits: Array<{ type: string; title: string }> };
    expect(recall.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.recallDefault);
    expect(recallValue.hits.some((hit) => hit.type === "knowledge" && hit.title.startsWith("Tidal gate"))).toBe(true);
  });

  it("lists path-matched possiblyStale Knowledge with title and path inside the task budget", async () => {
    const { client, projectRoot, store } = await connectWithSyntheticHistory();
    const guidance = "Synthetic guidance for the fictional weir keeps its sluice calibration notes. ".repeat(8);
    const ids: string[] = [];
    for (let index = 0; index < 10; index += 1) {
      const recorded = store.recordKnowledge(
        {
          projectRoot,
          idempotencyKey: `response-size-stale-path-${index}`,
          kind: "gotcha",
          title: `Weir sluice calibration rule ${index} that applies to every file under the weir directory`,
          body: `${guidance}${index}`,
          appliesTo: ["packages/weir/**"],
        },
        "agent",
      );
      if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected synthetic path Knowledge.");
      ids.push(recorded.knowledge.id);
    }
    vi.setSystemTime(Date.now() + 60_000);
    const later = store.finalizeSession({
      projectRoot,
      idempotencyKey: "response-size-stale-path-session",
      title: "Adjust fictional weir sluice",
      summary: "Changed the fictional weir sluice.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: ["packages/weir/src/sluice.ts"],
      verification: { status: "passed" },
    });
    if (later.outcome !== "finalized") throw new Error("Expected the later Session to finalize.");

    const context = await serializedMcpPayload(client, "work_get_context", {
      projectRoot,
      task: "weir sluice",
      paths: ["packages/weir/src/gate.ts"],
    });
    const value = context.value as {
      relevant?: { knowledge: Array<{ id: string }> };
      recentKnowledge: Array<{ id: string }>;
      omitted?: Array<{
        section: string;
        moreIds?: number;
        ids?: string[];
        entries?: Array<{ id: string; title?: string; path?: string; possiblyStale?: boolean }>;
      }>;
    };
    console.info(
      `Path-matched Knowledge context (characters, bytes): ${JSON.stringify({
        context: context.length,
        contextBytes: context.bytes,
        omitted: JSON.stringify(value.omitted ?? []).length,
        omittedBytes: Buffer.byteLength(JSON.stringify(value.omitted ?? [])),
      })}`,
    );
    expect(context.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.contextWithTask);
    expect(value.relevant?.knowledge.length ?? 0).toBeGreaterThanOrEqual(1);
    const omission = value.omitted?.find((candidate) => candidate.section === "relevant.knowledge");
    const withPath = (omission?.entries ?? []).filter((entry) => entry.path !== undefined);
    expect(withPath.length).toBeGreaterThanOrEqual(1);
    expect(withPath.length).toBeLessThanOrEqual(5);
    expect(withPath.every((entry) => entry.path === "packages/weir/**" && (entry.title?.length ?? 0) <= 60)).toBe(true);
    expect(omission?.moreIds ?? 0).toBe(0);
    const named = [
      ...(value.relevant?.knowledge ?? []).map((item) => item.id),
      ...value.recentKnowledge.map((item) => item.id),
      ...(value.omitted ?? []).flatMap((entry) => [...(entry.ids ?? []), ...(entry.entries ?? []).map((e) => e.id)]),
    ].filter((id) => ids.includes(id));
    expect(new Set(named).size).toBe(named.length);
  });

  it("returns a finalize receipt, not an echo, for a realistic request", async () => {
    const { client, projectRoot, store } = await connectWithSyntheticHistory();
    const changedFiles = Array.from({ length: 20 }, (_, index) =>
      index < 2 ? `packages/ledger/src/settlement-${index}.ts` : `apps/console/src/views/ledger-panel-${index}.vue`,
    );
    for (let index = 0; index < 6; index += 1) {
      vi.setSystemTime(Date.now() + 60_000);
      const source = store.finalizeSession({
        projectRoot,
        idempotencyKey: `response-size-receipt-source-${index}`,
        title: `Ledger settlement follow-up ${index}`,
        summary: "Left a fictional settlement check open for a later Session.",
        workSummary: {
          outcomes: [],
          scope: [],
          decisions: [],
          verification: [],
          nextSteps: [`Confirm the fictional settlement rounding rule ${index} against the ledger panel totals.`],
        },
        changedFiles: [changedFiles[index % 2]!],
        verification: { status: "passed" },
      });
      if (source.outcome !== "finalized") throw new Error(`Expected receipt source ${index}.`);
    }
    const knowledgeIds: string[] = [];
    for (const [index, appliesTo] of [
      ["packages/ledger/src/settlement-0.ts"],
      ["apps/console/src/views/**"],
    ].entries()) {
      const recorded = store.recordKnowledge(
        {
          projectRoot,
          idempotencyKey: `response-size-receipt-knowledge-${index}`,
          kind: "gotcha",
          title: `Fictional ledger rule ${index}`,
          body: "Synthetic Knowledge for the finalize receipt budget.",
          appliesTo,
        },
        "agent",
      );
      if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected receipt Knowledge.");
      knowledgeIds.push(recorded.knowledge.id);
    }
    const sentence = (topic: string) =>
      `Completed the fictional ${topic} change and checked its settlement totals against the synthetic ledger fixtures.`;
    const summary = `${sentence("settlement rounding")} ${sentence("ledger panel")} ${sentence("export")}`;
    const workSummary = {
      outcomes: [sentence("rounding"), sentence("panel totals"), sentence("export header")],
      scope: [sentence("storage scope"), sentence("console scope")],
      decisions: [sentence("rounding decision"), sentence("panel decision")],
      verification: [sentence("unit test"), sentence("typecheck"), sentence("benchmark")],
      nextSteps: [`Confirm the fictional settlement rounding rule with the next synthetic ledger export.`],
    };
    const args = {
      projectRoot,
      idempotencyKey: "response-size-receipt",
      title: "Settle fictional ledger rounding and panel totals",
      startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
      summary,
      workSummary,
      changedFiles,
      changedFileChanges: changedFiles.map((path) => ({ path, status: "modified" })),
      changedFilesProvenance: changedFiles.map((path) => ({ path, sources: ["agent", "git"] })),
      verification: { status: "passed", summary: "Synthetic unit tests, typecheck and benchmark passed." },
    };
    expect(JSON.stringify(args).length).toBeGreaterThan(3_000);
    vi.setSystemTime(Date.now() + 60_000);
    const result = await client.callTool({
      name: "work_write_idempotent",
      arguments: { operation: "work_finalize_session", arguments: args },
    });
    expect(result.isError).not.toBe(true);
    const text = (result.content as Array<{ type: string; text?: string }>).find((item) => item.type === "text")!.text!;
    const value = JSON.parse(text) as {
      outcome: string;
      session: { id: string; changedFilesCount: number; changedFiles?: unknown };
      related?: { items: unknown[] };
      knowledgeToReview?: { items: Array<{ id: string }> };
    };
    expect(text.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.finalizeReceipt);
    expect(JSON.stringify(result.structuredContent).length).toBeLessThanOrEqual(RESPONSE_BUDGETS.finalizeReceipt + 200);
    expect(value).toMatchObject({ outcome: "finalized", session: { changedFilesCount: 20 } });
    expect(result.structuredContent).toMatchObject({ outcome: "finalized", sessionId: value.session.id });
    expect(value.session).not.toHaveProperty("changedFiles");
    expect(value.related?.items.length).toBeGreaterThan(0);
    expect(value.knowledgeToReview?.items.map((item) => item.id)).toEqual(knowledgeIds);
    expect(text).not.toContain(projectRoot);
    expect(text).not.toContain(tmpdir());
    for (const echoed of [args.title, summary, ...workSummary.outcomes, changedFiles[5]!]) {
      expect(text).not.toContain(echoed);
    }

    const { startedAt: _startedAt, ...withoutStart } = args;
    const missing = await client.callTool({
      name: "work_write_idempotent",
      arguments: {
        operation: "work_finalize_session",
        arguments: { ...withoutStart, idempotencyKey: "response-size-receipt-no-start" },
      },
    });
    const missingText = (missing.content as Array<{ type: string; text?: string }>).find(
      (item) => item.type === "text",
    )!.text!;
    expect(JSON.parse(missingText).next).toContain("started_at_missing");
    expect(missingText.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.finalizeReceipt);

    const { changedFileChanges: _changes, ...withoutStatuses } = args;
    const unstated = await client.callTool({
      name: "work_write_idempotent",
      arguments: {
        operation: "work_finalize_session",
        arguments: { ...withoutStatuses, idempotencyKey: "response-size-receipt-no-statuses" },
      },
    });
    const unstatedText = (unstated.content as Array<{ type: string; text?: string }>).find(
      (item) => item.type === "text",
    )!.text!;
    expect(JSON.parse(unstatedText).next).toContain("change_status_missing");
    expect(unstatedText).not.toContain(changedFiles[5]!);
    expect(unstatedText.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.finalizeReceipt);

    const gap = "Fictional console panel on a second platform was not exercised.";
    const gapsArgs = {
      ...args,
      idempotencyKey: "response-size-receipt-gaps",
      workSummary: { ...workSummary, nextSteps: [] },
      verification: { status: "passed", gaps: [gap] },
    };
    const gapsResult = await client.callTool({
      name: "work_write_idempotent",
      arguments: { operation: "work_finalize_session", arguments: gapsArgs },
    });
    const gapsText = (gapsResult.content as Array<{ type: string; text?: string }>).find(
      (item) => item.type === "text",
    )!.text!;
    expect(JSON.parse(gapsText).next).toContain("gaps_without_next_steps");
    expect(gapsText).not.toContain(gap);
    expect(gapsText.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.finalizeReceipt);

    const notRun = await client.callTool({
      name: "work_write_idempotent",
      arguments: {
        operation: "work_finalize_session",
        arguments: {
          ...gapsArgs,
          idempotencyKey: "response-size-receipt-gaps-not-run",
          verification: { status: "not_run", gaps: [gap] },
        },
      },
    });
    expect(notRun.isError).toBeFalsy();
  });

  it("bounds the unreported Knowledge reminder of a finalize receipt to ids", async () => {
    const { client, projectRoot, store } = await connectWithSyntheticHistory();
    const startedAt = new Date(Date.now()).toISOString();
    for (let index = 0; index < 6; index += 1) {
      vi.setSystemTime(Date.now() + 60_000);
      store.recordKnowledge(
        {
          projectRoot,
          idempotencyKey: `response-size-unreported-${index}`,
          kind: "gotcha",
          title: `Fictional orchard settlement reminder ${index} `.padEnd(300, "x"),
          body: "Synthetic Knowledge returned to the Agent before the save.",
        },
        "agent",
      );
    }
    vi.setSystemTime(Date.now() + 60_000);
    await client.callTool({
      name: "work_read",
      arguments: {
        operation: "work_search_knowledge",
        arguments: { projectRoot, q: "fictional orchard settlement reminder", limit: 10 },
      },
    });
    vi.setSystemTime(Date.now() + 60_000);
    const result = await client.callTool({
      name: "work_write_idempotent",
      arguments: {
        operation: "work_finalize_session",
        arguments: {
          projectRoot,
          idempotencyKey: "response-size-unreported-knowledge",
          title: "Settle the fictional orchard reminder",
          startedAt,
          summary: "Settled the fictional orchard reminder against the synthetic ledger.",
          workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
          changedFiles: [],
          verification: { status: "passed" },
        },
      },
    });
    const text = (result.content as Array<{ type: string; text?: string }>).find((item) => item.type === "text")!.text!;
    const value = JSON.parse(text) as {
      unreportedKnowledge?: { items: Array<{ id: string }>; omitted?: number };
    };
    const reminder = JSON.stringify({ unreportedKnowledge: value.unreportedKnowledge });
    console.info(
      `Unreported Knowledge reminder: ${reminder.length} of ${text.length} UTF-16 code units, ` +
        `${Buffer.byteLength(reminder)} of ${Buffer.byteLength(text)} bytes`,
    );
    // Ids only: storage hands over 3 of 6, the receipt says 3 are omitted, and no title is echoed, however long.
    expect(value.unreportedKnowledge?.items).toHaveLength(3);
    expect(value.unreportedKnowledge?.omitted).toBe(3);
    expect(text).not.toContain("Fictional orchard settlement reminder");
    expect(text.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.finalizeReceipt);
  });

  it("answers the in-place Session updates with receipts, not an echo of the Session", async () => {
    const { client, projectRoot, store } = await connectWithSyntheticHistory();
    const sentence = (topic: string) =>
      `Completed the fictional ${topic} change and checked its settlement totals against the synthetic ledger fixtures.`;
    const changedFiles = Array.from({ length: 20 }, (_, index) => `packages/ledger/src/receipt-${index}.ts`);
    vi.setSystemTime(Date.now() + 60_000);
    const finalized = store.finalizeSession({
      projectRoot,
      idempotencyKey: "response-size-update-receipts",
      title: "Settle fictional ledger rounding before the update receipts",
      summary: `${sentence("settlement rounding")} ${sentence("ledger panel")}`,
      workSummary: {
        outcomes: [sentence("rounding"), sentence("panel totals")],
        scope: [sentence("storage scope")],
        decisions: [sentence("rounding decision")],
        verification: [sentence("unit test"), sentence("typecheck")],
        nextSteps: [],
      },
      changedFiles,
      changedFilesProvenance: changedFiles.map((path) => ({ path, sources: ["agent", "git"] })),
      verification: { status: "passed", summary: "Synthetic unit tests and typecheck passed." },
    });
    if (finalized.outcome !== "finalized") throw new Error("Expected the update receipt source Session.");
    const sessionId = finalized.session.id;
    const workSummary = {
      outcomes: [sentence("corrected rounding"), sentence("corrected panel totals")],
      scope: [sentence("corrected storage scope")],
      decisions: [{ text: sentence("corrected rounding decision"), origin: "user_requested" }],
      verification: [sentence("corrected unit test")],
      nextSteps: [],
    };
    const calls = [
      {
        operation: "work_update_session_metadata",
        args: {
          sessionId,
          changedFiles,
          changedFileChanges: changedFiles.map((path) => ({ path, status: "modified" })),
          verification: { status: "passed", summary: "Re-ran the synthetic suite." },
        },
        outcome: "updated",
        echoed: [changedFiles[5]!],
      },
      {
        operation: "work_update_session_summary",
        args: { sessionId, idempotencyKey: "response-size-summary-receipt", summary: sentence("corrected summary") },
        outcome: "summary_updated",
        echoed: [sentence("corrected summary"), sentence("settlement rounding")],
      },
      {
        operation: "work_update_session_title",
        args: { sessionId, title: "Settle fictional ledger rounding after the correction" },
        outcome: "title_updated",
        echoed: ["Settle fictional ledger rounding after the correction"],
      },
      {
        operation: "work_update_session_work_summary",
        args: { sessionId, idempotencyKey: "response-size-work-summary-receipt", mode: "replace", workSummary },
        outcome: "work_summary_updated",
        echoed: [sentence("corrected rounding"), sentence("rounding"), sentence("corrected rounding decision")],
      },
    ];
    const sizes: Record<string, number> = {};
    const byteSizes: Record<string, number> = {};
    for (const call of calls) {
      vi.setSystemTime(Date.now() + 60_000);
      const result = await client.callTool({
        name: "work_write_overwrite",
        arguments: { operation: call.operation, arguments: call.args },
      });
      expect(result.isError, call.operation).not.toBe(true);
      const text = (result.content as Array<{ type: string; text?: string }>).find(
        (item) => item.type === "text",
      )!.text!;
      const value = JSON.parse(text) as { outcome: string; session: Record<string, unknown> };
      sizes[call.operation] = text.length;
      byteSizes[call.operation] = Buffer.byteLength(text);
      expect(text.length, call.operation).toBeLessThanOrEqual(RESPONSE_BUDGETS.sessionUpdateReceipt);
      expect(value.outcome).toBe(call.outcome);
      expect(value.session).toMatchObject({ id: sessionId, verificationStatus: "passed", changedFilesCount: 20 });
      expect(Object.keys(value.session).sort()).toEqual(
        // writeRevision: what the next private selection of this Session is made against (#675).
        [
          "changedFilesCount",
          "completedAt",
          "executionStatus",
          "id",
          "updatedAt",
          "verificationStatus",
          "writeRevision",
        ].sort(),
      );
      expect(result.structuredContent).toMatchObject({ sessionId, verification: { status: "passed" } });
      for (const echoed of call.echoed) expect(text, call.operation).not.toContain(echoed);
      expect(text).not.toContain(projectRoot);
    }
    console.info(`Session update receipt sizes (characters): ${JSON.stringify(sizes)}`);
    console.info(`Session update receipt sizes (bytes): ${JSON.stringify(byteSizes)}`);
    expect(store.getSessionDetail(sessionId)?.session).toMatchObject({
      title: "Settle fictional ledger rounding after the correction",
      summary: sentence("corrected summary"),
      workSummary: { decisions: [sentence("corrected rounding decision")] },
    });
  });

  it("bounds cleanup reads while retaining all selected item and later Session IDs", async () => {
    const { client, projectId, projectRoot, store } = await connectWithSyntheticHistory();

    const longItem = `Verify this synthetic cleanup obligation against later source Sessions. ${"bounded item evidence ".repeat(160)}`;
    vi.setSystemTime(Date.now() + 60_000);
    const additionalSource = store.finalizeSession({
      projectRoot,
      idempotencyKey: "response-size-cleanup-additional-source",
      title: `Long cleanup snapshot source ${"source title detail ".repeat(14)}`,
      summary: "Synthetic source Session adding the fifth cleanup snapshot item.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [],
        verification: ["The synthetic cleanup source is valid."],
        nextSteps: [longItem],
      },
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (additionalSource.outcome !== "finalized") {
      throw new Error(`Expected the fifth cleanup source; received ${additionalSource.outcome}.`);
    }

    const laterSessionIds: string[] = [];
    for (let index = 0; index < 10; index += 1) {
      vi.setSystemTime(Date.now() + 60_000);
      const source = store.finalizeSession({
        projectRoot,
        idempotencyKey: `response-size-cleanup-later-source-${index}`,
        title: `Later cleanup evidence ${index} ${"long source title detail ".repeat(12)}`,
        summary: `Synthetic later cleanup evidence summary ${"verified bounded context detail ".repeat(90)}`,
        workSummary: {
          outcomes: Array.from(
            { length: 20 },
            (_, outcomeIndex) =>
              `Verified cleanup outcome ${outcomeIndex + 1} ${"supporting evidence detail ".repeat(80)}`,
          ),
          scope: [],
          decisions: [],
          verification: ["The later evidence Session is synthetic and finalized."],
          nextSteps: [],
        },
        changedFiles: [],
        verification: { status: "passed" },
      });
      if (source.outcome !== "finalized") {
        throw new Error(`Expected later cleanup evidence Session ${index}; received ${source.outcome}.`);
      }
      laterSessionIds.push(source.session.id);
      for (let pullRequest = 0; pullRequest < 4; pullRequest += 1) {
        const attached = store.attachEvidence({
          sessionId: source.session.id,
          kind: "pull_request",
          reference: `https://github.com/example/cleanup-fixture/pull/${index * 10 + pullRequest + 1}`,
          summary: "Synthetic later-session pull request pointer.",
        });
        if (attached.outcome !== "evidence_attached") {
          throw new Error(`Expected synthetic PR evidence; received ${attached.outcome}.`);
        }
      }
    }

    vi.setSystemTime(Date.now() + 60_000);
    const created = store.createOutstandingCleanupRequest({
      projectId,
      idempotencyKey: "response-size-cleanup-request",
    });
    if (created.outcome !== "outstanding_cleanup_request_created") {
      throw new Error(`Expected a cleanup request; received ${created.outcome}.`);
    }
    type CleanupContextPage = Extract<
      ReturnType<typeof store.getOutstandingCleanupContext>,
      { outcome: "outstanding_cleanup_context" }
    >;
    // A complete answer carries no completeness through MCP.
    const nextCursorOf = (page: CleanupContextPage): string | undefined =>
      page.completeness?.state === "partial" && "nextCursor" in page.completeness
        ? page.completeness.nextCursor
        : undefined;
    const directPages: CleanupContextPage[] = [];
    for (let cursor: string | undefined, first = true; first || cursor; first = false) {
      const page = store.getOutstandingCleanupContext({ requestId: created.request.id, ...(cursor ? { cursor } : {}) });
      if (page.outcome !== "outstanding_cleanup_context") throw new Error("Expected direct cleanup context.");
      directPages.push(page);
      cursor = nextCursorOf(page);
    }
    const directContext = {
      items: directPages.flatMap((page) => page.items),
      sessions: directPages.flatMap((page) => page.sessions),
      truncated: directPages.some((page) => page.truncated),
    };
    expect(directContext.items).toHaveLength(5);
    // Newest first: the ten later Sessions, then the 20 of the synthetic history completed after the earliest item's
    // source (a page-number read showed the first ten).
    expect(directContext.sessions).toHaveLength(30);
    expect(directContext.sessions.slice(0, 10).map((session) => session.id)).toEqual(laterSessionIds.slice().reverse());
    expect(directContext.sessions.slice(0, 10).every((session) => session.pullRequests.length > 0)).toBe(true);
    expect(directContext.sessions.slice(0, 10).every((session) => session.pullRequestsOmitted > 0)).toBe(true);
    expect(directContext.truncated).toBe(true);

    const requestsPayload = await serializedMcpPayload(client, "work_list_outstanding_cleanup_requests", {
      projectId,
      status: "pending",
    });
    const requests = requestsPayload.value as {
      items: Array<{ id: string; itemCount: number; status: string }>;
      completeness?: unknown;
    };
    expect(requestsPayload.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.outstandingCleanupRequestPage);
    // A complete list carries no completeness.
    expect(requests.completeness).toBeUndefined();
    expect(requests.items).toEqual([
      expect.objectContaining({ id: created.request.id, itemCount: 5, status: "pending" }),
    ]);

    const genericContext = await serializedMcpPayload(client, "work_get_context", {
      projectRoot,
      task: query,
    });
    const genericContextValue = genericContext.value as {
      pendingRequests: { outstandingCleanup?: Array<{ id: string; itemCount: number; status: string }> };
    };
    expect(genericContext.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.contextWithOutstandingCleanup);
    expect(genericContextValue.pendingRequests.outstandingCleanup).toEqual([
      expect.objectContaining({ id: created.request.id, itemCount: 5, status: "pending" }),
    ]);

    const mcpPages: CleanupContextPage[] = [];
    let maxContextLength = 0;
    let maxContextBytes = 0;
    for (let cursor: string | undefined, first = true; first || cursor; first = false) {
      const payload = await serializedMcpPayload(client, "work_get_outstanding_cleanup_context", {
        requestId: created.request.id,
        ...(cursor ? { cursor } : {}),
      });
      expect(payload.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.outstandingCleanupContext);
      maxContextLength = Math.max(maxContextLength, payload.length);
      maxContextBytes = Math.max(maxContextBytes, payload.bytes);
      const page = payload.value as CleanupContextPage;
      mcpPages.push(page);
      cursor = nextCursorOf(page);
    }
    const context = {
      items: mcpPages.flatMap((page) => page.items),
      sessions: mcpPages.flatMap((page) => page.sessions),
      truncated: mcpPages.some((page) => page.truncated),
    };
    expect(mcpPages.length).toBeGreaterThan(1);
    expect(context.items.map((item) => item.id)).toEqual(directContext.items.map((item) => item.id));
    expect(context.sessions.map((session) => session.id)).toEqual(directContext.sessions.map((session) => session.id));
    expect(context.items.some((item) => item.textTruncated || item.sourceSessionTitleTruncated)).toBe(true);
    expect(
      context.sessions.some(
        (session) => session.titleTruncated || session.summaryTruncated || session.outcomesTruncated,
      ),
    ).toBe(true);
    expect(context.truncated).toBe(true);
    expect(maxContextLength).toBeGreaterThan(15_000);
    console.info(
      `Max MCP cleanup evidence context size: ${maxContextLength} UTF-16 code units, ${maxContextBytes} bytes`,
    );

    const submitted = store.submitOutstandingCleanupProposals({
      requestId: created.request.id,
      idempotencyKey: "response-size-cleanup-submission",
      examinedItemIds: directContext.items.map((item) => item.id),
      proposals: directContext.items.map((item) => ({
        itemId: item.id,
        status: "completed",
        reason: "Synthetic response-size proposal backed by a later same-project source Session.",
        evidenceSessionIds: [laterSessionIds[0]!],
      })),
    });
    if (submitted.outcome !== "outstanding_cleanup_proposals_submitted") {
      throw new Error(`Expected cleanup proposals; received ${submitted.outcome}.`);
    }
    const proposals = store.listOutstandingCleanupProposals({ requestId: created.request.id, pageSize: 100 });
    if (proposals.outcome !== "outstanding_cleanup_proposals") {
      throw new Error("Expected a synthetic cleanup proposal page.");
    }
    expect(JSON.stringify(proposals).length).toBeLessThanOrEqual(RESPONSE_BUDGETS.outstandingCleanupProposalPage);
    expect(proposals.proposals).toHaveLength(5);
    expect(proposals.proposals.every((proposal) => proposal.evidenceSessionIds.length === 1)).toBe(true);
  });

  it("bounds the Agent review context page with long decisions, candidates and Session excerpts", async () => {
    const projectRoot = mkdtempSync(join(tmpdir(), "work-intelligence-agent-review-response-size-"));
    cleanups.push(() => rmSync(projectRoot, { recursive: true, force: true }));
    const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
    buildProjections(store);
    cleanups.push(() => store.close());
    const project = store.addProject("Synthetic Agent Review Project", projectRoot);
    store.updateProject(project.id, { status: "tracked" });
    const long = (label: string) => `${label} `.repeat(400).trim();
    const sessionIds: string[] = [];
    for (let index = 0; index < 12; index += 1) {
      const finalized = store.finalizeSession({
        projectRoot,
        idempotencyKey: `agent-review-size-${index}`,
        title: `Synthetic review source ${index} ${long("title")}`.slice(0, 300),
        summary: "Fictional source for Agent review response-budget coverage.",
        workSummary: {
          outcomes: [long(`outcome-${index}`), long(`second-outcome-${index}`)],
          scope: [],
          decisions: [{ text: long(`decision-${index}`), origin: "agent_autonomous" }],
          verification: [],
          nextSteps: [],
        },
        changedFiles: [],
        verification: { status: "passed" },
      });
      if (finalized.outcome !== "finalized")
        throw new Error(`Expected a source Session; received ${finalized.outcome}.`);
      sessionIds.push(finalized.session.id);
    }
    const candidateRequest = store.requestKnowledgeCandidates(projectRoot);
    if (candidateRequest.outcome !== "knowledge_candidate_request") throw new Error("Expected a candidate request.");
    const candidates = store.submitKnowledgeCandidates({
      requestId: candidateRequest.request.id,
      candidates: sessionIds.slice(-6).map((sourceSessionId, index) => ({
        sourceSessionId,
        kind: "gotcha" as const,
        title: `Synthetic candidate ${index} ${long("candidate-title")}`.slice(0, 300),
        body: long(`candidate-body-${index}`),
        rationale: long(`candidate-rationale-${index}`),
      })),
    });
    if (candidates.outcome !== "knowledge_candidates_submitted") throw new Error("Expected submitted candidates.");

    const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
    const client = new Client({ name: "agent-review-size-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(() => client.close());

    const request = await serializedMcpPayload(
      client,
      "work_request_agent_review",
      { projectRoot, idempotencyKey: "agent-review-size-request" },
      "work_write_idempotent",
    );
    expect(request.value).toMatchObject({ outcome: "agent_review_request", request: { itemCount: 18 } });

    const { pages, maxLength, maxBytes } = await agentReviewContextPages(client, projectRoot);
    expect(pages.flatMap((page) => page.items)).toHaveLength(18);
    expect(pages.some((page) => page.truncated)).toBe(true);
    expect(pages.every((page) => page.items.length > 0)).toBe(true);
    expect(maxLength).toBeGreaterThan(12_000);
    console.info(`Max MCP Agent review context size: ${maxLength} UTF-16 code units, ${maxBytes} bytes`);
  });

  it("bounds the Agent review context page with long Knowledge in doubt, many later Sessions and existing Knowledge", async () => {
    const projectRoot = mkdtempSync(join(tmpdir(), "work-intelligence-agent-review-knowledge-size-"));
    cleanups.push(() => rmSync(projectRoot, { recursive: true, force: true }));
    const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
    buildProjections(store);
    cleanups.push(() => store.close());
    const project = store.addProject("Synthetic Knowledge Review Project", projectRoot);
    store.updateProject(project.id, { status: "tracked" });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2030, 0, 1));
    const tick = () => vi.setSystemTime(Date.now() + 60_000);
    const long = (label: string) => `${label} `.repeat(1_500).trim();
    const record = (key: string, title: string, body: string, appliesTo: string[]) => {
      tick();
      const result = store.recordKnowledge(
        {
          projectRoot,
          idempotencyKey: key,
          kind: "gotcha",
          title: title.slice(0, 300),
          body,
          tags: ["synthetic", "review"],
          references: ["docs/synthetic-reference.md"],
          appliesTo,
        },
        "agent",
      );
      if (result.outcome !== "knowledge_recorded")
        throw new Error(`Expected recorded Knowledge; got ${result.outcome}.`);
    };
    for (let index = 0; index < 12; index += 1) {
      record(`knowledge-size-doubt-${index}`, `Doubtful ${index} ${long("title")}`, long(`body-${index}`), [
        "src/synthetic/**",
      ]);
    }
    for (let index = 0; index < 40; index += 1) {
      record(
        `knowledge-size-existing-${index}`,
        `Existing ${index} ${long("existing")}`,
        `Existing body ${index}.`,
        [],
      );
    }
    for (let index = 0; index < 14; index += 1) {
      tick();
      const finalized = store.finalizeSession({
        projectRoot,
        idempotencyKey: `knowledge-size-later-${index}`,
        title: `Later synthetic work ${index} ${long("title")}`.slice(0, 300),
        summary: "Fictional later Session for Knowledge review response-budget coverage.",
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: Array.from({ length: 6 }, (_, file) => `src/synthetic/module-${index}-${file}.ts`),
        verification: { status: "passed" },
      });
      if (finalized.outcome !== "finalized") throw new Error(`Expected a later Session; got ${finalized.outcome}.`);
    }

    const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
    const client = new Client({ name: "agent-review-knowledge-size-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(() => client.close());

    const request = await serializedMcpPayload(
      client,
      "work_request_agent_review",
      { projectRoot, idempotencyKey: "agent-review-knowledge-size-request" },
      "work_write_idempotent",
    );
    expect(request.value).toMatchObject({ outcome: "agent_review_request", request: { knowledgeCount: 12 } });

    const { pages, maxLength, maxBytes } = await agentReviewContextPages(client, projectRoot);
    const items = pages.flatMap((page) => page.items) as Array<{ itemKind: string }>;
    expect(items).toHaveLength(12);
    expect(items.every((item) => item.itemKind === "knowledge")).toBe(true);
    // Each body is sent whole now (#698), so no page is cut here; an item that was would come without `seen`.
    expect((items as Array<{ seen?: string }>).every((item) => item.seen !== undefined)).toBe(true);
    expect(maxLength).toBeGreaterThan(12_000);
    console.info(`Max MCP Agent review Knowledge context size: ${maxLength} UTF-16 code units, ${maxBytes} bytes`);
  });

  it("returns an imported item whose source identity is wider than an answer, marking the identity", async () => {
    const projectRoot = mkdtempSync(join(tmpdir(), "work-intelligence-long-cleanup-identity-"));
    cleanups.push(() => rmSync(projectRoot, { recursive: true, force: true }));
    const source = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
    buildProjections(source);
    const imported = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
    buildProjections(imported);
    cleanups.push(
      () => source.close(),
      () => imported.close(),
    );

    const project = source.addProject("Synthetic Long Identity Project", projectRoot);
    source.updateProject(project.id, { status: "tracked" });
    const finalized = source.finalizeSession({
      projectRoot,
      idempotencyKey: "long-cleanup-identity-source",
      title: "Synthetic long identity source",
      summary: "Fictional source for cleanup response-budget coverage.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [],
        verification: ["The synthetic long-identity fixture is valid."],
        nextSteps: ["Preserve the complete source identity in cleanup context."],
      },
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (finalized.outcome !== "finalized") {
      throw new Error(`Expected the synthetic source Session; received ${finalized.outcome}.`);
    }
    const created = source.createOutstandingCleanupRequest({
      projectId: project.id,
      idempotencyKey: "long-cleanup-identity-request",
    });
    if (created.outcome !== "outstanding_cleanup_request_created") {
      throw new Error(`Expected the synthetic cleanup request; received ${created.outcome}.`);
    }

    const longSessionId = `synthetic-session-${"identity-".repeat(3_000)}`;
    const bundle = structuredClone(source.exportProjectData({ projectIds: [project.id] }));
    for (const rows of Object.values(bundle.tables)) {
      for (const row of rows) {
        for (const [key, value] of Object.entries(row)) {
          if (value === finalized.session.id) (row as Record<string, unknown>)[key] = longSessionId;
        }
      }
    }
    expect(longSessionId.length).toBeGreaterThan(RESPONSE_BUDGETS.outstandingCleanupContext);
    expect(projectDataExportSchema.safeParse(bundle).success).toBe(true);
    imported.importProjectData({ bundle });
    imported.updateProject(project.id, { status: "tracked" });

    const importedDb = (imported as unknown as { db: DatabaseSync }).db;
    // The request is open, so the import leaves it; hold it here with the identity the file gives its rows.
    for (const table of ["outstanding_cleanup_requests", "outstanding_cleanup_request_items"] as const) {
      insertShared(importedDb, table, bundle.tables[table]);
    }
    expect(
      importedDb
        .prepare(
          `SELECT ci.source_session_id, s.id AS session_id
           FROM outstanding_cleanup_request_items ci
           JOIN sessions s ON s.id = ci.source_session_id AND s.project_id = ci.project_id
           WHERE ci.request_id = ?`,
        )
        .get(created.request.id),
    ).toEqual({ source_session_id: longSessionId, session_id: longSessionId });

    const server = createWorkIntelligenceMcpServer(imported, "0.1.0-test", LATEST_SCHEMA_VERSION);
    const client = new Client({ name: "long-cleanup-identity-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(() => client.close());

    // No write accepts an id this wide and a cut one would name another record, so the answer marks it.
    const context = await serializedMcpPayload(client, "work_get_outstanding_cleanup_context", {
      requestId: created.request.id,
    });
    const value = context.value as {
      outcome: string;
      items: Array<Record<string, unknown>>;
      sessions: unknown[];
    };
    expect(value.outcome).toBe("outstanding_cleanup_context");
    expect(value.items).toEqual([expect.objectContaining({ sourceSessionIdOmitted: "too_wide" })]);
    expect(value.items[0]).not.toHaveProperty("sourceSessionId");
    expect(value.sessions).toEqual([]);
    expect(context.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.outstandingCleanupContext);
  });

  it("preserves long imported item text while bounding MCP pages", async () => {
    const projectRoot = mkdtempSync(join(tmpdir(), "work-intelligence-legacy-item-response-size-"));
    cleanups.push(() => rmSync(projectRoot, { recursive: true, force: true }));
    const source = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
    buildProjections(source);
    cleanups.push(() => source.close());
    const imported = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
    buildProjections(imported);
    cleanups.push(() => imported.close());
    const roundTrip = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
    buildProjections(roundTrip);
    cleanups.push(() => roundTrip.close());

    const project = source.addProject("Synthetic Legacy Items", projectRoot);
    source.updateProject(project.id, { status: "tracked" });
    for (let index = 0; index < 5; index += 1) {
      const result = source.finalizeSession({
        projectRoot,
        idempotencyKey: `legacy-item-response-session-${index}`,
        title: `Synthetic legacy item source ${index}`,
        summary: `Saved fictional source Session ${index}.`,
        workSummary: {
          outcomes: [`Saved fictional source Session ${index}.`],
          scope: [],
          decisions: [],
          verification: ["The synthetic source record is valid."],
          nextSteps: ["Short source text before portable import."],
        },
        changedFiles: [],
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") {
        throw new Error(`Expected synthetic source Session ${index}; received ${result.outcome}.`);
      }
    }

    const fullText = `Imported legacy open-item text. ${"This verified source-linked item remains complete in storage. ".repeat(80)}`;
    expect(fullText.length).toBeGreaterThan(4_000);
    const bundle = structuredClone(source.exportProjectData({ projectIds: [project.id] }));
    for (const item of bundle.tables.outstanding_items) {
      item.text = fullText;
      const session = bundle.tables.sessions.find((row) => row.id === item.source_session_id);
      if (!session) throw new Error("Expected a source Session for every synthetic outstanding item.");
      session.work_summary_json = JSON.stringify({
        outcomes: [],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: [fullText],
      });
    }
    expect(projectDataExportSchema.safeParse(bundle).success).toBe(true);
    imported.importProjectData({ bundle });
    imported.updateProject(project.id, { status: "tracked" });

    const importedItems = imported.listOutstandingItems({ projectRoot });
    if (importedItems.outcome !== "outstanding_items") {
      throw new Error("Expected imported synthetic outstanding items.");
    }
    expect(importedItems.items).toHaveLength(5);
    expect(importedItems.items.every((item) => item.text === fullText)).toBe(true);

    const importedBundle = imported.exportProjectData({ projectIds: [project.id] });
    expect(importedBundle.tables.outstanding_items.every((item) => item.text === fullText)).toBe(true);
    roundTrip.importProjectData({ bundle: importedBundle });
    roundTrip.updateProject(project.id, { status: "tracked" });
    const roundTrippedItems = roundTrip.listOutstandingItems({ projectRoot });
    if (roundTrippedItems.outcome !== "outstanding_items") {
      throw new Error("Expected round-tripped synthetic outstanding items.");
    }
    expect(roundTrippedItems.items.every((item) => item.text === fullText)).toBe(true);

    const server = createWorkIntelligenceMcpServer(roundTrip, "0.1.0-test", LATEST_SCHEMA_VERSION);
    const client = new Client({ name: "legacy-item-response-size-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(() => client.close());

    const page = await serializedMcpPayload(client, "work_list_outstanding_items", { projectRoot });
    const payload = page.value as {
      items: Array<{ text: string; textTruncated?: boolean }>;
      total: number;
    };
    expect(payload.total).toBe(5);
    expect(payload.items).toHaveLength(5);
    expect(
      payload.items.every(
        (item) => item.text.length === 4_000 && item.text.endsWith("…") && item.textTruncated === true,
      ),
    ).toBe(true);
    expect(page.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.outstandingItemsPage);
  });

  it("cuts an item and a frame whose stored metadata exceed the answer, and moves past the item", async () => {
    const projectRoot = mkdtempSync(join(tmpdir(), "work-intelligence-oversized-item-metadata-"));
    cleanups.push(() => rmSync(projectRoot, { recursive: true, force: true }));
    const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
    buildProjections(store);
    cleanups.push(() => store.close());
    const project = store.addProject("Synthetic Metadata Project", projectRoot);
    store.updateProject(project.id, { status: "tracked" });
    const fullText = "L".repeat(4_000);

    for (let index = 0; index < 5; index += 1) {
      const result = store.finalizeSession({
        projectRoot,
        idempotencyKey: `oversized-metadata-session-${index}`,
        title: `Synthetic metadata source ${index}`,
        summary: `Saved fictional source Session ${index}.`,
        workSummary: {
          outcomes: [],
          scope: [],
          decisions: [],
          verification: [],
          nextSteps: [fullText],
        },
        changedFiles: [],
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") {
        throw new Error(`Expected synthetic metadata source ${index}; received ${result.outcome}.`);
      }
    }

    const oversizedMetadata = `"\\\n`.repeat(12_000);
    const database = (store as unknown as { db: DatabaseSync }).db;
    database.prepare("UPDATE projects SET name = ? WHERE id = ?").run(oversizedMetadata, project.id);
    database.prepare("UPDATE sessions SET title = ? WHERE project_id = ?").run(oversizedMetadata, project.id);

    const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
    const client = new Client({ name: "oversized-item-metadata-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(() => client.close());

    // A page always holds its first item (otherwise the cursor could not move). Here the frame alone would be wider than
    // the answer (a project name no write accepts): it is cut to its half, the item to the other, and both say so.
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let call = 0; call < 10; call += 1) {
      const page = await serializedMcpPayload(client, "work_list_outstanding_items", {
        projectRoot,
        ...(cursor ? { cursor } : {}),
      });
      const payload = page.value as {
        project: { id: string; name: string };
        sessions: Record<string, { title: string }>;
        items: Array<Record<string, unknown> & { id: string; sourceSessionId: string; text: string }>;
        completeness?: { state: string; nextCursor?: string };
      };
      expect(JSON.stringify(payload).length).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      expect(payload).toMatchObject({ project: { id: project.id }, textTruncated: true });
      expect(payload.items).toHaveLength(1);
      expect(payload.items[0]).toMatchObject({ text: fullText, textTruncated: true });
      for (const shown of [payload.project.name, payload.sessions[payload.items[0]!.sourceSessionId]!.title]) {
        expect(shown.length).toBeGreaterThan(1_000);
        expect(shown.endsWith("…") && oversizedMetadata.startsWith(shown.slice(0, -1))).toBe(true);
      }
      expect(
        Object.keys(payload.items[0]!).filter((key) => key.endsWith("Truncated") && key !== "textTruncated"),
      ).toEqual([]);
      ids.push(payload.items[0]!.id);
      cursor = payload.completeness?.nextCursor;
      if (!cursor) break;
    }
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(5);
  });

  it("keeps cited-source review pointers bounded while preserving omitted counts and reasons", async () => {
    const { client, projectRoot, store } = await connectWithSyntheticHistory();
    const listed = store.listKnowledgePages({ projectRoot });
    if (listed.outcome !== "knowledge_pages") throw new Error("Expected synthetic Knowledge pages.");
    const page = listed.items.find((item) => item.slug === "architecture");
    if (!page) throw new Error("Expected the synthetic architecture page.");
    const sourceSessionIds = store.listSessions().map((session) => session.id);
    expect(sourceSessionIds).toHaveLength(20);

    const rewritten = store.updateKnowledgePage({
      pageId: page.id,
      sections: [
        { heading: "Kestrel source audit", content: "Kestrel source audit: " + pageContent, sourceSessionIds },
      ],
    });
    expect(rewritten.outcome).toBe("knowledge_page_updated");
    for (const [index, sessionId] of sourceSessionIds.entries()) {
      vi.setSystemTime(Date.now() + 60_000);
      const updated = store.updateSessionSummary({
        sessionId,
        idempotencyKey: `response-size-cited-source-correction-${index}`,
        summary: `${longSummary} Source correction ${index} needs a Knowledge page review.`,
      });
      expect(updated.outcome).toBe("summary_updated");
    }

    const defaultContext = await serializedMcpPayload(client, "work_get_context", { projectRoot });
    const taskContext = await serializedMcpPayload(client, "work_get_context", {
      projectRoot,
      task: "Kestrel",
    });
    console.info(
      `Cited-source review response sizes (characters, bytes): ${JSON.stringify({
        contextWithoutTask: defaultContext.length,
        contextWithoutTaskBytes: defaultContext.bytes,
        contextWithTask: taskContext.length,
        contextWithTaskBytes: taskContext.bytes,
      })}`,
    );
    expect(defaultContext.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.contextWithoutTask);
    expect(taskContext.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.contextWithTask);
    const defaultPages = (defaultContext.value as { knowledgePages: Array<Record<string, unknown>> }).knowledgePages;
    expect(defaultPages).toContainEqual(
      expect.objectContaining({
        slug: "architecture",
        needsReview: true,
        reviewSections: [
          expect.objectContaining({
            heading: "Kestrel source audit",
            sources: expect.arrayContaining([
              expect.objectContaining({
                sourceSessionId: sourceSessionIds[0],
                reasons: ["source_updated_after_save"],
              }),
            ]),
            omittedSourceCount: 12,
          }),
        ],
      }),
    );
    const relevantPages = (
      taskContext.value as {
        relevant?: { knowledgePages?: Array<{ needsReview?: boolean; sections: Array<Record<string, unknown>> }> };
      }
    ).relevant?.knowledgePages;
    expect(relevantPages?.some((item) => item.needsReview)).toBe(true);
    expect(relevantPages?.flatMap((item) => item.sections)).toContainEqual(
      expect.objectContaining({
        heading: "Kestrel source audit",
        reviewOmittedSourceCount: 12,
        reviewReasons: ["source_updated_after_save"],
      }),
    );
    const taskOmitted = (taskContext.value as { omitted?: Array<{ section: string; entries?: unknown[] }> }).omitted;
    const serializedOmitted = JSON.stringify(taskOmitted ?? []);
    expect(serializedOmitted).not.toContain("reviewSections");
    expect(serializedOmitted).not.toContain("sourceSessionIds");
    expect(serializedOmitted.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.contextOmitted);
    const pageOmission = taskOmitted?.find((section) => section.section === "knowledgePages");
    expect(pageOmission).toMatchObject({ duplicates: 1 });
    expect(pageOmission?.entries).toHaveLength(2);
    expect(pageOmission?.entries).toEqual(
      expect.arrayContaining([
        { id: "pitfalls", needsReview: true },
        { id: "response-budget", needsReview: true },
      ]),
    );
  });

  it("names a projectRoot scope once instead of on every item", async () => {
    const { client, projectId, projectRoot, store } = await connectWithSyntheticHistory();
    // Storage canonicalizes the root (lowercase on Windows), so compare with the stored value.
    const storedRoot = store.listProjects().find((project) => project.id === projectId)?.rootPath;
    const emptySearch = await serializedMcpPayload(client, "work_search_knowledge", {
      projectRoot,
      q: "zzyzxquux",
    });
    const sessionPage = await serializedMcpPayload(client, "work_list_sessions", { projectRoot });
    const outstandingPage = await serializedMcpPayload(client, "work_list_outstanding_items", { projectRoot });
    const recall = await serializedMcpPayload(client, "work_recall", { projectRoot, q: retrievalQuery });
    const context = await serializedMcpPayload(client, "work_get_context", { projectRoot });
    console.info(
      `Scoped response sizes (characters, bytes): ${JSON.stringify({
        knowledgeSearchEmpty: emptySearch.length,
        knowledgeSearchEmptyBytes: emptySearch.bytes,
        sessionListScoped: sessionPage.length,
        sessionListScopedBytes: sessionPage.bytes,
      })}`,
    );

    expect(emptySearch.value).toEqual({
      outcome: "knowledge",
      project: { id: projectId, name: "Synthetic Cedar", rootPath: storedRoot },
      match: "none",
      items: [],
      total: 0,
      termHits: [{ term: "zzyzxquux", count: 0 }],
      hint: expect.stringContaining("work_recall"),
    });
    // The temp root differs in length per OS, so the empty-answer budget leaves the echoed root out.
    expect(emptySearch.length - (storedRoot?.length ?? 0)).toBeLessThanOrEqual(RESPONSE_BUDGETS.knowledgeSearchEmpty);
    expect(sessionPage.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.sessionListScoped);
    for (const [name, payload, key] of [
      ["work_list_sessions", sessionPage, "items"],
      ["work_list_outstanding_items", outstandingPage, "items"],
      ["work_recall", recall, "hits"],
    ] as const) {
      const value = payload.value as Record<string, unknown> & { project?: unknown };
      expect(value.project, name).toEqual({ id: projectId, name: "Synthetic Cedar" });
      const items = value[key] as Array<Record<string, unknown>>;
      expect(items.length, name).toBeGreaterThan(0);
      expect(
        items.some((item) => "projectId" in item || "projectName" in item),
        name,
      ).toBe(false);
    }
    const contextValue = context.value as {
      project: { id: string };
      projects: unknown[];
      recentSessions: Array<Record<string, unknown>>;
      recentKnowledge: Array<Record<string, unknown>>;
      pendingOutstandingItems: Array<Record<string, unknown>>;
    };
    expect(contextValue.project.id).toBe(projectId);
    expect(contextValue.projects).toEqual([]);
    for (const item of [
      ...contextValue.recentSessions,
      ...contextValue.recentKnowledge,
      ...contextValue.pendingOutstandingItems,
    ]) {
      expect(item).not.toHaveProperty("projectId");
      expect(item).not.toHaveProperty("projectName");
    }
  });

  it("answers a missed Knowledge page lookup with bounded retry hints", async () => {
    const { client, projectRoot, store } = await connectWithSyntheticHistory();
    const listed = store.listKnowledgePages({ projectRoot });
    if (listed.outcome !== "knowledge_pages") throw new Error("Expected synthetic Knowledge pages.");
    const architecture = listed.items.find((page) => page.slug === "architecture")!;

    const byId = await serializedMcpPayload(client, "work_get_knowledge_page_context", {
      projectRoot,
      slug: architecture.id,
    });
    const typo = await serializedMcpPayload(client, "work_get_knowledge_page_context", {
      projectRoot,
      slug: "pitfall",
    });
    expect(byId.value).toEqual({
      outcome: "not_found",
      slug: architecture.id,
      reasonCode: "page_id_as_slug",
      reason: expect.stringContaining('slug "architecture"'),
      suggestedSlug: "architecture",
      existingSlugs: ["architecture", "pitfalls", "response-budget"],
      idRule: "IDs match whole; a prefix or short form is not accepted.",
    });
    expect(typo.value).toMatchObject({ reasonCode: "slug_near_match", suggestedSlug: "pitfalls" });
    expect(
      store
        .listAgentReads({})
        .items.filter((read) => read.tool === "work_get_knowledge_page_context")
        .map(({ outcome, errorCode }) => ({ outcome, errorCode })),
    ).toEqual([
      { outcome: "not_found", errorCode: "slug_near_match" },
      { outcome: "not_found", errorCode: "page_id_as_slug" },
    ]);
    expect(byId.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.knowledgePageNotFound);
    expect(typo.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.knowledgePageNotFound);
  });

  it("reads one Knowledge page topic with only the matching section, the rest as sizes, and no Sessions", async () => {
    const { client, store, projectRoot } = await connectWithSyntheticHistory();
    store.requestKnowledgePageUpdate({ projectRoot, slug: "architecture" });
    const contract = (
      (await client.readResource({ uri: "work-intelligence://agent/tool-contracts/work_get_knowledge_page_context" }))
        .contents as Array<{ text?: string }>
    )[0]?.text;
    expect(contract).toContain("headings");
    expect(contract).toContain("query");

    const full = await serializedMcpPayload(client, "work_get_knowledge_page_context", {
      projectRoot,
      slug: "architecture",
    });
    const focused = await serializedMcpPayload(client, "work_get_knowledge_page_context", {
      projectRoot,
      slug: "architecture",
      query: "retrieval budget",
    });
    const value = focused.value as {
      focused: boolean;
      match: string;
      sessionsOmitted: boolean;
      sections: Array<{ heading: string; sourceSessionIds: string[] }>;
      otherSections: unknown[];
      sessions?: unknown;
    };
    console.info(
      `[response-size] knowledge page focused: ${focused.length} of ${full.length} characters, ` +
        `${focused.bytes} of ${full.bytes} bytes`,
    );
    expect(value).toMatchObject({ focused: true, match: "sections", sessionsOmitted: true, otherSections: [] });
    expect(value.sections).toHaveLength(1);
    expect(value.sessions).toBeUndefined();
    expect(focused.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.knowledgePageFocused);
    expect(focused.length).toBeLessThan(full.length);
  });

  it("reads only the Knowledge page section that needs review, far smaller than the review read", async () => {
    const { client, store, projectRoot, sessionIds } = await connectWithSyntheticHistory();
    const target = { projectRoot, slug: "architecture" };
    const listed = store.listKnowledgePages({ projectRoot });
    if (listed.outcome !== "knowledge_pages") throw new Error("Expected synthetic Knowledge pages.");
    const page = listed.items.find((item) => item.slug === "architecture")!;
    const sectionContent = (index: number) =>
      `Synthetic section ${index}: ${"The verified retrieval rule keeps context small and cites its source. ".repeat(8)}`;
    const updated = store.updateKnowledgePage({
      pageId: page.id,
      baseVersion: page.version,
      sections: Array.from({ length: 8 }, (_, index) => ({
        heading: `Topic ${index}`,
        content: sectionContent(index),
        sourceSessionIds: [sessionIds[index]!],
      })),
    });
    expect(updated.outcome).toBe("knowledge_page_updated");
    const finalizeLater = (key: string, changedFiles: string[]) => {
      vi.setSystemTime(Date.now() + 60_000);
      const result = store.finalizeSession({
        projectRoot,
        idempotencyKey: key,
        title: `Synthetic follow-up ${key}`,
        summary: "A later synthetic Session.",
        workSummary: {
          outcomes: ["The follow-up changed the verified retrieval rule.", "It kept the source citation."],
          scope: [],
          decisions: ["Keep the rule small."],
          verification: [],
          nextSteps: [],
        },
        changedFiles,
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") throw new Error(`Expected ${key} to finalize; received ${result.outcome}.`);
    };

    const idle = await serializedMcpPayload(client, "work_get_knowledge_page_context", { ...target, reviewOnly: true });
    expect(idle.value).toMatchObject({ review: "none", sections: [], sessions: [] });

    finalizeLater("review-only-mapped", [`packages/example-3/src/context.ts`]);
    for (let index = 0; index < 5; index += 1) finalizeLater(`review-only-other-${index}`, [`docs/other-${index}.md`]);

    const full = await serializedMcpPayload(client, "work_get_knowledge_page_context", target);
    const reviewOnly = await serializedMcpPayload(client, "work_get_knowledge_page_context", {
      ...target,
      reviewOnly: true,
    });
    const value = reviewOnly.value as {
      review: string;
      sections: Array<{ heading: string; reasons: string[] }>;
      otherSections: unknown[];
      sessions: unknown[];
      unmappedSessions: unknown[];
    };
    console.info(
      `[response-size] knowledge page review-only: ${reviewOnly.length} of ${full.length} characters (idle ${idle.length}), ` +
        `${reviewOnly.bytes} of ${full.bytes} bytes (idle ${idle.bytes})`,
    );
    expect((full.value as { mode: string }).mode).toBe("review");
    expect(value.review).toBe("sections");
    expect(value.sections.map((section) => [section.heading, section.reasons])).toEqual([
      ["Topic 3", ["new_session_shared_files"]],
    ]);
    expect(value.otherSections).toHaveLength(7);
    expect(value.sessions).toHaveLength(1);
    expect(value.unmappedSessions).toHaveLength(5);
    expect(reviewOnly.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.knowledgePageReviewOnly);
    expect(reviewOnly.length).toBeLessThan(full.length / 2);
    expect(idle.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.knowledgePageReviewOnlyIdle);
  });

  it("keeps review-only under half the full read on a 12-section page whose release files touch every section", async () => {
    const { client, store, projectRoot } = await connectWithSyntheticHistory();
    const target = { projectRoot, slug: "pitfalls" };
    const finalizeLater = (key: string, changedFiles: string[]) => {
      vi.setSystemTime(Date.now() + 60_000);
      const result = store.finalizeSession({
        projectRoot,
        idempotencyKey: key,
        title: `Synthetic release-shaped ${key}`,
        summary: "A synthetic Session that also touched release files.",
        workSummary: {
          outcomes: ["The Session changed one topic and the release notes."],
          scope: [],
          decisions: [],
          verification: [],
          nextSteps: [],
        },
        changedFiles,
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") throw new Error(`Expected ${key} to finalize; received ${result.outcome}.`);
      return result.session.id;
    };
    seedSectionedPage(store, projectRoot, finalizeLater, target.slug);
    const read = async (reviewOnly?: true) =>
      serializedMcpPayload(client, "work_get_knowledge_page_context", {
        ...target,
        ...(reviewOnly ? { reviewOnly } : {}),
      });

    const sizes: string[] = [];
    let added = 0;
    for (const [count, sectionOf] of [
      [3, (index: number) => index % 3],
      [5, (index: number) => index % 3],
      [8, (index: number) => index],
    ] as const) {
      for (let index = 0; index < count; index += 1) {
        finalizeLater(`release-shaped-${added}`, [...RELEASE_FILES, sectionFile(sectionOf(index))]);
        added += 1;
      }
      const full = await read();
      const reviewOnly = await read(true);
      const value = reviewOnly.value as { review: string; sections: Array<{ newSessionIds?: string[] }> };
      sizes.push(
        `${added} new: ${reviewOnly.length} of ${full.length} characters, ` +
          `${reviewOnly.bytes} of ${full.bytes} bytes (${value.review})`,
      );
      if (value.review === "use_full_read") {
        const { reviewOnly: _marker, review: _review, ...fallback } = reviewOnly.value as Record<string, unknown>;
        expect(fallback).toEqual(full.value);
        expect(reviewOnly.length).toBeLessThanOrEqual(full.length + 50);
        continue;
      }
      expect(reviewOnly.length).toBeLessThan(full.length);
      expect(value.review).toBe("sections");
      expect(value.sections.length).toBeLessThanOrEqual(3);
      expect(reviewOnly.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.knowledgePageReviewOnlyReleaseShaped);
      expect(reviewOnly.length).toBeLessThan(full.length / 2);
    }
    console.info(`[response-size] knowledge page review-only, release-shaped: ${sizes.join("; ")}`);
    expect(sizes.at(-1)).toContain("use_full_read");
  });

  it("bounds Knowledge page context Sessions while keeping every id a page section may cite", async () => {
    const { client, store, projectRoot } = await connectWithSyntheticHistory();
    store.requestKnowledgePageUpdate({ projectRoot, slug: "architecture" });
    const payload = await serializedMcpPayload(client, "work_get_knowledge_page_context", {
      projectRoot,
      slug: "architecture",
    });
    const context = payload.value as {
      mode: string;
      page: { sections: Array<{ sourceSessionIds: string[] }> };
      sessions: Array<{ id: string; workSummary: Record<string, string[]>; summary?: string }>;
      omittedSessionFields: string[];
      sessionReadWith: string;
      completeness?: unknown;
      instructions?: string;
    };
    console.info(`[response-size] knowledge page context: ${payload.length} characters, ${payload.bytes} bytes`);
    expect(payload.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.knowledgePageContext);
    expect(context.mode).toBe("full");
    expect(context.instructions).toBeUndefined();
    expect(context.sessionReadWith).toBe("work_get_session");
    expect(context.omittedSessionFields).toEqual(["summary", "workSummary.scope", "workSummary.verification"]);
    expect(context.completeness).toBeUndefined();
    expect(context.sessions).toHaveLength(20);
    expect(context.page.sections[0]!.sourceSessionIds).toHaveLength(1);
    for (const session of context.sessions) {
      expect(session.summary).toBeUndefined();
      expect(Object.keys(session.workSummary).sort()).toEqual(["decisions", "nextSteps", "outcomes"]);
    }
    const saved = store.saveKnowledgePage({
      projectRoot,
      slug: "architecture",
      idempotencyKey: "response-size-page-cites-context",
      sections: [
        {
          heading: "Agent context retrieval budget",
          content: "Cites every Session of the context and the current page.",
          sourceSessionIds: [
            ...new Set([
              ...context.sessions.map((session) => session.id),
              ...context.page.sections[0]!.sourceSessionIds,
            ]),
          ],
        },
      ],
    });
    expect(saved.outcome).toBe("knowledge_page_saved");
  });

  it("keeps a relaxed Knowledge search answer within its budget and audits how it was answered", async () => {
    const { client, projectRoot, store } = await connectWithSyntheticHistory();
    const relaxed = await serializedMcpPayload(client, "work_search_knowledge", {
      projectRoot,
      q: "retrieval budget zzyzxquux",
    });
    const strict = await serializedMcpPayload(client, "work_search_knowledge", {
      projectRoot,
      q: "retrieval budget",
      limit: 1,
    });
    console.info(`Relaxed Knowledge search size: ${relaxed.length} characters, ${relaxed.bytes} bytes`);

    const value = relaxed.value as {
      match: string;
      items: unknown[];
      relaxedMatches: Array<{ id: string; matchedTerms: string[]; projectId?: string }>;
    };
    expect(value).toMatchObject({ outcome: "knowledge", match: "relaxed", items: [] });
    expect(value.relaxedMatches).toHaveLength(3);
    for (const match of value.relaxedMatches) {
      expect(match.matchedTerms).toEqual(["retrieval", "budget"]);
      expect(match).not.toHaveProperty("projectId");
      expect(match).not.toHaveProperty("body");
    }
    expect(relaxed.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.knowledgeSearchRelaxed);
    expect(strict.value).toMatchObject({
      match: "strict",
      items: [expect.anything()],
      completeness: { state: "partial" },
    });

    const reads = store.listAgentReads({}).items.filter((read) => read.tool === "work_search_knowledge");
    expect(reads.map(({ outcome, errorCode }) => ({ outcome, errorCode }))).toEqual([
      { outcome: "knowledge_strict", errorCode: undefined },
      { outcome: "knowledge_relaxed", errorCode: undefined },
    ]);
    expect(reads[1]!.knowledgeIds.sort()).toEqual(value.relaxedMatches.map((match) => match.id).sort());
  });

  it("keeps a full page of compact Knowledge search items within budget, far below the full view", async () => {
    const { client, projectRoot, store } = await connectWithSyntheticHistory();
    for (let index = 0; index < 46; index += 1) {
      vi.setSystemTime(Date.now() + 60_000);
      const result = store.recordKnowledge(
        {
          projectRoot,
          idempotencyKey: `response-size-compact-knowledge-${index}`,
          kind: "procedure",
          title: `Synthetic maintenance procedure ${index.toString().padStart(2, "0")} for the release checklist`,
          body: `${longDecision} ${"Synthetic procedure step kept to measure the compact view. ".repeat(20)}`,
          tags: ["release", "maintenance", "synthetic"],
          references: [`docs/synthetic/procedure-${index}.md`],
          appliesTo: [`packages/example-${index % 20}/src/**`, "docs/synthetic/**"],
        },
        "agent",
      );
      expect(result.outcome).toBe("knowledge_recorded");
    }

    // The full view's page is cut by the answer budget well before 50 items, so the views compare per item.
    const full = await serializedMcpPayload(client, "work_search_knowledge", { projectRoot, limit: 50 });
    const compact = await serializedMcpPayload(client, "work_search_knowledge", {
      projectRoot,
      limit: 50,
      view: "compact",
    });
    const value = compact.value as { items: Array<Record<string, unknown>>; completeness?: unknown };
    const fullItems = (full.value as { items: unknown[] }).items.length;
    console.info(
      `Knowledge search page of 50 (characters, bytes): ${JSON.stringify({
        full: full.length,
        fullBytes: full.bytes,
        fullItems,
        compact: compact.length,
        compactBytes: compact.bytes,
      })}`,
    );

    expect(value.completeness).toBeUndefined();
    expect(value.items).toHaveLength(50);
    expect(compact.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.knowledgeSearchCompactPage);
    expect((compact.length / 50) * 5).toBeLessThan(full.length / fullItems);
    expect(Object.keys(value.items[0]!).sort()).toEqual([
      "appliesToCount",
      "id",
      "kind",
      "status",
      "title",
      "updatedAt",
    ]);
  });

  it("bounds a long file history at the default size and keeps its totals complete", async () => {
    const { client, projectRoot, store } = await connectWithSyntheticHistory();
    const files = [
      "packages/example-lamp/src/beam.ts",
      "packages/example-lamp/src/lens.ts",
      "packages/example-lamp/src/wick.ts",
    ];
    for (let index = 0; index < 30; index += 1) {
      vi.setSystemTime(Date.now() + 60_000);
      const result = store.finalizeSession({
        projectRoot,
        idempotencyKey: `response-size-history-${index}`,
        title: `Agent context retrieval budget history ${index} ${"with a long fictional title ".repeat(4)}`,
        summary: longSummary,
        workSummary: {
          outcomes: [`Completed fictional history fixture ${index}.`],
          scope: [],
          decisions: [longDecision, longDecision, longDecision],
          verification: [],
          nextSteps: [longOpenItem, longOpenItem, longOpenItem],
        },
        changedFiles: files,
        verification: { status: index % 4 === 0 ? "failed" : index % 4 === 1 ? "not_run" : "passed" },
      });
      if (result.outcome !== "finalized") throw new Error(`Expected history Session ${index} to finalize.`);
    }

    const one = await serializedMcpPayload(client, "work_get_file_history", { projectRoot, paths: [files[0]] });
    const three = await serializedMcpPayload(client, "work_get_file_history", { projectRoot, paths: files });
    const widest = await serializedMcpPayload(client, "work_get_file_history", {
      projectRoot,
      paths: [files[0]],
      limit: 10,
    });
    console.info(
      `File history size (characters): one path ${one.length}, three paths ${three.length}, limit 10 ${widest.length}; ` +
        `bytes: one path ${one.bytes}, three paths ${three.bytes}, limit 10 ${widest.bytes}`,
    );

    expect(one.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.fileHistoryOnePath);
    expect(widest.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.fileHistoryOnePath);
    expect(three.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.fileHistoryThreePaths);
    const value = one.value as {
      files: Array<{
        totals: { sessions: number; pendingItems: number };
        recent: { items: unknown[]; completeness: { nextCursor?: string } };
        attention: unknown[];
      }>;
    };
    expect(value.files[0]!.totals).toMatchObject({ sessions: 30, pendingItems: 90 });
    expect(value.files[0]!.recent.items.length).toBeGreaterThan(0);
    expect(value.files[0]!.attention.length).toBeGreaterThan(0);
    const next = await serializedMcpPayload(client, "work_get_file_history", {
      projectRoot,
      paths: [files[0]],
      limit: 10,
      cursor: value.files[0]!.recent.completeness.nextCursor,
    });
    expect(next.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.fileHistoryOnePath);
    expect((next.value as { outcome: string; items: unknown[] }).items.length).toBeGreaterThan(0);
  });

  it("lists each changed path once in the handoff view Agents are steered to", async () => {
    const { client, projectRoot, store } = await connectWithSyntheticHistory();
    const paths = Array.from({ length: 30 }, (_, index) => `packages/cedar/src/module-${index}/service.ts`);
    const finalized = store.finalizeSession({
      projectRoot,
      idempotencyKey: "response-size-thirty-files",
      title: "Synthetic thirty-file refactor",
      summary: "Refactored thirty fictional modules.",
      workSummary: {
        outcomes: ["Refactored thirty fictional modules."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: [],
      },
      changedFiles: paths,
      changedFilesProvenance: paths.map((path) => ({ path, sources: ["agent", "git"], references: ["abc1234"] })),
      changedFileChanges: paths.map((path, index) =>
        index === 0
          ? { path, status: "renamed", previousPath: "packages/cedar/src/legacy/service.ts" }
          : { path, status: "modified" },
      ),
      verification: { status: "passed" },
    });
    if (finalized.outcome !== "finalized") throw new Error("Expected the thirty-file synthetic Session.");
    const full = await serializedMcpPayload(client, "work_get_session", { sessionId: finalized.session.id });
    const handoff = await serializedMcpPayload(client, "work_get_session", {
      sessionId: finalized.session.id,
      view: "handoff",
    });
    console.info(
      `Session read size (characters): full ${full.length}, handoff view ${handoff.length}; ` +
        `bytes: full ${full.bytes}, handoff view ${handoff.bytes}`,
    );

    const value = handoff.value as { session: { files?: Array<Record<string, unknown>>; changedFiles?: unknown } };
    expect(value.session).not.toHaveProperty("changedFiles");
    expect(value.session.files?.map((file) => file.path)).toEqual([...paths, "packages/cedar/src/legacy/service.ts"]);
    expect(value.session.files?.[0]).toEqual({
      path: paths[0],
      status: "renamed",
      previousPath: "packages/cedar/src/legacy/service.ts",
      sources: ["agent", "git"],
      references: ["abc1234"],
    });
    const text = JSON.stringify(handoff.value);
    for (const path of paths) expect(text.split(`"${path}"`)).toHaveLength(2);
    expect(handoff.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.sessionHandoffThirtyFiles);
    expect(handoff.length).toBeLessThan(full.length * 0.6);
  });

  it("keeps pending requests and Knowledge review flags within the focused context budget", async () => {
    const { client, projectRoot, store } = await connectWithSyntheticHistory();
    const knowledgeResult = store.searchKnowledge({ projectRoot, status: "active", limit: 20 });
    if (knowledgeResult.outcome !== "knowledge") throw new Error("Expected active synthetic Knowledge.");
    const contradictedKnowledge = knowledgeResult.items[0];
    if (!contradictedKnowledge) throw new Error("Expected a synthetic Knowledge to contradict.");

    const contradiction = store.finalizeSession({
      projectRoot,
      idempotencyKey: "response-size-contradiction",
      title: "Agent context retrieval budget contradiction review",
      summary: "The prior retrieval-budget Knowledge needs review after a confirmed contradiction.",
      workSummary: {
        outcomes: ["Flagged contradicted Knowledge for review."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: [],
      },
      contradictedKnowledgeIds: [contradictedKnowledge.id],
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (contradiction.outcome !== "finalized") throw new Error("Expected the contradiction Session to finalize.");

    const staleKnowledge = store.recordKnowledge(
      {
        projectRoot,
        idempotencyKey: "response-size-stale-knowledge",
        kind: "gotcha",
        title: "Agent context retrieval budget stale path",
        body: "Review this retrieval budget rule after the source file changes.",
        tags: ["agent", "context", "retrieval", "budget"],
        appliesTo: ["packages/context-budget-fixture.ts"],
      },
      "agent",
    );
    if (staleKnowledge.outcome !== "knowledge_recorded") throw new Error("Expected stale-marker Knowledge to record.");

    vi.setSystemTime(Date.now() + 60_000);
    const pathChange = store.finalizeSession({
      projectRoot,
      idempotencyKey: "response-size-stale-path-change",
      title: "Agent context retrieval budget path change",
      summary: "Changed the synthetic path covered by the retrieval-budget Knowledge.",
      workSummary: {
        outcomes: ["Changed the synthetic path covered by the Knowledge rule."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: [],
      },
      changedFiles: ["packages/context-budget-fixture.ts"],
      verification: { status: "passed" },
    });
    if (pathChange.outcome !== "finalized") throw new Error("Expected the path-change Session to finalize.");

    const candidateRequest = store.requestKnowledgeCandidates(projectRoot);
    if (candidateRequest.outcome !== "knowledge_candidate_request") {
      throw new Error("Expected a pending Knowledge-candidate request.");
    }

    const payload = await serializedMcpPayload(client, "work_get_context", {
      projectRoot,
      task: query,
      paths: ["packages/context-budget-fixture.ts"],
    });
    const context = payload.value as {
      pendingRequests: { knowledgeCandidates: unknown[] };
      relevant?: { knowledge?: Array<{ id: string; needsReview?: boolean; possiblyStale?: unknown }> };
      omitted?: Array<{
        readWith: string;
        entries?: Array<{ id: string; needsReview?: boolean; possiblyStale?: unknown }>;
      }>;
    };
    expect(payload.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.contextWithTask);
    expect(context.pendingRequests.knowledgeCandidates).toHaveLength(1);
    const knowledgeEntries = [
      ...(context.relevant?.knowledge ?? []),
      ...(context.omitted ?? []).flatMap((section) => section.entries ?? []),
    ];
    expect(knowledgeEntries).toContainEqual(
      expect.objectContaining({ id: contradictedKnowledge.id, needsReview: true }),
    );
    expect(knowledgeEntries).toContainEqual(
      expect.objectContaining({ id: staleKnowledge.knowledge.id, possiblyStale: true }),
    );
    expect(context.omitted?.some((section) => section.readWith === "work_search_knowledge")).toBe(true);
  });
});

describe("Knowledge candidate continuation response budgets", () => {
  it("keeps the submit receipt with its next request and the next context within budget", async () => {
    const projectRoot = mkdtempSync(join(tmpdir(), "work-intelligence-candidate-response-size-"));
    cleanups.push(() => rmSync(projectRoot, { recursive: true, force: true }));
    const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
    buildProjections(store);
    cleanups.push(() => store.close());
    const project = store.addProject("Synthetic Candidate Project", projectRoot);
    store.updateProject(project.id, { status: "tracked" });
    for (let index = 0; index < 12; index += 1) {
      const finalized = store.finalizeSession({
        projectRoot,
        idempotencyKey: `candidate-size-${index}`,
        title: `Synthetic candidate source ${index}`,
        summary: "Fictional source for candidate continuation response-budget coverage.",
        workSummary: {
          outcomes: [],
          scope: [],
          decisions: [{ text: `Synthetic decision ${index}`, origin: "user_requested" }],
          verification: [],
          nextSteps: [],
        },
        changedFiles: [],
        verification: { status: "passed" },
      });
      if (finalized.outcome !== "finalized") throw new Error("Expected a source Session.");
    }
    const request = store.requestKnowledgeCandidates(projectRoot);
    if (request.outcome !== "knowledge_candidate_request") throw new Error("Expected a candidate request.");
    const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
    const client = new Client({ name: "candidate-size-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(() => client.close());

    const submitted = await serializedMcpPayload(
      client,
      "work_submit_knowledge_candidates",
      {
        requestId: request.request.id,
        candidates: [
          {
            sourceSessionId: request.request.sourceSessionIds[0],
            kind: "gotcha",
            title: "Synthetic gotcha",
            body: "Synthetic body.",
            rationale: "Stated in the Session decisions.",
          },
        ],
      },
      "work_write_additive",
    );
    const { next } = submitted.value as { next?: { requestId: string; sourceSessions: number } };
    expect(next).toMatchObject({ sourceSessions: 2, remaining: { uncoveredSessions: 0, highValueSessions: 0 } });
    expect(submitted.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.candidateSubmitWithNext);

    const context = await serializedMcpPayload(
      client,
      "work_get_knowledge_candidate_context",
      { requestId: next!.requestId },
      "work_write_idempotent",
    );
    expect(context.value).toMatchObject({
      existingKnowledge: { proposed: { gotcha: ["Synthetic gotcha"] } },
    });
    expect(context.length).toBeLessThanOrEqual(RESPONSE_BUDGETS.candidateContext);
  });
});

describe("Agent report response budgets", () => {
  it("includes runtime status in the complete context response budget", async () => {
    const status = {
      restartRequired: false,
      monitoringAvailable: true,
      updateAvailable: true,
      message: "Synthetic compatible runtime update. ".repeat(100),
    };
    const { client, store, projectId } = await connectWithSyntheticHistory(() => status);
    const request = store.createReportSynthesisRequest({ period: "week", date: "2026-09-01", projectId });
    if (request.outcome !== "report_synthesis_request") throw new Error("Missing request");
    const response = await client.callTool({
      name: "work_write_idempotent",
      arguments: {
        operation: "work_get_report_context",
        arguments: { requestId: request.request.id, maxCharacters: 12_000 },
      },
    });
    expect(response.isError).not.toBe(true);
    const raw = (response.content as Array<{ type: string; text: string }>)[0]!.text;
    expect(raw.length).toBeLessThanOrEqual(12_000);
    const result = JSON.parse(raw);
    expect(result.server).toEqual(status);
    expect(result.projection.maxCharacters).toBe(12_000);
    expect(result.report.totals.sessions).toBe(20);
    expect(result.coverage.requestedSessions).toBe(20);
  });

  it("bounds report and fixed-source context, preserves totals, exposes omissions, and leaves the full text to the full reads", async () => {
    const { client, store, projectId, projectRoot } = await connectWithSyntheticHistory();
    const source = store.finalizeSession({
      projectRoot,
      idempotencyKey: "long-report-source",
      title: "Long synthetic source",
      summary: "Long fixture evidence. ".repeat(200),
      completedAt: "2026-09-01T12:00:00.000Z",
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (source.outcome !== "finalized") throw new Error("Missing long source");
    store.attachEvidence({
      sessionId: source.session.id,
      kind: "test",
      reference: "synthetic-reference",
      summary: "Long fixture evidence. ".repeat(200),
    });
    const query = { period: "week", date: "2026-09-01", projectId };
    const full = await serializedMcpPayload(client, "work_get_report", { ...query, view: "full" });
    for (const maxCharacters of [12_000, 24_000, 60_000]) {
      const compact = await serializedMcpPayload(client, "work_get_report", { ...query, maxCharacters });
      expect(compact.length).toBeLessThanOrEqual(maxCharacters);
      const result = compact.value as {
        totals: unknown;
        sessions: unknown[];
        completedWork?: unknown;
        projection: { previewOnly: boolean };
      };
      expect(result.totals).toEqual((full.value as { totals: unknown }).totals);
      expect(result.completedWork).toBeUndefined();
      expect(result.projection.previewOnly).toBe(true);
    }
    expect(full.length).toBeGreaterThan(24_000);
    const requested = store.createReportSynthesisRequest(query as never);
    if (requested.outcome !== "report_synthesis_request") throw new Error("Missing request");
    const requestId = requested.request.id;
    async function context(cursor?: string) {
      const response = await client.callTool({
        name: "work_write_idempotent",
        arguments: {
          operation: "work_get_report_context",
          arguments: { requestId, maxCharacters: 12_000, ...(cursor ? { cursor } : {}) },
        },
      });
      expect(response.isError).not.toBe(true);
      const raw = (response.content as Array<{ type: string; text: string }>)[0]!.text;
      return { raw, value: JSON.parse(raw) };
    }
    const compact = await context();
    expect(compact.value.report.sessions).toBeUndefined();
    expect(compact.value.report.completedWork).toBeUndefined();
    expect(compact.value.handoffSummaries).toBeUndefined();
    expect(compact.value.coverage.requestedSessions).toBe(21);
    // Every page fits; the cursor pages read every source once, the long one as a preview.
    const previews: Array<{ id: string; truncatedFields: string[] }> = [];
    for (let page = compact; ; page = await context(page.value.completeness.nextCursor)) {
      expect(page.raw.length).toBeLessThanOrEqual(12_000);
      previews.push(...page.value.sessions);
      if (page.value.completeness?.state !== "partial") break;
    }
    expect(new Set(previews.map((item) => item.id)).size).toBe(21);
    expect(previews.find((item) => item.id === source.session.id)?.truncatedFields).toEqual(["summary"]);
    // The full text and the handoffs are one read of the Session away, as `readWith` says.
    expect(compact.value.projection.readWith).toEqual({ source: "work_get_session" });
    const original = await serializedMcpPayload(client, "work_get_session", { sessionId: source.session.id });
    expect((original.value as { session: { summary: string } }).session.summary).toBe(
      "Long fixture evidence. ".repeat(200),
    );
    const handoffs = previews.map(({ id }) => store.getSessionDetail(id)!.rawSnapshots.length);
    expect(Math.max(...handoffs)).toBeGreaterThan(0);
    for (const removed of [
      { view: "full" },
      { view: "agent" },
      { maxHandoffCharacters: 1_000 },
      { maxCharacters: 24_001 },
    ]) {
      const refused = await client.callTool({
        name: "work_write_idempotent",
        arguments: { operation: "work_get_report_context", arguments: { requestId, ...removed } },
      });
      expect(refused.isError).toBe(true);
      const text = JSON.stringify(refused.content);
      for (const said of ["view", "maxHandoffCharacters", "24,000", "work_get_session"]) expect(text).toContain(said);
    }
    const defaultView = await serializedMcpPayload(client, "work_get_report", query);
    expect(defaultView.length).toBeLessThanOrEqual(24_000);
    expect((defaultView.value as { projection: { view: string } }).projection.view).toBe("agent");
    store.cancelReportSynthesisRequest(requestId);
    const cancelled = await context();
    expect(cancelled.value.outcome).toBe("report_synthesis_request_not_ready");
    expect(cancelled.value.sourceSessionCount).toBe(21);
    expect(cancelled.value.request.sourceSessionIds).toBeUndefined();
    expect(cancelled.raw.length).toBeLessThanOrEqual(12_000);
  });
  it("sends the report block once, then only each Session page with its evidence", async () => {
    const { client, store, projectId } = await connectWithSyntheticHistory();
    const request = store.createReportSynthesisRequest({ period: "week", date: "2026-09-01", projectId });
    if (request.outcome !== "report_synthesis_request") throw new Error("Missing request");
    const requestId = request.request.id;
    async function page(cursor?: string) {
      const response = await client.callTool({
        name: "work_write_idempotent",
        arguments: {
          operation: "work_get_report_context",
          arguments: { requestId, limit: 5, ...(cursor ? { cursor } : {}) },
        },
      });
      expect(response.isError).not.toBe(true);
      const raw = (response.content as Array<{ type: string; text: string }>)[0]!.text;
      return { raw, value: JSON.parse(raw) };
    }
    const first = await page();
    expect(first.raw.length).toBeLessThanOrEqual(24_000);
    expect(first.value.report.totals.sessions).toBe(20);
    expect(first.value.report.projects[0]).toMatchObject({ sessionCount: 20, sourceSessionIdsOmittedCount: 12 });
    expect(first.value.report.projects[0].sourceSessionIds).toHaveLength(8);
    const block = JSON.stringify(first.value.report).length;
    const blockBytes = Buffer.byteLength(JSON.stringify(first.value.report));
    console.info(
      `[response-size] report block: ${block} characters, ${blockBytes} bytes, sent once instead of on 4 pages`,
    );
    expect(block).toBeGreaterThan(1_500);
    const seen = new Set<string>(first.value.sessions.map((session: { id: string }) => session.id));
    let later = first;
    let cursorPages = 0;
    while (later.value.completeness?.state === "partial") {
      later = await page(later.value.completeness.nextCursor);
      cursorPages += 1;
      expect(later.raw.length).toBeLessThanOrEqual(24_000);
      expect(later.value).not.toHaveProperty("report");
      expect(later.value).not.toHaveProperty("coverage");
      for (const session of later.value.sessions) seen.add(session.id);
    }
    expect(cursorPages).toBe(3);
    expect(seen.size).toBe(20);
    expect((await page()).value.report).toEqual(first.value.report);
  });
});

describe("Pending report source pointers", () => {
  it("keeps the context budget when a request imported a large source-id list", async () => {
    const { client, store, projectId, projectRoot } = await connectWithSyntheticHistory();
    const request = store.createReportSynthesisRequest({ period: "week", date: "2026-09-01", projectId });
    if (request.outcome !== "report_synthesis_request") throw new Error("Missing request");
    const ids = Array.from({ length: 5_000 }, (_, i) => `fictional-import-source-${i.toString().padStart(5, "0")}`);
    (store as unknown as { db: DatabaseSync }).db
      .prepare("UPDATE report_synthesis_requests SET source_session_ids_json=? WHERE id=?")
      .run(JSON.stringify(ids), request.request.id);
    const payload = await serializedMcpPayload(client, "work_get_context", {
      projectRoot,
      task: "agent context retrieval budget",
    });
    expect(payload.length).toBeLessThanOrEqual(10_000);
    const pending = (
      payload.value as {
        pendingRequests: {
          reportSynthesis: Array<{ sourceSessionIds: string[]; sourceSessionIdsOmittedCount: number }>;
        };
      }
    ).pendingRequests.reportSynthesis[0]!;
    expect(pending.sourceSessionIds).toEqual(ids.slice(0, 5));
    expect(pending.sourceSessionIdsOmittedCount).toBe(4_995);
    expect(store.getReportSynthesisRequest(request.request.id)).toMatchObject({ request: { sourceSessionIds: ids } });
  });
});
