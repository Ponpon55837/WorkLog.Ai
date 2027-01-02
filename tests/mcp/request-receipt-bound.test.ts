import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { ID_RULE } from "../../apps/mcp/src/agent-form.js";
import type { ReceiptSurroundings } from "../../apps/mcp/src/receipt-blocks.js";
import {
  REQUEST_RECEIPT_BOUNDS,
  toBackfillCancelReceipt,
  toBackfillRequestReceipt,
  toCandidatesRequestReceipt,
  toCleanupRequestReceipt,
  toReportCancelReceipt,
  toReportRequestReceipt,
  toReportRetryReceipt,
  toReportSaveReceipt,
  toReviewRequestReceipt,
} from "../../apps/mcp/src/request-receipt.js";
import { textResult } from "../../apps/mcp/src/result.js";
import { AGENT_ANSWER_CHARACTERS, REPORT_SECTION_KEYS, SENSITIVE_DATA_KINDS } from "../../packages/core/src/index.js";
import { saveReportSummaryInputSchema } from "../../packages/schema/src/index.js";
import { AGENT_REVIEW_UNCHECKED_GUIDANCE } from "../../packages/storage/src/index.js";
import { openWorld, times, wide, type Answer, type World } from "./write-receipt-bounds/harness.js";
import { seedMany } from "./write-receipt-bounds/shared.js";

// The receipts of the operations on stored requests:
//   R1  max(T, S) ≤ bound(shape) ≤ AGENT_ANSWER_CHARACTERS, for every stored value
//   R2  every outcome has a shape    R4  what is left out is marked or counted    R6  a request sent again answers alike

type Operation = keyof typeof REQUEST_RECEIPT_BOUNDS;
type Any = Record<string, any>;

const IMPORTED = wide(30_000);
const WIDE_ID = wide(200);
const WIDEST_ID = "r".repeat(64);
const MOST = 9_999_999;
const AT = "2026-06-01T08:00:00.000Z";
const SERVER = {
  restartRequired: false,
  monitoringAvailable: false,
  updateAvailable: false,
  launcher: { version: MOST, restartRequired: false },
};
const AROUND: ReceiptSurroundings = { server: SERVER, matchingProjects: MOST };
const EVERY_KIND = { total: MOST, byKind: Object.fromEntries(SENSITIVE_DATA_KINDS.map((kind) => [kind, MOST])) };
const PENDING = { state: "pending", projection: "session_paths", reason: "newer_version" } as const;
const UNCHECKED = { completeness: PENDING, reason: AGENT_REVIEW_UNCHECKED_GUIDANCE.notReady };

const FILLERS: Record<Operation, (result: any, around: ReceiptSurroundings) => Any> = {
  work_request_report_synthesis: toReportRequestReceipt,
  work_retry_report_synthesis: toReportRetryReceipt,
  work_cancel_report_synthesis: toReportCancelReceipt,
  work_save_report_summary: toReportSaveReceipt,
  work_request_outstanding_cleanup: toCleanupRequestReceipt,
  work_request_agent_review: toReviewRequestReceipt,
  work_request_knowledge_candidates: toCandidatesRequestReceipt,
  work_request_metadata_backfill: toBackfillRequestReceipt,
  work_cancel_metadata_backfill: toBackfillCancelReceipt,
};
const OPERATIONS = Object.keys(FILLERS) as Operation[];

const worlds: World[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.close();
});

async function opened(): Promise<World> {
  const world = await openWorld();
  worlds.push(world);
  return world;
}

const database = (world: World) => (world.store as unknown as { db: DatabaseSync }).db;

/** What the largest answers of each outcome measured, for the record the last test prints. */
const largest = new Map<string, number>();

function within(operation: Operation, answer: Pick<Answer, "text" | "structured" | "outcome">): void {
  const bound = (REQUEST_RECEIPT_BOUNDS[operation] as Record<string, number>)[answer.outcome];
  expect(bound, `${operation}: ${answer.outcome} has a shape`).toBeTypeOf("number");
  expect(answer.structured, `${operation}: nothing beside the text`).toBe(0);
  expect(answer.text, `${operation}, ${answer.outcome}`).toBeLessThanOrEqual(bound!);
  const key = `${operation} ${answer.outcome}`;
  largest.set(key, Math.max(largest.get(key) ?? 0, answer.text));
}

/** Calls through the dispatcher and holds the answer to the bound of its outcome. */
async function call(world: World, operation: Operation, args: Any): Promise<Any> {
  const answer = await world.call(operation, args);
  within(operation, answer);
  return answer.json as Any;
}

/** Holds a receipt made here from values no store writes, in both channels. */
function made(operation: Operation, result: Any): Any {
  const receipt = FILLERS[operation](result, AROUND);
  const response = textResult(receipt);
  within(operation, {
    outcome: String(receipt.outcome),
    text: response.content[0]!.text.length,
    structured: response.structuredContent ? JSON.stringify(response.structuredContent).length : 0,
  });
  return receipt;
}

const lengthOf = (receipt: Any) => JSON.stringify(receipt).length;

