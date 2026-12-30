import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { builtBeforeReads } from "../helpers/build-projections.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AGENT_ANSWER_CHARACTERS,
  ANSWER_FRAME_LIMIT,
  KEYSET_CURSOR_SHAPES,
  widestCompleteness,
} from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { connect, times } from "./write-receipt-bounds/harness.js";
import { hours } from "./write-receipt-bounds/shared.js";

// The frame of an answer (all but its rows) under the write limits. Of ordinary text it is within H beside rows, so it is
// never cut; a wider one is whole while the rows leave the room, and else gives up only the ends of its longest texts.

type Json = Record<string, unknown>;
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A tracked project at the write limits: a name of 120 characters and a folder of 1,000, all `filler`. */
async function widestWorld(filler: string) {
  const fill = (units: number) => filler.repeat(units);
  // Windows takes no control character in a folder's name, and macOS no path over 1,024 bytes. One letter is as wide.
  const refused =
    (process.platform === "win32" && filler < " ") || (process.platform === "darwin" && Buffer.byteLength(filler) > 1);
  const letter = refused ? "x" : filler;
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-frame-")));
  let root = base;
  // A folder's name takes at most 255 bytes.
  const longest = Math.floor(240 / Buffer.byteLength(letter));
  while (root.length < 999) {
    const left = 999 - root.length;
    root += `/${letter.repeat(left > longest + 2 ? longest : left)}`;
  }
  mkdirSync(root, { recursive: true });
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  const project = store.addProject(fill(120), root);
  store.updateProject(project.id, { status: "tracked" });
  const client = await connect(store);
  cleanups.push(
    () => rmSync(base, { recursive: true, force: true }),
    () => store.close(),
    () => client.close(),
  );
  return {
    fill,
    store,
    projectRoot: project.rootPath,
    async read(operation: string, args: Json, tool = "work_read"): Promise<Json> {
      const response = await client.callTool({ name: tool, arguments: { operation, arguments: args } });
      return JSON.parse((response.content as Array<{ text: string }>)[0]!.text) as Json;
    },
  };
}

const WRITE = "work_write_idempotent";
/** A page without its rows and what is bounded or appended on its own. */
const frameOf = ({ items: _i, sessions: _s, existingKnowledge: _k, server: _server, ...frame }: Json): Json => frame;

/** Every answer that comes with rows: its list's cursor, the scan windows it can report, and how its first page is read. */
function entries(projectRoot: string, requestId: string, q: string) {
  const list = (
    shape: keyof typeof KEYSET_CURSOR_SHAPES,
    operation: string,
    args: Json,
    { windows = [] as string[], tool = "work_read" } = {},
  ) => ({ shape, operation, args, windows, tool });
  return [
    list("sessionsList", "work_list_sessions", { projectRoot, q }, { windows: ["sessions.search.rowBytes"] }),
    list("decisionsByCompleted", "work_list_decisions", { projectRoot, q }),
    list("knowledgeList", "work_search_knowledge", { projectRoot, q }),
    list("knowledgeList", "work_search_knowledge", { projectRoot, q, view: "compact" }),
    list("outstandingIds", "work_list_outstanding_items", { projectRoot }),
    list("backfillPreview", "work_preview_metadata_backfill", { projectRoot }),
    list("cleanupRequests", "work_list_outstanding_cleanup_requests", { projectRoot }),
    list("backfillRequests", "work_list_metadata_backfill_requests", {}),
    list("synthesisRequests", "work_list_report_synthesis_requests", {}),
    list("cleanupContextItems", "work_get_outstanding_cleanup_context", { projectRoot }),
    list("reviewContext", "work_get_agent_review_context", { projectRoot }, { windows: ["overlap"], tool: WRITE }),
    list("backfillContext", "work_get_metadata_backfill_context", { requestId }, { tool: WRITE }),
  ];
}

