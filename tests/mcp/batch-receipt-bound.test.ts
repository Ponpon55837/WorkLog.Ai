import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ID_RULE } from "../../apps/mcp/src/agent-form.js";
import {
  BATCH_LIMITS,
  BATCH_RECEIPT_BOUNDS,
  HANDOFF_SKIP_CODES,
  NOTICE_KEYS,
  toAgentReviewVerdictsReceipt,
  toCleanupProposalsReceipt,
  toHandoffImportReceipt,
  toKnowledgeCandidatesReceipt,
  toOutstandingItemsReceipt,
} from "../../apps/mcp/src/batch-receipt.js";
import type { ReceiptSurroundings } from "../../apps/mcp/src/receipt-blocks.js";
import { textResult } from "../../apps/mcp/src/result.js";
import {
  AGENT_ANSWER_CHARACTERS,
  AGENT_REVIEW_KNOWLEDGE_OUTCOMES,
  AGENT_REVIEW_PAGE_REASONS,
  AGENT_REVIEW_RESULT_OUTCOMES,
  SENSITIVE_DATA_KINDS,
} from "../../packages/core/src/index.js";
import {
  handoffImportApplyInputSchema,
  metadataBackfillApplyInputSchema,
  resolveOutstandingItemsInputSchema,
  submitAgentReviewVerdictsInputSchema,
  submitKnowledgeCandidatesInputSchema,
  submitOutstandingCleanupProposalsInputSchema,
} from "../../packages/schema/src/index.js";
import { openWorld, plain, times, wide, wideName, type Answer, type World } from "./write-receipt-bounds/harness.js";
import { backfillRequest, history, update } from "./write-receipt-bounds/requests.js";
import { hours, seedMany } from "./write-receipt-bounds/shared.js";
import { asRead } from "../helpers/submit-as-read.js";

// The receipts of the writes that take a list:
//   R1  max(T, S) ≤ bound(shape) ≤ AGENT_ANSWER_CHARACTERS    R2  every outcome has a shape
//   R3  nothing the request holds is sent back                R4  what is left out is marked, counted or `other`
//   R6  a request sent again answers alike, but for what the store does not keep (the masked counts of verdicts)

type Operation = keyof typeof BATCH_RECEIPT_BOUNDS;
type Any = Record<string, any>;

const RESOLVE = "work_resolve_outstanding_items";
const CLEANUP = "work_submit_outstanding_cleanup_proposals";
const VERDICTS = "work_submit_agent_review_verdicts";
const CANDIDATES = "work_submit_knowledge_candidates";
const BACKFILL = "work_apply_metadata_backfill";
const HANDOFF_IMPORT = "work_import_handoffs";

const IMPORTED = wide(30_000);
const WIDE_ID = wide(200);
const FULL_ID = "s".repeat(64);
const TOKEN = `sk-${"a".repeat(40)}`;
const EMPTY_SECTIONS = { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] };
const SERVER = {
  restartRequired: false,
  monitoringAvailable: false,
  updateAvailable: false,
  launcher: { version: 9_999_999, restartRequired: false },
};
const AROUND: ReceiptSurroundings = { server: SERVER, matchingProjects: 9_999_999 };
const EVERY_KIND = {
  total: 9_999_999,
  byKind: Object.fromEntries(SENSITIVE_DATA_KINDS.map((kind) => [kind, 9_999_999])),
};
const NOT_FOUND_RECEIPT = { outcome: "not_found", idRule: ID_RULE, server: SERVER };
const skipped = {
  outcome: "skipped",
  projectId: WIDE_ID,
  projectStatus: "unregistered",
  reason: IMPORTED,
  cause: "worktree_not_followed",
} as any;
const SKIPPED_RECEIPT = {
  outcome: "skipped",
  projectStatus: "unregistered",
  matchingProjects: 9_999_999,
  cause: "worktree_not_followed",
  server: SERVER,
};

const worlds: World[] = [];
/** The largest answer of each outcome, for the record the last test prints. */
const largest = new Map<string, number>();

const database = (world: World) => (world.store as unknown as { db: DatabaseSync }).db;

async function opened(): Promise<World> {
  const world = await openWorld();
  worlds.push(world);
  return world;
}

function within(operation: Operation, answer: Pick<Answer, "text" | "structured" | "outcome">): void {
  const bound = (BATCH_RECEIPT_BOUNDS[operation] as Record<string, number>)[answer.outcome];
  expect(bound, `${operation}: ${answer.outcome} has a shape`).toBeTypeOf("number");
  const size = Math.max(answer.text, answer.structured);
  expect(size, `${operation}, ${answer.outcome}`).toBeLessThanOrEqual(bound!);
  const key = `${operation} ${answer.outcome}`;
  largest.set(key, Math.max(largest.get(key) ?? 0, size));
}

/** Calls through the dispatcher and holds the answer to the bound of its outcome. */
async function call(world: World, operation: Operation, args: Any): Promise<Any> {
  const answer = await world.call(operation, args);
  within(operation, answer);
  return answer.json as Any;
}

/** Holds a receipt made here from values no store writes. */
function made(operation: Operation, receipt: Any): Any {
  const response = textResult(receipt);
  const [content] = response.content as Array<{ text: string }>;
  within(operation, {
    outcome: String(receipt.outcome),
    text: content!.text.length,
    structured: response.structuredContent ? JSON.stringify(response.structuredContent).length : 0,
  });
  return receipt;
}

const sizeOf = (value: unknown) => JSON.stringify(value).length;
/** Every position of a `code → positions` object, in ascending order. */
const positionsOf = (...groups: Array<Record<string, number[]> | undefined>) =>
  groups.flatMap((group) => Object.values(group ?? {}).flat()).sort((left, right) => left - right);
const range = (length: number) => times(length, (index) => index);

/** Changes an id with its references, as only an import could have brought it. */
function rename(world: World, statements: ReadonlyArray<[sql: string, ...values: string[]]>): void {
  const db = database(world);
  db.exec("PRAGMA foreign_keys = OFF");
  for (const [sql, ...values] of statements) db.prepare(sql).run(...values);
  db.exec("PRAGMA foreign_keys = ON");
}

/** R4: the written places are the ones no list names, and the lists name each other place once. */
const accounts = (json: Any, sent: number) => {
  const named = positionsOf(json.failures, json.skipped);
  expect(new Set(named).size).toBe(named.length);
  expect(named.every((place) => place >= 0 && place < sent)).toBe(true);
  expect(named.length + json.updated).toBe(sent);
  expect(json.requested).toBe(sent);
};

afterEach(async () => {
  vi.restoreAllMocks();
  for (const world of worlds.splice(0)) await world.close();
});