/** Text of 30,000 escapes in the text columns of every stored request and of the project. */
function importedText(world: World, table: string): void {
  const db = database(world);
  const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(({ name }) => name);
  if (columns.includes("failure_reason")) db.prepare(`UPDATE ${table} SET failure_reason = ?`).run(IMPORTED);
  db.prepare("UPDATE projects SET name = ?").run(IMPORTED);
}

/** A request under an id only an import can bring: 200 units, 1,200 characters of JSON text. */
function importedId(world: World, table: string, id: string): string {
  const db = database(world);
  db.exec("PRAGMA foreign_keys = OFF");
  db.prepare(`UPDATE ${table} SET id = ? WHERE id = ?`).run(WIDE_ID, id);
  db.exec("PRAGMA foreign_keys = ON");
  return WIDE_ID;
}

const seedRequestable = (world: World, count = 3) =>
  seedMany(world, count, () => ({ completedAt: undefined, changedFiles: [], verification: { status: "not_run" } }));

/** The widest value every leaf of a receipt's `request` takes, and what the receipt writes of it. */
const WIDEST = {
  id: WIDEST_ID,
  idempotencyKey: IMPORTED,
  projectId: WIDE_ID,
  projectName: "p".repeat(200),
  status: "processing",
  requestedAt: AT,
  startedAt: AT,
  completedAt: AT,
  failureReason: "f".repeat(200),
};
const WIDEST_WRITTEN = {
  id: WIDEST_ID,
  projectName: "p".repeat(200),
  requestedAt: AT,
  startedAt: AT,
  completedAt: AT,
  failureReason: "f".repeat(200),
};
const REPORT = {
  ...WIDEST,
  scopeType: "project",
  period: "quarter",
  range: { from: "2026-04-01", to: "2026-06-30" },
  timeZone: IMPORTED,
  calendarKey: IMPORTED,
  sourceSessionIds: { length: MOST },
};
const REPORT_WRITTEN = {
  ...WIDEST_WRITTEN,
  status: "processing",
  scopeType: "project",
  period: "quarter",
  range: { from: "2026-04-01", to: "2026-06-30" },
  sourceSessionCount: MOST,
};
const BACKFILL = { ...WIDEST, scopeType: "project", sourceSessionIds: { length: MOST } };
const BACKFILL_WRITTEN = {
  ...WIDEST_WRITTEN,
  status: "processing",
  scopeType: "project",
  sourceSessionCount: MOST,
};
const CLEANUP_COUNTS = { itemCount: MOST, examinedCount: MOST, proposalCount: MOST };
const REVIEW_COUNTS = {
  itemCount: MOST,
  omittedCount: MOST,
  decisionCount: MOST,
  candidateCount: MOST,
  knowledgeCount: MOST,
  appliedCount: MOST,
  skippedCount: MOST,
  openCount: MOST,
};

/** Each answer that holds a request: what the store gives at the widest, and the receipt. */
const WITH_REQUEST: Array<{ operation: Operation; result: Any; receipt: Any }> = [
  {
    operation: "work_request_report_synthesis",
    result: { outcome: "report_synthesis_request", duplicate: false, request: REPORT },
    receipt: { outcome: "report_synthesis_request", duplicate: false, request: REPORT_WRITTEN },
  },
  {
    operation: "work_retry_report_synthesis",
    result: {
      outcome: "report_synthesis_request_retried",
      duplicate: false,
      previousRequestId: WIDEST_ID,
      request: REPORT,
    },
    receipt: {
      outcome: "report_synthesis_request_retried",
      duplicate: false,
      previousRequestId: WIDEST_ID,
      request: REPORT_WRITTEN,
    },
  },
  {
    operation: "work_cancel_report_synthesis",
    result: { outcome: "report_synthesis_request_cancelled", duplicate: false, request: REPORT },
    receipt: { outcome: "report_synthesis_request_cancelled", duplicate: false, request: REPORT_WRITTEN },
  },
  {
    operation: "work_request_outstanding_cleanup",
    result: {
      outcome: "outstanding_cleanup_request_created",
      duplicate: false,
      request: { ...WIDEST, status: "awaiting_review", ...CLEANUP_COUNTS },
    },
    receipt: {
      outcome: "outstanding_cleanup_request_created",
      duplicate: false,
      request: { ...WIDEST_WRITTEN, status: "awaiting_review", ...CLEANUP_COUNTS },
    },
  },
  {
    operation: "work_request_outstanding_cleanup",
    result: {
      outcome: "outstanding_cleanup_request_active",
      request: { ...WIDEST, status: "awaiting_review", ...CLEANUP_COUNTS },
    },
    receipt: {
      outcome: "outstanding_cleanup_request_active",
      request: { ...WIDEST_WRITTEN, status: "awaiting_review", ...CLEANUP_COUNTS },
    },
  },
  {
    operation: "work_request_agent_review",
    result: {
      outcome: "agent_review_request",
      duplicate: false,
      request: { ...WIDEST, ...REVIEW_COUNTS },
      remaining: MOST,
      unchecked: UNCHECKED,
    },
    receipt: {
      outcome: "agent_review_request",
      duplicate: false,
      request: { ...WIDEST_WRITTEN, status: "processing", ...REVIEW_COUNTS },
      remaining: MOST,
      unchecked: UNCHECKED,
    },
  },
  {
    operation: "work_request_knowledge_candidates",
    result: {
      outcome: "knowledge_candidate_request",
      duplicate: false,
      request: { ...WIDEST, sourceSessionIds: { length: MOST }, candidateCount: MOST },
      remaining: { uncoveredSessions: MOST, highValueSessions: MOST },
    },
    receipt: {
      outcome: "knowledge_candidate_request",
      duplicate: false,
      request: { ...WIDEST_WRITTEN, status: "processing", sourceSessionCount: MOST, candidateCount: MOST },
      remaining: { uncoveredSessions: MOST, highValueSessions: MOST },
    },
  },
  {
    operation: "work_request_metadata_backfill",
    result: { outcome: "metadata_backfill_request", duplicate: false, request: BACKFILL, notCollected: MOST },
    receipt: {
      outcome: "metadata_backfill_request",
      duplicate: false,
      request: BACKFILL_WRITTEN,
      notCollected: MOST,
    },
  },
  {
    operation: "work_cancel_metadata_backfill",
    result: { outcome: "metadata_backfill_request_cancelled", duplicate: false, request: BACKFILL },
    receipt: { outcome: "metadata_backfill_request_cancelled", duplicate: false, request: BACKFILL_WRITTEN },
  },
];

