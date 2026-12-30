import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterEach, describe, expect, it } from "vitest";
import { AGENT_ANSWER_CHARACTERS } from "../../packages/core/src/index.js";
import { randomFrom, randomText } from "../helpers/random-text.js";
import { connect, openWorld, times, type ServerStatus, type World } from "./write-receipt-bounds/harness.js";
import { hours } from "./write-receipt-bounds/shared.js";

// Random rows of every width through the real dispatcher, for the reads whose rows can be wider than an answer:
//   I1  every page <= B, `server` included        I3  a row looks the same on whatever page it lands
//   I4  a cut row says so, a whole one does not   and a walk over the pages meets each row once

type Json = Record<string, unknown>;
type Random = (bound: number) => number;
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const READ = "work_read";
const WRITE = "work_write_idempotent";

async function call(client: Client, tool: string, operation: string, args: Json): Promise<Json> {
  const response = await client.callTool({ name: tool, arguments: { operation, arguments: args } });
  const text = (response.content as Array<{ text: string }>)[0]!.text;
  const structured = response.structuredContent ? JSON.stringify(response.structuredContent).length : 0;
  expect(Math.max(text.length, structured)).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
  return JSON.parse(text) as Json;
}

/** Every row of a read from its first page, or from `cursor`, to its end. */
/** A row of the outstanding list with what its page says once: its Session's entry and the answer's status. */
function wholeRows(page: Json): Json[] {
  const items = page.items as Json[];
  if (page.outcome !== "outstanding_items") return items;
  const sessions = page.sessions as Record<string, Json>;
  return items.map((item) => {
    const { title, completedAt, ...project } = sessions[item.sourceSessionId as string]!;
    return {
      ...item,
      ...project,
      status: page.status,
      sourceSessionTitle: title,
      sourceSessionCompletedAt: completedAt,
    };
  });
}

async function walk(client: Client, tool: string, operation: string, args: Json, cursor?: string): Promise<Json[]> {
  const rows: Json[] = [];
  do {
    const page = await call(client, tool, operation, { ...args, ...(cursor && { cursor }) });
    rows.push(...wholeRows(page));
    cursor = (page.completeness as { nextCursor?: string } | undefined)?.nextCursor;
  } while (cursor);
  return rows;
}

const TRUNCATED = /^(text|title|body|rationale)Truncated$/;

/** Holds a shown row to the stored one: equal, or cut to a prefix that the row marks. Returns whether it was cut. */
function expectRow(shown: Json, stored: Json): boolean {
  let cutText = false;
  const compare = (value: unknown, whole: unknown): void => {
    if (typeof whole === "string" && value !== whole) {
      cutText = true;
      if (value === "") return;
      const prefix = (value as string).slice(0, -1);
      expect(`${prefix}…`).toBe(value);
      expect(whole.startsWith(prefix)).toBe(true);
      const next = whole.codePointAt(prefix.length - 1);
      if (prefix) expect(next !== undefined && next > 0xffff).toBe(false);
    } else if (Array.isArray(whole)) {
      expect(value).toHaveLength(whole.length);
      whole.forEach((item, index) => compare((value as unknown[])[index], item));
    } else if (typeof whole === "object" && whole !== null) {
      expect(Object.keys(value as Json)).toEqual(Object.keys(whole));
      for (const [key, part] of Object.entries(whole)) compare((value as Json)[key], part);
    } else expect(value).toEqual(whole);
  };
  let cutList = false;
  for (const [key, whole] of Object.entries(stored)) {
    const value = shown[key];
    const count = shown[`${key}Count`];
    if (Array.isArray(whole) && Array.isArray(value) && value.length < whole.length) {
      cutList = true;
      expect(value).toEqual(whole.slice(0, value.length));
      if (key === "laterSessions") {
        expect(shown.laterSessionsOmitted).toBe(whole.length - value.length + Number(stored.laterSessionsOmitted ?? 0));
      } else expect(count).toBe(whole.length);
    } else if (key === "seen" && value === undefined) {
      // Only a row sent with something a verdict decides on cut may come without it (#698).
      const judged = ["text", "title", "body", "tags", "references", "appliesTo"];
      expect(judged.some((field) => JSON.stringify(shown[field]) !== JSON.stringify(stored[field]))).toBe(true);
    } else if (key !== "laterSessionsOmitted" && !TRUNCATED.test(key)) compare(value, whole);
  }
  const marks = Object.keys(shown).filter((key) => !(key in stored));
  expect(
    marks.some((key) => TRUNCATED.test(key)) || (cutText && Object.keys(stored).some((k) => TRUNCATED.test(k))),
  ).toBe(cutText);
  if (!cutText && !cutList) expect(shown).toEqual(stored);
  return cutText || cutList;
}

