import { appendFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionSideEffects } from "../../packages/core/src/index.js";
import {
  FINALIZE_RECEIPT_BOUNDS,
  FINALIZE_RECEIPT_BUDGET,
  toFinalizeReceipt,
} from "../../apps/mcp/src/finalize-receipt.js";
import { sessionTextResult } from "../../apps/mcp/src/result.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// The finalize receipt's one limit: max(T, S) ≤ 2,000 for every receipt the tool can return, T the text block and S
// the JSON text of structuredContent, both in UTF-16 code units. The proof has two halves, and each is tested here:
//   (1) arithmetic over the receipt's shape table: bound(fixed part of every outcome) + the structuredContent extras
//       ≤ the limit, with room left for pointers;
//   (2) the exit never writes outside the table and fills the lists only from what is left, whatever the values are:
//       values no schema would let through (2,000,000 characters, every one a six-character escape) still give a
//       receipt within the limit, in the function and through the real MCP exit.
// T, S and T + S of every case are written to FINALIZE_RECEIPT_MEASURES when it names a file.

type Result = Parameters<typeof toFinalizeReceipt>[1];
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Every string as wide as a stored or imported value can be, each character the widest JSON escape. */
const WIDE = "\u0001".repeat(2_000_000);
const UUID = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
/** The widest write revision: the database hash (8 hexadecimal digits), a dot and the largest safe integer. */
const WIDEST_REVISION = `ffffffff.${Number.MAX_SAFE_INTEGER}`;
/** An external session id as long as the longest one in real data (91 characters), also what an import can store as an id. */
const EXTERNAL_SESSION_ID = `session:${"0123456789abcdef".repeat(5)}`.padEnd(91, "-");
/** The unknown id of a request (a query input): nothing of it may come back. */
const UNKNOWN_ID = "unknown-query-id-0123456789-0123456789-0123456789-0123456789";

/** The widest record a key question can offer, but for its key. */
const CANDIDATE = {
  sessionId: WIDE,
  title: "\u0002".repeat(300),
  summary: "\u0002".repeat(200),
  completedAt: "2026-09-01T00:00:00.000Z",
  inProgress: true,
  madeHere: true,
  checkout: `linked:${WIDE}`,
};

function measure(name: string, response: { content: Array<{ text: string }>; structuredContent?: unknown }) {
  const T = response.content.reduce((sum, item) => sum + item.text.length, 0);
  const S = response.structuredContent === undefined ? 0 : JSON.stringify(response.structuredContent).length;
  const measured = { case: name, T, S, sum: T + S, max: Math.max(T, S) };
  if (process.env.FINALIZE_RECEIPT_MEASURES) {
    appendFileSync(process.env.FINALIZE_RECEIPT_MEASURES, `${JSON.stringify(measured)}\n`);
  }
  return measured;
}

/** Both forms of one receipt: within the limit each, and structuredContent holds everything the text holds. */
function holds(name: string, receipt: unknown) {
  const response = sessionTextResult(receipt);
  const measured = measure(name, response);
  expect(measured.max, `${name}: T ${measured.T}, S ${measured.S}`).toBeLessThanOrEqual(FINALIZE_RECEIPT_BUDGET);
  const text = JSON.parse(response.content[0]!.text) as Record<string, unknown>;
  expect(response.structuredContent, `${name}: structuredContent holds the text's receipt`).toMatchObject(text);
  const extra = Object.keys(response.structuredContent).filter((key) => !(key in text));
  expect(
    extra.filter((key) => !["sessionId", "executionStatus", "changedFilesCount", "verification"].includes(key)),
  ).toEqual([]);
  return { text, measured };
}

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: UUID(1),
    projectId: UUID(2),
    completedAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:01:00.000Z",
    createdAt: "2026-09-01T00:00:00.000Z",
    startedAt: "2026-08-31T23:00:00.000Z",
    title: WIDE,
    summary: WIDE,
    workSummary: { decisions: Array(20).fill(WIDE) },
    changedFiles: ["a.ts", "b.ts"],
    verification: { status: "in_progress", summary: WIDE },
    commitSha: "a".repeat(64),
    checkout: "linked:x",
    gitBranch: WIDE,
    voided: { at: "2026-09-01T00:02:00.000Z", reason: WIDE },
    executionStatus: "completed",
    writeRevision: WIDEST_REVISION,
    ...overrides,
  };
}

const related = (count: number, from: number) => ({
  items: Array.from({ length: count }, (_, index) => ({
    id: UUID(from + index),
    sourceSessionId: UUID(from + 500 + index),
    sourceSessionTitle: WIDE,
    sourceSessionCompletedAt: "2026-09-01T00:00:00.000Z",
    text: WIDE,
    possiblyDone: true,
    possibleDuplicateOf: index,
  })),
  total: count,
  omitted: 7,
  completeness: { state: "partial" },
  hint: WIDE,
});