/** What a table counts and no one receipt holds at once: an omitted id's mark, and the marks of a cut text. */
const ID_MARK = `,"idOmitted":"too_wide"`.length;
const UNREADABLE_SOURCES = `,"unreadable":["sourceSessionIds"]`.length;
const TEXT_MARKS = `,"projectNameTruncated":true,"failureReasonTruncated":true`.length;

const SUMMARY_TEXT = { title: IMPORTED, executiveSummary: IMPORTED, themes: [{ title: IMPORTED, detail: IMPORTED }] };

const blocks = (count: number, sources: string[]) =>
  times(count, () => ({ title: "Block", detail: "Synthetic.", sourceSessionIds: sources }));

const summaryArgs = (requestId: string, sourceSessionIds: string[], overrides: Any = {}) => ({
  requestId,
  title: "Synthetic",
  executiveSummary: "Synthetic.",
  themes: [],
  highlights: [],
  verification: [],
  comparison: [],
  risks: [],
  decisions: [],
  nextSteps: [],
  sourceSessionIds,
  generatedByAgent: "synthetic",
  promptVersion: "report-synthesis-v4",
  ...overrides,
});

describe("static bounds", () => {
  it("lists the bound of every outcome, each within one Agent answer", () => {
    console.info(`Request receipt bounds (characters): ${JSON.stringify(REQUEST_RECEIPT_BOUNDS)}`);
    expect(REQUEST_RECEIPT_BOUNDS).toEqual({
      work_request_report_synthesis: { report_synthesis_request: 1094, idempotency_conflict: 176, skipped: 253 },
      work_retry_report_synthesis: {
        report_synthesis_request_retried: 1227,
        report_synthesis_retry_rejected: 209,
        not_found: 233,
        skipped: 253,
      },
      work_cancel_report_synthesis: {
        report_synthesis_request_cancelled: 1104,
        report_synthesis_cancel_rejected: 210,
        not_found: 233,
        skipped: 253,
      },
      work_save_report_summary: {
        report_summary_saved: 893,
        report_summary_sources_incomplete: 5081,
        report_summary_blocks_invalid: 9464,
        report_summary_request_not_ready: 210,
        stored_value_unreadable: 450,
        not_found: 233,
        skipped: 253,
      },
      work_request_outstanding_cleanup: {
        outstanding_cleanup_request_created: 1026,
        outstanding_cleanup_request_active: 1007,
        not_needed: 166,
        rejected: 197,
        skipped: 253,
      },
      work_request_agent_review: {
        agent_review_request: 1340,
        agent_review_not_needed: 179,
        agent_review_unchecked: 377,
        rejected: 196,
        not_found: 233,
        skipped: 253,
      },
      work_request_knowledge_candidates: {
        knowledge_candidate_request: 1132,
        knowledge_candidates_not_needed: 187,
        skipped: 253,
      },
      work_request_metadata_backfill: {
        metadata_backfill_request: 1_051,
        metadata_backfill_not_needed: 210,
        idempotency_conflict: 176,
        skipped: 253,
      },
      work_cancel_metadata_backfill: {
        metadata_backfill_request_cancelled: 1038,
        metadata_backfill_cancel_rejected: 211,
        not_found: 233,
        skipped: 253,
      },
    });
    for (const [operation, outcomes] of Object.entries(REQUEST_RECEIPT_BOUNDS)) {
      for (const [outcome, bound] of Object.entries<number>(outcomes)) {
        expect(bound, `${operation}, ${outcome}`).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      }
    }
  });

  it("the incomplete blocks hold as many as the input allows", () => {
    const { properties } = z.toJSONSchema(saveReportSummaryInputSchema, { io: "input", unrepresentable: "any" }) as {
      properties: Record<string, { maxItems: number }>;
    };
    expect(REPORT_SECTION_KEYS.reduce((sum, key) => sum + properties[key]!.maxItems, 0)).toBe(290);
  });
});

