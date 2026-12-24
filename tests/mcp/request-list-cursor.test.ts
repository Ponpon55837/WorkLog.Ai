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
  answerFrameLength,
  itemWeight,
  listFrameLength,
  widestCompleteness,
} from "../../packages/core/src/index.js";
import {
  BACKFILL_CONTEXT_PAGE_LIMIT,
  BACKFILL_PREVIEW_PAGE_LIMIT,
  BACKFILL_REQUESTS_PAGE_LIMIT,
  LIGHTEST_BACKFILL_ITEM,
  LIGHTEST_BACKFILL_REQUEST,
  LIGHTEST_SYNTHESIS_REQUEST,
  SYNTHESIS_REQUESTS_PAGE_LIMIT,
  mcpMetadataBackfillPreviewQuerySchema,
  mcpMetadataBackfillRequestQuerySchema,
  mcpReportSynthesisRequestQuerySchema,
  metadataBackfillRequestContextQuerySchema,
} from "../../packages/schema/src/index.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { sentFrame } from "../helpers/sent-frame.js";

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
    request?: Record<string, unknown>;
    items: Array<Record<string, unknown>>;
    completeness?: { state: string; reason?: string; nextCursor?: string };
  };
};

const LISTS = {
  work_list_report_synthesis_requests: {
    table: "report_synthesis_requests",
    outcome: "report_synthesis_requests",
    shape: KEYSET_CURSOR_SHAPES.synthesisRequests,
    columns: "period, range_from, range_to,",
    values: "'day', '2026-01-01', '2026-01-01',",
  },
  work_list_metadata_backfill_requests: {
    table: "metadata_backfill_requests",
    outcome: "metadata_backfill_requests",
    shape: KEYSET_CURSOR_SHAPES.backfillRequests,
    columns: "",
    values: "",
  },
} as const;
type ListName = keyof typeof LISTS;

async function connect(projectName = "Synthetic Request Project") {
  const projectRoot = mkdtempSync(join(tmpdir(), "work-intelligence-request-lists-"));
  cleanups.push(() => rmSync(projectRoot, { recursive: true, force: true }));
  const store = new WorkIntelligenceStore(":memory:");
  cleanups.push(() => store.close());
  const project = store.addProject(projectName, projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "request-list-cursor-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(() => client.close());
  const db = (store as unknown as { db: DatabaseSync }).db;
  /**
   * `count` requests, each with `sources` saved Session IDs (the Agent reads their count only). Returns their IDs in
   * list order: the times never decrease, so newest insert first.
   */
  const seed = (name: ListName, count: number, sources = 3) => {
    const list = LISTS[name];
    const insert = db.prepare(
      `INSERT INTO ${list.table} (id, idempotency_key, scope_type, project_id, ${list.columns} status, requested_at,
         source_session_ids_json)
       VALUES (?, ?, 'project', ?, ${list.values} ?, ?, ?)`,
    );
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const id = `request-${String(index).padStart(4, "0")}-${"x".repeat((index * 37) % 60)}`;
      insert.run(
        id,
        `key-${index}`,
        project.id,
        index % 3 === 0 ? "cancelled" : "completed",
        new Date(Date.UTC(2026, 0, 1, 0, Math.floor(index / 3))).toISOString(),
        JSON.stringify(Array.from({ length: sources }, (_, source) => `session-${index}-${source}`)),
      );
      ids.unshift(id);
    }
    return ids;
  };
  return { client, store, db, projectRoot, project, seed };
}

async function call(client: Client, operation: string, args: Record<string, unknown>): Promise<Answer> {
  const dispatcher = operation === "work_get_metadata_backfill_context" ? "work_write_idempotent" : "work_read";
  const result = await client.callTool({ name: dispatcher, arguments: { operation, arguments: args } });
  const text = (result.content as Array<{ type: string; text: string }>)[0]!.text;
  return { length: text.length, isError: result.isError === true, text, value: JSON.parse(text) as Answer["value"] };
}

async function readAll(client: Client, operation: string, args: Record<string, unknown>): Promise<Answer[]> {
  const answers: Answer[] = [];
  let cursor: string | undefined;
  for (let index = 0; index < 200; index += 1) {
    const answer = await call(client, operation, { ...args, ...(cursor ? { cursor } : {}) });
    expect(answer.isError, answer.text).toBe(false);
    answers.push(answer);
    cursor = answer.value.completeness?.nextCursor;
    if (!cursor) return answers;
  }
  throw new Error("The list did not end.");
}

