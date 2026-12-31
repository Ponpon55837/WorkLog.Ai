import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import {
  AGENT_ANSWER_CHARACTERS,
  KEYSET_CURSOR_SHAPES,
  LIGHTEST_OUTSTANDING_ITEM,
  LIGHTEST_OUTSTANDING_SESSIONS,
  addedLength,
  OUTSTANDING_ITEMS_PAGE_LIMIT,
  itemWeight,
  listFrameLength,
} from "../../packages/core/src/index.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { agentOutstandingItem } from "../../apps/mcp/src/outstanding-list.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";

const cleanups: Array<() => unknown> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A tracked project whose pending items have the advisor's probe shape: 80 to 320 characters, one in 40 at 4,000. */
async function connectWithItems(count: number) {
  const projectRoot = mkdtempSync(join(tmpdir(), "work-intelligence-outstanding-walk-"));
  cleanups.push(() => rmSync(projectRoot, { recursive: true, force: true }));
  const store = new WorkIntelligenceStore(":memory:");
  cleanups.push(() => store.close());
  const project = store.addProject("Synthetic Walk Project", projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  const finalized = store.finalizeSession({
    projectRoot,
    idempotencyKey: "outstanding-walk-source",
    title: "Synthetic walk source",
    summary: "Saved the fictional source of the walk's items.",
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["Step 0"] },
    changedFiles: [],
    verification: { status: "passed" },
  });
  if (finalized.outcome !== "finalized") throw new Error(finalized.outcome);
  const db = (store as unknown as { db: DatabaseSync }).db;
  const template = db.prepare("SELECT * FROM outstanding_items WHERE project_id = ?").get(project.id) as Record<
    string,
    unknown
  >;
  const columns = Object.keys(template).filter((column) => !["walk_seq", "change_seq", "vv"].includes(column));
  const insert = db.prepare(
    `INSERT INTO outstanding_items (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
  );
  for (let index = 1; index < count; index += 1) {
    const row: Record<string, unknown> = {
      ...template,
      id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      position: index,
      text: `Step ${index} `.padEnd(index % 40 === 0 ? 4_000 : 80 + ((index * 37) % 240), "x"),
    };
    insert.run(...(columns.map((column) => row[column]) as never[]));
  }
  const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "outstanding-walk-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(() => client.close());
  return { client, projectRoot, store };
}

async function read(client: Client, args: Record<string, unknown>) {
  const result = await client.callTool({
    name: "work_read",
    arguments: { operation: "work_list_outstanding_items", arguments: args },
  });
  expect(result.isError).not.toBe(true);
  const text = (result.content as Array<{ type: string; text: string }>)[0]!.text;
  return {
    length: text.length,
    value: JSON.parse(text) as {
      project?: { id: string };
      items: Array<Record<string, unknown> & { id: string }>;
      completeness?: { state: string; reason?: string; nextCursor?: string };
      total?: number;
    },
  };
}

describe("work_list_outstanding_items (keyset walk, pages cut by the answer budget)", () => {
  it("derives limit's bound from the lightest item the answer can carry", () => {
    const session = LIGHTEST_OUTSTANDING_SESSIONS[""];
    const lightest = {
      ...LIGHTEST_OUTSTANDING_ITEM,
      projectId: "",
      projectName: "",
      sourceSessionTitle: session.title,
      sourceSessionCompletedAt: session.completedAt,
      status: "pending" as const,
      updatedAt: LIGHTEST_OUTSTANDING_ITEM.createdAt,
    };
    expect(itemWeight(agentOutstandingItem(lightest))).toBe(itemWeight(LIGHTEST_OUTSTANDING_ITEM));
    // The time is left out only where it repeats the other one.
    expect(agentOutstandingItem({ ...lightest, updatedAt: "2030-01-02" })).toHaveProperty("updatedAt", "2030-01-02");
    const frame =
      listFrameLength("outstanding_items", KEYSET_CURSOR_SHAPES.outstandingIds) +
      addedLength({ status: "pending" }) +
      addedLength({ sessions: LIGHTEST_OUTSTANDING_SESSIONS });
    expect(OUTSTANDING_ITEMS_PAGE_LIMIT).toBe(
      Math.floor((AGENT_ANSWER_CHARACTERS - frame) / itemWeight(LIGHTEST_OUTSTANDING_ITEM)),
    );
  });

  // Acceptance 3 at the MCP boundary: the answer the Agent receives, as serialized text.
  it("reads 121 items in at most four answers within the budget, the total on the first only, the last complete", async () => {
    const { client, projectRoot } = await connectWithItems(121);
    const answers: Awaited<ReturnType<typeof read>>[] = [];
    let cursor: string | undefined;
    for (let call = 0; call < 50; call += 1) {
      const answer = await read(client, { projectRoot, ...(cursor ? { cursor } : {}) });
      answers.push(answer);
      cursor = answer.value.completeness?.nextCursor;
      if (!cursor) break;
    }
    expect(answers.length).toBeLessThanOrEqual(4);
    expect(new Set(answers.flatMap((answer) => answer.value.items.map((item) => item.id))).size).toBe(121);
    for (const answer of answers) {
      expect(answer.value.items.length).toBeGreaterThan(0);
      expect(answer.length).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      expect(answer.value.project).toBeDefined();
      expect(answer.value.items.some((item) => "projectId" in item)).toBe(false);
    }
    expect(answers[0]!.value.total).toBe(121);
    for (const answer of answers.slice(1)) expect(answer.value).not.toHaveProperty("total");
    for (const answer of answers.slice(0, -1))
      expect(answer.value.completeness).toMatchObject({ state: "partial", reason: "response_budget" });
    // A complete page carries no completeness field (the Agent form leaves a complete one out).
    expect(answers.at(-1)!.value.completeness).toBeUndefined();
  });

  it("caps a page at limit when the reader asks for fewer items", async () => {
    const { client, projectRoot } = await connectWithItems(20);
    const answer = await read(client, { projectRoot, limit: 3 });
    expect(answer.value.items).toHaveLength(3);
    expect(answer.value.completeness).toMatchObject({ state: "partial", reason: "page_limit" });
  });
});
