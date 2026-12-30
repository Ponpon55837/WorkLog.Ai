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
  itemWeight,
  listFrameLength,
} from "../../packages/core/src/index.js";
import {
  CLEANUP_REQUESTS_PAGE_LIMIT,
  LIGHTEST_CLEANUP_REQUEST,
  mcpOutstandingCleanupRequestQuerySchema,
} from "../../packages/schema/src/index.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { agentCleanupRequest, createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { sentFrame } from "../helpers/sent-frame.js";

const OPERATION = "work_list_outstanding_cleanup_requests";
const cleanups: Array<() => unknown> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Answer = {
  length: number;
  isError: boolean;
  text: string;
  value: {
    outcome: string;
    project?: { id: string; name: string };
    items: Array<Record<string, unknown> & { id: string }>;
    total?: number;
    completeness?: { state: string; reason?: string; nextCursor?: string };
  };
};

async function connect(projectName = "Synthetic Cleanup Project") {
  const projectRoot = mkdtempSync(join(tmpdir(), "work-intelligence-cleanup-requests-"));
  cleanups.push(() => rmSync(projectRoot, { recursive: true, force: true }));
  const store = new WorkIntelligenceStore(":memory:");
  cleanups.push(() => store.close());
  const project = store.addProject(projectName, projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "cleanup-request-cursor-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(() => client.close());
  const db = (store as unknown as { db: DatabaseSync }).db;
  const insert = db.prepare(
    `INSERT INTO outstanding_cleanup_requests (id, project_id, idempotency_key, status, requested_at, item_count)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  /** Inserts `count` requests and returns their IDs in list order: the times never decrease, so newest insert first. */
  const seed = (count: number) => {
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const id = `request-${String(index).padStart(4, "0")}-${"x".repeat((index * 37) % 60)}`;
      insert.run(
        id,
        project.id,
        `key-${index}`,
        index % 3 === 0 ? "cancelled" : "completed",
        new Date(Date.UTC(2026, 0, 1, 0, Math.floor(index / 3))).toISOString(),
        index,
      );
      ids.unshift(id);
    }
    return ids;
  };
  return { client, projectRoot, project, seed };
}

async function read(client: Client, args: Record<string, unknown>): Promise<Answer> {
  const result = await client.callTool({ name: "work_read", arguments: { operation: OPERATION, arguments: args } });
  const text = (result.content as Array<{ type: string; text: string }>)[0]!.text;
  return { length: text.length, isError: result.isError === true, text, value: JSON.parse(text) as Answer["value"] };
}

async function readAll(client: Client, args: Record<string, unknown>): Promise<Answer[]> {
  const answers: Answer[] = [];
  let cursor: string | undefined;
  for (let call = 0; call < 100; call += 1) {
    const answer = await read(client, { ...args, ...(cursor ? { cursor } : {}) });
    expect(answer.isError, answer.text).toBe(false);
    answers.push(answer);
    cursor = answer.value.completeness?.nextCursor;
    if (!cursor) return answers;
  }
  throw new Error("The list did not end.");
}

describe("work_list_outstanding_cleanup_requests reads by cursor only", () => {
  it("derives limit's bound from the lightest request an answer can carry", () => {
    const request = { ...LIGHTEST_CLEANUP_REQUEST, projectId: "", projectName: "", projectNameTruncated: true };
    expect(itemWeight(agentCleanupRequest(request, true))).toBe(itemWeight(LIGHTEST_CLEANUP_REQUEST));
    expect(CLEANUP_REQUESTS_PAGE_LIMIT).toBe(
      Math.floor(
        (AGENT_ANSWER_CHARACTERS -
          listFrameLength("outstanding_cleanup_requests", KEYSET_CURSOR_SHAPES.cleanupRequests)) /
          itemWeight(LIGHTEST_CLEANUP_REQUEST),
      ),
    );
    expect(mcpOutstandingCleanupRequestQuerySchema.safeParse({ limit: CLEANUP_REQUESTS_PAGE_LIMIT }).success).toBe(
      true,
    );
    expect(mcpOutstandingCleanupRequestQuerySchema.safeParse({ limit: CLEANUP_REQUESTS_PAGE_LIMIT + 1 }).success).toBe(
      false,
    );
  });

  // Card 1 acceptance 6 (MCP half): page numbers are gone, and the refusal names the cursor.
  it("refuses page and pageSize and names cursor and limit instead", async () => {
    expect(mcpOutstandingCleanupRequestQuerySchema.safeParse({ page: 1 }).success).toBe(false);
    expect(mcpOutstandingCleanupRequestQuerySchema.safeParse({ pageSize: 5 }).success).toBe(false);
    const { client, projectRoot } = await connect();
    const page = await read(client, { projectRoot, page: 2 });
    expect(page.isError).toBe(true);
    expect(page.text).toContain(
      "`page` is not a key here: use `cursor` (the previous page's `completeness.nextCursor`; read again until there is none).",
    );
    const pageSize = await read(client, { projectRoot, pageSize: 5 });
    expect(pageSize.isError).toBe(true);
    expect(pageSize.text).toContain("`pageSize` is not a key here: use `limit`.");
  });

  // Card 1 acceptance 3: within B, none empty, each but the last the longest prefix that fits, the last complete.
  it.each([
    ["scoped by root", true],
    ["across the tracked projects", false],
  ])("reads 600 requests %s in budget-cut answers", async (_, scoped) => {
    const { client, projectRoot, project, seed } = await connect(`Cleanup ${"p".repeat(120)}`);
    const ordered = seed(600);
    const answers = await readAll(client, scoped ? { projectRoot } : {});
    const items = answers.flatMap((answer) => answer.value.items);
    expect(items.map((item) => item.id)).toEqual(ordered);
    const frame = listFrameLength(
      "outstanding_cleanup_requests",
      KEYSET_CURSOR_SHAPES.cleanupRequests,
      scoped ? { project: { id: project.id, name: project.name } } : {},
    );
    expect(answers.length).toBeGreaterThan(1);
    for (const [index, answer] of answers.entries()) {
      expect(answer.value.items.length).toBeGreaterThan(0);
      expect(answer.length).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      if (scoped) {
        expect(answer.value.project).toEqual({ id: project.id, name: project.name });
        expect(answer.value.items[0]).not.toHaveProperty("projectId");
      } else {
        expect(answer.value.project).toBeUndefined();
        expect(answer.value.items[0]).toHaveProperty("projectName", project.name);
      }
      const next = answers[index + 1];
      if (!next) continue;
      expect(answer.value.completeness).toMatchObject({ state: "partial", reason: "response_budget" });
      const used = sentFrame(frame, answer.value) + answer.value.items.reduce((sum, item) => sum + itemWeight(item), 0);
      expect(used).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      expect(used + itemWeight(next.value.items[0]!)).toBeGreaterThan(AGENT_ANSWER_CHARACTERS);
    }
    expect(answers.at(-1)!.value.completeness).toBeUndefined();
    // The first page alone says how many there are (#659).
    expect(answers.map((answer) => answer.value.total)).toEqual([600, ...answers.slice(1).map(() => undefined)]);
    expect(answers[0]!.value).not.toHaveProperty("pageInfo");
  });

  it("caps a page at limit and refuses a cursor of another status", async () => {
    const { client, projectRoot, seed } = await connect();
    seed(10);
    const first = await read(client, { projectRoot, limit: 4 });
    expect(first.value.items).toHaveLength(4);
    expect(first.value.completeness).toMatchObject({ state: "partial", reason: "page_limit" });
    const other = await read(client, {
      projectRoot,
      status: "completed",
      cursor: first.value.completeness!.nextCursor,
    });
    expect(other.value.outcome).toBe("invalid_cursor");
  });
});
