import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function connect() {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-mcp-conventions-"));
  const store = new WorkIntelligenceStore(":memory:");
  const project = store.addProject("Saffron Farm", root);
  store.updateProject(project.id, { status: "tracked" });
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(
    () => rmSync(root, { recursive: true, force: true }),
    () => store.close(),
    () => client.close(),
  );
  return { client, store, root };
}

async function callJson(
  client: Client,
  dispatcher: string,
  operation: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const result = await client.callTool({ name: dispatcher, arguments: { operation, arguments: args } });
  const [content] = result.content as Array<{ type: string; text: string }>;
  return JSON.parse(content?.text ?? "null") as Record<string, unknown>;
}

describe("project conventions over MCP", () => {
  it("returns conventions in work_get_context, and an Agent withdraws them only by a replacement with what it read", async () => {
    const { client, store, root } = await connect();
    const recorded = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: "rule",
        kind: "decision",
        title: "Pack saffron in glass",
        body: "Always pack saffron in glass jars.",
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    store.setKnowledgeConvention({ projectRoot: root, knowledgeId: recorded.knowledge.id, confirmed: true });

    const before = await callJson(client, "work_read", "work_get_context", { projectRoot: root });
    expect(before.conventions).toEqual({
      readWith: "work_get_knowledge_history (view current)",
      items: [{ id: recorded.knowledge.id, title: "Pack saffron in glass" }],
    });

    const updated = await callJson(client, "work_write_overwrite", "work_update_knowledge", {
      projectRoot: root,
      knowledgeId: recorded.knowledge.id,
      body: "Pack saffron in tins.",
    });
    expect(updated).toMatchObject({ outcome: "rejected", reason: "person_only" });

    const current = await callJson(client, "work_read", "work_get_knowledge_history", {
      knowledgeId: recorded.knowledge.id,
      view: "current",
    });
    const replaced = await callJson(client, "work_write_idempotent", "work_record_knowledge", {
      projectRoot: root,
      idempotencyKey: "rule-tins",
      kind: "decision",
      title: "Pack saffron in tins",
      body: "Pack saffron in tins.",
      supersedesId: recorded.knowledge.id,
      review: { seen: current.seen, reason: "Glass jars are no longer used." },
    });
    expect(replaced).toMatchObject({ outcome: "knowledge_recorded", warnings: ["convention_withdrawn"] });

    const after = await callJson(client, "work_read", "work_get_context", { projectRoot: root });
    expect("conventions" in after).toBe(false);
  });

  type Store = Awaited<ReturnType<typeof connect>>["store"];
  type Change = (store: Store, target: { projectRoot: string; knowledgeId: string }) => void;
  const OLD_BODY = "Pack saffron in paper bags, the way it was done before.";
  const mark = (store: Store, target: { projectRoot: string; knowledgeId: string }) =>
    store.setKnowledgeConvention({ ...target, confirmed: true });

  const NEW_BODY = "Pack saffron in glass jars.";

  it.each<[string, string, Change]>([
    ["just recorded", OLD_BODY, mark],
    [
      "only confirmed again",
      OLD_BODY,
      (store, target) => {
        for (let turn = 0; turn < 3; turn += 1) store.updateKnowledge({ ...target, confirm: true }, "agent");
        mark(store, target);
      },
    ],
    [
      "rewritten",
      NEW_BODY,
      (store, target) => {
        store.updateKnowledge({ ...target, body: NEW_BODY }, "agent");
        mark(store, target);
      },
    ],
    [
      "restored from the archive",
      NEW_BODY,
      (store, target) => {
        store.updateKnowledge({ ...target, body: NEW_BODY }, "agent");
        store.updateKnowledge({ ...target, status: "archived" }, "agent");
        store.updateKnowledge({ ...target, status: "active" }, "agent");
        mark(store, target);
      },
    ],
  ])("the read a convention %s names returns what holds now and none of its history", async (name, body, change) => {
    const { client, store, root } = await connect();
    const recorded = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: "rule",
        kind: "decision",
        title: "How to pack saffron",
        body: OLD_BODY,
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    const knowledgeId = recorded.knowledge.id;
    change(store, { projectRoot: root, knowledgeId });

    const context = await callJson(client, "work_read", "work_get_context", { projectRoot: root });
    const { readWith, items } = context.conventions as { readWith: string; items: Array<{ id: string }> };
    expect(items.map(({ id }) => id)).toEqual([knowledgeId]);
    const [, operation, view] = /^(\w+) \(view (\w+)\)$/.exec(readWith)!;

    const asTold = await callJson(client, "work_read", operation!, { knowledgeId, view });
    expect(asTold).toMatchObject({
      outcome: "knowledge_current",
      knowledge: { id: knowledgeId, status: "active", title: "How to pack saffron", body },
    });
    const text = JSON.stringify(asTold);
    if (body !== OLD_BODY) expect(text).not.toContain(OLD_BODY);
    const whole = JSON.stringify(await callJson(client, "work_read", operation!, { knowledgeId }));
    expect(text.length, name).toBeLessThan(whole.length);
  });

  it("names the current view wherever a contract sends an Agent to read one Knowledge", async () => {
    const { client } = await connect();
    const operations = [
      "work_get_context",
      "work_record_knowledge",
      "work_search_knowledge",
      "work_submit_knowledge_candidates",
      "work_update_knowledge",
    ];
    for (const operation of operations) {
      const { contents } = await client.readResource({ uri: `work-intelligence://agent/tool-contracts/${operation}` });
      const text = (contents[0] as { text: string }).text;
      const told = text.match(/(?:with|from) work_get_knowledge_history.{0,15}/g) ?? [];
      expect(told.length, operation).toBeGreaterThan(0);
      for (const words of told) expect(words, operation).toMatch(/work_get_knowledge_history \(?view current/);
    }
  });
});