/** Six characters of JSON per unit nearly everywhere, with surrogate pairs and quotes between. */
const heavy = (random: Random, units: number): string => {
  let text = "";
  while (text.length < units) text += "\u0001".repeat(1 + random(40)) + randomText(random, random(3));
  return text;
};

/** Mostly short texts, now and then one of any length, or one near the widest its limit allows. */
const sized = (random: Random, limit: number): string => {
  const kind = random(6);
  const body =
    kind === 0 ? heavy(random, limit) : randomText(random, 1 + random(kind === 1 ? limit : Math.min(limit, 60)));
  return `t${body.slice(0, limit - 2).replace(/[\ud800-\udbff]$/, "")}t`;
};
const listOf = (random: Random, most: number, limit: number) =>
  times(random(random(3) === 0 ? most : 4), (index) => `${index}${sized(random, limit - 3)}`);

function randomStatus(random: Random): ServerStatus {
  return {
    restartRequired: false,
    monitoringAvailable: random(2) === 0,
    ...(random(2) === 0 && { updateAvailable: true, message: randomText(random, random(80)) }),
  } as ServerStatus;
}

async function open(random: Random): Promise<{ world: World; client: Client }> {
  const world = await openWorld(sized(random, 120));
  const status = randomStatus(random);
  const client = await connect(world.store, () => status);
  cleanups.push(
    () => world.close(),
    () => client.close(),
  );
  return { world, client };
}

function seedSessions(world: World, random: Random, count: number, verification: string): void {
  for (const index of times(count, (value) => value)) {
    const path = (at: number) => `src/${at}/${sized(random, 900)}`;
    const files = times(random(2) === 0 ? 0 : random(30), path);
    world.seedSession(`s${index}`, {
      title: sized(random, 300),
      changedFiles: files,
      changedFileChanges: files.map((file) => ({ status: "modified", path: file })),
      changedFilesProvenance: files.map((file) => ({ path: file, sources: ["agent_declared"] })),
      verification: { status: verification, summary: sized(random, 2_000), gaps: listOf(random, 10, 300) },
      workSummary: {
        outcomes: listOf(random, 5, 600),
        scope: [],
        decisions: listOf(random, 4, 3_000).map((text) => ({ text, origin: "agent_autonomous" })),
        verification: [],
        nextSteps: listOf(random, 8, 4_000),
      },
      completedAt: hours(index),
    });
  }
}