describe("a receipt with a request", () => {
  for (const { operation, result, receipt } of WITH_REQUEST) {
    it(`${operation}, ${result.outcome}: every leaf at its widest, and no list, key or text of the record`, () => {
      const written = made(operation, result);
      expect(written).toEqual({ ...receipt, server: SERVER });
      const bound = (REQUEST_RECEIPT_BOUNDS[operation] as Record<string, number>)[result.outcome]!;
      const previous = result.previousRequestId ? `,"previousRequestIdOmitted":"too_wide"`.length : 0;
      // Said only in place of a count, and of a list this answer can read.
      const unread =
        ("sourceSessionCount" in receipt.request ? UNREADABLE_SOURCES : 0) +
        (operation === "work_request_knowledge_candidates" ? `,"unreadableRequests":9999999`.length : 0);
      const marks = ID_MARK + TEXT_MARKS + previous + unread;
      expect(bound - lengthOf(written)).toBeLessThanOrEqual(marks + "awaiting_review".length);
      expect(bound - lengthOf(written)).toBeGreaterThanOrEqual(marks);
    });

    it(`${operation}, ${result.outcome}: marks a wide id and a cut text, and names no unknown code`, () => {
      const written = made(operation, {
        ...result,
        ...(result.previousRequestId ? { previousRequestId: WIDE_ID } : {}),
        request: {
          ...result.request,
          id: WIDE_ID,
          projectName: IMPORTED,
          failureReason: IMPORTED,
          status: IMPORTED,
          requestedAt: IMPORTED,
          startedAt: "2026-06-01",
          completedAt: IMPORTED,
          ...(result.request.scopeType ? { scopeType: IMPORTED } : {}),
          ...(result.request.period ? { period: IMPORTED, range: { from: IMPORTED, to: AT } } : {}),
        },
      });
      expect(written.request).toMatchObject({
        idOmitted: "too_wide",
        projectNameTruncated: true,
        failureReasonTruncated: true,
        status: "other",
        requestedAt: "other",
        startedAt: "other",
        completedAt: "other",
        ...(result.request.scopeType ? { scopeType: "other" } : {}),
        ...(result.request.period ? { period: "other", range: { from: "other", to: "other" } } : {}),
      });
      expect(written.request).not.toHaveProperty("id");
      if (result.previousRequestId) {
        expect(written).toMatchObject({ previousRequestIdOmitted: "too_wide" });
        expect(written).not.toHaveProperty("previousRequestId");
      }
    });
  }

  it("a project name the store already cut stays marked", () => {
    const [cleanup] = WITH_REQUEST.filter(({ operation }) => operation === "work_request_outstanding_cleanup");
    const request = { ...cleanup!.result.request, projectName: "Short", projectNameTruncated: true };
    expect(made(cleanup!.operation, { ...cleanup!.result, request }).request).toMatchObject({
      projectName: "Short",
      projectNameTruncated: true,
    });
  });
});

describe("refusals and answers without a request", () => {
  for (const operation of OPERATIONS) {
    it(`${operation}: every one has its own shape`, () => {
      const skipped = {
        outcome: "skipped",
        projectRoot: IMPORTED,
        projectId: WIDE_ID,
        projectStatus: "unregistered",
        reason: IMPORTED,
        cause: "worktree_not_followed",
      };
      expect(made(operation, skipped)).toEqual({
        outcome: "skipped",
        projectStatus: "unregistered",
        matchingProjects: MOST,
        cause: "worktree_not_followed",
        server: SERVER,
      });
      const { skipped: _skipped, ...others } = REQUEST_RECEIPT_BOUNDS[operation] as Record<string, number>;
      for (const outcome of Object.keys(others)) {
        if (outcome === "not_found") {
          expect(made(operation, { outcome, requestId: WIDE_ID })).toEqual({
            outcome,
            idRule: ID_RULE,
            server: SERVER,
          });
        } else if (/_rejected$|_not_ready$/.test(outcome)) {
          expect(made(operation, { outcome, requestId: WIDE_ID, status: "processing", reason: IMPORTED })).toEqual({
            outcome,
            status: "processing",
            server: SERVER,
          });
          expect(made(operation, { outcome, requestId: WIDE_ID, status: IMPORTED, reason: IMPORTED })).toMatchObject({
            status: "other",
          });
        } else if (outcome === "rejected") {
          expect(made(operation, { outcome, reason: "idempotency_conflict" })).toEqual({
            outcome,
            reason: "idempotency_conflict",
            server: SERVER,
          });
          expect(made(operation, { outcome, reason: IMPORTED })).toMatchObject({ reason: "other" });
        } else if (/not_needed$/.test(outcome) || outcome === "idempotency_conflict") {
          const result = { outcome, projectId: WIDE_ID, idempotencyKey: IMPORTED, reason: IMPORTED };
          expect(made(operation, { ...result, scannedSessions: MOST })).toEqual({
            outcome,
            ...(outcome === "metadata_backfill_not_needed" ? { scannedSessions: MOST } : {}),
            server: SERVER,
          });
        }
      }
    });
  }

  it("the cleanup refusals a request can meet are named", () => {
    for (const reason of ["idempotency_conflict", "too_many_items", "active_request_exists"]) {
      const receipt = made("work_request_outstanding_cleanup", { outcome: "rejected", reason });
      expect(receipt.reason).toBe(reason);
    }
  });

  it("agent_review_unchecked says why the staleness is unknown and what to do", () => {
    expect(
      made("work_request_agent_review", {
        outcome: "agent_review_unchecked",
        projectId: WIDE_ID,
        unchecked: UNCHECKED,
      }),
    ).toEqual({
      outcome: "agent_review_unchecked",
      unchecked: UNCHECKED,
      server: SERVER,
    });
  });
});