/** Each answer that comes with rows, first page and frame, in a project whose texts are all as wide as may be written. */
async function firstPages(filler: string, nextSteps: number) {
  const { fill, store, projectRoot, read } = await widestWorld(filler);
  const words = times(8, (index) => `${fill(59)}${index}`);
  for (const index of times(3, (value) => value)) {
    const saved = store.finalizeSession({
      projectRoot,
      idempotencyKey: `session-${index}`,
      title: "Synthetic",
      summary: words.join(" "),
      verification: { status: "not_run" },
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [
          { text: "Use synthetic data.", origin: "agent_autonomous" },
          { text: words.join(" "), origin: "user_requested" },
        ],
        verification: [],
        nextSteps: times(nextSteps, (step) => `Next ${index}-${step}`),
      },
      completedAt: hours(index),
    });
    expect(saved.outcome).toBe("finalized");
    const recorded = store.recordKnowledge(
      {
        projectRoot,
        idempotencyKey: `knowledge-${index}`,
        kind: "decision",
        title: "Synthetic",
        body: words.join(" "),
      },
      "agent",
    );
    expect(recorded.outcome).toBe("knowledge_recorded");
  }
  store.requestOutstandingCleanup({ projectRoot });
  const { id: projectId } = store.listProjects()[0]!;
  store.requestMetadataBackfill({ projectId, idempotencyKey: fill(300) });
  store.requestReportSynthesis({ period: "day", date: "2026-01-01", projectRoot });
  store.requestAgentReview({ projectRoot });
  // More than the ten Sessions a cleanup context names as completed after its request, each title as long as it shows.
  for (const index of times(12, (value) => value)) {
    store.finalizeSession({
      projectRoot,
      idempotencyKey: `later-${index}`,
      title: fill(160),
      summary: "Later.",
      changedFiles: ["a.ts"],
      verification: { status: "passed" },
    });
  }
  // Eight words that match and one that is ignored, so the cut query and its warning are in the frame.
  const q = `${words.join(" ")} ignored`;
  expect(q.length).toBeLessThanOrEqual(500);
  const [request] = (await read("work_list_metadata_backfill_requests", {})).items as Array<{ id: string }>;
  const pages = [];
  for (const entry of entries(projectRoot, request!.id, q)) {
    const page = await read(entry.operation, entry.args, entry.tool);
    expect((page.items as unknown[]).length, entry.operation).toBeGreaterThan(0);
    const width = JSON.stringify({
      ...frameOf(page),
      items: [],
      ...(page.sessions ? { sessions: [] } : {}),
      completeness: widestCompleteness(KEYSET_CURSOR_SHAPES[entry.shape], entry.windows),
    }).length;
    pages.push({ ...entry, page, width, read });
  }
  return pages;
}

/** The strings of a value that end in the sign of a cut. */
function cutTextsOf(value: unknown): string[] {
  if (typeof value === "string") return value.endsWith("…") ? [value] : [];
  return typeof value === "object" && value !== null ? Object.values(value).flatMap(cutTextsOf) : [];
}

describe("the widest frames of legal input", () => {
  it.each(["x", "字"])("of ordinary text are within H, so no page cuts one: %s", async (filler) => {
    for (const { operation, page, width } of await firstPages(filler, 20)) {
      expect(width, operation).toBeLessThanOrEqual(ANSWER_FRAME_LIMIT);
      expect(frameOf(page), operation).not.toHaveProperty("textTruncated");
    }
  });

  it("of escaped characters are whole while the rows leave the room", async () => {
    const pages = await firstPages("\u0001", 1);
    // Some answer's frame is wider than H; which one it is does not matter here.
    expect(pages.some(({ width }) => width > ANSWER_FRAME_LIMIT)).toBe(true);
    for (const { operation, page } of pages) {
      expect(JSON.stringify(page).length, operation).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      expect(frameOf(page), operation).not.toHaveProperty("textTruncated");
      expect(cutTextsOf(frameOf(page)), operation).toEqual([]);
    }
  });

  it("of escaped characters give up only the ends of their longest texts beside a full page", async () => {
    let cut = 0;
    for (const { operation, args, tool, page, read } of await firstPages("\u0001", 20)) {
      expect(JSON.stringify(page).length, operation).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      const frame = frameOf(page);
      const texts = cutTextsOf(frame);
      expect(frame.textTruncated, operation).toBe(texts.length > 0 ? true : undefined);
      if (texts.length > 0) {
        cut += 1;
        if ("truncated" in frame) expect(frame.truncated).toBe(true);
        for (const text of texts) {
          expect(text.length).toBeGreaterThan(100);
          expect(text).toBe(`${"\u0001".repeat(text.length - 1)}…`);
        }
      }
      // The cursor is whole: it leads through every other row, each once.
      const ids = (page.items as Json[]).map((row) => row.id ?? row.sessionId);
      const total = ids.length;
      let cursor = (page.completeness as { nextCursor?: string } | undefined)?.nextCursor;
      while (cursor) {
        const next = await read(operation, { ...args, cursor }, tool);
        expect(JSON.stringify(next).length, operation).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
        ids.push(...(next.items as Json[]).map((row) => row.id ?? row.sessionId));
        cursor = (next.completeness as { nextCursor?: string } | undefined)?.nextCursor;
      }
      expect(new Set(ids).size, operation).toBe(ids.length);
      if (texts.length > 0) expect(ids.length).toBeGreaterThan(total);
    }
    expect(cut).toBeGreaterThan(0);
  });
});