describe("static bounds", () => {
  it("every outcome of every operation is within one Agent answer", () => {
    console.info(`Batch receipt bounds (characters): ${JSON.stringify(BATCH_RECEIPT_BOUNDS)}`);
    for (const [operation, outcomes] of Object.entries(BATCH_RECEIPT_BOUNDS)) {
      for (const [outcome, bound] of Object.entries<number>(outcomes)) {
        expect(bound, `${operation}, ${outcome}`).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      }
    }
    // docs/mcp-tools.md and CHANGELOG.md name these.
    expect(BATCH_RECEIPT_BOUNDS[RESOLVE].outstanding_items_resolved).toBe(2_719);
    expect(BATCH_RECEIPT_BOUNDS[CLEANUP].rejected).toBe(7_778);
    expect(BATCH_RECEIPT_BOUNDS[VERDICTS].agent_review_verdicts_submitted).toBe(7_908);
    expect(BATCH_RECEIPT_BOUNDS[CANDIDATES].knowledge_candidates_submitted).toBe(21_919);
    expect(BATCH_RECEIPT_BOUNDS[BACKFILL]).toEqual({
      backfill_applied: 5_295,
      metadata_backfill_request_not_ready: 395,
      not_found: 233,
      skipped: 253,
    });
    expect(BATCH_RECEIPT_BOUNDS[HANDOFF_IMPORT]).toEqual({ imported: 17_986, skipped: 253 });
  });

  it("the limits are what the input schemas accept, and no more", () => {
    const accepts =
      (schema: { safeParse(value: unknown): { success: boolean } }, make: (count: number) => unknown) =>
      (limit: number) => {
        expect(schema.safeParse(make(limit)).success, `${limit}`).toBe(true);
        expect(schema.safeParse(make(limit + 1)).success, `${limit + 1}`).toBe(false);
      };
    const ids = (count: number) => times(count, (index) => `id-${index}`);
    for (const list of ["resolvedOutstandingItemIds", "supersededOutstandingItemIds"]) {
      accepts(resolveOutstandingItemsInputSchema, (count) => ({ sessionId: "s", [list]: ids(count) }))(
        BATCH_LIMITS.outstandingItemIds,
      );
    }
    const cleanup = (examined: number, evidence: number) => ({
      requestId: "r",
      idempotencyKey: "k",
      examinedItemIds: ids(examined),
      proposals: [{ itemId: "id-0", status: "completed", reason: "r", evidenceSessionIds: ids(evidence) }],
    });
    accepts(submitOutstandingCleanupProposalsInputSchema, (count) => cleanup(count, 1))(BATCH_LIMITS.examinedItems);
    accepts(submitOutstandingCleanupProposalsInputSchema, (count) => cleanup(1, count))(
      BATCH_LIMITS.evidencePerProposal,
    );
    accepts(metadataBackfillApplyInputSchema, (count) => ({ updates: ids(count).map((sessionId) => ({ sessionId })) }))(
      BATCH_LIMITS.backfillUpdates,
    );
    accepts(handoffImportApplyInputSchema, (count) => ({ projectRoot: "/orchard", sourcePaths: ids(count) }))(
      BATCH_LIMITS.importPaths,
    );
    accepts(submitAgentReviewVerdictsInputSchema, (count) => ({
      requestId: "r",
      idempotencyKey: "k",
      verdicts: ids(count).map((itemId) => ({
        itemKind: "decision",
        itemId,
        seen: "s",
        verdict: "confirm",
        reason: "r",
      })),
    }))(BATCH_LIMITS.verdicts);
    accepts(submitKnowledgeCandidatesInputSchema, (count) => ({
      requestId: "r",
      candidates: ids(count).map((title) => ({
        sourceSessionId: "s",
        kind: "gotcha",
        title,
        body: "b",
        rationale: "r",
      })),
    }))(BATCH_LIMITS.candidates);
  });
});

describe(RESOLVE, () => {
  const resolvedResult = (overrides: Any) =>
    ({
      outcome: "outstanding_items_resolved",
      sessionId: WIDE_ID,
      resolvedOutstandingItemIds: [],
      supersededOutstandingItemIds: [],
      ...overrides,
    }) as any;

  it("writes every leaf at its widest: each id under one code, over every code", () => {
    const codes = [
      "not_found",
      "other_project",
      "already_completed",
      "already_not_needed",
      "reopened",
      "source_voided",
      "held_by_cleanup",
      "not_earlier",
      "no_next_steps",
      "next_steps_unreadable",
      "both_lists",
    ];
    const ids = times(200, (index) => wideName(index));
    const reasons = (["resolvedOutstandingItemIds", "supersededOutstandingItemIds"] as const).flatMap((list) =>
      ids.map((id, index) => ({
        id,
        list,
        // The last code of twelve is one this version does not know.
        code: codes[index % 12] ?? IMPORTED,
        ...(index % 12 === 6 ? { requestId: `${FULL_ID.slice(1)}${Math.floor(index / 12) % 3}` } : {}),
      })),
    );
    const receipt = made(
      RESOLVE,
      toOutstandingItemsReceipt(
        { resolvedOutstandingItemIds: ids, supersededOutstandingItemIds: ids },
        resolvedResult({ outstandingItemWarnings: { reasons, unresolvedIds: ids, unsupersededIds: ids } }),
        AROUND,
      ),
    );
    for (const list of ["resolvedOutstandingItemIds", "supersededOutstandingItemIds"]) {
      expect(Object.keys(receipt.unchanged[list]).sort()).toEqual([...codes, "other"].sort());
      expect(positionsOf(receipt.unchanged[list])).toEqual(range(200));
    }
    expect(receipt.unchanged.resolvedOutstandingItemIds.held_by_cleanup).toContain(6);
    expect(receipt.cleanupRequestIds).toHaveLength(3);
    expect(receipt).toMatchObject({ idRule: ID_RULE, server: SERVER });
    // What the bound holds beside: seven-digit counts, `true` for `false`, one more key, and one comma a code and the
    // narrower of the 200 positions.
    const spare = BATCH_RECEIPT_BOUNDS[RESOLVE].outstanding_items_resolved - sizeOf(receipt);
    const narrower = 10 * 2 + 90;
    expect(spare).toBe(3 * 6 + `,"cleanupRequestIdsOmitted":9999999`.length + 2 * (narrower + 12));
  });

  it("names the holding requests once, and counts those too wide or past three", () => {
    const holding = ["a", "b", "b", WIDE_ID, "c", "d"];
    const ids = holding.map((_, index) => `item-${index}`);
    const receipt = made(
      RESOLVE,
      toOutstandingItemsReceipt(
        { resolvedOutstandingItemIds: ids },
        resolvedResult({
          outstandingItemWarnings: {
            reasons: ids.map((id, index) => ({
              id,
              list: "resolvedOutstandingItemIds",
              code: "held_by_cleanup",
              requestId: holding[index],
            })),
          },
        }),
        AROUND,
      ),
    );
    expect(receipt).toMatchObject({ cleanupRequestIds: ["a", "b", "c"], cleanupRequestIdsOmitted: 2 });
    expect(receipt).not.toHaveProperty("idRule");
  });

  it("an id the store left without a reason is under `other`, never missing", () => {
    const receipt = made(
      RESOLVE,
      toOutstandingItemsReceipt(
        { resolvedOutstandingItemIds: ["moved", "unexplained", "again"] },
        resolvedResult({ resolvedOutstandingItemIds: ["moved"], alreadyAppliedIds: ["again"] }),
        AROUND,
      ),
    );
    expect(receipt).toMatchObject({
      resolved: 1,
      alreadyApplied: 1,
      unchanged: { resolvedOutstandingItemIds: { other: [1] } },
    });
  });

  it("counts what moved, places the rest, and says the same of the request sent again", async () => {
    const world = await opened();
    const source = world.seedSession("source", {
      completedAt: hours(0),
      workSummary: { ...EMPTY_SECTIONS, nextSteps: ["one", "two", "three", "four", "five"] },
    });
    const late = world.seedSession("late", {
      completedAt: hours(50),
      workSummary: { ...EMPTY_SECTIONS, nextSteps: ["later"] },
    });
    const gone = world.seedSession("void", {
      completedAt: hours(1),
      workSummary: { ...EMPTY_SECTIONS, nextSteps: ["void"] },
    });
    world.store.setSessionVoid({ sessionId: gone.id, voided: true, reason: "Synthetic." });
    const items = database(world)
      .prepare("SELECT id, source_session_id AS source FROM outstanding_items")
      .all() as any[];
    const of = (id: string) => items.filter((item) => item.source === id).map((item) => item.id as string);
    const [one, two, three, four, five] = of(source.id) as [string, string, string, string, string];
    const actor = world.seedSession("actor", {
      completedAt: hours(10),
      workSummary: { ...EMPTY_SECTIONS, nextSteps: ["next"] },
    });
    const args = {
      sessionId: actor.id,
      resolvedOutstandingItemIds: [WIDE_ID, one, of(gone.id)[0], two, of(late.id)[0], five],
      supersededOutstandingItemIds: [three, five, "short"],
    };
    const first = await call(world, RESOLVE, args);
    expect(first).toEqual({
      outcome: "outstanding_items_resolved",
      duplicate: false,
      resolved: 2,
      superseded: 1,
      alreadyApplied: 0,
      unchanged: {
        resolvedOutstandingItemIds: { not_found: [0], source_voided: [2], not_earlier: [4], both_lists: [5] },
        supersededOutstandingItemIds: { both_lists: [1], not_found: [2] },
      },
      idRule: ID_RULE,
      server: first.server,
    });
    // What an earlier call moved is counted apart; from the first replay on the answer is the same.
    const replay = await call(world, RESOLVE, args);
    expect(replay).toEqual({ ...first, resolved: 0, superseded: 0, alreadyApplied: 3 });
    expect(await call(world, RESOLVE, args)).toEqual(replay);
    // An imported id: the request holds it, so nothing of it is written.
    rename(world, [["UPDATE outstanding_items SET id = ? WHERE id = ?", wideName(7), four]]);
    const imported = await call(world, RESOLVE, { sessionId: actor.id, resolvedOutstandingItemIds: [wideName(7)] });
    expect(imported).toMatchObject({ resolved: 1, alreadyApplied: 0 });
    expect(imported).not.toHaveProperty("unchanged");
  });

  it("names a cleanup request that holds an item, and marks one whose id is too wide", async () => {
    const world = await opened();
    world.seedSession("source", {
      completedAt: hours(0),
      workSummary: { ...EMPTY_SECTIONS, nextSteps: ["one", "two"] },
    });
    const actor = world.seedSession("actor", { completedAt: hours(10) }).id;
    const request = world.store.requestOutstandingCleanup({ projectRoot: world.root });
    if (request.outcome !== "outstanding_cleanup_request_created") throw new Error(request.outcome);
    const items = world.store.listOutstandingItemIds({ limit: 10 });
    if (items.outcome !== "outstanding_item_ids") throw new Error(items.outcome);
    const args = { sessionId: actor, resolvedOutstandingItemIds: items.itemIds };
    const held = await call(world, RESOLVE, args);
    expect(held).toMatchObject({
      unchanged: { resolvedOutstandingItemIds: { held_by_cleanup: [0, 1] } },
      cleanupRequestIds: [request.request.id],
    });
    rename(world, [
      ["UPDATE outstanding_cleanup_requests SET id = ? WHERE id = ?", WIDE_ID, request.request.id],
      ["UPDATE outstanding_cleanup_request_items SET request_id = ? WHERE request_id = ?", WIDE_ID, request.request.id],
    ]);
    const wideHeld = await call(world, RESOLVE, args);
    expect(wideHeld).toMatchObject({ cleanupRequestIdsOmitted: 1 });
    expect(wideHeld).not.toHaveProperty("cleanupRequestIds");
  });

  it("each refusal has its own shape, and a Session that cannot close items says why", async () => {
    const input = { resolvedOutstandingItemIds: [WIDE_ID] };
    expect(made(RESOLVE, toOutstandingItemsReceipt(input, skipped, AROUND))).toEqual(SKIPPED_RECEIPT);
    // The schema holds every stored Session finalized, so the second code is made here only.
    for (const [code, written] of [
      ["session_not_finalized", "session_not_finalized"],
      [IMPORTED, "other"],
    ]) {
      expect(made(RESOLVE, toOutstandingItemsReceipt(input, { ...skipped, code }, AROUND))).toEqual({
        ...SKIPPED_RECEIPT,
        code: written,
      });
    }
    expect(made(RESOLVE, toOutstandingItemsReceipt(input, { outcome: "not_found" } as any, AROUND))).toEqual(
      NOT_FOUND_RECEIPT,
    );
    const world = await opened();
    const id = world.seedSession("actor").id;
    const args = { sessionId: id, ...input };
    expect(await call(world, RESOLVE, { ...args, sessionId: WIDE_ID })).toMatchObject({ outcome: "not_found" });
    world.store.setSessionVoid({ sessionId: id, voided: true, reason: "Synthetic." });
    expect(await call(world, RESOLVE, args)).toMatchObject({
      outcome: "skipped",
      projectStatus: "tracked",
      code: "session_voided",
    });
    world.store.setSessionVoid({ sessionId: id, voided: false });
    world.store.updateProject(world.projectId, { status: "paused" });
    const paused = await call(world, RESOLVE, args);
    expect(paused).toMatchObject({ outcome: "skipped", projectStatus: "paused" });
    expect(paused).not.toHaveProperty("code");
  });
});