describe("work_save_report_summary", () => {
  it("names the version and counts, at the widest", () => {
    const summary = { ...SUMMARY_TEXT, id: WIDEST_ID, sourceSessionIds: { length: MOST } };
    const result = {
      outcome: "report_summary_saved",
      duplicate: false,
      summary,
      replacesManualText: true,
      redactions: EVERY_KIND,
    };
    const written = made("work_save_report_summary", result);
    expect(written).toEqual({
      outcome: "report_summary_saved",
      duplicate: false,
      summary: { id: WIDEST_ID, sourceSessionCount: MOST },
      notes: { items: [{ code: "earlier_version_text", say: expect.stringContaining("Tell the user") }] },
      redactions: EVERY_KIND,
      server: SERVER,
    });
    expect(REQUEST_RECEIPT_BOUNDS.work_save_report_summary.report_summary_saved - lengthOf(written)).toBe(
      ID_MARK + UNREADABLE_SOURCES,
    );
    const unread = made("work_save_report_summary", {
      ...result,
      summary: { ...summary, sourceSessionIds: [], unreadable: ["sourceSessionIds"] },
    });
    expect(unread.summary).toEqual({ id: WIDEST_ID, unreadable: ["sourceSessionIds"] });
    const wideId = made("work_save_report_summary", { ...result, summary: { ...summary, id: WIDE_ID } });
    expect(wideId.summary).toEqual({ idOmitted: "too_wide", sourceSessionCount: MOST });
  });

  it("says which blocks lack a source and how many, for the widest legal request", async () => {
    const world = await opened();
    // Sessions the request lists and the top-level list of the summary lacks.
    const [id, ...missing] = seedRequestable(world, 101) as [string, ...string[]];
    const { request } = await call(world, "work_request_report_synthesis", { period: "week" });
    const sizes = {
      themes: 30,
      highlights: 50,
      verification: 30,
      comparison: 30,
      risks: 50,
      decisions: 50,
      nextSteps: 50,
    };
    const every = summaryArgs(
      request.id,
      [id],
      Object.fromEntries(Object.entries(sizes).map(([section, count]) => [section, blocks(count, missing)])),
    );
    const all = await call(world, "work_save_report_summary", every);
    expect(all).toMatchObject({
      outcome: "report_summary_sources_incomplete",
      incompleteBlocks: Object.fromEntries(
        Object.entries(sizes).map(([section, count]) => [section, times(count, (index) => index)]),
      ),
      missingSessionCounts: Object.fromEntries(
        Object.entries(sizes).map(([section, count]) => [section, times(count, () => 100)]),
      ),
    });

    const [a, b, c] = missing as [string, string, string];
    const themes = [...blocks(1, [id, a, b, b]), ...blocks(2, [id]), ...blocks(1, [a])];
    const some = await call(
      world,
      "work_save_report_summary",
      summaryArgs(request.id, [id], { themes, risks: [...blocks(1, [id]), ...blocks(1, [a, b, c])] }),
    );
    expect(some).toEqual({
      outcome: "report_summary_sources_incomplete",
      incompleteBlocks: { themes: [0, 3], risks: [1] },
      missingSessionCounts: { themes: [2, 1], risks: [3] },
      server: some.server,
    });
    expect(world.store.listReportSynthesisRequests({ requestId: request.id })).toMatchObject({
      requests: [{ status: "pending" }],
    });
  });

  it("names the cited ids that cannot be sources, within the answer", async () => {
    const world = await opened();
    const [id] = seedRequestable(world, 1) as [string];
    const { request } = await call(world, "work_request_report_synthesis", { period: "week" });
    const unknown = Array.from({ length: 60 }, (_, index) => `unknown-${index}`);
    const refused = await call(
      world,
      "work_save_report_summary",
      summaryArgs(request.id, [id, ...unknown], { highlights: blocks(1, [id, unknown[0]!]) }),
    );
    expect(refused).toMatchObject({
      outcome: "report_summary_blocks_invalid",
      invalidSources: { not_in_request: unknown.slice(0, 50) },
      invalidSourcesOmitted: 10,
    });
  });

  it("names every block and section a report written by work has to fix", async () => {
    const world = await opened();
    const [id] = seedRequestable(world, 1) as [string];
    const { request } = await call(world, "work_request_report_synthesis", { period: "week" });
    const filled = blocks(1, [id]);
    const refused = await call(
      world,
      "work_save_report_summary",
      summaryArgs(request.id, [id], {
        promptVersion: "report-synthesis-v5",
        themes: filled,
        verification: filled,
        comparison: filled,
        nextSteps: filled,
        highlights: blocks(50, []),
      }),
    );
    expect(refused).toEqual({
      outcome: "report_summary_blocks_invalid",
      problems: {
        section_not_empty: ["themes", "verification", "comparison", "nextSteps"],
        no_source: times(50, (index) => index),
      },
      server: refused.server,
    });
  });

  it("answers the request sent again with the same version, whatever the store holds", async () => {
    const world = await opened();
    const ids = seedRequestable(world);
    const { request } = await call(world, "work_request_report_synthesis", { period: "week" });
    const args = summaryArgs(request.id, ids, {
      executiveSummary: `token sk-${"a".repeat(40)}`,
      themes: blocks(30, ids),
    });
    const first = await call(world, "work_save_report_summary", args);
    expect(first).toMatchObject({
      duplicate: false,
      summary: { sourceSessionCount: 3 },
      redactions: { byKind: { openai_token: 1 } },
    });
    expect(world.store.getReportSynthesisRequest(request.id)).toMatchObject({ summary: { id: first.summary.id } });
    expect(await call(world, "work_save_report_summary", args)).toEqual({ ...first, duplicate: true });
    const db = database(world);
    db.prepare("UPDATE report_summaries SET title = ?, executive_summary = ?").run(IMPORTED, IMPORTED);
    expect(await call(world, "work_save_report_summary", args)).toEqual({ ...first, duplicate: true });
    importedId(world, "report_summaries", first.summary.id);
    expect((await call(world, "work_save_report_summary", args)).summary).toEqual({
      idOmitted: "too_wide",
      sourceSessionCount: 3,
    });
    db.exec("DELETE FROM report_summaries");
    expect(await call(world, "work_save_report_summary", args)).toMatchObject({
      outcome: "report_summary_request_not_ready",
      status: "completed",
    });
  });

  it("refuses a request that is closed, unknown or of a paused project, and a source outside it", async () => {
    const world = await opened();
    const [id] = seedRequestable(world, 1) as [string];
    const save = (requestId: string, sources = [id]) =>
      call(world, "work_save_report_summary", summaryArgs(requestId, sources));
    expect(await save(WIDE_ID)).toMatchObject({ outcome: "not_found", idRule: ID_RULE });
    const scope = { projectRoot: world.root, period: "week" };
    const { request } = await call(world, "work_request_report_synthesis", scope);
    // An id wider than any stored one is counted, never quoted or cut.
    expect(await save(request.id, [WIDE_ID])).toMatchObject({
      outcome: "report_summary_blocks_invalid",
      invalidSourcesOmitted: 1,
    });
    world.store.updateProject(world.projectId, { status: "paused" });
    expect(await save(request.id)).toMatchObject({ outcome: "skipped", projectStatus: "paused" });
    world.store.updateProject(world.projectId, { status: "tracked" });
    database(world).prepare("UPDATE report_synthesis_requests SET source_session_ids_json = '{'").run();
    expect(await save(request.id)).toMatchObject({ outcome: "stored_value_unreadable", field: "sourceSessionIds" });
    expect(world.store.getReportSynthesisRequest(request.id)).toMatchObject({
      request: { status: "pending", unreadable: ["sourceSessionIds"] },
    });
    await call(world, "work_cancel_report_synthesis", { requestId: request.id });
    expect(await save(request.id)).toMatchObject({
      outcome: "report_summary_request_not_ready",
      status: "cancelled",
    });
  });
});

