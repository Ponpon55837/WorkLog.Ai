import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, expect, it, vi } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { withoutForkMark } from "../helpers/without-fork-mark.js";

/** What names a rule without saying anything about it now, and why it carries no mark. */
const UNMARKED: Record<string, string> = {
  "work_get_graph_path .steps[].reason": "a sentence about the two nodes beside it, which are marked",
  ...Object.fromEntries(
    ["title", "body"].map((part) => [
      `work_get_knowledge_history .history.items[].after.${part}`,
      "a version as it was; the item beside it is marked",
    ]),
  ),
};
const TITLE = "Prune in winter";
const cleanups: Array<() => unknown> = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it("marks a rule of an undecided fork in every answer an Agent reads, and names it by id alone in a receipt", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2030, 0, 1) });
  const root = mkdtempSync(join(tmpdir(), "wi-mcp-fork-"));
  const store = new WorkIntelligenceStore(":memory:");
  const project = store.addProject("Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "orchard-agent", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(
    () => rmSync(root, { recursive: true, force: true }),
    () => store.close(),
    () => client.close(),
  );

  const dispatchers = new Map<string, string>();
  for (const { name, inputSchema } of (await client.listTools()).tools) {
    for (const operation of (inputSchema.properties as { operation: { enum: string[] } }).operation.enum)
      dispatchers.set(operation, name);
  }
  const call = async (operation: string, args: Record<string, unknown>) => {
    vi.setSystemTime(Date.now() + 60_000);
    const answer = await client.callTool({
      name: dispatchers.get(operation)!,
      arguments: { operation, arguments: args },
    });
    const text = (answer.content as Array<{ text: string }>)[0]!.text;
    return { refused: answer.isError === true, body: JSON.parse(text) as Record<string, unknown> };
  };
  const finalize = async (idempotencyKey: string, changedFiles: string[]) => {
    const startedAt = new Date().toISOString();
    await call("work_search_knowledge", { projectRoot: root });
    const { body } = await call("work_finalize_session", {
      projectRoot: root,
      idempotencyKey,
      title: "Prune the orchard",
      summary: "Pruned the orchard.",
      startedAt,
      changedFiles,
      verification: { status: "passed" },
      workSummary: { outcomes: ["Pruned"], scope: [], decisions: [], verification: [], nextSteps: [] },
    });
    return body as { session: { id: string } };
  };
  const { id: sessionId } = (await finalize("first", ["src/prune.ts"])).session;
  const record = async (title: string, supersedesId?: string) => {
    const { body } = await call("work_record_knowledge", {
      projectRoot: root,
      idempotencyKey: `rule-${Date.now()}`,
      kind: "pattern",
      title,
      body: `${title}.`,
      appliesTo: ["src/prune.ts"],
      sessionId,
      ...(supersedesId ? { supersedesId } : {}),
    });
    return (body as { knowledge: { id: string } }).knowledge.id;
  };
  const rule = await record("Old rule");
  await record("Prune in summer", rule);
  const knowledgeId = await record(TITLE, rule);

  buildProjections(store);
  const receipts = [await finalize("in doubt", ["src/prune.ts"]), await finalize("not reported", [])];
  expect(receipts).toMatchObject([
    { knowledgeToReview: { items: expect.arrayContaining([{ id: knowledgeId }]) } },
    { unreportedKnowledge: { items: expect.arrayContaining([{ id: knowledgeId }]) } },
  ]);
  expect(JSON.stringify(receipts)).not.toContain(TITLE);

  const review = store.requestAgentReview({ projectRoot: root, idempotencyKey: "review" });
  if (review.outcome !== "agent_review_request") throw new Error(review.outcome);
  const candidates = store.requestKnowledgeCandidates(root);
  if (candidates.outcome !== "knowledge_candidate_request") throw new Error(candidates.outcome);
  buildProjections(store);
  const asked: Array<Record<string, unknown>> = [
    { projectRoot: root },
    { projectRoot: root, query: "winter" },
    { projectRoot: root, query: "winter", view: "compact" },
    { projectRoot: root, view: "compact" },
    { projectRoot: root, paths: ["src/prune.ts"] },
    { projectRoot: root, knowledgeId },
    { projectRoot: root, from: `knowledge:${knowledgeId}`, to: `session:${sessionId}` },
    { sessionId },
    { requestId: review.request.id },
    { requestId: candidates.request.id },
  ];
  const naming = new Set<string>();
  const found = new Set<string>();
  for (const operation of dispatchers.keys()) {
    if (!/^work_(get|list|preview|recall|search)/.test(operation)) continue;
    for (const args of asked) {
      const { refused, body } = await call(operation, args);
      if (refused) continue;
      if (JSON.stringify(body).includes(TITLE)) naming.add(operation);
      for (const at of withoutForkMark(body, TITLE)) found.add(`${operation} ${at}`);
    }
  }
  expect([...found].sort()).toEqual(Object.keys(UNMARKED).sort());
  expect([...naming].sort()).toEqual([
    "work_get_agent_review_context",
    "work_get_context",
    "work_get_file_history",
    "work_get_graph",
    "work_get_graph_path",
    "work_get_knowledge_candidate_context",
    "work_get_knowledge_history",
    "work_get_session",
    "work_recall",
    "work_search_knowledge",
  ]);
});
