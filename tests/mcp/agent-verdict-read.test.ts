// What an Agent gets through MCP before it may give a verdict (#698): an old call learns where `seen` comes from, and
// long texts arrive whole, one page at a time.
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { AGENT_ANSWER_CHARACTERS } from "../../packages/core/src/index.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const DISPATCHERS: Record<string, string> = {
  work_get_agent_review_context: "work_write_idempotent",
  work_submit_agent_review_verdicts: "work_write_overwrite",
};

async function inDoubt(bodies: string[]) {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-verdict-"));
  const store = new WorkIntelligenceStore(":memory:");
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(
    () => rmSync(root, { recursive: true, force: true }),
    () => store.close(),
    () => client.close(),
  );
  store.updateProject(store.addProject("Orchard", root).id, { status: "tracked" });
  const ids = bodies.map((body, index) => {
    const recorded = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: `knowledge-${index}`,
        kind: "gotcha",
        title: `Orchard rule ${index}`,
        body,
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
    return recorded.knowledge.id;
  });
  store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "contradiction",
    title: "Later work",
    summary: "Later work.",
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: [],
    verification: { status: "passed" },
    contradictedKnowledgeIds: ids,
  });
  const requested = store.requestAgentReview({ projectRoot: root });
  if (requested.outcome !== "agent_review_request") throw new Error(requested.outcome);
  const call = async (operation: string, args: Record<string, unknown>) => {
    const dispatcher = DISPATCHERS[operation]!;
    const result = await client.callTool({ name: dispatcher, arguments: { operation, arguments: args } });
    const [content] = result.content as Array<{ text: string }>;
    return { isError: result.isError === true, text: content!.text };
  };
  return { call, ids, requestId: requested.request.id };
}

interface Page {
  items: Array<{ id: string; seen?: string; body?: string; bodyTruncated?: boolean }>;
  completeness?: { nextCursor?: string };
}

describe("an Agent review through MCP", () => {
  it("tells a call without seen where to copy it from, and takes the corrected call", async () => {
    const { call, ids, requestId } = await inDoubt(["Orchard body."]);
    const verdict = { itemKind: "knowledge", itemId: ids[0], verdict: "archive", reason: "Gone." };
    const submit = (seen?: string) =>
      call("work_submit_agent_review_verdicts", {
        requestId,
        idempotencyKey: "verdicts",
        verdicts: [{ ...verdict, ...(seen ? { seen } : {}) }],
      });
    const old = await submit();
    expect(old.isError).toBe(true);
    expect(old.text).toContain("Copy seen from the item in work_get_agent_review_context");
    const page = JSON.parse((await call("work_get_agent_review_context", { requestId })).text) as Page;
    const sent = await submit(page.items[0]!.seen);
    expect(JSON.parse(sent.text)).toMatchObject({ results: { applied: [0] } });
  });

  it("sends 30 long items whole over pages within the answer limit, the longest included", async () => {
    // The longest body an input takes is 20,000 characters.
    const bodies = Array.from({ length: 30 }, (_, index) => (index === 7 ? "y".repeat(20_000) : "x".repeat(6_000)));
    const { call, ids, requestId } = await inDoubt(bodies);
    const sizes: number[] = [];
    const sent = new Map<string, Page["items"][number]>();
    let cursor: string | undefined;
    do {
      const answer = await call("work_get_agent_review_context", { requestId, ...(cursor ? { cursor } : {}) });
      sizes.push(answer.text.length);
      const page = JSON.parse(answer.text) as Page;
      for (const item of page.items) sent.set(item.id, item);
      cursor = page.completeness?.nextCursor;
    } while (cursor);
    if (process.env.SIZES) appendFileSync(process.env.SIZES, `${JSON.stringify(sizes)}\n`);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    expect(ids.map((id) => sent.get(id)?.body)).toEqual(bodies);
    expect(ids.every((id) => sent.get(id)?.seen !== undefined)).toBe(true);
  });
});