describe("the report requests through the dispatcher", () => {
  const TABLE = "report_synthesis_requests";

  it("create, cancel and retry hold over imported records, and say the same of the request sent again", async () => {
    const world = await opened();
    seedRequestable(world);
    const args = { projectRoot: world.root, period: "week", idempotencyKey: wide(300) };
    const first = await call(world, "work_request_report_synthesis", args);
    expect(first).toMatchObject({
      duplicate: false,
      request: { status: "pending", scopeType: "project", period: "week", sourceSessionCount: 3 },
    });
    const stored = world.store.getReportSynthesisRequest(first.request.id);
    if (stored.outcome !== "report_synthesis_request_detail") throw new Error(stored.outcome);
    expect(first.request.range).toEqual(stored.request.range);
    expect(await call(world, "work_request_report_synthesis", args)).toEqual({ ...first, duplicate: true });

    const requestId = first.request.id as string;
    expect(await call(world, "work_retry_report_synthesis", { requestId })).toMatchObject({
      outcome: "report_synthesis_retry_rejected",
      status: "pending",
    });
    const cancelled = await call(world, "work_cancel_report_synthesis", { requestId });
    expect(cancelled).toMatchObject({ duplicate: false, request: { id: requestId, status: "cancelled" } });
    expect(await call(world, "work_cancel_report_synthesis", { requestId })).toEqual({ ...cancelled, duplicate: true });
    const retried = await call(world, "work_retry_report_synthesis", { requestId });
    expect(retried).toMatchObject({ duplicate: false, previousRequestId: requestId, request: { status: "pending" } });
    expect(retried.request.id).not.toBe(requestId);
    expect(await call(world, "work_retry_report_synthesis", { requestId })).toEqual({ ...retried, duplicate: true });

    importedText(world, TABLE);
    for (const operation of ["work_cancel_report_synthesis", "work_retry_report_synthesis"] as const) {
      const { request } = await call(world, operation, { requestId });
      expect(request).toMatchObject({ projectNameTruncated: true, failureReasonTruncated: true });
    }
    expect((await call(world, "work_request_report_synthesis", args)).request).toMatchObject({
      id: requestId,
      projectNameTruncated: true,
      failureReasonTruncated: true,
    });
    importedId(world, TABLE, requestId);
    expect((await call(world, "work_request_report_synthesis", args)).request).toMatchObject({ idOmitted: "too_wide" });
    expect((await call(world, "work_cancel_report_synthesis", { requestId: WIDE_ID })).request).toMatchObject({
      idOmitted: "too_wide",
    });
  });

  it("each refusal has its own shape", async () => {
    const world = await opened();
    const [id] = seedRequestable(world, 1) as [string];
    const args = { projectRoot: world.root, period: "week", idempotencyKey: wide(300) };
    const { request } = await call(world, "work_request_report_synthesis", args);
    expect(await call(world, "work_request_report_synthesis", { ...args, projectRoot: undefined })).toMatchObject({
      outcome: "idempotency_conflict",
    });
    expect(await call(world, "work_request_report_synthesis", { ...args, projectRoot: world.folder() })).toMatchObject({
      outcome: "skipped",
      projectStatus: "unregistered",
    });
    for (const operation of ["work_retry_report_synthesis", "work_cancel_report_synthesis"] as const) {
      expect(await call(world, operation, { requestId: WIDE_ID })).toMatchObject({ outcome: "not_found" });
    }
    world.store.updateProject(world.projectId, { status: "paused" });
    for (const operation of ["work_retry_report_synthesis", "work_cancel_report_synthesis"] as const) {
      expect(await call(world, operation, { requestId: request.id })).toMatchObject({
        outcome: "skipped",
        projectStatus: "paused",
      });
    }
    world.store.updateProject(world.projectId, { status: "tracked" });
    await call(world, "work_save_report_summary", summaryArgs(request.id, [id]));
    expect(await call(world, "work_cancel_report_synthesis", { requestId: request.id })).toMatchObject({
      outcome: "report_synthesis_cancel_rejected",
      status: "completed",
    });
  });

  it("a range the store refuses is invalid input, within one answer", async () => {
    const world = await opened();
    const answer = await world.call("work_request_report_synthesis", { period: "week", date: "9999-12-31" });
    expect(answer.outcome).toBe("Invalid report synthesis request payload.");
    expect(Object.keys((answer.json.details as { fieldErrors: Any }).fieldErrors)).toHaveLength(1);
    expect(answer.text).toBeLessThanOrEqual(1_000);
    expect(answer.structured).toBe(0);
  });
});