/** A finalized result with every part present and every value as wide as it can be made. */
function everything(overrides: Record<string, unknown> = {}): Result {
  return {
    outcome: "finalized",
    duplicate: true,
    position: "linked",
    elsewhere: true,
    gitOmitted: "multiple_worktrees",
    session: session(),
    startedAtSource: "server_observed",
    redactions: { total: 9_999_999_999, byKind: { [WIDE]: 1 } },
    verificationFollowUp: { required: true, sessionId: WIDE, message: WIDE },
    changedFilesFollowUp: { required: true, sessionId: WIDE, message: WIDE },
    changedFileChangesFollowUp: {
      required: true,
      sessionId: WIDE,
      missingPaths: Array(20).fill(WIDE),
      missingCount: 1e12,
      message: WIDE,
    },
    changedFileChangesSource: { serverObservedGit: 1e12 },
    baselineChangedFiles: { excluded: 1e12, reattributed: 1e12 },
    workSummaryFollowUp: { required: true, sessionId: WIDE, message: WIDE },
    referenceWarnings: [
      ...Array.from({ length: 21 }, () => ({ id: WIDE, list: "relatedSessionIds", code: "removed_by_person" })),
      ...Array.from({ length: 60 }, () => ({ id: WIDE, list: "appliedKnowledgeIds", code: "not_saved" })),
    ],
    knowledgeFeedback: { applied: 1e12, contradicted: 1e12 },
    unreportedKnowledge: {
      items: Array.from({ length: 50 }, (_, index) => ({ id: UUID(900 + index), title: WIDE })),
      total: 500,
    },
    timestampWarnings: Array(5).fill(WIDE),
    timestampWarningCodes: Array(5).fill("started_after_completed"),
    knowledgePagesAcknowledged: Array(50).fill(WIDE),
    knowledgePageMaintenanceHint: WIDE,
    resolvedOutstandingItemIds: Array(200).fill(WIDE),
    supersededOutstandingItemIds: Array(200).fill(WIDE),
    relatedOutstandingItems: related(5, 100),
    continuedOutstandingItems: related(10, 200),
    knowledgeToReview: Array.from({ length: 50 }, (_, index) => ({
      id: UUID(300 + index),
      title: WIDE,
      path: WIDE,
      appliesTo: WIDE,
    })),
    knowledgeToReviewTotal: 1e12,
    knowledgeToReviewTruncated: true,
    outstandingItemWarnings: {
      unresolvedIds: Array(400).fill(WIDE),
      unsupersededIds: Array(400).fill(WIDE),
      message: WIDE,
      reasons: Array.from({ length: 400 }, (_, index) => ({
        id: index % 2 ? WIDE : UUID(400 + index),
        list: "supersededOutstandingItemIds",
        code: "held_by_cleanup",
        requestId: UUID(800 + index),
      })),
      hint: WIDE,
    },
    nextStepsRewrite: { notNeededIds: Array(200).fill(WIDE), message: WIDE },
    privateTagWarnings: { fields: Array(50).fill(WIDE), unclosed: 1e12, stray: 1e12, message: WIDE },
    nextStepsWarnings: {
      items: Array.from({ length: 50 }, (_, index) => ({ index, category: "unverified_platform" })),
      message: WIDE,
    },
    verificationGapsHint: WIDE,
    conventionsWithdrawn: Array.from({ length: 4 }, (_, index) => UUID(30 + index)),
    conventionsStillWithdrawn: [UUID(40)],
    replaced: Array.from({ length: 8 }, () => ({ field: "workSummary.verification" })),
    decisionsUnsaid: [18],
    originUnsaid: Array.from({ length: 10 }, (_, index) => index),
    placesAllChanged: Array.from({ length: 8 }, (_, index) => 10 + index),
    ...overrides,
  } as unknown as Result;
}

const NO_NOTES = { replaced: undefined, conventionsWithdrawn: undefined, conventionsStillWithdrawn: undefined };

const SERVER = {
  restartRequired: false,
  monitoringAvailable: false,
  updateAvailable: false,
  launcher: { version: 9_999_999, restartRequired: false },
};