function recordKnowledge(world: World, random: Random, count: number): void {
  for (const index of times(count, (value) => value)) {
    const recorded = world.store.recordKnowledge(
      {
        projectRoot: world.root,
        idempotencyKey: `k${index}`,
        kind: "decision",
        title: `${index}${sized(random, 290)}`,
        body: sized(random, 20_000),
        tags: listOf(random, 30, 80),
        references: listOf(random, 30, 1_000),
        appliesTo: ["src/**"],
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
  }
}

const byId = (rows: readonly Json[], key = "id") => new Map(rows.map((row) => [row[key], row]));

/** The stored fields an answer leaves out because another field of the row says the same. */
function repeatedFields(operation: string, row: Json): string[] {
  if (operation.includes("metadata_backfill")) return ["projectId"];
  return operation === "work_list_outstanding_items" && row.updatedAt === row.createdAt ? ["updatedAt"] : [];
}

/** Compares a whole read, the same read row by row, and what storage returns without a budget, each row beside where its Session was made (none of these was observed). */
async function expectRead(
  client: Client,
  [tool, operation, args]: [string, string, Json],
  storedRows: readonly unknown[],
  key = "id",
): Promise<void> {
  const stored = JSON.parse(JSON.stringify(storedRows)) as Json[];
  if (operation !== "work_search_knowledge") for (const row of stored) row.checkout = "unknown";
  for (const row of stored) for (const repeated of repeatedFields(operation, row)) delete row[repeated];
  const rows = await walk(client, tool, operation, args);
  expect(rows.map((row) => row[key])).toEqual(stored.map((row) => row[key]));
  rows.forEach((row, index) => expectRow(row, stored[index]!));
  expect(await walk(client, tool, operation, { ...args, limit: 1 })).toEqual(rows);
}

const SEEDS = times(8, (seed) => seed);

describe("a walk over random rows", () => {
  it.each(SEEDS)("work_get_metadata_backfill_context and its preview: seed %i", async (seed) => {
    const random = randomFrom(seed);
    const { world, client } = await open(random);
    seedSessions(world, random, 12, "not_run");
    const created = world.store.requestMetadataBackfill({ projectRoot: world.root });
    if (!("request" in created)) throw new Error(created.outcome);
    const requestId = created.request.id;
    const context = world.store.getMetadataBackfillContext({ requestId, limit: 100 });
    const preview = world.store.previewMetadataBackfillByCursor({ limit: 100 });
    if (context.outcome !== "metadata_backfill_context" || preview.outcome !== "backfill_preview")
      throw new Error("Expected both reads.");
    await expectRead(client, [WRITE, "work_get_metadata_backfill_context", { requestId }], context.items, "sessionId");
    await expectRead(client, [READ, "work_preview_metadata_backfill", {}], preview.items, "sessionId");
  });

  it.each(SEEDS)("work_list_outstanding_items: seed %i", async (seed) => {
    const random = randomFrom(seed + 100);
    const { world, client } = await open(random);
    seedSessions(world, random, 14, "passed");
    const stored = world.store.walkOutstandingItems({ limit: 100 });
    if (stored.outcome !== "outstanding_items") throw new Error(stored.outcome);
    await expectRead(client, [READ, "work_list_outstanding_items", {}], stored.items);
  });

  it.each(SEEDS)("work_search_knowledge: seed %i", async (seed) => {
    const random = randomFrom(seed + 200);
    const { world, client } = await open(random);
    recordKnowledge(world, random, 14);
    const stored = world.store.searchKnowledgeForAgent({ limit: 100 });
    if (stored.outcome !== "knowledge") throw new Error(stored.outcome);
    await expectRead(client, [READ, "work_search_knowledge", {}], stored.items);
  });

  it.each(SEEDS)("work_get_agent_review_context: seed %i", async (seed) => {
    const random = randomFrom(seed + 300);
    const { world, client } = await open(random);
    seedSessions(world, random, 8, "passed");
    recordKnowledge(world, random, 6);
    for (const index of times(7, (value) => value)) {
      world.seedSession(`later-${index}`, {
        title: sized(random, 300),
        changedFiles: times(1 + random(5), (at) => `src/${at}/${sized(random, 900)}`),
        completedAt: new Date(Date.now() + (index + 1) * 1_000).toISOString(),
      });
    }
    const created = world.store.requestAgentReview({ projectRoot: world.root });
    if (created.outcome !== "agent_review_request") throw new Error(created.outcome);
    const args = { requestId: created.request.id };
    // Without a budget storage pages the uncut items, so its cursors stop at other rows than the Agent's pages do.
    const stored: Json[] = [];
    const cursors: string[] = [];
    for (let cursor: string | undefined; ;) {
      const page = world.store.getAgentReviewContext({ ...args, ...(cursor && { cursor }) });
      if (page.outcome !== "agent_review_context") throw new Error(page.outcome);
      stored.push(...(JSON.parse(JSON.stringify(page.items)) as Json[]));
      cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
      if (!cursor) break;
      cursors.push(cursor);
    }
    const operation = "work_get_agent_review_context";
    const rows = await walk(client, WRITE, operation, args);
    expect(rows.map((row) => row.id)).toEqual(stored.map((row) => row.id));
    const shown = byId(rows);
    rows.forEach((row, index) => expectRow(row, stored[index]!));
    for (const cursor of cursors) {
      const page = await call(client, WRITE, operation, { ...args, cursor });
      for (const row of page.items as Json[]) expect(row).toEqual(shown.get(row.id));
      const cut = (page.items as Json[]).some((row) => expectRow(row, byId(stored).get(row.id)!));
      if (cut) expect(page.truncated).toBe(true);
    }
  });
});
