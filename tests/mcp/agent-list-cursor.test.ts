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
  type KeysetCursorShape,
} from "../../packages/core/src/index.js";
import {
  KNOWLEDGE_ITEMS_PAGE_LIMIT,
  LIGHTEST_KNOWLEDGE_ITEM,
  LIGHTEST_SESSION_DIGEST,
  SESSION_DIGESTS_PAGE_LIMIT,
  mcpKnowledgeQuerySchema,
  mcpListSessionsInputSchema,
} from "../../packages/schema/src/index.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { agentSessionDigest, createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { buildProjections } from "../helpers/build-projections.js";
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
    project?: { id: string; name: string };
    items: Array<Record<string, unknown> & { id: string }>;
    completeness?: { state: string; reason?: string; nextCursor?: string };
  };
};

async function connect() {
  const projectRoot = mkdtempSync(join(tmpdir(), "work-intelligence-agent-lists-"));
  cleanups.push(() => rmSync(projectRoot, { recursive: true, force: true }));
  const store = new WorkIntelligenceStore(":memory:");
  cleanups.push(() => store.close());
  const project = store.addProject("Synthetic List Project", projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "agent-list-cursor-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(() => client.close());
  const db = (store as unknown as { db: DatabaseSync }).db;
  return { client, projectRoot, store, project, db };
}

async function read(client: Client, operation: string, args: Record<string, unknown>): Promise<Answer> {
  const result = await client.callTool({ name: "work_read", arguments: { operation, arguments: args } });
  const text = (result.content as Array<{ type: string; text: string }>)[0]!.text;
  return { length: text.length, isError: result.isError === true, text, value: JSON.parse(text) as Answer["value"] };
}

async function readAll(client: Client, operation: string, args: Record<string, unknown>): Promise<Answer[]> {
  const answers: Answer[] = [];
  let cursor: string | undefined;
  for (let call = 0; call < 100; call += 1) {
    const answer = await read(client, operation, { ...args, ...(cursor ? { cursor } : {}) });
    expect(answer.isError, answer.text).toBe(false);
    answers.push(answer);
    cursor = answer.value.completeness?.nextCursor;
    if (!cursor) return answers;
  }
  throw new Error("The list did not end.");
}

/**
 * Card 1 acceptance 3 for a list: every answer within B and none empty, each one but the last cut by the budget and the
 * longest prefix that fits (F at the longest cursor, plus the next item, is over B), the last complete, and no more
 * answers than `ceil(W / (B - F - w_max)) + 1`. Together the answers list `ordered`, the IDs in the list's order.
 */
function expectBudgetPages(answers: Answer[], frame: number, ordered: readonly string[]): void {
  const items = answers.flatMap((answer) => answer.value.items);
  expect(items.map((item) => item.id)).toEqual(ordered);
  const weights = items.map(itemWeight);
  const bound = Math.ceil(
    weights.reduce((sum, weight) => sum + weight, 0) / (AGENT_ANSWER_CHARACTERS - frame - Math.max(...weights)),
  );
  expect(answers.length).toBeGreaterThan(1);
  expect(answers.length).toBeLessThanOrEqual(bound + 1);
  for (const [index, answer] of answers.entries()) {
    expect(answer.value.items.length).toBeGreaterThan(0);
    expect(answer.length).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    const next = answers[index + 1];
    if (!next) continue;
    expect(answer.value.completeness).toMatchObject({ state: "partial", reason: "response_budget" });
    const used = sentFrame(frame, answer.value) + answer.value.items.reduce((sum, item) => sum + itemWeight(item), 0);
    expect(used).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    expect(used + itemWeight(next.value.items[0]!)).toBeGreaterThan(AGENT_ANSWER_CHARACTERS);
  }
  // A complete page carries no completeness field (the Agent form leaves a complete one out).
  expect(answers.at(-1)!.value.completeness).toBeUndefined();
}

/** At least one page boundary falls between two rows of one time, so only the key's unique tail can order them. */
function expectTieAcrossPages(answers: Answer[], times: ReadonlyMap<string, string>): void {
  const split = answers.slice(1).filter((answer, index) => {
    const before = times.get(answers[index]!.value.items.at(-1)!.id);
    return before !== undefined && before === times.get(answer.value.items[0]!.id);
  });
  expect(split.length).toBeGreaterThan(0);
}

function scopedFrame(outcome: string, shape: KeysetCursorShape, project: Record<string, unknown>): number {
  return listFrameLength(outcome, shape, { project: project as { id: string; name: string } });
}

describe("work_list_sessions and work_search_knowledge read by cursor only", () => {
  it("derive limit's bound from the lightest item each answer can carry", () => {
    const digest = { ...LIGHTEST_SESSION_DIGEST, projectId: "", projectName: "" };
    const source = { checkout: "unknown" };
    expect(itemWeight(agentSessionDigest(digest, true))).toBe(itemWeight({ ...LIGHTEST_SESSION_DIGEST, ...source }));
    expect(SESSION_DIGESTS_PAGE_LIMIT).toBe(
      Math.floor(
        (AGENT_ANSWER_CHARACTERS - listFrameLength("sessions", KEYSET_CURSOR_SHAPES.sessionsList)) /
          itemWeight(LIGHTEST_SESSION_DIGEST),
      ),
    );
    expect(KNOWLEDGE_ITEMS_PAGE_LIMIT).toBe(
      Math.floor(
        (AGENT_ANSWER_CHARACTERS - listFrameLength("knowledge", KEYSET_CURSOR_SHAPES.knowledgeList)) /
          itemWeight(LIGHTEST_KNOWLEDGE_ITEM),
      ),
    );
    expect(mcpListSessionsInputSchema.safeParse({ limit: SESSION_DIGESTS_PAGE_LIMIT + 1 }).success).toBe(false);
    expect(mcpKnowledgeQuerySchema.safeParse({ limit: KNOWLEDGE_ITEMS_PAGE_LIMIT + 1 }).success).toBe(false);
  });

  // Card 1 acceptance 6 (MCP half): page numbers are gone, and the refusal names the cursor.
  it.each([
    ["work_list_sessions", mcpListSessionsInputSchema],
    ["work_search_knowledge", mcpKnowledgeQuerySchema],
  ] as const)("%s refuses page and pageSize and names cursor and limit instead", async (operation, schema) => {
    expect(schema.safeParse({ page: 1 }).success).toBe(false);
    expect(schema.safeParse({ pageSize: 5 }).success).toBe(false);
    const { client, projectRoot } = await connect();
    const page = await read(client, operation, { projectRoot, page: 2 });
    expect(page.isError).toBe(true);
    expect(page.text).toContain(
      "`page` is not a key here: use `cursor` (the previous page's `completeness.nextCursor`; read again until there is none).",
    );
    const pageSize = await read(client, operation, { projectRoot, pageSize: 5 });
    expect(pageSize.isError).toBe(true);
    expect(pageSize.text).toContain("`pageSize` is not a key here: use `limit`.");
  });

  // Card 1 acceptance 3 for Sessions. Each digest carries up to three open items that are read once per page: a page
  // weighed without them would hold too many digests (the exact sizes cut it).
  it("reads 121 Session digests in budget-cut answers, each the longest prefix that fits", async () => {
    const { client, projectRoot, store, project } = await connect();
    // Newest completion first, then latest insert: the times never decrease, so the list is the inserts reversed.
    const ordered: string[] = [];
    const times = new Map<string, string>();
    for (let index = 0; index < 121; index += 1) {
      const completedAt = new Date(Date.UTC(2026, 0, 1, 0, Math.floor(index / 3))).toISOString();
      const result = store.finalizeSession({
        projectRoot,
        idempotencyKey: `session-${index}`,
        title: `Synthetic Session ${index}`,
        summary: `Summary ${index} `.padEnd(80 + ((index * 53) % 400), "s"),
        completedAt,
        workSummary: {
          outcomes: [],
          scope: [],
          decisions: [],
          verification: [],
          nextSteps: index % 2 === 0 ? [0, 1, 2].map((step) => `Step ${index}.${step} `.padEnd(200, "n")) : [],
        },
        changedFiles: [],
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") throw new Error(result.outcome);
      ordered.unshift(result.session.id);
      times.set(result.session.id, completedAt);
    }
    const answers = await readAll(client, "work_list_sessions", { projectRoot });
    for (const answer of answers) {
      expect(answer.value.project).toEqual({ id: project.id, name: project.name });
      expect(answer.value.items.some((item) => "projectId" in item)).toBe(false);
    }
    expect(answers[0]!.value.items[0]!.openItems).toHaveLength(3);
    expectBudgetPages(
      answers,
      scopedFrame("sessions", KEYSET_CURSOR_SHAPES.sessionsList, answers[0]!.value.project!),
      ordered,
    );
    expectTieAcrossPages(answers, times);
    // The open next steps alone: every other Session here has some.
    const open = await readAll(client, "work_list_sessions", { projectRoot, openItems: "only" });
    expect(open.flatMap((answer) => answer.value.items.map((item) => item.id))).toEqual(
      ordered.filter((_, index) => (ordered.length - 1 - index) % 2 === 0),
    );
  });

  // Card 1 acceptance 3 for Knowledge, full view: each record's trust (here a later Session that changed its appliesTo)
  // is read once per page and weighs in.
  it("reads Knowledge in budget-cut answers with each record's trust, each the longest prefix that fits", async () => {
    const { client, projectRoot, store, project, db } = await connect();
    const recorded = store.recordKnowledge(
      {
        projectRoot,
        idempotencyKey: "template",
        kind: "gotcha",
        title: "Template rule",
        body: "Template rule body.",
        appliesTo: ["src/watched.ts"],
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
    const template = db.prepare("SELECT * FROM knowledge WHERE project_id = ?").get(project.id) as Record<
      string,
      unknown
    >;
    const columns = Object.keys(template).filter(
      (column) => !["walk_seq", "change_seq", "content_seq", "vv"].includes(column),
    );
    const insert = db.prepare(
      `INSERT INTO knowledge (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    );
    // Newest edit first: the template (stamped now) leads, then the copies, whose times never decrease, reversed.
    const copies: string[] = [];
    const times = new Map<string, string>();
    for (let index = 1; index < 90; index += 1) {
      const stamp = new Date(Date.UTC(2026, 0, 1, 0, Math.floor(index / 10))).toISOString();
      const row: Record<string, unknown> = {
        ...template,
        id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        idempotency_key: `k-${index}`,
        title: `Rule ${index}`,
        body: `Rule body ${index} `.padEnd(100 + ((index * 41) % 900), "b"),
        created_at: stamp,
        updated_at: stamp,
      };
      insert.run(...(columns.map((column) => row[column]) as never[]));
      copies.unshift(row.id as string);
      times.set(row.id as string, stamp);
    }
    const later = store.finalizeSession({
      projectRoot,
      idempotencyKey: "later-change",
      title: "A later change of the watched file",
      summary: "Changed the watched file.",
      completedAt: "2026-03-01T00:00:00.000Z",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: ["src/watched.ts"],
      verification: { status: "passed" },
    });
    if (later.outcome !== "finalized") throw new Error(later.outcome);
    buildProjections(store);
    const answers = await readAll(client, "work_search_knowledge", { projectRoot });
    const items = answers.flatMap((answer) => answer.value.items as Array<Record<string, unknown>>);
    // The template was recorded after the later Session; every inserted copy predates it.
    expect(items.filter((item) => item.possiblyStale !== undefined)).toHaveLength(89);
    const scope = (answers[0]!.value as unknown as { project: Record<string, unknown> }).project;
    const ordered = [template.id as string, ...copies];
    expectBudgetPages(answers, scopedFrame("knowledge", KEYSET_CURSOR_SHAPES.knowledgeList, scope), ordered);
    expectTieAcrossPages(answers, times);
  });

  // The compact view has no exact pass (its weight is exact already), so its pages show the cut by weight alone.
  it("reads compact Knowledge in budget-cut answers, each the longest prefix that fits", async () => {
    const { client, projectRoot, store, project, db } = await connect();
    const recorded = store.recordKnowledge(
      {
        projectRoot,
        idempotencyKey: "template",
        kind: "gotcha",
        title: "Template rule",
        body: "Template rule body.",
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
    const template = db.prepare("SELECT * FROM knowledge WHERE project_id = ?").get(project.id) as Record<
      string,
      unknown
    >;
    const columns = Object.keys(template).filter(
      (column) => !["walk_seq", "change_seq", "content_seq", "vv"].includes(column),
    );
    const insert = db.prepare(
      `INSERT INTO knowledge (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    );
    // Newest edit first: the template (stamped now) leads, then the copies, whose times never decrease, reversed.
    const copies: string[] = [];
    const times = new Map<string, string>();
    for (let index = 1; index < 300; index += 1) {
      const stamp = new Date(Date.UTC(2026, 0, 1, 0, Math.floor(index / 3))).toISOString();
      const row: Record<string, unknown> = {
        ...template,
        id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        idempotency_key: `k-${index}`,
        title: `Rule ${index} `.padEnd(20 + ((index * 37) % 280), "t"),
        created_at: stamp,
        updated_at: stamp,
      };
      insert.run(...(columns.map((column) => row[column]) as never[]));
      copies.unshift(row.id as string);
      times.set(row.id as string, stamp);
    }
    const answers = await readAll(client, "work_search_knowledge", { projectRoot, view: "compact" });
    const first = answers[0]!.value as unknown as { project: Record<string, unknown>; view: string; readFull: string };
    const viewFields = JSON.stringify({ view: first.view, readFull: first.readFull }).length - 1;
    const frame = scopedFrame("knowledge", KEYSET_CURSOR_SHAPES.knowledgeList, first.project) + viewFields;
    expectBudgetPages(answers, frame, [template.id as string, ...copies]);
    expectTieAcrossPages(answers, times);
  });

  it("caps a page at limit when the reader asks for fewer items", async () => {
    const { client, projectRoot, store } = await connect();
    for (let index = 0; index < 4; index += 1) {
      store.recordKnowledge(
        {
          projectRoot,
          idempotencyKey: `k-${index}`,
          kind: "gotcha",
          title: `R${index}`,
          body: "B.",
        },
        "agent",
      );
    }
    const answer = await read(client, "work_search_knowledge", { projectRoot, limit: 3, view: "compact" });
    expect(answer.value.items).toHaveLength(3);
    expect(answer.value.completeness).toMatchObject({ state: "partial", reason: "page_limit" });
  });
});