describe("the request lists, the backfill preview and the backfill context read by cursor only", () => {
  it("derives each limit's bound from the lightest item an answer can carry", () => {
    expect(SYNTHESIS_REQUESTS_PAGE_LIMIT).toBe(
      Math.floor(
        (AGENT_ANSWER_CHARACTERS -
          listFrameLength("report_synthesis_requests", KEYSET_CURSOR_SHAPES.synthesisRequests)) /
          itemWeight(LIGHTEST_SYNTHESIS_REQUEST),
      ),
    );
    expect(BACKFILL_REQUESTS_PAGE_LIMIT).toBe(
      Math.floor(
        (AGENT_ANSWER_CHARACTERS -
          listFrameLength("metadata_backfill_requests", KEYSET_CURSOR_SHAPES.backfillRequests)) /
          itemWeight(LIGHTEST_BACKFILL_REQUEST),
      ),
    );
    expect(BACKFILL_PREVIEW_PAGE_LIMIT).toBe(
      Math.floor(
        (AGENT_ANSWER_CHARACTERS - listFrameLength("backfill_preview", KEYSET_CURSOR_SHAPES.backfillPreview)) /
          itemWeight(LIGHTEST_BACKFILL_ITEM),
      ),
    );
    const contextFrame = answerFrameLength({
      outcome: "metadata_backfill_context",
      request: LIGHTEST_BACKFILL_REQUEST,
      items: [],
      completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.backfillContext),
    });
    expect(BACKFILL_CONTEXT_PAGE_LIMIT).toBe(
      Math.floor((AGENT_ANSWER_CHARACTERS - contextFrame) / itemWeight(LIGHTEST_BACKFILL_ITEM)),
    );
    for (const [schema, limit, base] of [
      [mcpReportSynthesisRequestQuerySchema, SYNTHESIS_REQUESTS_PAGE_LIMIT, {}],
      [mcpMetadataBackfillRequestQuerySchema, BACKFILL_REQUESTS_PAGE_LIMIT, {}],
      [mcpMetadataBackfillPreviewQuerySchema, BACKFILL_PREVIEW_PAGE_LIMIT, {}],
      [metadataBackfillRequestContextQuerySchema, BACKFILL_CONTEXT_PAGE_LIMIT, { requestId: "r" }],
    ] as const) {
      expect(schema.safeParse({ ...base, limit }).success).toBe(true);
      expect(schema.safeParse({ ...base, limit: limit + 1 }).success).toBe(false);
    }
  });

  // Card 1 acceptance 6 (MCP half): the refusal names the cursor; no list answers `truncated` or a total.
  it.each([
    ["work_list_report_synthesis_requests", {}],
    ["work_list_metadata_backfill_requests", {}],
    ["work_preview_metadata_backfill", {}],
    ["work_get_metadata_backfill_context", { requestId: "missing" }],
  ] as const)("%s refuses page and pageSize and names cursor and limit instead", async (operation, base) => {
    const { client } = await connect();
    const page = await call(client, operation, { ...base, page: 2 });
    expect(page.isError).toBe(true);
    expect(page.text).toContain(
      "`page` is not a key here: use `cursor` (the previous page's `completeness.nextCursor`; read again until `completeness.state` is complete).",
    );
    const pageSize = await call(client, operation, { ...base, pageSize: 5 });
    expect(pageSize.isError).toBe(true);
    expect(pageSize.text).toContain("`pageSize` is not a key here: use `limit`.");
    expect((await call(client, operation, { ...base, offset: 5 })).isError).toBe(true);
  });

  // Card 4: the newest N with no way on is gone. 101 requests answer partial with a cursor, and the 101st is read.
  it.each(Object.keys(LISTS) as ListName[])(
    "%s answers 101 requests with a cursor that reaches the 101st",
    async (name) => {
      const { client, db, projectRoot, project, seed } = await connect();
      seed(name, 101, 40);
      const first = await call(client, name, { projectId: project.id });
      expect(first.isError, first.text).toBe(false);
      expect(first.value.items.length).toBeLessThan(101);
      expect(first.value.completeness).toMatchObject({ state: "partial", nextCursor: expect.any(String) });
      expect(first.value).not.toHaveProperty("truncated");
      expect(first.value).not.toHaveProperty("total");
      const answers = await readAll(client, name, { projectId: project.id });
      const ids = answers.flatMap((answer) => answer.value.items.map((item) => item.id));
      const oldest = (
        db.prepare(`SELECT id FROM ${LISTS[name].table} ORDER BY requested_at ASC, walk_seq ASC LIMIT 1`).get() as {
          id: string;
        }
      ).id;
      expect(ids).toHaveLength(101);
      expect(ids.at(-1)).toBe(oldest);
      expect(answers.at(-1)!.value.completeness).toBeUndefined();
      expect(projectRoot).toBeDefined();
    },
  );

  // Card 1 acceptance 3 through the MCP: within B, none empty, each but the last the longest prefix that fits.
  it.each(Object.keys(LISTS) as ListName[])("%s reads 600 requests in budget-cut answers", async (name) => {
    const { client, seed } = await connect();
    const ordered = seed(name, 600, 500);
    const answers = await readAll(client, name, {});
    const frame = listFrameLength(LISTS[name].outcome, LISTS[name].shape);
    expect(answers.flatMap((answer) => answer.value.items.map((item) => item.id))).toEqual(ordered);
    expect(answers.length).toBeGreaterThan(1);
    for (const [index, answer] of answers.entries()) {
      expect(answer.value.items.length).toBeGreaterThan(0);
      expect(answer.length).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      // The saved Session IDs are counted, not listed: a request's weight does not grow with its sources.
      expect(answer.value.items[0]).not.toHaveProperty("sourceSessionIds");
      expect(answer.value.items[0]).toHaveProperty("sourceSessionCount", 500);
      const next = answers[index + 1];
      if (!next) continue;
      expect(answer.value.completeness).toMatchObject({ state: "partial", reason: "response_budget" });
      const used = sentFrame(frame, answer.value) + answer.value.items.reduce((sum, item) => sum + itemWeight(item), 0);
      expect(used).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      expect(used + itemWeight(next.value.items[0]!)).toBeGreaterThan(AGENT_ANSWER_CHARACTERS);
    }
  });

  it("reads the preview and a request's context in budget-cut answers, the context's request as its frame", async () => {
    const { client, store, db, projectRoot, project } = await connect(`Backfill ${"q".repeat(120)}`);
    for (let index = 0; index < 150; index += 1) {
      const result = store.finalizeSession({
        projectRoot,
        idempotencyKey: `gap-${index}`,
        title: `Gap ${index} ${"t".repeat(80)}`,
        summary: "A Session with a gap.",
        completedAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
        workSummary: { outcomes: ["Outcome"], scope: ["src"], decisions: [], verification: [], nextSteps: [] },
        changedFiles: ["src/a.ts"],
      });
      if (result.outcome !== "finalized") throw new Error(result.outcome);
    }
    db.prepare("UPDATE sessions SET verification_json = NULL").run();
    const preview = await readAll(client, "work_preview_metadata_backfill", { projectRoot });
    expect(preview.flatMap((answer) => answer.value.items)).toHaveLength(150);
    expect(preview.length).toBeGreaterThan(1);
    for (const answer of preview) {
      expect(answer.length).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      expect(answer.value.project).toEqual({ id: project.id, name: project.name });
      expect(answer.value).not.toHaveProperty("truncated");
      expect(answer.value).not.toHaveProperty("totals");
    }

    const created = store.createMetadataBackfillRequest({ projectId: project.id, idempotencyKey: "mcp-context" });
    if (created.outcome !== "metadata_backfill_request") throw new Error(created.outcome);
    const context = await readAll(client, "work_get_metadata_backfill_context", { requestId: created.request.id });
    expect(context.flatMap((answer) => answer.value.items.map((item) => item.sessionId))).toEqual(
      created.request.sourceSessionIds,
    );
    expect(context.length).toBeGreaterThan(1);
    for (const [index, answer] of context.entries()) {
      expect(answer.length).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      expect(answer.value.request).toMatchObject({ status: "processing", sourceSessionCount: 150 });
      expect(answer.value.request).not.toHaveProperty("sourceSessionIds");
      expect(answer.value).not.toHaveProperty("truncated");
      expect(answer.value).not.toHaveProperty("resolvedSessionIds");
      const next = context[index + 1];
      if (!next) continue;
      const frame = answerFrameLength({
        outcome: "metadata_backfill_context",
        request: answer.value.request,
        items: [],
        completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.backfillContext),
      });
      const used = sentFrame(frame, answer.value) + answer.value.items.reduce((sum, item) => sum + itemWeight(item), 0);
      expect(used).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      expect(used + itemWeight(next.value.items[0]!)).toBeGreaterThan(AGENT_ANSWER_CHARACTERS);
    }
  });
});
