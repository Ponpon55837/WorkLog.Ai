import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterEach, describe, expect, it } from "vitest";
import { WIDEST_LATER_CHANGE_PENDING } from "../../packages/storage/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import {
  AGENT_ANSWER_CHARACTERS,
  KEYSET_CURSOR_SHAPES,
  fitRow,
  widestCompleteness,
} from "../../packages/core/src/index.js";
import { REVIEW_ROW } from "../../apps/mcp/src/answer-rows.js";
import {
  connect,
  openWorld,
  plain,
  times,
  wide,
  type ServerStatus,
  type World,
} from "./write-receipt-bounds/harness.js";
import { fullSession, hours } from "./write-receipt-bounds/shared.js";

// I2, one row per budgeted read: the widest row its write schema allows fits an answer beside the read's own frame and
// the `server` status, W(row) <= R = B - F - |server|. Paging always takes a page's first row (`takeByWeight`), so this
// table is what makes "every page <= B" true.

type Json = Record<string, unknown>;
type Row = Json & { id?: string };
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Every text of a row, at any depth. */
const texts = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : typeof value === "object" && value !== null
      ? Object.values(value).flatMap(texts)
      : [];

/** The widest status the dispatcher may append. */
const SERVER: ServerStatus = {
  restartRequired: false,
  monitoringAvailable: true,
  updateAvailable: true,
  message: "更".repeat(56),
  launcher: { version: 99, restartRequired: true },
};
const EMPTY = { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] };
type Fill = (units: number) => string;
const named = (index: number, units: number, fill: Fill): string => (`${index}/` + fill(units)).slice(0, units);

/** Three Sessions with every text a list shows at its limit; `files` adds the widest changed-file lists to the newest. */
function sessions(world: World, fill: Fill, { files = false, ...overrides }: Json & { files?: boolean } = {}) {
  const verification = { summary: fill(2_000), gaps: times(10, (index) => named(index, 300, fill)) };
  return times(3, (index) =>
    world.seedSession(`session-${index}`, {
      ...fullSession(`session-${index}`),
      title: named(index, 300, fill),
      summary: fill(20_000),
      workSummary: {
        ...EMPTY,
        outcomes: times(20, (item) => named(item, 4_000, fill)),
        nextSteps: times(20, (item) => named(item, 4_000, fill)),
      },
      changedFiles: [],
      ...(files && index === 2
        ? {
            changedFiles: times(200, (file) => named(file, 1_000, fill)),
            // Sixty of the renames name an old path: with all 200, the stored file list would pass the value limit.
            changedFileChanges: times(200, (file) => ({
              status: file < 60 ? "renamed" : "modified",
              path: named(file, 1_000, fill),
              ...(file < 60 ? { previousPath: named(file + 500, 1_000, fill) } : {}),
            })),
            // Fewer references than the 200 x 20 the schema takes: already 40 answers wide, and the test stays quick.
            changedFilesProvenance: times(200, (file) => ({
              path: named(file, 1_000, fill),
              sources: ["agent_declared"],
              references: file < 2 ? times(20, (reference) => named(reference, 1_000, fill)) : [],
            })),
          }
        : {}),
      verification: { status: files ? "not_run" : "passed", ...verification },
      completedAt: hours(index),
      ...overrides,
    }),
  );
}

const knowledgeTexts = (index: number, fill: Fill) => ({
  title: named(index, 300, fill),
  body: named(index, 20_000, fill),
  kind: "decision" as const,
  tags: times(30, (item) => named(item, 80, fill)),
  references: times(30, (item) => named(item, 1_000, fill)),
  appliesTo: ["src/wide/**"],
});