describe("relaxedMatches at the write limits", () => {
  it.each([{}, { view: "compact" }])("gives up only the ends of its longest paths: %o", async (view) => {
    const { store, projectRoot, read } = await widestWorld("x");
    const folders = times(3, (index) => `s${index}/a`);
    const paths = folders.map((folder) => `${folder}/${"x".repeat(1_000 - folder.length - 1)}`);
    for (const index of times(3, (value) => value)) {
      const recorded = store.recordKnowledge(
        {
          projectRoot,
          idempotencyKey: `knowledge-${index}`,
          kind: "decision",
          title: `${index}${"x".repeat(299)}`,
          body: `alpha ${"x".repeat(2_000)}`,
          appliesTo: paths,
          references: paths,
        },
        "agent",
      );
      expect(recorded.outcome).toBe("knowledge_recorded");
    }
    // As long as a query may be, and more words than a list search reads.
    const q = ["alpha", ...folders, "x".repeat(200), `${"x".repeat(150)}7`, ..."bcdefg"].join(" ");
    const search = store.searchKnowledgeForAgent({ projectRoot, q });
    if (search.outcome !== "knowledge") throw new Error(search.outcome);
    const args = { ...view, q };

    const across = await read("work_search_knowledge", args);
    expect(JSON.stringify(across).length).toBeGreaterThan(ANSWER_FRAME_LIMIT);
    expect(across).not.toHaveProperty("textTruncated");
    expect(across.relaxedMatches).toEqual(search.relaxedMatches);

    const scoped = await read("work_search_knowledge", { ...args, projectRoot });
    expect(JSON.stringify(scoped).length).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    // Only as much is cut as the answer lacks.
    expect(JSON.stringify(scoped).length).toBeGreaterThan(AGENT_ANSWER_CHARACTERS - 100);
    expect(scoped).toMatchObject({
      textTruncated: true,
      match: "relaxed",
      hint: search.hint,
      termHits: search.termHits,
      effectiveQuery: search.effectiveQuery,
    });
    const shortened = (shown: unknown, stored: string) => {
      expect(String(shown).length).toBeGreaterThan(950);
      expect(stored.startsWith(String(shown).slice(0, -1))).toBe(true);
      expect(String(shown).endsWith("…")).toBe(true);
    };
    const matches = scoped.relaxedMatches as Json[];
    expect(matches).toHaveLength(3);
    for (const [index, stored] of search.relaxedMatches!.entries()) {
      const { appliesTo, matchedPaths, ...rest } = matches[index]!;
      const { appliesTo: storedPaths, matchedPaths: storedMatches, projectId: _p, projectName: _n, ...whole } = stored;
      expect(rest).toEqual(whole);
      for (const [at, path] of storedPaths!.entries()) shortened((appliesTo as string[])[at], path);
      for (const [at, path] of storedMatches!.entries()) shortened((matchedPaths as string[])[at], path);
    }
  });
});

it("counts the titles of a review's first page beside its frame, so neither is cut for the other", async () => {
  const { store, projectRoot, read } = await widestWorld("x");
  for (const index of times(120, (value) => value)) {
    const recorded = store.recordKnowledge(
      {
        projectRoot,
        idempotencyKey: `title-${index}`,
        kind: "decision",
        title: `${index} ${"t".repeat(290)}`,
        body: "Synthetic.",
      },
      "agent",
    );
    expect(recorded.outcome).toBe("knowledge_recorded");
  }
  for (const session of times(5, (value) => value)) {
    store.finalizeSession({
      projectRoot,
      idempotencyKey: `session-${session}`,
      title: "Synthetic",
      summary: "Synthetic.",
      changedFiles: ["a.ts"],
      verification: { status: "passed" },
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: times(20, (index) => ({
          text: `${session}-${index} ${"d".repeat(60)}`,
          origin: "agent_autonomous",
        })),
        verification: [],
        nextSteps: [],
      },
    });
  }
  expect(store.requestAgentReview({ projectRoot }).outcome).toBe("agent_review_request");
  const page = await read("work_get_agent_review_context", { projectRoot }, "work_write_idempotent");
  const { existingKnowledge: titles, ...rest } = page;
  // The titles take their half, the frame and the rows the other, and the page ends for want of room.
  expect(JSON.stringify(titles).length).toBeGreaterThan(ANSWER_FRAME_LIMIT - 400);
  expect(JSON.stringify(titles).length).toBeLessThanOrEqual(ANSWER_FRAME_LIMIT);
  expect(page.completeness).toMatchObject({ state: "partial", reason: "response_budget" });
  expect(JSON.stringify(page).length).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
  expect(JSON.stringify(page).length).toBeGreaterThan(AGENT_ANSWER_CHARACTERS - 1_000);
  expect(rest).not.toHaveProperty("textTruncated");
  expect((rest.request as Json).projectName).toBe("x".repeat(120));
});