describe(CLEANUP, () => {
  const EVIDENCE_CODES = [
    "not_found_or_other_project",
    "voided",
    "not_finalized",
    "not_completed",
    "not_later_than_source",
    "completed_in_future",
  ];
  const rejected = (overrides: Any) => ({ outcome: "rejected", ...overrides }) as any;
  const widest = () => {
    const items = times(100, (index) => wideName(index));
    const evidence = times(10, (index) => wideName(index));
    return {
      examinedItemIds: items,
      proposals: items.map((itemId) => ({
        itemId,
        status: "completed" as const,
        reason: IMPORTED,
        evidenceSessionIds: evidence,
      })),
    };
  };

  /** Two pending items in an open request, and three Sessions of which only the last can be evidence. */
  const requested = async () => {
    const world = await opened();
    const early = world.seedSession("early", { completedAt: hours(0) }).id;
    world.seedSession("source", {
      completedAt: hours(10),
      workSummary: { ...EMPTY_SECTIONS, nextSteps: ["one", "two"] },
    });
    const voided = world.seedSession("voided", { completedAt: hours(20) }).id;
    world.store.setSessionVoid({ sessionId: voided, voided: true, reason: "Synthetic." });
    const good = world.seedSession("good", { completedAt: hours(30) }).id;
    const request = world.store.requestOutstandingCleanup({ projectRoot: world.root });
    if (request.outcome !== "outstanding_cleanup_request_created") throw new Error(request.outcome);
    const items = world.store.listOutstandingItemIds({ limit: 10 });
    if (items.outcome !== "outstanding_item_ids") throw new Error(items.outcome);
    // Descending, so the order the store sorts them in is not the request's.
    const itemIds = [...items.itemIds].sort().reverse() as [string, string];
    const submit = (key: string, examinedItemIds: string[], evidence: Array<[item: string, ...sessions: string[]]>) =>
      call(world, CLEANUP, {
        requestId: request.request.id,
        idempotencyKey: key,
        examinedItemIds,
        proposals: evidence.map(([itemId, ...evidenceSessionIds]) => ({
          itemId,
          status: "completed",
          reason: IMPORTED.slice(0, 2_000),
          evidenceSessionIds,
        })),
      });
    return { world, early, voided, good, requestId: request.request.id, itemIds, submit };
  };

  it("writes 1,000 refused citations, each at its place, over every code", () => {
    const input = widest();
    const evidenceIssues = input.proposals
      .flatMap(({ itemId, evidenceSessionIds }, proposal) =>
        evidenceSessionIds.map((sessionId, cited) => ({
          itemId,
          sessionId,
          code: EVIDENCE_CODES[(proposal * 10 + cited) % 7] ?? IMPORTED,
        })),
      )
      .reverse();
    const receipt = made(
      CLEANUP,
      toCleanupProposalsReceipt(
        input,
        rejected({ reason: "invalid_evidence", itemIds: input.examinedItemIds, evidenceIssues }),
        AROUND,
      ),
    );
    expect(Object.keys(receipt.evidenceIssues).sort()).toEqual([...EVIDENCE_CODES, "other"].sort());
    expect(receipt.evidenceIssues.voided.slice(0, 2)).toEqual(["0.1", "0.8"]);
    expect(Object.values<string[]>(receipt.evidenceIssues).flat().sort()).toEqual(
      times(1_000, (index) => `${Math.floor(index / 10)}.${index % 10}`).sort(),
    );
    expect(receipt).toMatchObject({ reason: "invalid_evidence", idRule: ID_RULE });
  });

  it("names every refused item by its place in the list it was sent in", () => {
    const input = widest();
    for (const [reason, list] of [
      ["invalid_items", "examinedItemIds"],
      ["already_examined", "examinedItemIds"],
      ["stale_proposal", "proposals"],
    ] as const) {
      const all = made(
        CLEANUP,
        toCleanupProposalsReceipt(input, rejected({ reason, itemIds: [...input.examinedItemIds].reverse() }), AROUND),
      );
      expect(all, reason).toEqual({ outcome: "rejected", reason, positions: { [list]: range(100) }, server: SERVER });
    }
    for (const reason of ["invalid_proposals", "idempotency_conflict", "request_closed"]) {
      expect(made(CLEANUP, toCleanupProposalsReceipt(input, rejected({ reason, hint: IMPORTED }), AROUND))).toEqual({
        outcome: "rejected",
        reason,
        server: SERVER,
      });
    }
    expect(made(CLEANUP, toCleanupProposalsReceipt(input, rejected({ reason: IMPORTED }), AROUND)).reason).toBe(
      "other",
    );
  });

  it("refuses by position through the dispatcher, then applies, replays and closes", async () => {
    const { early, voided, good, itemIds, submit, world } = await requested();
    const [first, second] = itemIds;
    expect(await submit("a", [first, WIDE_ID], [])).toMatchObject({
      reason: "invalid_items",
      positions: { examinedItemIds: [1] },
    });
    const evidence = await submit("b", itemIds, [
      [first, good, voided],
      [second, WIDE_ID, early],
    ]);
    expect(evidence).toMatchObject({
      reason: "invalid_evidence",
      evidenceIssues: { voided: ["0.1"], not_found_or_other_project: ["1.0"], not_later_than_source: ["1.1"] },
      idRule: ID_RULE,
    });
    expect(await submit("c", itemIds, [[first, voided]])).not.toHaveProperty("idRule");
    const applied = await submit("d", [first], [[first, good]]);
    expect(applied).toEqual({
      outcome: "outstanding_cleanup_proposals_submitted",
      duplicate: false,
      request: { status: "pending", itemCount: 2, examinedCount: 1, proposalCount: 1 },
      examined: 1,
      proposals: 1,
      server: applied.server,
    });
    expect(await submit("d", [first], [[first, good]])).toEqual({ ...applied, duplicate: true });
    expect(await submit("d", [first], [])).toMatchObject({ reason: "idempotency_conflict" });
    expect(await submit("e", [second, first], [])).toMatchObject({
      reason: "already_examined",
      positions: { examinedItemIds: [1] },
    });
    database(world).prepare("UPDATE outstanding_items SET text = ? WHERE id = ?").run(IMPORTED, second);
    expect(await submit("f", [second], [[second, good]])).toMatchObject({
      reason: "stale_proposal",
      positions: { proposals: [0] },
    });
    expect(await submit("g", [second], [])).toMatchObject({ request: { status: "completed" }, proposals: 0 });
    expect(await submit("h", [second], [])).toMatchObject({ outcome: "rejected", reason: "request_closed" });
  });

  it("each refusal has its own shape", async () => {
    const input = { examinedItemIds: [], proposals: [] };
    expect(made(CLEANUP, toCleanupProposalsReceipt(input, skipped, AROUND))).toEqual(SKIPPED_RECEIPT);
    expect(
      made(CLEANUP, toCleanupProposalsReceipt(input, { outcome: "not_found", requestId: WIDE_ID }, AROUND)),
    ).toEqual(NOT_FOUND_RECEIPT);
    const submitted = {
      outcome: "outstanding_cleanup_proposals_submitted",
      duplicate: false,
      request: {
        id: WIDE_ID,
        projectName: IMPORTED,
        status: IMPORTED,
        itemCount: 1e12,
        examinedCount: 1e12,
        proposalCount: 1e12,
      },
      examinedItemIds: { length: 1e12 },
      proposalIds: { length: 1e12 },
    } as any;
    expect(made(CLEANUP, toCleanupProposalsReceipt(input, submitted, AROUND))).toEqual({
      outcome: "outstanding_cleanup_proposals_submitted",
      duplicate: false,
      request: { status: "other", itemCount: 9_999_999, examinedCount: 9_999_999, proposalCount: 9_999_999 },
      examined: 9_999_999,
      proposals: 9_999_999,
      server: SERVER,
    });
    const { world, itemIds, submit } = await requested();
    expect(
      await call(world, CLEANUP, {
        requestId: WIDE_ID,
        idempotencyKey: "k",
        examinedItemIds: itemIds,
        proposals: [],
      }),
    ).toMatchObject({ outcome: "not_found" });
    world.store.updateProject(world.projectId, { status: "paused" });
    expect(await submit("p", itemIds, [])).toMatchObject({ outcome: "skipped", projectStatus: "paused" });
  });
});

