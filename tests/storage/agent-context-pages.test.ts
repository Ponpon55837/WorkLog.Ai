// The Agent's two snapshot contexts, read by cursor and cut by the answer budget (#699 card 3a): the Agent review
// context and the outstanding cleanup context. Each page is the longest prefix of the snapshot (position order) whose
// answer fits B, so a snapshot read in pages of any budget is the snapshot read in one.
import { builtBeforeReads } from "../helpers/build-projections.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentReviewContextResult, OutstandingCleanupContextResult } from "../../packages/core/src/index.js";
import { vmStepsAvailable } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { observeReads } from "../helpers/observe-reads.js";
import { useSequentialIds } from "../helpers/sequential-ids.js";

// The page-cost tests compare pages away from the snapshot's first and last pages (useSequentialIds).
useSequentialIds();

/** B, as every reader of the core constant sees it: a test sets it to read the same snapshot at another budget. */
const budget = vi.hoisted(() => ({ characters: 24_000 }));
vi.mock("@work-intelligence/core", async (load) => {
  const actual = await load<Record<string, unknown>>();
  return Object.defineProperty({ ...actual }, "AGENT_ANSWER_CHARACTERS", { get: () => budget.characters });
});

type ReviewPage = Extract<AgentReviewContextResult, { outcome: "agent_review_context" }>;
type CleanupPage = Extract<OutstandingCleanupContextResult, { outcome: "outstanding_cleanup_context" }>;

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  budget.characters = 24_000;
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function project(name: string) {
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  stores.push(store);
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-context-pages-"));
  directories.push(root);
  const created = store.addProject(name, root);
  store.updateProject(created.id, { status: "tracked" });
  return { store, db: (store as unknown as { db: DatabaseSync }).db, root, projectId: created.id };
}

type Fixture = ReturnType<typeof project>;

function finalize(
  f: Fixture,
  key: string,
  completedAt: string,
  content: { decisions?: string[]; nextSteps?: string[]; outcomes?: string[]; title?: string; summary?: string } = {},
): string {
  const result = f.store.finalizeSession({
    projectRoot: f.root,
    idempotencyKey: key,
    title: content.title ?? `Session ${key}`,
    summary: content.summary ?? `Fictional summary for ${key}.`,
    completedAt,
    workSummary: {
      outcomes: content.outcomes ?? [`Outcome of ${key}`],
      scope: [],
      decisions: (content.decisions ?? []).map((text) => ({ text, origin: "agent_autonomous" as const })),
      verification: [],
      nextSteps: content.nextSteps ?? [],
    },
    changedFiles: [],
    verification: { status: "passed" },
  });
  if (result.outcome !== "finalized") throw new Error(`Expected a finalized Session, got ${result.outcome}.`);
  return result.session.id;
}

/** A minute after 2026-01-01, as a stored instant. */
function minute(index: number): string {
  return new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString();
}

/** A deterministic length in [low, high) for the i-th record, so the weights vary across the snapshot. */
function spread(index: number, low: number, high: number): number {
  return low + ((index * 7_919) % (high - low));
}

function nextCursorOf(page: { completeness: ReviewPage["completeness"] }): string | undefined {
  return page.completeness.state === "partial" && "nextCursor" in page.completeness
    ? page.completeness.nextCursor
    : undefined;
}

function reviewPages(f: Fixture, requestId: string, between?: (page: ReviewPage) => void): ReviewPage[] {
  const pages: ReviewPage[] = [];
  let cursor: string | undefined;
  do {
    const page = f.store.getAgentReviewContext({ requestId, ...(cursor ? { cursor } : {}) });
    if (page.outcome !== "agent_review_context") throw new Error(`Expected context, got ${page.outcome}.`);
    pages.push(page);
    between?.(page);
    cursor = nextCursorOf(page);
  } while (cursor);
  return pages;
}

function cleanupPages(f: Fixture, requestId: string, between?: (page: CleanupPage) => void): CleanupPage[] {
  const pages: CleanupPage[] = [];
  let cursor: string | undefined;
  do {
    const page = f.store.getOutstandingCleanupContext({ requestId, ...(cursor ? { cursor } : {}) });
    if (page.outcome !== "outstanding_cleanup_context") throw new Error(`Expected context, got ${page.outcome}.`);
    pages.push(page);
    between?.(page);
    cursor = nextCursorOf(page);
  } while (cursor);
  return pages;
}

function openReview(f: Fixture, key = "review-1"): string {
  const result = f.store.requestAgentReview({ projectRoot: f.root, idempotencyKey: key });
  if (result.outcome !== "agent_review_request") throw new Error(`Expected a request, got ${result.outcome}.`);
  return result.request.id;
}