describe("the metadata backfill requests through the dispatcher", () => {
  const TABLE = "metadata_backfill_requests";

  it("create and cancel hold over imported records, and say the same of the request sent again", async () => {
    const world = await opened();
    seedRequestable(world);
    const args = { projectRoot: world.root, idempotencyKey: wide(300) };
    const first = await call(world, "work_request_metadata_backfill", args);
    expect(first).toMatchObject({
      duplicate: false,
      request: { status: "pending", scopeType: "project", sourceSessionCount: 3 },
    });
    expect(await call(world, "work_request_metadata_backfill", args)).toEqual({ ...first, duplicate: true });
    const requestId = first.request.id as string;
    const cancelled = await call(world, "work_cancel_metadata_backfill", { requestId });
    expect(cancelled).toMatchObject({ duplicate: false, request: { id: requestId, status: "cancelled" } });
    expect(await call(world, "work_cancel_metadata_backfill", { requestId })).toEqual({
      ...cancelled,
      duplicate: true,
    });
    importedText(world, TABLE);
    importedId(world, TABLE, requestId);
    const marks = { idOmitted: "too_wide", projectNameTruncated: true, failureReasonTruncated: true };
    expect((await call(world, "work_request_metadata_backfill", args)).request).toMatchObject(marks);
    expect((await call(world, "work_cancel_metadata_backfill", { requestId: WIDE_ID })).request).toMatchObject(marks);
  });

  it("each refusal has its own shape", async () => {
    const world = await opened();
    expect(await call(world, "work_request_metadata_backfill", {})).toMatchObject({
      outcome: "metadata_backfill_not_needed",
      scannedSessions: 0,
    });
    seedRequestable(world);
    const args = { projectRoot: world.root, idempotencyKey: wide(300) };
    const { request } = await call(world, "work_request_metadata_backfill", args);
    expect(await call(world, "work_request_metadata_backfill", { idempotencyKey: wide(300) })).toMatchObject({
      outcome: "idempotency_conflict",
    });
    expect(await call(world, "work_request_metadata_backfill", { projectRoot: world.folder() })).toMatchObject({
      outcome: "skipped",
    });
    expect(await call(world, "work_cancel_metadata_backfill", { requestId: WIDE_ID })).toMatchObject({
      outcome: "not_found",
    });
    world.store.updateProject(world.projectId, { status: "paused" });
    expect(await call(world, "work_cancel_metadata_backfill", { requestId: request.id })).toMatchObject({
      outcome: "skipped",
      projectStatus: "paused",
    });
    world.store.updateProject(world.projectId, { status: "tracked" });
    database(world).exec(`UPDATE ${TABLE} SET status = 'completed'`);
    expect(await call(world, "work_cancel_metadata_backfill", { requestId: request.id })).toMatchObject({
      outcome: "metadata_backfill_cancel_rejected",
      status: "completed",
    });
  });
});