describe(VERDICTS, () => {
  const COUNTS = {
    itemCount: 9_999_999,
    appliedCount: 9_999_999,
    skippedCount: 9_999_999,
    openCount: 9_999_999,
    omittedCount: 9_999_999,
  };
  const submitted = (results: Any[], overrides: Any = {}) =>
    ({
      outcome: "agent_review_verdicts_submitted",
      duplicate: false,
      request: { id: WIDE_ID, projectName: IMPORTED, failureReason: IMPORTED, status: "processing", ...COUNTS },
      results,
      ...overrides,
    }) as any;
  const decisions = (ids: string[], reason = "Synthetic.") =>
    ids.map((itemId) => ({ itemKind: "decision" as const, itemId, seen: "s", verdict: "confirm" as const, reason }));

  /** Pending decisions of one Session in an open review request, by their text. */
  const requested = async (count: number) => {
    const world = await opened();
    world.seedSession("decided", {
      workSummary: {
        ...EMPTY_SECTIONS,
        decisions: times(count, (index) => ({ text: `decision ${index}`, origin: "agent_autonomous" })),
      },
    });
    const request = world.store.requestAgentReview({ projectRoot: world.root });
    if (request.outcome !== "agent_review_request") throw new Error(request.outcome);
    const page = world.store.getAgentReviewContext({ requestId: request.request.id });
    if (page.outcome !== "agent_review_context") throw new Error(page.outcome);
    const ids = page.items.map((item) => item.id);
    const seen = new Map(page.items.map((item) => [item.id, item.seen]));
    const submit = (key: string, verdicts: Any[], complete?: boolean) =>
      call(world, VERDICTS, {
        requestId: request.request.id,
        idempotencyKey: key,
        verdicts: verdicts.map((verdict) => ({ ...verdict, seen: seen.get(verdict.itemId) ?? "not-in-request" })),
        ...(complete === undefined ? {} : { complete }),
      });
    return { world, requestId: request.request.id, ids, submit };
  };

  it("writes every leaf at its widest: 50 verdicts over every outcome, 50 ids and 12 pages", () => {
    const ids = times(50, (index) => wideName(index));
    const outcomes = [...AGENT_REVIEW_RESULT_OUTCOMES, IMPORTED];
    const refusals = [...AGENT_REVIEW_KNOWLEDGE_OUTCOMES, IMPORTED];
    const results = ids.map((itemId, index) => ({
      itemKind: "decision",
      itemId,
      outcome: outcomes[index % outcomes.length],
      knowledgeId: `${FULL_ID.slice(2)}${10 + index}`,
      knowledgeOutcome: refusals[index % refusals.length],
      knowledgeReason: index % 2 ? "superseded_by_active" : IMPORTED,
      conventionWithdrawn: true,
    }));
    const slugs = times(12, (index) => `${"p".repeat(38)}${10 + index}`);
    const unresumable = { window: "agentReview.completionPages", examined: 9_999_999, limit: 9_999_999 };
    const completeness = { state: "pending", reason: "newer_version", projection: IMPORTED, unresumable };
    const reasons = [...AGENT_REVIEW_PAGE_REASONS, IMPORTED];
    const receipt = made(
      VERDICTS,
      toAgentReviewVerdictsReceipt(
        { verdicts: decisions(ids) },
        submitted(results, {
          redactions: EVERY_KIND,
          completion: {
            knowledgePages: slugs.map((slug) => ({ slug, title: IMPORTED, reasons })),
            total: 1e12,
            completeness,
          },
        }),
        AROUND,
      ),
    );
    expect(positionsOf(receipt.results)).toEqual(range(50));
    expect(Object.keys(receipt.results)).toHaveLength(7);
    expect(positionsOf(receipt.knowledgeOutcome)).toEqual(range(50));
    expect(receipt.knowledgeReason.superseded_by_active[0]).toBe(1);
    expect(receipt.warnings).toEqual({ convention_withdrawn: range(50) });
    expect(Object.keys(receipt.knowledgeIds)).toHaveLength(50);
    expect(receipt.knowledgeIds[7]).toBe(results[7]!.knowledgeId);
    expect(receipt.completion).toEqual({
      knowledgePages: {
        cites_reviewed_session: slugs,
        queued_for_update: slugs,
        sections_unreadable: slugs,
        other: slugs,
      },
      total: 9_999_999,
      morePagesWaiting: 9_999_999,
      completeness: { state: "pending", reason: "newer_version", unresumable },
    });
    expect(receipt).toMatchObject({ redactions: EVERY_KIND, idRule: ID_RULE });
  });

  it("counts a Knowledge id or a page that is too wide, and a code of data is never raw", () => {
    const receipt = made(
      VERDICTS,
      toAgentReviewVerdictsReceipt(
        { verdicts: decisions(["a", "b", "c"]) },
        submitted(
          [
            { itemKind: "decision", itemId: "a", outcome: "applied", knowledgeId: WIDE_ID },
            { itemKind: "decision", itemId: "b", outcome: "applied", knowledgeId: "k" },
          ],
          {
            request: { status: IMPORTED, ...COUNTS },
            completion: {
              knowledgePages: [
                { slug: IMPORTED, reasons: ["queued_for_update"] },
                { slug: "page", reasons: [] },
                { slug: "twice", reasons: [IMPORTED, "newer", "queued_for_update"] },
              ],
              total: null,
            },
          },
        ),
        AROUND,
      ),
    );
    expect(receipt).toMatchObject({
      request: { status: "other" },
      // The third has no stored result.
      results: { applied: [0, 1], other: [2] },
      knowledgeIds: { 1: "k" },
      knowledgeIdsOmitted: 1,
      completion: {
        knowledgePages: { other: ["page", "twice"], queued_for_update: ["twice"] },
        total: null,
        morePagesWaiting: 1,
      },
    });
    expect(receipt.knowledgeIds).not.toHaveProperty("0");
  });

  it("answers by the request's positions, and the same of a replay in another order", async () => {
    const { ids, submit } = await requested(3);
    const [first, second] = ids as [string, string];
    const promote = {
      itemKind: "decision",
      itemId: second,
      verdict: "promote",
      reason: `Seen with ${TOKEN}.`,
      knowledge: {
        title: "Synthetic pattern",
        body: `Uses ${TOKEN} twice: ${TOKEN}`,
        tags: ["a", "a ", TOKEN, `${TOKEN} `],
        appliesTo: ["src\\a.ts", "src/a.ts"],
      },
    };
    // Two ids that are stored as one masked text.
    const verdicts = [...decisions([TOKEN, first, `${TOKEN}b`]), promote];
    const answer = await submit("one", verdicts);
    expect(answer).toMatchObject({
      duplicate: false,
      request: { status: "processing", appliedCount: 2, openCount: 1 },
      results: { applied: [1, 3], not_in_request: [0, 2] },
      knowledgeIds: { 3: expect.any(String) },
      idRule: ID_RULE,
    });
    expect(answer.redactions.total).toBeGreaterThan(0);
    const { redactions: _counted, ...stored } = answer;
    expect(await submit("one", verdicts)).toEqual({ ...stored, duplicate: true });
    const reordered = await submit("one", [...verdicts].reverse());
    expect(reordered).toMatchObject({
      duplicate: true,
      results: { applied: [0, 2], not_in_request: [1, 3] },
      knowledgeIds: { 0: answer.knowledgeIds[3] },
    });
    expect(reordered).not.toHaveProperty("redactions");
  });

  it("sends the store's count of masked values, which a replay does not have", async () => {
    const { world, requestId, ids } = await requested(3);
    const [first, second, third] = ids as [string, string, string];
    const reason = ` Seen with ${TOKEN}. `;
    const verdicts = [
      { itemKind: "decision", itemId: first, verdict: "confirm", reason },
      { itemKind: "decision", itemId: TOKEN, verdict: "confirm", reason },
      {
        itemKind: "decision",
        itemId: second,
        verdict: "promote",
        reason,
        knowledge: {
          title: `Pattern ${TOKEN}`,
          body: `Body ${TOKEN}`,
          tags: [TOKEN, ` ${TOKEN}`],
          references: [`ref ${TOKEN}`],
          appliesTo: [`src\\${TOKEN}`, `src/${TOKEN}`],
        },
      },
      { itemKind: "decision", itemId: third, verdict: "reject", reason: "Plain." },
    ] as any;
    const input = asRead(world.store, { requestId, idempotencyKey: "masked", verdicts });
    const result = world.store.submitAgentReviewVerdicts(input);
    if (result.outcome !== "agent_review_verdicts_submitted") throw new Error(result.outcome);
    const { total, byKind } = result.redactions!;
    expect(total).toBeGreaterThan(6);
    const receipt = made(VERDICTS, toAgentReviewVerdictsReceipt(input, result, {}));
    expect(receipt.redactions).toEqual({
      total,
      byKind: Object.fromEntries(Object.entries(byKind).filter(([, masked]) => masked)),
    });
    const { redactions: _counted, ...stored } = receipt;
    const replay = world.store.submitAgentReviewVerdicts(input);
    expect(made(VERDICTS, toAgentReviewVerdictsReceipt(input, replay, {}))).toEqual({ ...stored, duplicate: true });
  });

  it("50 refused drafts and an import's texts stay within the bound", async () => {
    const { world, ids, submit } = await requested(20);
    const db = database(world);
    db.prepare("UPDATE projects SET name = ?").run(IMPORTED);
    const answer = await submit(
      "wide",
      decisions([...ids, ...times(30, (index) => wideName(index))], wide(2_000)),
      true,
    );
    expect(answer).toMatchObject({
      request: { status: "completed", appliedCount: 20 },
      results: { applied: range(20), not_in_request: range(50).slice(20) },
      completion: { knowledgePages: expect.any(Object) },
    });
    const page = [{ slug: IMPORTED, title: IMPORTED, reasons: [IMPORTED] }];
    db.prepare("UPDATE agent_review_requests SET completion_pages_json = ?, failure_reason = ?").run(
      JSON.stringify(page),
      IMPORTED,
    );
    const again = await submit(
      "wide",
      decisions([...ids, ...times(30, (index) => wideName(index))], wide(2_000)),
      true,
    );
    expect(again).toMatchObject({ duplicate: true, completion: { knowledgePages: {}, morePagesWaiting: 1 } });
  });

  it("each refusal has its own shape", async () => {
    const input = { verdicts: [] };
    expect(made(VERDICTS, toAgentReviewVerdictsReceipt(input, skipped, AROUND))).toEqual(SKIPPED_RECEIPT);
    expect(
      made(VERDICTS, toAgentReviewVerdictsReceipt(input, { outcome: "not_found", requestId: WIDE_ID }, AROUND)),
    ).toEqual(NOT_FOUND_RECEIPT);
    expect(
      made(VERDICTS, toAgentReviewVerdictsReceipt(input, { outcome: "rejected", reason: IMPORTED } as any, AROUND)),
    ).toEqual({ outcome: "rejected", reason: "other", server: SERVER });
    const completeness = { state: "pending" as const, projection: "session_paths", reason: "behind" as const };
    const behind = { outcome: "rejected", reason: "index_behind", requestId: WIDE_ID, completeness } as const;
    expect(made(VERDICTS, toAgentReviewVerdictsReceipt(input, behind, AROUND))).toEqual({
      outcome: "rejected",
      reason: "index_behind",
      completeness: { state: "pending", reason: "behind" },
      server: SERVER,
    });
    const { world, ids, submit } = await requested(2);
    expect(
      await call(world, VERDICTS, { requestId: WIDE_ID, idempotencyKey: "k", verdicts: decisions(ids) }),
    ).toMatchObject({ outcome: "not_found", idRule: ID_RULE });
    const done = await submit("k", [], true);
    expect(done).toMatchObject({ request: { status: "completed" }, completion: { knowledgePages: {} } });
    expect(done).not.toHaveProperty("results");
    expect(await submit("k", decisions(ids))).toMatchObject({ outcome: "rejected", reason: "idempotency_conflict" });
    expect(await submit("l", decisions(ids))).toMatchObject({ outcome: "rejected", reason: "request_not_open" });
    world.store.updateProject(world.projectId, { status: "paused" });
    expect(await submit("m", decisions(ids))).toMatchObject({ outcome: "skipped", projectStatus: "paused" });
  });
});