/** Two records of the widest texts, in doubt: six later Sessions changed the widest paths they apply to. */
function knowledge(world: World, fill: Fill) {
  for (const index of times(2, (value) => value)) {
    const recorded = world.store.recordKnowledge(
      {
        projectRoot: world.root,
        idempotencyKey: `knowledge-${index}`,
        ...knowledgeTexts(index, fill),
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
  }
  for (const index of times(6, (value) => value)) {
    world.seedSession(`later-${index}`, {
      title: named(index, 300, fill),
      changedFiles: times(5, (file) => `src/wide/${named(file, 985, fill)}`),
      completedAt: new Date(Date.now() + (index + 1) * 1_000).toISOString(),
    });
  }
}

/** Decisions, candidates and Knowledge in doubt, each at its widest, cited from a Session of the widest excerpt. */
function review(world: World, fill: Fill, decisions: number) {
  sessions(world, fill, {
    workSummary: {
      ...EMPTY,
      outcomes: times(20, (item) => named(item, 4_000, fill)),
      decisions: times(decisions, (item) => ({ text: named(item, 4_000, fill), origin: "agent_autonomous" })),
    },
  });
  const request = world.store.requestKnowledgeCandidates(world.root);
  if (request.outcome !== "knowledge_candidate_request") throw new Error(request.outcome);
  const submitted = world.store.submitKnowledgeCandidates({
    requestId: request.request.id,
    candidates: request.request.sourceSessionIds.map((sourceSessionId, index) => ({
      sourceSessionId,
      ...knowledgeTexts(index + 5, fill),
      rationale: fill(2_000),
    })),
  });
  if (submitted.outcome !== "knowledge_candidates_submitted") throw new Error(submitted.outcome);
  knowledge(world, fill);
  buildProjections(world.store);
  const opened = world.store.requestAgentReview({ projectRoot: world.root });
  if (opened.outcome !== "agent_review_request") throw new Error(opened.outcome);
  return { requestId: opened.request.id };
}

interface Entry {
  operation: string;
  args?: Json;
  /** Fills the store with the widest rows and gives the read's own arguments. */
  seed(world: World, fill: Fill): Json | void;
  /** The rows of a page, each with what it brings to the page: the lists of a report or a context by name. */
  rows?: (json: Json) => Row[];
  key?: (row: Row) => unknown;
  /** The widest completeness F counts, for a read whose rows are its `items`. */
  completeness?: unknown;
  count: number;
  /** The texts with which the row does not fit as it is stored, so the answer must say it was cut. */
  cut?: ReadonlyArray<"wide" | "plain">;
}
const sources = (json: Json): Row[] => json.sessions as Row[];
/** Sessions whose evidence alone outweighs an answer; the report counts what it leaves out. */
function evidenced(world: World, fill: Fill): void {
  for (const { id } of sessions(world, fill)) {
    for (const index of times(6, (value) => value)) {
      world.store.attachEvidence({
        sessionId: id,
        kind: fill(80),
        reference: named(index, 1_000, fill),
        summary: fill(2_000),
      });
    }
  }
}
const requests = (world: World, request: () => unknown): void => {
  sessions(world, wide);
  request();
};

const ENTRIES: Record<string, Entry> = {
  sessions: {
    completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.sessionsList),
    operation: "work_list_sessions",
    seed: (world, fill) => void sessions(world, fill),
    count: 3,
  },
  outstanding: {
    completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.outstandingIds),
    operation: "work_list_outstanding_items",
    seed: (world, fill) => void sessions(world, fill),
    count: 60,
    cut: ["wide"],
  },
  decisions: {
    completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.decisionsByCompleted),
    operation: "work_list_decisions",
    seed: (world, fill) =>
      void sessions(world, fill, {
        workSummary: { ...EMPTY, decisions: times(4, (item) => ({ text: named(item, 4_000, fill) })) },
      }),
    count: 12,
    cut: ["wide"],
  },
  "knowledge, full": {
    completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.knowledgeList, [], WIDEST_LATER_CHANGE_PENDING),
    operation: "work_search_knowledge",
    seed: knowledge,
    count: 2,
    cut: ["wide", "plain"],
  },
  "knowledge, scoped": {
    completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.knowledgeList, [], WIDEST_LATER_CHANGE_PENDING),
    operation: "work_search_knowledge",
    seed: (world, fill) => {
      knowledge(world, fill);
      return { projectRoot: world.root };
    },
    count: 2,
    cut: ["wide", "plain"],
  },
  "knowledge, compact": {
    completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.knowledgeList, [], WIDEST_LATER_CHANGE_PENDING),
    operation: "work_search_knowledge",
    args: { view: "compact" },
    seed: knowledge,
    count: 2,
  },
  "backfill preview": {
    completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.backfillPreview),
    operation: "work_preview_metadata_backfill",
    seed: (world, fill) => void sessions(world, fill, { files: true }),
    key: (row) => row.sessionId,
    count: 3,
    cut: ["wide", "plain"],
  },
  "backfill context": {
    completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.backfillContext),
    operation: "work_get_metadata_backfill_context",
    seed(world, fill) {
      sessions(world, fill, { files: true });
      const created = world.store.requestMetadataBackfill({ projectRoot: world.root });
      if (!("request" in created)) throw new Error(created.outcome);
      return { requestId: created.request.id };
    },
    key: (row) => row.sessionId,
    count: 3,
    cut: ["wide", "plain"],
  },
  "backfill requests": {
    completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.backfillRequests),
    operation: "work_list_metadata_backfill_requests",
    seed(world, fill) {
      sessions(world, fill, { files: true });
      world.store.requestMetadataBackfill({ projectRoot: world.root });
    },
    count: 1,
  },
  "synthesis requests": {
    completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.synthesisRequests),
    operation: "work_list_report_synthesis_requests",
    seed: (world) =>
      requests(world, () =>
        world.store.requestReportSynthesis({ period: "day", date: "2026-01-01", projectRoot: world.root }),
      ),
    count: 1,
  },
  "cleanup requests": {
    completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.cleanupRequests),
    operation: "work_list_outstanding_cleanup_requests",
    seed: (world) => requests(world, () => world.store.requestOutstandingCleanup({ projectRoot: world.root })),
    count: 1,
  },
  report: {
    operation: "work_get_report",
    args: { period: "month", date: "2026-01-01" },
    seed: evidenced,
    rows: sources,
    count: 3,
  },
  "report context": {
    operation: "work_get_report_context",
    seed(world, fill) {
      evidenced(world, fill);
      const created = world.store.requestReportSynthesis({
        period: "month",
        date: "2026-01-01",
        projectRoot: world.root,
      });
      if (!("request" in created)) throw new Error(created.outcome);
      return { requestId: created.request.id };
    },
    rows: sources,
    count: 3,
  },
  "cleanup context": {
    operation: "work_get_outstanding_cleanup_context",
    seed(world, fill) {
      sessions(world, fill);
      const created = world.store.requestOutstandingCleanup({ projectRoot: world.root });
      if (created.outcome !== "outstanding_cleanup_request_created") throw new Error(created.outcome);
      return { requestId: created.request.id };
    },
    rows: (json) => [...(json.items as Row[]), ...(json.sessions as Row[])],
    count: 62,
  },
  // The first page also carries the existing titles, which give way to a first row as wide as an answer.
  "review context, a candidate first": {
    operation: "work_get_agent_review_context",
    seed: (world, fill) => review(world, fill, 0),
    completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.reviewContext, ["candidates.overlap"]),
    count: 5,
    cut: ["wide", "plain"],
  },
  "review context": {
    operation: "work_get_agent_review_context",
    seed: (world, fill) => review(world, fill, 4),
    completeness: widestCompleteness(KEYSET_CURSOR_SHAPES.reviewContext, ["candidates.overlap"]),
    count: 17,
    cut: ["wide", "plain"],
  },
};