describe("the finalize receipt is within its limit for every value (max(T, S) ≤ 2,000)", () => {
  it("(1) the shape table: the fixed part of every outcome, and the extras of structuredContent, fit", () => {
    const { fixed, structuredExtra, questions, item } = FINALIZE_RECEIPT_BOUNDS;
    // The numbers are the formula's, read off the table the exit writes through; pinned so a wider table is seen.
    expect({ fixed, structuredExtra, questions, item }).toMatchInlineSnapshot(`
      {
        "fixed": {
          "finalized": 1716,
          "idempotency_conflict": 449,
          "private_selection_rejected": 365,
          "rejected": 261,
          "skipped": 253,
        },
        "item": {
          "candidates": 390,
          "continued": 208,
          "knowledgeToReview": 73,
          "nextStepsFlags": 50,
          "notes": 568,
          "originUnsaid": 92,
          "placesAllChanged": 92,
          "related": 208,
          "replaced": 36,
          "timestampWarnings": 34,
          "unreportedKnowledge": 73,
          "unresolved": 301,
        },
        "questions": 64,
        "structuredExtra": 177,
      }
    `);
    for (const [outcome, bound] of Object.entries(fixed)) {
      expect(bound + (outcome === "finalized" ? structuredExtra : 0), outcome).toBeLessThanOrEqual(
        FINALIZE_RECEIPT_BUDGET,
      );
    }
    // The user's floor: the fixed part of a finalized receipt plus what structuredContent adds stays within 1,900, so
    // the worst receipt keeps at least 100 characters for a pointer or the frame of a list.
    expect(fixed.finalized + structuredExtra).toBeLessThanOrEqual(1_900);
    // The two questions say that they were left out from those 100, so the widest receipt says it too.
    expect(fixed.finalized + structuredExtra + questions).toBeLessThanOrEqual(FINALIZE_RECEIPT_BUDGET);
  });

  it.each([[["changedFiles"]], [["verification"]], [["verification", "changedFiles"]]])(
    "(1b) what nobody can read (%j) is named in no more characters than saying it takes, and is not said to differ",
    (unreadable) => {
      const answer = (damaged: object) =>
        holds(
          JSON.stringify(damaged),
          toFinalizeReceipt(
            { changedFiles: ["a.ts"] },
            everything({ session: session({ verification: { status: "passed", gaps: ["x"] }, ...damaged }) }),
            { server: SERVER },
          ),
        );
      const intact = answer({});
      const damaged = answer({
        unreadable,
        ...(unreadable.includes("changedFiles") ? { changedFiles: [] } : {}),
        ...(unreadable.includes("verification") ? { verification: undefined } : {}),
      });
      expect(intact.text.session).toMatchObject({ verificationStatus: "passed", changedFilesDiffer: true });
      expect(damaged.text.session).toMatchObject({ unreadable });
      const said = Object.keys(damaged.text.session as object);
      expect(said.includes("changedFilesCount") || said.includes("changedFilesDiffer")).toBe(
        !unreadable.includes("changedFiles"),
      );
      expect(said.includes("verificationStatus")).toBe(!unreadable.includes("verification"));
      const widestCount = "9999999".length - "2".length;
      expect(damaged.measured.T).toBeLessThanOrEqual(intact.measured.T + widestCount);
    },
  );

  it("(2) a finalized result with every part present and every value 2,000,000 escapes wide", () => {
    const { text, measured } = holds(
      "finalized, everything, widest values",
      toFinalizeReceipt({ changedFiles: ["a.ts"] }, everything(), { server: SERVER }),
    );
    // Nothing of the long values came through, in either form.
    expect(JSON.stringify(text)).not.toContain("\\u0001");
    expect(text).toMatchObject({
      outcome: "finalized",
      duplicate: true,
      session: {
        id: UUID(1),
        changedFilesCount: 2,
        changedFilesDiffer: true,
        commitSha: "a".repeat(64),
        writeRevision: WIDEST_REVISION,
      },
      counts: { privateTagsUnclosed: 9_999_999, privateTagsStray: 9_999_999 },
    });
    // The lists say how many they hold even when no pointer fits.
    const total = (list: unknown) => {
      const { items = [], omitted = 0 } = list as { items?: unknown[]; omitted?: number };
      return items.length + omitted;
    };
    expect(total(text.replaced)).toBe(8);
    expect(total(text.notes)).toBe(4);
    expect(total(text.unresolved)).toBe(881);
    expect(total(text.continued)).toBe(17);
    expect(total(text.related)).toBe(12);
    expect(total(text.knowledgeToReview)).toBe(9_999_999);
    expect(total(text.unreportedKnowledge)).toBe(500);
    expect(total(text.nextStepsFlags)).toBe(50);
    expect(total(text.timestampWarnings)).toBe(5);
    expect(total(text.originUnsaid)).toBe(10);
    expect(total(text.placesAllChanged)).toBe(8);
    expect(measured.max).toBeGreaterThan(FINALIZE_RECEIPT_BOUNDS.fixed.finalized - 200);
  });

  it("(2) an ordinary record: the lists take what the limit leaves, in order, each its longest prefix", () => {
    const plain = everything({
      duplicate: false,
      session: session({
        verification: { status: "passed" },
        voided: undefined,
        updatedAt: "2026-09-01T00:00:00.000Z",
      }),
      redactions: undefined,
      privateTagWarnings: undefined,
      changedFileChangesFollowUp: undefined,
      changedFileChangesSource: undefined,
      baselineChangedFiles: undefined,
      nextStepsRewrite: undefined,
      timestampWarnings: undefined,
      timestampWarningCodes: undefined,
    });
    const read = { changedFiles: ["a.ts", "b.ts"] };
    const { replaced = [] } = plain as SessionSideEffects;
    // What the write replaced is told before anything else: the sentences, then the fields.
    const told = holds(
      "finalized, every text replaced",
      toFinalizeReceipt(read, Object.assign({}, plain, { heldItems: 1 }), {}),
    );
    const { items: named, omitted = 0 } = told.text.replaced as { items: unknown[]; omitted?: number };
    expect(named).toEqual(replaced.slice(0, named.length));
    expect(named.length + omitted).toBe(8);
    const notes = told.text.notes as { items: Array<{ code: string }>; omitted: number };
    expect(notes.items.map(({ code }) => code)).toEqual(["text_replaced", "convention_withdrawn"]);
    expect(notes.omitted).toBe(2);
    const { text, measured } = holds(
      "finalized, ordinary record, every list full",
      toFinalizeReceipt(read, { ...plain, ...NO_NOTES }, {}),
    );
    const unresolved = text.unresolved as { items: Array<{ id: string }>; omitted: number };
    // 681 of the 881 ids left out are too wide to show; the others are shown in the store's order until room ends.
    expect(unresolved.items.length).toBeGreaterThan(0);
    expect(unresolved.items.map((item) => item.id)).toEqual(unresolved.items.map((_, index) => UUID(400 + 2 * index)));
    expect(unresolved.items.length + unresolved.omitted).toBe(881);
    // The first list took the room: the later ones name nothing and say how many they hold.
    expect(text.related).toEqual({ omitted: 12, partial: true });
    // Filled to the limit, not to a guess below it: less than one more pointer of room is left.
    expect(measured.max).toBeGreaterThan(FINALIZE_RECEIPT_BUDGET - FINALIZE_RECEIPT_BOUNDS.item.unresolved - 1);
  });

  it("(2) the questions about decisions come before the pointers, each whole with a decision or as a count", () => {
    const texts = Array.from({ length: 20 }, (_, index) => `Decision ${index}: ${"words ".repeat(20)}`);
    const asked = (count: number, more: Record<string, unknown> = {}) =>
      holds(
        `finalized, ${count} decisions under each question`,
        toFinalizeReceipt({ changedFiles: ["a.ts", "b.ts"] }, {
          outcome: "finalized",
          duplicate: false,
          session: session({
            verification: { status: "passed" },
            voided: undefined,
            workSummary: { decisions: texts },
          }),
          originUnsaid: Array.from({ length: count }, (_, index) => index),
          placesAllChanged: Array.from({ length: count }, (_, index) => 10 + index),
          relatedOutstandingItems: related(5, 100),
          ...more,
        } as unknown as Result),
      ).text as Record<string, { question?: string; items?: Array<{ index: number; text: string }>; omitted?: number }>;
    const one = asked(1);
    expect(one.originUnsaid).toEqual({
      question:
        "Did the user ask for it? Then send it again as {text, origin:'user_requested', places}: work_update_session_work_summary { sessionId, mode: patch, decisions, nextSteps }.",
      items: [{ index: 0, text: expect.stringMatching(/^Decision 0: words .+…$/) }],
    });
    expect(one.placesAllChanged).toEqual({
      question:
        "Every place you listed is a file this work changed. Search the project for other places the decision covers and read them. If one still does otherwise, add it as a nextStep: work_update_session_work_summary { sessionId, mode: patch, decisions, nextSteps }. If none does, nothing more is needed.",
      items: [{ index: 10, text: expect.stringMatching(/^Decision 10: /) }],
    });
    expect(one.related!.items!.length).toBeGreaterThan(0);
    for (let count = 1; count <= 10; count += 1) {
      const text = asked(count);
      for (const key of ["originUnsaid", "placesAllChanged"]) {
        const { question, items = [], omitted = 0 } = text[key]!;
        expect(items.length + omitted, `${key} of ${count}`).toBe(count);
        expect(question !== undefined, `${key} of ${count}`).toBe(items.length > 0);
        for (const item of items) expect(JSON.stringify(item.text).length).toBeLessThanOrEqual(72);
      }
    }
    expect(asked(10).placesAllChanged).toEqual({ omitted: 10 });
    // Nobody can read the work summary of this copy: the question stands and no decision can be shown by its words.
    const unreadable = asked(2, { session: session({ verification: { status: "passed" }, workSummary: undefined }) });
    for (const key of ["originUnsaid", "placesAllChanged"]) expect(unreadable[key]).toEqual({ omitted: 2 });
    expect(asked(10).originUnsaid!.items!.length).toBeGreaterThan(1);
  });

  it("(2) the related and continued pointers keep the store's order, flags and index 0", () => {
    const few = {
      outcome: "finalized",
      duplicate: false,
      session: session({ verification: { status: "passed" }, voided: undefined }),
      continuedOutstandingItems: { ...related(2, 200), omitted: 0, completeness: { state: "complete" } },
      relatedOutstandingItems: { ...related(3, 100), omitted: 0, completeness: { state: "complete" } },
    } as unknown as Result;
    const { text } = holds(
      "finalized, two continued and three related",
      toFinalizeReceipt({ changedFiles: ["a.ts", "b.ts"] }, few, {}),
    );
    expect(text.continued).toEqual({
      items: [0, 1].map((index) => ({
        id: UUID(200 + index),
        sourceSessionId: UUID(700 + index),
        possiblyDone: true,
        possibleDuplicateOf: index,
      })),
    });
    expect((text.related as { items: unknown[] }).items).toHaveLength(3);
    expect(JSON.stringify(text)).not.toContain("\\u0001");
  });

  it("(2) lists the time warnings by code: all while they fit, exactly to the limit, then the rest counted", () => {
    const warned = (length: number) => {
      const codes = Array.from({ length }, (_, index) => (index % 2 ? "long_segment" : "completed_long_ago"));
      const { text } = holds(
        `finalized, ${length} time warnings`,
        toFinalizeReceipt({}, {
          outcome: "finalized",
          duplicate: false,
          session: session({ verification: { status: "passed" }, voided: undefined }),
          timestampWarnings: codes.map(() => WIDE),
          timestampWarningCodes: codes,
        } as unknown as Result),
      );
      const { items = [], omitted = 0 } = text.timestampWarnings as { items?: unknown[]; omitted?: number };
      expect(items).toEqual(codes.slice(0, items.length).map((code) => ({ code })));
      expect(items.length + omitted).toBe(length);
      return omitted;
    };
    const omitted = Array.from({ length: 80 }, (_, index) => warned(index + 1));
    const fits = omitted.indexOf(1);
    expect(fits).toBeGreaterThan(4);
    expect(omitted.slice(0, fits)).toEqual(Array(fits).fill(0));
    expect(omitted.slice(fits)).toEqual(Array.from({ length: 80 - fits }, (_, index) => index + 1));
  });

  it("(2) values that fit nowhere are left out and said so, never cut", () => {
    const hostile = everything({
      session: session({ id: WIDE, projectId: WIDE, commitSha: WIDE, completedAt: WIDE, writeRevision: WIDE }),
    });
    const { text } = holds(
      "finalized, ids and instants too wide",
      toFinalizeReceipt({ changedFiles: ["a.ts", "b.ts"] }, hostile, { server: SERVER }),
    );
    expect(text.session).toMatchObject({ idOmitted: "too_wide" });
    expect(text.session).not.toHaveProperty("id");
    expect(text.session).not.toHaveProperty("commitSha");
    expect(text.session).not.toHaveProperty("changedFilesDiffer");
    // A revision wider than the widest a database can give is left out, not cut: a cut one would name another version.
    expect(text.session).not.toHaveProperty("writeRevision");
  });

  it("(2) the write revision is shown where the next write needs it: a start record and a block stored as text", () => {
    const revision = (overrides: Record<string, unknown>) =>
      (
        toFinalizeReceipt(
          { changedFiles: ["a.ts", "b.ts"] },
          everything({ privateTagWarnings: undefined, ...overrides }),
        ).session as Record<string, unknown>
      ).writeRevision;
    const passed = { verification: { status: "passed" } };
    expect(revision({ session: session(passed) })).toBeUndefined();
    expect(revision({ session: session({ verification: { status: "in_progress" } }) })).toBe(WIDEST_REVISION);
    expect(
      revision({ session: session(passed), privateTagWarnings: { fields: ["summary"], unclosed: 1, stray: 0 } }),
    ).toBe(WIDEST_REVISION);
  });

  it("(2) a refused private selection: the Session and the revision to select against, or the fact that they are too wide", () => {
    const refused = (overrides: Record<string, unknown>) =>
      toFinalizeReceipt({}, {
        outcome: "private_selection_rejected",
        sessionId: UUID(1),
        idempotencyKey: WIDE,
        reason: "stale_version",
        currentVersion: WIDEST_REVISION,
        message: WIDE,
        ...overrides,
      } as unknown as Result);
    const { text } = holds("private_selection_rejected, widest values", refused({}));
    expect(text).toEqual({
      outcome: "private_selection_rejected",
      sessionId: UUID(1),
      reason: "stale_version",
      currentVersion: WIDEST_REVISION,
    });
    const wide = holds("private_selection_rejected, ids too wide", refused({ sessionId: WIDE, currentVersion: WIDE }));
    expect(wide.text).toEqual({
      outcome: "private_selection_rejected",
      sessionIdOmitted: "too_wide",
      reason: "stale_version",
    });
  });

  it("(2) an id longer than 64 characters (a 91-character externalSessionId) is not shown, and never shortened", () => {
    expect(EXTERNAL_SESSION_ID).toHaveLength(91);
    const { text } = holds(
      "finalized, a 91-character id",
      toFinalizeReceipt(
        {},
        everything({
          session: session({ id: EXTERNAL_SESSION_ID }),
          relatedOutstandingItems: {
            ...related(2, 100),
            items: related(2, 100).items.map((item) => ({ ...item, sourceSessionId: EXTERNAL_SESSION_ID })),
            omitted: 0,
            completeness: { state: "complete" },
          },
          continuedOutstandingItems: undefined,
          knowledgeToReview: [{ id: EXTERNAL_SESSION_ID, title: "t", path: "p" }],
          knowledgeToReviewTotal: 1,
        }),
      ),
    );
    expect(text.session).toMatchObject({ idOmitted: "too_wide" });
    expect(JSON.stringify(text)).not.toContain(EXTERNAL_SESSION_ID.slice(0, 40));
    // A pointer whose ids do not fit is counted in omitted, not cut to fit.
    expect(text.related).toEqual({ omitted: 2 });
    expect(text.knowledgeToReview).toEqual({ omitted: 1, partial: true });
    const conflict = toFinalizeReceipt({}, {
      outcome: "idempotency_conflict",
      idempotencyKey: "k",
      sessionId: EXTERNAL_SESSION_ID,
      existingSummary: "s",
      reason: "r",
      suggestedTool: "work_update_session_summary",
    } as Result);
    expect(conflict).toMatchObject({ cause: "content_differs", sessionIdOmitted: "too_wide" });
    expect(conflict).not.toHaveProperty("sessionId");
    // The widest id that is shown: 64 characters without an escape.
    const edge = toFinalizeReceipt({}, everything({ session: session({ id: "e".repeat(64) }) }));
    expect((edge.session as { id?: string }).id).toBe("e".repeat(64));
    const over = toFinalizeReceipt({}, everything({ session: session({ id: "e".repeat(65) }) }));
    expect(over.session).toMatchObject({ idOmitted: "too_wide" });
  });

  it("(2) an id the request named that the project does not hold is not echoed; its position in the list is", () => {
    const refused = (
      code: string,
      id: string,
      list: "resolvedOutstandingItemIds" | "supersededOutstandingItemIds",
    ) => ({ id, list, code });
    const { text } = holds(
      "finalized, unknown ids named by the request",
      toFinalizeReceipt(
        { resolvedOutstandingItemIds: ["ok-1", UNKNOWN_ID, UUID(5)], supersededOutstandingItemIds: [UUID(6), "other"] },
        everything({
          session: session({ verification: { status: "passed" }, voided: undefined }),
          ...NO_NOTES,
          outstandingItemWarnings: {
            unresolvedIds: [UNKNOWN_ID, UUID(5)],
            unsupersededIds: ["other"],
            message: "m",
            reasons: [
              refused("not_found", UNKNOWN_ID, "resolvedOutstandingItemIds"),
              refused("already_completed", UUID(5), "resolvedOutstandingItemIds"),
              refused("other_project", "other", "supersededOutstandingItemIds"),
            ],
          },
        }),
      ),
    );
    expect(JSON.stringify(text)).not.toContain(UNKNOWN_ID);
    expect(JSON.stringify(text)).not.toContain('"other"');
    expect(text.unresolved).toMatchObject({
      items: [
        { list: "resolvedOutstandingItemIds", code: "not_found", index: 1 },
        { list: "supersededOutstandingItemIds", code: "other_project", index: 1 },
        { id: UUID(5), list: "resolvedOutstandingItemIds", code: "already_completed" },
      ],
    });
  });

  it("(2) a HEAD is shown only as a full object id, whatever else is known of the record", () => {
    const shown = (commitSha: unknown) =>
      (
        toFinalizeReceipt({ changedFiles: [] }, everything({ session: session({ commitSha }) })).session as Record<
          string,
          unknown
        >
      ).commitSha;
    expect(shown("b".repeat(40))).toBe("b".repeat(40));
    expect(shown("c".repeat(64))).toBe("c".repeat(64));
    expect(shown("not a commit\u0001")).toBeUndefined();
    // An abbreviation is not shown: it is not an object id, and it can become ambiguous.
    expect(shown("b".repeat(7))).toBeUndefined();
    expect(shown("b".repeat(8))).toBeUndefined();
    expect(shown("b".repeat(39))).toBeUndefined();
    expect(shown("b".repeat(41))).toBeUndefined();
    expect(shown(undefined)).toBeUndefined();
  });

  it("the count is of the stored list, and a stored list that is not the one sent is flagged at any count", () => {
    const files = (sent: string[] | undefined, stored: string[]) =>
      toFinalizeReceipt(sent ? { changedFiles: sent } : {}, everything({ session: session({ changedFiles: stored }) }))
        .session as Record<string, unknown>;
    expect(files(["a", "b"], ["a", "b"])).toMatchObject({ changedFilesCount: 2 });
    expect(files(["a", "b"], ["a", "b"])).not.toHaveProperty("changedFilesDiffer");
    expect(files(["a", "b"], ["a", "c"])).toMatchObject({ changedFilesCount: 2, changedFilesDiffer: true });
    expect(files(["./a"], ["a"])).toMatchObject({ changedFilesCount: 1, changedFilesDiffer: true });
    expect(files([], [])).toMatchObject({ changedFilesCount: 0 });
    expect(files(undefined, ["a"])).not.toHaveProperty("changedFilesDiffer");
  });

  it("(2) a key question offers what tells its records apart, and counts the ones left out", () => {
    const offer = (idempotencyKey: string, total: number, deleted = 0) =>
      toFinalizeReceipt({}, {
        outcome: "idempotency_conflict",
        idempotencyKey: "k",
        cause: "which_record",
        reason: "r",
        candidates: {
          total,
          deleted,
          items: [{ ...CANDIDATE, idempotencyKey, title: "The comb", summary: "The comb is drawn.", madeHere: false }],
        },
      } as unknown as Result);
    expect(offer(`record:${UUID(1)}`, 1)).toEqual({
      outcome: "idempotency_conflict",
      cause: "which_record",
      candidates: {
        items: [
          {
            idempotencyKey: `record:${UUID(1)}`,
            title: "The comb",
            summary: "The comb is drawn.",
            completedAt: CANDIDATE.completedAt,
            inProgress: true,
            checkout: "linked",
          },
        ],
      },
    });
    expect(offer(`record:${UUID(1)}`, 7)).toMatchObject({ candidates: { items: [{}], omitted: 6 } });
    expect(offer(`record:${UUID(1)}`, 1, 2)).toMatchObject({ deleted: 2, candidates: { items: [{}] } });
    // A key too wide to show could not be sent back: its record is counted, not cut.
    expect(offer(`record:${WIDE}`, 1)).toMatchObject({ candidates: { omitted: 1 } });
  });

  it.each([
    ["skipped", { outcome: "skipped", projectRoot: WIDE, projectStatus: "unregistered", reason: WIDE }],
    [
      "idempotency_conflict",
      {
        outcome: "idempotency_conflict",
        idempotencyKey: WIDE,
        sessionId: UUID(1),
        existingSummary: WIDE,
        reason: WIDE,
        suggestedTool: "work_update_session_summary",
      },
    ],
    [
      "idempotency_conflict, id too wide",
      { outcome: "idempotency_conflict", idempotencyKey: WIDE, sessionId: WIDE, existingSummary: WIDE, reason: WIDE },
    ],
    ["idempotency_conflict, key held by another project", { outcome: "idempotency_conflict", reason: WIDE }],
    [
      "idempotency_conflict, records to choose from",
      {
        outcome: "idempotency_conflict",
        idempotencyKey: WIDE,
        cause: "which_record",
        reason: WIDE,
        candidates: {
          total: 9_000_000,
          items: Array.from({ length: 5 }, (_, index) => ({ ...CANDIDATE, idempotencyKey: `record:${UUID(index)}` })),
        },
      },
    ],
    [
      "rejected",
      {
        outcome: "rejected",
        code: "superseded_without_next_steps",
        field: "supersededOutstandingItemIds",
        ids: Array(400).fill(WIDE),
        reason: WIDE,
        fix: WIDE,
      },
    ],
  ])("(2) a refused or skipped request: %s", (name, result) => {
    const { text } = holds(
      name,
      toFinalizeReceipt({}, result as unknown as Result, { server: SERVER, matchingProjects: 5 }),
    );
    // Neither form reads as saved: no Session-shaped defaults, and the outcome is the store's.
    expect(text.outcome).toBe(result.outcome);
    const structured = sessionTextResult(text).structuredContent;
    expect(structured).not.toHaveProperty("executionStatus");
    expect(structured).not.toHaveProperty("session");
    expect(JSON.stringify(text)).not.toContain("\\u0001");
  });
});