describe(CANDIDATES, () => {
  const overlap = (index: number) => ({
    relation: "possible_duplicate",
    type: "candidate",
    id: `${FULL_ID.slice(1)}${index}`,
    title: IMPORTED,
    status: "archived",
    score: 0.33,
  });
  const submitted = (candidates: Any[], overrides: Any = {}) =>
    ({
      outcome: "knowledge_candidates_submitted",
      request: { id: WIDE_ID, status: "processing", candidateCount: 9_999_999, failureReason: IMPORTED },
      candidates,
      completeness: { state: "complete" },
      ...overrides,
    }) as any;
  const stored = (overlaps: Any[], overrides: Any = {}) => ({
    id: FULL_ID,
    title: IMPORTED,
    body: IMPORTED,
    status: "proposed",
    overlaps,
    ...overrides,
  });
  const draft = (sourceSessionId: string, index = 0, overrides: Any = {}) => ({
    sourceSessionId,
    kind: "gotcha",
    title: `Orchard pump valve number ${index}`,
    body: "The orchard pump valve sticks after a frost.",
    rationale: "Synthetic.",
    ...overrides,
  });

  const requested = async () => {
    const world = await opened();
    const [source] = seedMany(world, 1) as [string];
    const request = world.store.requestKnowledgeCandidates(world.root);
    if (request.outcome !== "knowledge_candidate_request") throw new Error(request.outcome);
    const submit = (candidates: Any[], requestId = request.request.id) =>
      call(world, CANDIDATES, { requestId, candidates });
    return { world, source, requestId: request.request.id, submit };
  };

  it("writes 30 candidates with three overlaps each at their widest, and no title", () => {
    const receipt = made(
      CANDIDATES,
      toKnowledgeCandidatesReceipt(
        submitted(
          times(30, () => stored(times(3, overlap))),
          {
            redactions: EVERY_KIND,
            completeness: {
              state: "partial",
              reason: "scan_window",
              unresumable: { window: "candidates.overlap", examined: 9_999_999, limit: 9_999_999 },
            },
            next: {
              requestId: FULL_ID,
              sourceSessions: 9_999_999,
              remaining: { uncoveredSessions: 9_999_999, highValueSessions: 9_999_999 },
            },
          },
        ),
        AROUND,
      ),
    );
    expect(Object.keys(receipt.candidates).map(Number)).toEqual(range(30));
    const { title: _title, ...overlapped } = overlap(2);
    expect(receipt.candidates[29]).toEqual({
      id: FULL_ID,
      status: "proposed",
      overlaps: { 0: { ...overlapped, id: overlap(0).id }, 1: { ...overlapped, id: overlap(1).id }, 2: overlapped },
    });
    expect(receipt).toMatchObject({ duplicate: false, redactions: EVERY_KIND, completeness: { state: "partial" } });
    // The bound is this answer with both an id and its mark in each place, and the count of overlaps left out.
    const mark = `,"idOmitted":"too_wide"`.length;
    const spare = BATCH_RECEIPT_BOUNDS[CANDIDATES].knowledge_candidates_submitted - sizeOf(receipt);
    expect(spare).toBe(
      30 * 4 * mark +
        `,"requestIdOmitted":"too_wide"`.length +
        2 * `,"unreadable":["sourceSessionIds"]`.length +
        `,"unreadableRequests":9999999`.length +
        `,"overlapsOmitted":9999999`.length +
        90 * ("overlaps_archived".length - "possible_duplicate".length + 1) +
        // The bound also holds thirty skipped positions, which an answer with thirty stored candidates has none of.
        `,"skippedCandidates":{"skipped_source_voided":[]}`.length +
        30 * `29,`.length,
    );
  });

  it("marks an id too wide, counts overlaps past three, and never writes a code of data raw", () => {
    const receipt = made(
      CANDIDATES,
      toKnowledgeCandidatesReceipt(
        submitted(
          [
            stored(
              times(5, (index) => ({
                ...overlap(index),
                id: index === 0 ? WIDE_ID : "k",
                relation: IMPORTED,
                type: IMPORTED,
                status: IMPORTED,
                score: 0.123456789,
              })),
              { id: WIDE_ID, status: IMPORTED },
            ),
          ],
          {
            request: { status: IMPORTED, candidateCount: 1 },
            next: { requestId: WIDE_ID, sourceSessions: 1, remaining: { uncoveredSessions: 1, highValueSessions: 1 } },
          },
        ),
        AROUND,
      ),
    );
    expect(receipt).toMatchObject({
      request: { status: "other" },
      candidates: {
        0: {
          idOmitted: "too_wide",
          status: "other",
          overlaps: {
            0: { idOmitted: "too_wide", relation: "other", type: "other", status: "other", score: 0.12 },
            1: { id: "k" },
          },
        },
      },
      overlapsOmitted: 2,
      next: { requestIdOmitted: "too_wide" },
    });
    expect(receipt).not.toHaveProperty("completeness");
  });

  it("gives each stored candidate its position, and says the same of the request sent again", async () => {
    const { world, source, submit } = await requested();
    const known = world.store.recordKnowledge(
      {
        projectRoot: world.root,
        idempotencyKey: "known",
        kind: "gotcha",
        title: "Orchard pump valve number 1",
        body: "The orchard pump valve sticks after a frost.",
      },
      "agent",
    );
    if (known.outcome !== "knowledge_recorded") throw new Error(known.outcome);
    const args = [
      draft(source, 0, { title: "Greenhouse fan belt", body: `Loose belts squeal. ${TOKEN}` }),
      draft(source, 1),
    ];
    const first = await submit(args);
    expect(first).toMatchObject({
      outcome: "knowledge_candidates_submitted",
      duplicate: false,
      request: { status: "completed", candidateCount: 2 },
      candidates: {
        0: { status: "proposed" },
        1: { overlaps: { 0: { relation: "possible_duplicate", type: "knowledge", id: known.knowledge.id } } },
      },
      redactions: { total: 1 },
    });
    const titles = database(world).prepare("SELECT title FROM knowledge_candidates WHERE id = ?");
    expect(titles.get(first.candidates[0].id)).toEqual({ title: "Greenhouse fan belt" });
    expect(await submit(args)).toEqual({ ...first, duplicate: true });

    // An import brings a wide id for a candidate and a wide title for what it overlaps.
    rename(world, [
      ["UPDATE knowledge_candidates SET id = ? WHERE id = ?", WIDE_ID, first.candidates[0].id],
      ["UPDATE knowledge SET title = ? WHERE id = ?", IMPORTED, known.knowledge.id],
    ]);
    const imported = await submit(args);
    expect(imported.candidates[0]).toEqual({ idOmitted: "too_wide", status: "proposed" });
    expect(imported.candidates[1]).toEqual(first.candidates[1]);
  });

  it("each refusal has its own shape, and names every candidate of another source", async () => {
    expect(made(CANDIDATES, toKnowledgeCandidatesReceipt(skipped, AROUND))).toEqual(SKIPPED_RECEIPT);
    expect(
      made(
        CANDIDATES,
        toKnowledgeCandidatesReceipt({ outcome: "not_found", requestId: WIDE_ID, reason: IMPORTED }, AROUND),
      ),
    ).toEqual(NOT_FOUND_RECEIPT);
    const invalid = (code: string) =>
      made(
        CANDIDATES,
        toKnowledgeCandidatesReceipt(
          { outcome: "invalid_candidates", reason: IMPORTED, code, candidateIndexes: range(30) } as any,
          AROUND,
        ),
      );
    expect(invalid("source_not_in_request")).toMatchObject({
      candidates: { source_not_in_request: range(30) },
      idRule: ID_RULE,
    });
    expect(invalid(IMPORTED)).toEqual({
      outcome: "invalid_candidates",
      candidates: { other: range(30) },
      server: SERVER,
    });
    const { world, source, submit } = await requested();
    expect(await submit([draft(source)], WIDE_ID)).toMatchObject({ outcome: "not_found", idRule: ID_RULE });
    expect(await submit([draft(source), draft(WIDE_ID, 1), draft(source, 2), draft("short", 3)])).toMatchObject({
      outcome: "invalid_candidates",
      candidates: { source_not_in_request: [1, 3] },
      idRule: ID_RULE,
    });
    const list = database(world).prepare("UPDATE knowledge_candidate_requests SET source_session_ids_json = ?");
    list.run("{");
    expect(await submit([draft(source)])).toMatchObject({
      outcome: "stored_value_unreadable",
      field: "sourceSessionIds",
    });
    list.run(JSON.stringify([source]));
    expect(await submit([])).toMatchObject({
      outcome: "knowledge_candidates_submitted",
      request: { candidateCount: 0 },
    });
    expect(await submit([draft(source)])).toEqual({
      outcome: "request_not_open",
      request: { status: "completed" },
      server: expect.any(Object),
    });
    world.store.updateProject(world.projectId, { status: "ignored" });
    expect(await submit([])).toMatchObject({ outcome: "skipped", projectStatus: "ignored" });
  });
});