/** Ids, times, states and kinds are all narrower than this. */
const NARROWEST_CUT = 100;

/** Every field that says a row was cut, or how long the list it shows a part of is. */
const MARKS =
  /"(textTruncated|titleTruncated|bodyTruncated|rationaleTruncated)":true|"(tags|appliesTo|references|overlaps)Count":|"laterSessionsOmitted":/;
const backfillCut = (row: Json) =>
  Array.isArray(row.changedFiles) &&
  ["changedFiles", "changedFileChanges", "changedFilesProvenance"].some(
    (key) => (row[key] as unknown[]).length < Number(row[`${key}Count`]),
  );

async function open(status?: ServerStatus) {
  const world = await openWorld(wide(120));
  const client = await connect(world.store, status && (() => status));
  cleanups.push(
    () => world.close(),
    () => client.close(),
  );
  const dispatcherOf = new Map<string, string>();
  for (const tool of (await client.listTools()).tools) {
    const { operation } = tool.inputSchema.properties as { operation: { enum: string[] } };
    for (const name of operation.enum) dispatcherOf.set(name, tool.name);
  }
  return { world, client, dispatcherOf };
}

async function call(client: Client, tool: string, operation: string, args: Json) {
  const response = await client.callTool({ name: tool, arguments: { operation, arguments: args } });
  const text = (response.content as Array<{ text: string }>)[0]!.text;
  const structured = response.structuredContent ? JSON.stringify(response.structuredContent).length : 0;
  return { json: JSON.parse(text) as Json, size: Math.max(text.length, structured) };
}