describe("the real MCP exit", () => {
  async function connect() {
    const root = makeTemporaryDirectory("work-intelligence-receipt-exit-");
    const store = new WorkIntelligenceStore(":memory:");
    const project = store.addProject("Synthetic Receipt", root);
    store.updateProject(project.id, { status: "tracked" });
    const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
    const client = new Client({ name: "receipt-bound-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(
      () => rmSync(root, { recursive: true, force: true }),
      () => store.close(),
      () => client.close(),
    );
    const finalize = async (name: string, args: Record<string, unknown>) => {
      const response = (await client.callTool({
        name: "work_write_idempotent",
        arguments: { operation: "work_finalize_session", arguments: args },
      })) as { content: Array<{ text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };
      const measured = measure(`exit: ${name}`, response);
      expect(measured.max, `${name}: T ${measured.T}, S ${measured.S}`).toBeLessThanOrEqual(FINALIZE_RECEIPT_BUDGET);
      const text = JSON.parse(response.content[0]!.text) as Record<string, unknown>;
      expect(response.structuredContent).toMatchObject(text);
      return { text, structured: response.structuredContent!, measured };
    };
    const request = (overrides: Record<string, unknown> = {}) => ({
      projectRoot: root,
      idempotencyKey: "receipt-exit",
      title: "Fictional ledger export",
      summary: "Exported the fictional ledger.",
      workSummary: {
        outcomes: ["Exported."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: ["Check the fictional totals."],
      },
      changedFiles: ["src/a.ts", "./src/b.ts"],
      verification: { status: "passed", summary: "Ran the fictional suite." },
      ...overrides,
    });
    return { store, root, projectId: project.id, finalize, request };
  }

  it("a new record with every list of ids at its schema limit, then its replay after the record was made as wide as an import can make it", async () => {
    const { store, finalize, request } = await connect();
    const id = (index: number) => `${"\u0001".repeat(190)}${String(index).padStart(10, "0")}`;
    const wide = request({
      resolvedOutstandingItemIds: Array.from({ length: 200 }, (_, index) => id(index)),
      supersededOutstandingItemIds: Array.from({ length: 200 }, (_, index) => id(1000 + index)),
      relatedSessionIds: Array.from({ length: 20 }, (_, index) => id(2000 + index)),
      appliedKnowledgeIds: Array.from({ length: 30 }, (_, index) => id(3000 + index)),
    });
    const written = await finalize("new record, 400 unknown item ids, 20 links, 30 knowledge ids", wide);
    expect(written.text).toMatchObject({
      outcome: "finalized",
      duplicate: false,
      session: { changedFilesCount: 2, changedFilesDiffer: true },
    });
    expect(written.structured).toMatchObject({ sessionId: (written.text.session as { id: string }).id });
    // The unknown ids came from the request: none is echoed, each is named by its position in the list it came in.
    expect(written.text.unresolved).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ code: "not_found", index: 0 })]),
    });
    expect(JSON.stringify(written.text)).not.toContain("\\u0001");

    // What an import can leave in the columns the receipt reads (2,000,000 characters each; here 300,000 escapes).
    const db = (store as unknown as { db: DatabaseSync }).db;
    const long = "\u0001".repeat(300_000);
    db.prepare("UPDATE sessions SET commit_sha = ?, git_branch = ?, voided_at = ?, void_reason = ?").run(
      long,
      long,
      "2026-09-01T00:00:00.000Z",
      long,
    );
    const replayed = await finalize("replay of a record with imported-width commit, branch and void reason", wide);
    expect(replayed.text).toMatchObject({
      outcome: "finalized",
      duplicate: true,
      session: { voidedAt: "2026-09-01T00:00:00.000Z" },
    });
    expect(replayed.text.session).not.toHaveProperty("commitSha");
  });

  it("an abbreviated or non-object-id commitSha the record holds is not shown, and a write of one is refused", async () => {
    const { store, finalize, request } = await connect();
    // Contract change (#706): a prefix is resolved when it is written, and this folder is not a checkout, so a write
    // of one is `rejected` (the receipt names the code and the field). A record can still hold an abbreviation, from
    // before or from an import: it is made so here, and its replay must not show it.
    for (const [key, commitSha] of [
      ["receipt-short-7", "abc1234"],
      ["receipt-short-8", "abc12345"],
    ] as const) {
      const { text } = await finalize(`commitSha ${commitSha}`, request({ idempotencyKey: key, git: { commitSha } }));
      expect(text, commitSha).toMatchObject({
        outcome: "rejected",
        code: "commit_unresolvable",
        field: "git.commitSha",
      });
    }
    const full = "a".repeat(40);
    const { text } = await finalize(
      "commitSha full",
      request({ idempotencyKey: "receipt-full", git: { commitSha: full } }),
    );
    // Contract change (#706 A3): a claimed commit is not shown; only one a checkout observed is.
    expect(text.session).not.toHaveProperty("commitSha");
    store.databaseHandle.prepare("UPDATE sessions SET checkout = 'main' WHERE idempotency_key = 'receipt-full'").run();
    const observed = await finalize(
      "replay of an observed record",
      request({ idempotencyKey: "receipt-full", git: { commitSha: full } }),
    );
    expect((observed.text.session as { commitSha?: string }).commitSha).toBe(full);
    for (const held of ["abc1234", "abc12345", "Not-A-Sha"]) {
      store.databaseHandle
        .prepare("UPDATE sessions SET commit_sha = ?, checkout = NULL WHERE idempotency_key = 'receipt-full'")
        .run(held);
      const replay = await finalize(
        `replay with the record holding ${held}`,
        request({ idempotencyKey: "receipt-full", git: { commitSha: full } }),
      );
      expect(replay.text.session, held).not.toHaveProperty("commitSha");
    }
  });

  it("refusals and a skip say what they are in both forms and stay within the limit", async () => {
    const { store, finalize, request, root } = await connect();
    await finalize("first", request({ summary: `${"Fictional. ".repeat(1800)}end` }));
    const conflict = await finalize(
      "same key, other content (stored summary about 20,000 characters)",
      request({ summary: "Another fictional summary." }),
    );
    expect(conflict.text).toMatchObject({
      outcome: "idempotency_conflict",
      cause: "content_differs",
      suggestedTool: "work_update_session_summary",
    });
    expect(conflict.structured).not.toHaveProperty("executionStatus");

    (store as unknown as { db: DatabaseSync }).db.exec("UPDATE sessions SET request_fingerprint = NULL");
    const unconfirmed = await finalize(
      "same key, a record that keeps no request",
      request({ summary: "Another fictional summary." }),
    );
    const sessionId = store.listSessions({})[0]!.id;
    expect(unconfirmed.text).toMatchObject({
      outcome: "idempotency_conflict",
      cause: "unconfirmed",
      sessionId,
    });
    expect(unconfirmed.text).not.toHaveProperty("suggestedTool");
    expect(unconfirmed.structured).not.toHaveProperty("executionStatus");

    const rejected = await finalize(
      "superseded ids without next steps (400 ids)",
      request({
        idempotencyKey: "receipt-exit-rejected",
        workSummary: { outcomes: ["Exported."], scope: [], decisions: [], verification: [], nextSteps: [] },
        supersededOutstandingItemIds: Array.from(
          { length: 200 },
          (_, index) => `${"\u0001".repeat(190)}${String(index).padStart(10, "0")}`,
        ),
      }),
    );
    expect(rejected.text).toMatchObject({ outcome: "rejected", code: "superseded_without_next_steps", ids: 200 });

    const skipped = await finalize(
      "unregistered folder with a 1,000-character path",
      request({
        projectRoot: join(root, "\u0001".repeat(1000 - root.length - 1)),
        idempotencyKey: "receipt-exit-skipped",
      }),
    );
    expect(skipped.text).toMatchObject({ outcome: "skipped", projectStatus: "unregistered" });
    expect(skipped.structured).not.toHaveProperty("session");
    expect(skipped.structured).not.toHaveProperty("executionStatus");
  });
});