describe(BACKFILL, () => {
  it("puts every place under one code, and says what each updated Session's result said", async () => {
    const world = await opened();
    const [done, secret, timed, started] = seedMany(world, 4, (index) => ({
      changedFiles: [],
      verification: { status: index === 3 ? "in_progress" : "not_run" },
      ...(index === 3 ? { completedAt: undefined } : {}),
    }));
    const paused = world.folder();
    const other = world.store.addProject("paused", paused);
    world.store.updateProject(other.id, { status: "tracked" });
    const held = world.store.finalizeSession({
      projectRoot: paused,
      idempotencyKey: "held",
      title: "held",
      summary: "Synthetic.",
    });
    if (held.outcome !== "finalized") throw new Error(held.outcome);
    world.store.updateProject(other.id, { status: "paused" });
    const updates = [
      { sessionId: done!, verification: { status: "passed" as const } },
      { sessionId: done!, verification: { status: "failed" as const } },
      { sessionId: "no-such-session" },
      { sessionId: held.session.id },
      { sessionId: timed!, startedAt: hours(10) },
      {
        sessionId: secret!,
        verification: { status: "passed" as const, summary: `<private> sk-${"a".repeat(40)}` },
        changedFiles: ["src/a.ts"],
      },
      { sessionId: started!, verification: { status: "passed" as const }, completedAt: hours(20) },
    ];
    const answer = await world.call(BACKFILL, { updates });
    within(BACKFILL, answer);
    accounts(answer.json as Any, updates.length);
    expect(answer.json).toMatchObject({
      failures: { duplicate_session: [1], not_found: [2] },
      skipped: { paused: [3] },
      timestampWarnings: { started_after_completed: [4] },
      gitOmitted: { backfill: [6] },
      privateTagWarnings: { unclosed: [5] },
      changedFileChangesFollowUp: { change_status_missing: [5] },
      redactions: { total: 1 },
    });
    expect(JSON.stringify(answer.json)).not.toContain("sk-");
  });

  it("gives each refusal the code of where it arises, not of its sentence", async () => {
    const world = await opened();
    const ids = seedMany(world, 5, () => ({ changedFiles: [], verification: { status: "not_run" } }));
    const write = world.store.updateSessionMetadata.bind(world.store);
    vi.spyOn(world.store, "updateSessionMetadata").mockImplementation((input, observed) => {
      // A failure of no known class whose sentence reads like a path refusal.
      if (input.sessionId === ids[4]) throw new Error("Changed file path must remain inside the tracked project root");
      return write(input, observed);
    });
    const updates = [
      { sessionId: ids[0]!, changedFiles: ["../outside.txt"] },
      { sessionId: ids[1]!, changedFiles: ["  "] },
      { sessionId: ids[2]!, changedFiles: ["."] },
      { sessionId: ids[3]!, git: { commitSha: "abcdef12" } },
      { sessionId: ids[4]! },
    ];
    const answer = await world.call(BACKFILL, { updates });
    accounts(answer.json as Any, updates.length);
    expect(answer.json.failures).toEqual({ invalid_path: [0, 1, 2], commit_unconfirmed: [3], failed: [4] });
    // The store's result, which REST answers with, keeps the sentences.
    const stored = world.store.applyMetadataBackfill({ updates: [{ ...updates[0]!, changedFilesMode: "replace" }] });
    expect(stored).toMatchObject({ failures: [{ code: "invalid_path", reason: expect.stringContaining("inside") }] });
  });

  it("says a rename with no previous path is an invalid path", async () => {
    const world = await opened();
    const [id] = seedMany(world, 1, () => ({ changedFiles: [], verification: { status: "not_run" } }));
    const result = world.store.applyMetadataBackfill({
      updates: [
        {
          sessionId: id!,
          changedFilesMode: "replace",
          changedFileChanges: [{ path: "src/b.ts", status: "renamed" }],
        },
      ],
    });
    expect(result).toMatchObject({ failures: [{ code: "invalid_path" }] });
  });

  it("stays within one answer for 100 updates of the widest ids, and answers a resend alike", async () => {
    const world = await opened();
    const updates = times(100, (index) => update(wideName(index)));
    const first = await call(world, BACKFILL, { updates });
    accounts(first, 100);
    expect(await call(world, BACKFILL, { updates })).toEqual(first);
  });

  it("stays within one answer for 100 written Sessions, counting what is left of the request", async () => {
    const world = await opened();
    const ids = seedMany(world, 100, () => ({
      summary: wide(2_000),
      changedFiles: [],
      verification: { status: "not_run" },
    }));
    const request = backfillRequest(world);
    const updates = ids.map((sessionId) => ({
      sessionId,
      verification: { status: "not_run" as const, summary: `<private> ${plain(10)}` },
    }));
    const answer = await world.call(BACKFILL, { requestId: request.id, updates });
    within(BACKFILL, answer);
    accounts(answer.json as Any, 100);
    expect(answer.json).toMatchObject({
      updated: 100,
      request: { id: request.id, status: "processing" },
      remaining: 100,
      remainingReadWith: "work_get_metadata_backfill_context",
    });
    expect(positionsOf(answer.json.privateTagWarnings as Any as Record<string, number[]>)).toHaveLength(100);

    // Nobody can count what is left of a list nobody can read.
    database(world)
      .prepare("UPDATE metadata_backfill_requests SET source_session_ids_json = '{' WHERE id = ?")
      .run(request.id);
    const uncounted = await world.call(BACKFILL, { requestId: request.id, updates: updates.slice(0, 1) });
    within(BACKFILL, uncounted);
    expect(uncounted.json.request).toMatchObject({ status: "processing", unreadable: ["sourceSessionIds"] });
    expect(uncounted.json).not.toHaveProperty("remaining");
    expect(uncounted.json).not.toHaveProperty("remainingReadWith");
  });

  it("skips the whole call of a request whose project was paused", async () => {
    const world = await opened();
    const ids = seedMany(world, 1, () => ({ changedFiles: [], verification: { status: "not_run" } }));
    const asked = world.store.requestMetadataBackfill({ projectId: world.projectId });
    if (asked.outcome !== "metadata_backfill_request") throw new Error(asked.outcome);
    world.store.updateProject(world.projectId, { status: "paused" });
    const answer = await world.call(BACKFILL, {
      requestId: asked.request.id,
      updates: [{ sessionId: ids[0]!, changedFiles: ["src/a.ts"] }],
    });
    within(BACKFILL, answer);
    expect(answer.json).toMatchObject({ outcome: "skipped", projectStatus: "paused" });
  });

  it("names a skip by the store's cause, else by the project's status", async () => {
    const world = await opened();
    const [voided, kept] = seedMany(world, 2, () => ({ changedFiles: [], verification: { status: "not_run" } }));
    world.store.setSessionVoid({ sessionId: voided!, voided: true, reason: "Synthetic." });
    // A voided Session is not refused here: a metadata update writes it, so session_voided does not reach a batch.
    const written = await call(world, BACKFILL, { updates: [update(voided!)] });
    expect(written).toMatchObject({ updated: 1, notes: { items: [{ code: "voided" }] } });
    expect(written.skipped).toBeUndefined();
    const observe = world.store.observeMetadataBackfill.bind(world.store);
    const moved = world.folder();
    vi.spyOn(world.store, "observeMetadataBackfill").mockImplementation((input) => {
      const observed = observe(input);
      world.store.updateProjectLocation(world.projectId, moved, true);
      return observed;
    });
    const changed = await call(world, BACKFILL, { updates: [update(kept!)] });
    expect(changed).toMatchObject({ updated: 0, skipped: { project_changed: [0] } });
  });

  it("has every key of a notice written from, restated or unreachable", () => {
    const reachable = Object.entries(NOTICE_KEYS).flatMap(([key, use]) => (use === "unreachable" ? [] : [key]));
    expect(reachable).not.toContain("knowledgeWarningItems");
    const parsed = metadataBackfillApplyInputSchema.parse({
      updates: [{ sessionId: "s", appliedKnowledgeIds: ["k"], contradictedKnowledgeIds: ["k"] }],
    });
    expect(Object.keys(parsed.updates[0]!)).not.toContain("appliedKnowledgeIds");
    expect(Object.keys(parsed.updates[0]!)).not.toContain("contradictedKnowledgeIds");
  });

  it("has a shape for a cancelled request", async () => {
    const world = await opened();
    history(world);
    const request = backfillRequest(world);
    world.store.cancelMetadataBackfillRequest(request.id);
    const answer = await world.call(BACKFILL, { requestId: request.id, updates: [update("s")] });
    within(BACKFILL, answer);
    expect(Object.keys(answer.json).sort()).toEqual(["outcome", "request", "server"]);
    expect(answer.json.request).toMatchObject({ id: request.id, status: "cancelled" });
  });

  it("answers a request that is not there as the other request tools do", async () => {
    const world = await opened();
    const [kept] = seedMany(world, 1, () => ({ changedFiles: [], verification: { status: "not_run" } }));
    const answer = await world.call(BACKFILL, { requestId: WIDE_ID, updates: [update(kept!)] });
    within(BACKFILL, answer);
    expect(answer.json).toMatchObject({ outcome: "not_found", idRule: ID_RULE });
    expect(answer.json).toEqual((await world.call("work_cancel_metadata_backfill", { requestId: WIDE_ID })).json);
  });
});