it("has a row for every operation that fills its pages up to the answer's size", async () => {
  const { client } = await open();
  const budgeted = [];
  const uri = "work-intelligence://agent/tool-contracts";
  const read = async (path: string) => (await client.readResource({ uri: path })).contents[0] as { text: string };
  const names = [...new Set((await read(uri)).text.match(/^- (work_\w+)/gm)!.map((line) => line.slice(2)))];
  for (const name of names) {
    const { text } = await read(`${uri}/${name}`);
    if (/up to the answer's size|fits (each page into )?maxCharacters/.test(text)) budgeted.push(name);
  }
  expect(budgeted.sort()).toEqual([...new Set(Object.values(ENTRIES).map((entry) => entry.operation))].sort());
});

it("marks each cut text of a review row with the mark its field already has", () => {
  const text = "x".repeat(2_000);
  const item = { itemKind: "candidate" as const, id: "a", state: "open" as const, overlaps: [] };
  const marksOf = (texts: Json) =>
    Object.keys(fitRow({ ...item, ...texts }, 900, REVIEW_ROW)).filter((key) => key.endsWith("Truncated"));
  expect(marksOf({ title: text })).toEqual(["titleTruncated"]);
  expect(marksOf({ body: text, rationale: text })).toEqual(["bodyTruncated", "rationaleTruncated"]);
  expect(marksOf({ text })).toEqual(["textTruncated"]);
  expect(marksOf({ doubt: { contradicted: { at: text, sessionId: text } } })).toEqual(["textTruncated"]);
});

describe("the widest row of every budgeted read fits an answer (I2)", () => {
  it.each(
    Object.entries(ENTRIES).flatMap(([name, entry]) => [
      { name, entry, kind: "wide" as const, fill: wide },
      { name, entry, kind: "plain" as const, fill: plain },
    ]),
  )("$name, $kind texts", async ({ entry, kind, fill }) => {
    const { world, client, dispatcherOf } = await open(SERVER);
    const args = { ...entry.args, ...(entry.seed(world, fill) ?? {}) };
    const rowsOf = entry.rows ?? ((json: Json) => json.items as Row[]);
    const keys: unknown[] = [];
    let cursor: string | undefined;
    let marked = false;
    do {
      const { json, size } = await call(client, dispatcherOf.get(entry.operation)!, entry.operation, {
        ...args,
        ...(cursor && { cursor }),
      });
      const rows = rowsOf(json);
      expect(rows, JSON.stringify(json).slice(0, 300)).toBeInstanceOf(Array);
      expect(size).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      for (const row of rows) {
        keys.push((entry.key ?? ((value: Row) => value.id))(row));
        marked ||= MARKS.test(JSON.stringify(row)) || backfillCut(row);
        // One width cuts every text of a row, and within the write limits it is far wider than an id, a time or a state.
        for (const text of texts(row).filter((each) => each.endsWith("…")))
          expect(JSON.stringify(text).length, text.slice(0, 40)).toBeGreaterThan(NARROWEST_CUT);
      }
      cursor = (json.completeness as { nextCursor?: string } | undefined)?.nextCursor;
    } while (cursor);
    // The whole list was read: each row on one page, whatever its width.
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toHaveLength(entry.count);
    if (entry.cut?.includes(kind)) expect(marked).toBe(true);
  });
});