describe("the requests of one project through the dispatcher", () => {
  const EMPTY_SECTIONS = { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] };

  it("work_request_outstanding_cleanup: created, sent again, already open, and refused", async () => {
    const world = await opened();
    const request = (args: Any = {}) =>
      call(world, "work_request_outstanding_cleanup", { projectRoot: world.root, ...args });
    expect(await request()).toMatchObject({ outcome: "not_needed" });
    world.seedSession("items", { workSummary: { ...EMPTY_SECTIONS, nextSteps: ["one", "two"] } });
    const first = await request({ idempotencyKey: wide(200) });
    expect(first).toMatchObject({
      outcome: "outstanding_cleanup_request_created",
      duplicate: false,
      request: { status: "pending", itemCount: 2, examinedCount: 0, proposalCount: 0 },
    });
    expect(await request({ idempotencyKey: wide(200) })).toEqual({ ...first, duplicate: true });
    const active = await request();
    expect(active).toEqual({
      outcome: "outstanding_cleanup_request_active",
      request: first.request,
      server: first.server,
    });
    const root = world.folder();
    world.store.updateProject(world.store.addProject("Other", root).id, { status: "tracked" });
    expect(await request({ projectRoot: root, idempotencyKey: wide(200) })).toMatchObject({
      outcome: "rejected",
      reason: "idempotency_conflict",
    });
    importedText(world, "outstanding_cleanup_requests");
    importedId(world, "outstanding_cleanup_requests", first.request.id);
    expect((await request()).request).toMatchObject({ idOmitted: "too_wide", projectNameTruncated: true });
    world.store.updateProject(world.projectId, { status: "paused" });
    expect(await request()).toMatchObject({ outcome: "skipped", projectStatus: "paused" });
  });

  it("work_request_agent_review: what the snapshot left out is counted, also when sent again", async () => {
    const world = await opened();
    const request = (args: Any = {}) => call(world, "work_request_agent_review", { projectRoot: world.root, ...args });
    expect(await request()).toMatchObject({ outcome: "agent_review_not_needed" });
    seedMany(world, 26, (index) => ({
      workSummary: {
        ...EMPTY_SECTIONS,
        decisions: times(20, (decision) => ({ text: `${index}-${decision}`, origin: "agent_autonomous" })),
      },
    }));
    const first = await request({ idempotencyKey: wide(200) });
    expect(first).toMatchObject({
      outcome: "agent_review_request",
      duplicate: false,
      request: { itemCount: 500, omittedCount: 20, decisionCount: 500 },
      remaining: 20,
    });
    expect(first).not.toHaveProperty("unchecked");
    expect(await request({ idempotencyKey: wide(200) })).toEqual({ ...first, duplicate: true });
    const root = world.folder();
    world.store.updateProject(world.store.addProject("Other", root).id, { status: "tracked" });
    expect(await request({ projectRoot: root, idempotencyKey: wide(200) })).toMatchObject({
      outcome: "rejected",
      reason: "idempotency_conflict",
    });
    importedText(world, "agent_review_requests");
    expect((await request()).request).toMatchObject({ projectNameTruncated: true, failureReasonTruncated: true });
    world.store.updateProject(world.projectId, { status: "paused" });
    expect(await request()).toMatchObject({ outcome: "skipped", projectStatus: "paused" });
  });

  it("work_request_knowledge_candidates: created, already open, and none left", async () => {
    const world = await opened();
    const request = () => call(world, "work_request_knowledge_candidates", { projectRoot: world.root });
    expect(await request()).toMatchObject({ outcome: "knowledge_candidates_not_needed" });
    seedMany(world, 12);
    const first = await request();
    expect(first).toMatchObject({
      outcome: "knowledge_candidate_request",
      duplicate: false,
      request: { status: "pending", sourceSessionCount: 10, candidateCount: 0 },
      remaining: { uncoveredSessions: 2, highValueSessions: 0 },
    });
    // The backlog is counted when the request is made and is not stored, so an answer without it says nothing of it.
    const { remaining: _remaining, ...stored } = first;
    expect(await request()).toEqual({ ...stored, duplicate: true });
    importedText(world, "knowledge_candidate_requests");
    importedId(world, "knowledge_candidate_requests", first.request.id);
    expect((await request()).request).toMatchObject({
      idOmitted: "too_wide",
      projectNameTruncated: true,
      failureReasonTruncated: true,
    });
    world.store.updateProject(world.projectId, { status: "paused" });
    expect(await request()).toMatchObject({ outcome: "skipped", projectStatus: "paused" });
  });
});

describe("measured", () => {
  it("every outcome of every operation was held to its bound", () => {
    console.info(`Request receipt sizes (characters): ${JSON.stringify(Object.fromEntries(largest))}`);
    const outcomes = Object.entries(REQUEST_RECEIPT_BOUNDS).flatMap(([operation, bounds]) =>
      Object.keys(bounds).map((outcome) => `${operation} ${outcome}`),
    );
    expect([...largest.keys()].sort()).toEqual(outcomes.sort());
  });
});