const handoff = (title: string, lines = "Status: complete\nRecorded date: 2026-09-14", body = "Synthetic work.") =>
  `# ${title}\n\n${lines}\n\n## Summary\n${body}\n`;
const HANDOFF_DIR = ".openspec/handoffs";

/** Writes handoff files and returns their `sourcePaths`. */
function files(world: World, contents: Record<string, string>): string[] {
  mkdirSync(join(world.root, HANDOFF_DIR), { recursive: true });
  return Object.entries(contents).map(([name, content]) => {
    writeFileSync(join(world.root, HANDOFF_DIR, name), content, "utf8");
    return `${HANDOFF_DIR}/${name}`;
  });
}

/** R4: each place of `sourcePaths` is counted as imported or under exactly one code. */
const places = (json: Any, sent: number) => {
  const named = positionsOf(json.skipped, json.failures);
  expect(new Set(named).size).toBe(named.length);
  expect(named.every((place) => place >= 0 && place < sent)).toBe(true);
  expect(named.length + json.imported).toBe(sent);
  expect(json.selected).toBe(sent);
};

describe(HANDOFF_IMPORT, () => {
  it("has a code for every reason a file is left out for", () => {
    expect([...HANDOFF_SKIP_CODES].sort()).toEqual([
      "already_imported",
      "blocked",
      "changed_since_import",
      "excluded_by_user",
      "invalid_date",
      "no_explicit_completion",
      "not_regular_file",
      "pending",
      "planning_only",
      "record_deleted",
      "unreadable",
    ]);
  });

  it("puts every place under one code, and merges the places of one file", async () => {
    const world = await opened();
    const paths = files(world, {
      "fresh.md": handoff("Fresh"),
      "blocked.md": handoff("Blocked", "Status: blocked"),
      "pending.md": handoff("Pending", "Status: pending"),
      "planning.md": handoff("Planning", "Status: planning-only"),
      "open.md": handoff("Open", "Recorded date: 2026-09-14"),
      "undated.md": handoff("Undated", "Status: complete\nRecorded date: 2026-02-30"),
      "excluded.md": handoff("Excluded"),
      "old.md": handoff("Old"),
      "changed.md": handoff("Changed"),
      "large.md": handoff("Large", "Status: complete", "x".repeat(4 * 1024 * 1024)),
      "refused.md": handoff("Refused"),
    });
    const first = await call(world, HANDOFF_IMPORT, { projectRoot: world.root, sourcePaths: paths.slice(7, 9) });
    expect(first).toMatchObject({ imported: 2 });
    files(world, { "changed.md": handoff("Changed", undefined, "Other synthetic work.") });
    database(world).exec(`CREATE TRIGGER refuse BEFORE INSERT ON work_events
      WHEN (SELECT title FROM sessions WHERE id = NEW.session_id) = 'Refused'
      BEGIN SELECT RAISE(ABORT, 'Synthetic refusal.'); END`);

    const missing = `${HANDOFF_DIR}/missing.md`;
    const sourcePaths = [...paths, `./${paths[0]}`, "../outside.md", "../outside.md", missing, missing];
    const args = { projectRoot: world.root, excludePaths: [paths[6]!], sourcePaths };
    const answer = await call(world, HANDOFF_IMPORT, args);

    places(answer, sourcePaths.length);
    expect(answer).toMatchObject({ imported: 2 });
    expect(answer.sessionIds).toHaveLength(1);
    expect(answer.skipped).toEqual({
      blocked: [1],
      pending: [2],
      planning_only: [3],
      no_explicit_completion: [4],
      invalid_date: [5],
      excluded_by_user: [6],
      already_imported: [7],
      changed_since_import: [8],
      unreadable: [9],
    });
    expect(answer.existingSessionIds.sort()).toEqual([...first.sessionIds].sort());
    expect(answer.failures).toEqual({ not_found: [12, 13, 14, 15], failed: [10] });
  });

  it("names the first 100 Sessions of 500 files and counts the rest, then and on resends", async () => {
    const world = await opened();
    const sourcePaths = files(
      world,
      Object.fromEntries(times(500, (index) => [`handoff-${index}.md`, handoff(`Synthetic ${index}`)])),
    );
    const args = { projectRoot: world.root, maxFiles: 500, sourcePaths };
    const answer = await call(world, HANDOFF_IMPORT, args);
    places(answer, 500);
    expect(answer).toMatchObject({ imported: 500, sessionIdsOmitted: 400 });
    expect(answer.sessionIds).toHaveLength(100);

    const again = await call(world, HANDOFF_IMPORT, args);
    places(again, 500);
    expect(again).toMatchObject({ imported: 0, existingSessionIdsOmitted: 400 });
    expect(again.skipped).toEqual({ already_imported: range(500) });
    expect(await call(world, HANDOFF_IMPORT, args)).toEqual(again);
  });

  it("lists 500 places that name one file, and 500 paths the project does not hold", async () => {
    const world = await opened();
    const [blocked] = files(world, { "blocked.md": handoff("Blocked", "Status: blocked") });
    const same = await call(world, HANDOFF_IMPORT, {
      projectRoot: world.root,
      sourcePaths: times(500, () => blocked!),
    });
    places(same, 500);
    expect(same.skipped).toEqual({ blocked: range(500) });

    const outside = await call(world, HANDOFF_IMPORT, {
      projectRoot: world.root,
      sourcePaths: times(500, (index) => `../${plain(900)}-${index}.md`),
    });
    places(outside, 500);
    expect(outside.failures).toEqual({ not_found: range(500) });
  });

  it("stays within one answer with every list full, and leaves out ids it cannot hold", () => {
    const session = (index: number) => ({ id: index === 0 ? WIDE_ID : `${index}`.padStart(64, "s") });
    const result = {
      outcome: "imported",
      selectedCount: 500,
      imported: times(500, session),
      skipped: times(500, (index) => ({ reason: "no_explicit_completion", existingSessionId: session(index).id })),
      failures: times(500, () => ({ reason: "source_not_found", detail: IMPORTED })),
      positions: {
        imported: times(500, () => [499]),
        skipped: times(500, () => [499]),
        failures: times(500, () => [499]),
      },
    } as any;
    const receipt = made(HANDOFF_IMPORT, toHandoffImportReceipt(result, AROUND));
    expect(receipt.sessionIds).toHaveLength(100);
    expect(receipt).toMatchObject({ sessionIdsOmitted: 400, existingSessionIdsOmitted: 400 });
    expect(sizeOf(receipt.sessionIds)).toBeLessThan(sizeOf(result.imported));
  });

  it("answers a project that is not tracked with the skipped shape", async () => {
    const world = await opened();
    world.store.updateProject(world.projectId, { status: "paused" });
    const answer = await call(world, HANDOFF_IMPORT, { projectRoot: world.root, sourcePaths: ["a.md"] });
    expect(answer.outcome).toBe("skipped");
  });
});

describe("measured", () => {
  it("prints the largest answer of each outcome", () => {
    console.info(`Batch receipt sizes (characters): ${JSON.stringify(Object.fromEntries(largest))}`);
    expect([...largest.keys()].sort()).toEqual(
      Object.entries(BATCH_RECEIPT_BOUNDS)
        .flatMap(([operation, outcomes]) => Object.keys(outcomes).map((outcome) => `${operation} ${outcome}`))
        .sort(),
    );
  });
});