function openCleanup(f: Fixture, key = "cleanup-1"): string {
  const result = f.store.createOutstandingCleanupRequest({ projectId: f.projectId, idempotencyKey: key });
  if (result.outcome !== "outstanding_cleanup_request_created")
    throw new Error(`Expected a request, got ${result.outcome}.`);
  return result.request.id;
}

/** A review snapshot of decisions of uneven length over 30 Sessions, beside some existing Knowledge. */
function unevenReview(): { f: Fixture; requestId: string } {
  const f = project("Uneven review");
  for (let session = 0; session < 30; session += 1) {
    const decisions = Array.from(
      { length: 1 + (session % 3) },
      (_, index) => `Decision ${session}.${index} ${"d".repeat(spread(session * 3 + index, 10, 2_400))}`,
    );
    const outcomes = Array.from(
      { length: 1 + (session % 4) },
      (_, index) => `${index} ${"o".repeat(spread(session + index, 5, 300))}`,
    );
    finalize(f, `s${session}`, minute(session), { decisions, outcomes });
  }
  for (let index = 0; index < 40; index += 1) {
    const recorded = f.store.recordKnowledge(
      {
        projectRoot: f.root,
        idempotencyKey: `k${index}`,
        kind: "decision",
        title: `Existing rule ${index} ${"t".repeat(spread(index, 5, 100))}`,
        body: `Body ${index}.`,
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected recorded Knowledge.");
  }
  return { f, requestId: openReview(f) };
}

/** A cleanup snapshot of 40 items of uneven length, with 30 later Sessions of uneven size as its evidence. */
function unevenCleanup(): { f: Fixture; requestId: string } {
  const f = project("Uneven cleanup");
  for (let source = 0; source < 4; source += 1) {
    finalize(f, `source-${source}`, minute(source), {
      nextSteps: Array.from(
        { length: 10 },
        (_, index) => `Step ${source}.${index} ${"n".repeat(spread(source * 10 + index, 5, 600))}`,
      ),
    });
  }
  for (let later = 0; later < 30; later += 1) {
    finalize(f, `later-${later}`, minute(10 + later), {
      title: `Later ${later} ${"t".repeat(spread(later, 5, 220))}`,
      summary: `Summary ${later} ${"s".repeat(spread(later, 10, 1_400))}`,
      outcomes: Array.from(
        { length: 1 + (later % 6) },
        (_, index) => `${index} ${"o".repeat(spread(later + index, 5, 500))}`,
      ),
    });
  }
  return { f, requestId: openCleanup(f) };
}

const BUDGETS = [3_000, 7_500, 13_000, 24_000];

describe("the Agent review context, by cursor", () => {
  // Acceptance 1: the same snapshot read to its end at any budget is its read in one answer.
  it("reads the same snapshot at every budget, each page inside it", () => {
    const { f, requestId } = unevenReview();
    budget.characters = 10_000_000;
    const whole = reviewPages(f, requestId);
    expect(whole).toHaveLength(1);
    const sessions = new Map(whole[0]!.sessions.map((session) => [session.id, session]));
    expect(whole[0]!.items).toHaveLength(60);

    for (const characters of BUDGETS) {
      budget.characters = characters;
      const pages = reviewPages(f, requestId);
      expect(pages.length, `${characters}`).toBeGreaterThan(1);
      expect(
        pages.flatMap((page) => page.items),
        `${characters}`,
      ).toEqual(whole[0]!.items);
      for (const page of pages) {
        // Every Session a page cites comes with it, as the whole read shows it.
        expect(page.sessions).toEqual(
          [...new Set(page.items.flatMap((item) => item.sourceSessionId ?? []))].map((id) => sessions.get(id)),
        );
        if (page.items.length > 1) expect(JSON.stringify(page).length, `${characters}`).toBeLessThanOrEqual(characters);
      }
      // existingKnowledge is part of the first page's frame, once: the strongest titles of the whole list, in at most
      // half the answer (E <= floor(B / 2)), the rest counted as omitted.
      const titles = (page: ReviewPage) =>
        Object.entries(page.existingKnowledge ?? {}).flatMap(([status, kinds]) =>
          Object.entries(kinds ?? {}).flatMap(([kind, list]) =>
            (list as string[]).map((t) => `${status}/${kind}/${t}`),
          ),
        );
      const kept = titles(pages[0]!);
      expect(kept.length, `${characters}`).toBeGreaterThan(0);
      expect(kept, `${characters}`).toEqual(titles(whole[0]!).slice(0, kept.length));
      expect(JSON.stringify(pages[0]!.existingKnowledge).length).toBeLessThanOrEqual(Math.floor(characters / 2));
      const omitted = ({ existingKnowledgeOmitted: left }: ReviewPage) =>
        Object.values(left ?? {}).reduce((sum, count) => sum + count, 0);
      expect(omitted(pages[0]!) - omitted(whole[0]!)).toBe(titles(whole[0]!).length - kept.length);
      expect(pages.slice(1).every((page) => page.existingKnowledge === undefined)).toBe(true);
      expect(pages.at(-1)!.completeness).toEqual({ state: "complete" });
    }
  });

  // Acceptance 2: a full snapshot with items at their longest pages without a refusal.
  it("reads a 500-item snapshot with items at their longest in pages within the budget", () => {
    const f = project("Longest review");
    const insert = f.db.prepare(
      `INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status)
       VALUES (?, ?, ?, ?, ?, 'agent_autonomous', 'pending')`,
    );
    for (let session = 0; session < 25; session += 1) {
      const id = finalize(f, `s${session}`, minute(session), {
        title: `Session ${session} ${"t".repeat(400)}`,
        outcomes: Array.from({ length: 6 }, () => "o".repeat(600)),
      });
      for (let index = 0; index < 20; index += 1) {
        // Every fifth decision is longer than the item bound; the others vary.
        const length = index % 5 === 0 ? 20_000 : spread(session * 20 + index, 10, 2_000);
        insert.run(`d-${session}-${index}`, id, f.projectId, index, `${session}.${index} ${"x".repeat(length)}`);
      }
    }
    const requestId = openReview(f);
    const pages = reviewPages(f, requestId);
    const items = pages.flatMap((page) => page.items);
    expect(items).toHaveLength(500);
    expect(new Set(items.map((item) => item.id)).size).toBe(500);
    for (const page of pages) expect(JSON.stringify(page).length).toBeLessThanOrEqual(24_000);
    // Every item, the longest too, is sent whole and so can be judged.
    expect(items.filter((item) => item.textTruncated)).toHaveLength(0);
    expect(items.filter((item) => item.text!.length > 20_000)).toHaveLength(100);
    expect(items.every((item) => item.seen !== undefined)).toBe(true);
  });

  // Acceptance 3: page n costs what page 2 costs. Uniform items make every full page hold the same items, so the
  // reads of an early and a late page can be compared statement by statement.
  it("reads a late page in the same rows (and VM steps) as an early one", () => {
    const f = project("Uniform review");
    for (let session = 0; session < 240; session += 1) {
      finalize(f, `s${String(session).padStart(3, "0")}`, minute(session), {
        decisions: [`Uniform decision ${String(session).padStart(3, "0")} ${"u".repeat(900)}`],
      });
    }
    const requestId = openReview(f);
    const cursors: Array<string | undefined> = [];
    reviewPages(f, requestId, (page) => cursors.push(nextCursorOf(page)));
    expect(cursors.length).toBeGreaterThan(13);
    const read = (cursor: string) =>
      observeReads(f.db, () => f.store.getAgentReviewContext({ requestId, cursor })).reads.map(
        ({ sql, rows, vmSteps }) => ({ sql, rows, vmSteps: vmStepsAvailable() ? vmSteps : undefined }),
      );
    // Pages 2 and 8 of 14: a page also reads ahead (galloping), so both stay clear of the snapshot's end.
    expect(read(cursors[6]!)).toEqual(read(cursors[0]!));
  });

  it("refuses a cursor of another request or a cleanup context", () => {
    const { f, requestId } = unevenReview();
    budget.characters = 3_000;
    const [first] = reviewPages(f, requestId);
    const cursor = nextCursorOf(first!)!;
    f.db.prepare("UPDATE agent_review_requests SET status = 'cancelled' WHERE id = ?").run(requestId);
    finalize(f, "another", minute(500), { decisions: ["Another decision"] });
    const other = openReview(f, "review-2");
    expect(f.store.getAgentReviewContext({ requestId: other, cursor })).toMatchObject({ outcome: "invalid_cursor" });

    const cleanup = unevenCleanup();
    budget.characters = 3_000;
    const [cleanupFirst] = cleanupPages(cleanup.f, cleanup.requestId);
    expect(cleanup.f.store.getOutstandingCleanupContext({ requestId: cleanup.requestId, cursor })).toMatchObject({
      outcome: "invalid_cursor",
    });
    expect(f.store.getAgentReviewContext({ requestId: other, cursor: nextCursorOf(cleanupFirst!)! })).toMatchObject({
      outcome: "invalid_cursor",
    });
  });
});

describe("the outstanding cleanup context, by cursor", () => {
  it("reads the same snapshot and Sessions at every budget, each page inside it", () => {
    const { f, requestId } = unevenCleanup();
    budget.characters = 10_000_000;
    const whole = cleanupPages(f, requestId);
    expect(whole).toHaveLength(1);
    expect(whole[0]!.items).toHaveLength(40);
    // The 30 later Sessions and the three sources after the earliest one.
    expect(whole[0]!.sessions).toHaveLength(33);

    for (const characters of BUDGETS) {
      budget.characters = characters;
      const pages = cleanupPages(f, requestId);
      expect(pages.length, `${characters}`).toBeGreaterThan(1);
      expect(
        pages.flatMap((page) => page.items),
        `${characters}`,
      ).toEqual(whole[0]!.items);
      expect(
        pages.flatMap((page) => page.sessions),
        `${characters}`,
      ).toEqual(whole[0]!.sessions);
      for (const page of pages) {
        const entries = page.items.length + page.sessions.length;
        if (entries > 1) expect(JSON.stringify(page).length, `${characters}`).toBeLessThanOrEqual(characters);
      }
      expect(pages[0]!.completedAfterRequest).toEqual(whole[0]!.completedAfterRequest);
      expect(pages.slice(1).every((page) => page.completedAfterRequest === undefined)).toBe(true);
    }
  });

  // The later Sessions follow a cursor, not a page number: one voided between two reads moves no other across it.
  it("reads every later Session once when one already read is voided between pages", () => {
    const { f, requestId } = unevenCleanup();
    budget.characters = 7_500;
    let voided: string | undefined;
    const pages = cleanupPages(f, requestId, (page) => {
      if (voided || page.sessions.length < 2) return;
      voided = page.sessions[0]!.id;
      f.db.prepare("UPDATE sessions SET voided_at = ? WHERE id = ?").run(minute(900), voided);
    });
    expect(voided).toBeDefined();
    const read = pages.flatMap((page) => page.sessions.map((session) => session.id));
    expect(new Set(read).size).toBe(read.length);
    budget.characters = 10_000_000;
    const after = cleanupPages(f, requestId)[0]!.sessions.map((session) => session.id);
    expect(read.filter((id) => id !== voided)).toEqual(after);
  });

  it("reads a late item page in the same rows (and VM steps) as an early one", () => {
    const f = project("Uniform cleanup");
    // One source per item, so every page reads the same sources' rows for its items.
    for (let source = 0; source < 200; source += 1) {
      finalize(f, `source-${String(source).padStart(3, "0")}`, minute(source), {
        nextSteps: [`Uniform step ${String(source).padStart(4, "0")} ${"u".repeat(300)}`],
      });
    }
    const requestId = openCleanup(f);
    const cursors: Array<string | undefined> = [];
    budget.characters = 6_000;
    cleanupPages(f, requestId, (page) => cursors.push(nextCursorOf(page)));
    expect(cursors.length).toBeGreaterThan(13);
    const read = (cursor: string) =>
      observeReads(f.db, () => f.store.getOutstandingCleanupContext({ requestId, cursor })).reads.map(
        ({ sql, rows, vmSteps }) => ({ sql, rows, vmSteps: vmStepsAvailable() ? vmSteps : undefined }),
      );
    // Pages 2 and 12, both inside the items.
    expect(read(cursors[11]!)).toEqual(read(cursors[0]!));
  });

  // A page's sources come with its rows, in the page's one statement (a join on the source's primary key): the number of
  // statements a page runs is a constant, whatever its k.
  it("reads a page's sources in the page statement: the same statements at any k", () => {
    const f = project("Sources in the page");
    for (let source = 0; source < 120; source += 1) {
      finalize(f, `source-${String(source).padStart(3, "0")}`, minute(source), {
        nextSteps: [`Step ${String(source).padStart(4, "0")} ${"s".repeat(spread(source, 50, 600))}`],
      });
    }
    const requestId = openCleanup(f);
    const cursorAfterFirst = () => {
      const first = f.store.getOutstandingCleanupContext({ requestId });
      if (first.outcome !== "outstanding_cleanup_context") throw new Error(first.outcome);
      return nextCursorOf(first)!;
    };
    const statements = (characters: number) => {
      budget.characters = characters;
      const cursor = cursorAfterFirst();
      const { result, reads } = observeReads(f.db, () => f.store.getOutstandingCleanupContext({ requestId, cursor }));
      if (result.outcome !== "outstanding_cleanup_context") throw new Error(result.outcome);
      return { items: result.items.length, sql: reads.map((read) => read.sql.replace(/\s+/g, " ")) };
    };
    const small = statements(4_000);
    const large = statements(24_000);
    expect(large.items).toBeGreaterThan(3 * small.items);
    expect(large.sql).toEqual(small.sql);
    expect(large.sql.filter((sql) => /FROM sessions\b/.test(sql) && !/JOIN sessions/.test(sql))).toEqual([]);
  });
});
