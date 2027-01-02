import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ID_RULE } from "../../apps/mcp/src/agent-form.js";
import type { ReceiptSurroundings } from "../../apps/mcp/src/receipt-blocks.js";
import { sessionTextResult, textResult } from "../../apps/mcp/src/result.js";
import {
  SESSION_RECEIPT_BOUNDS,
  toSessionLinkReceipt,
  toSessionMetadataReceipt,
  toSessionSummaryReceipt,
  toSessionTitleReceipt,
  toSessionVoidReceipt,
  toSessionWorkSummaryReceipt,
} from "../../apps/mcp/src/session-update-receipt.js";
import { AGENT_ANSWER_CHARACTERS, SENSITIVE_DATA_KINDS, clipToJsonWidth } from "../../packages/core/src/index.js";
import { openWorld, times, wide, type Answer, type World } from "./write-receipt-bounds/harness.js";

// The receipts of the operations on one stored Session:
//   R1  max(T, S) ≤ bound(shape) + what structuredContent adds ≤ AGENT_ANSWER_CHARACTERS, for every stored value
//   R2  every outcome has a shape    R4  what is left out is marked or counted    R6  a request sent again answers alike

type Operation = keyof typeof SESSION_RECEIPT_BOUNDS;
type Any = Record<string, any>;

const IMPORTED = wide(30_000);
const WIDE_ID = wide(200);
const SERVER = {
  restartRequired: false,
  monitoringAvailable: false,
  updateAvailable: false,
  launcher: { version: 9_999_999, restartRequired: false },
};
const AROUND: ReceiptSurroundings = { server: SERVER, matchingProjects: 9_999_999 };

const boundOfOutcome = (operation: Operation, outcome: string): number =>
  (SESSION_RECEIPT_BOUNDS[operation] as Record<string, number>)[outcome]!;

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
  const bound = boundOfOutcome(operation, answer.outcome);
  expect(bound, `${operation}: ${answer.outcome} has a shape`).toBeTypeOf("number");
  const size = Math.max(answer.text, answer.structured);
  expect(size, `${operation}, ${answer.outcome}`).toBeLessThanOrEqual(bound);
  const key = `${operation} ${answer.outcome}`;
  largest.set(key, Math.max(largest.get(key) ?? 0, size));
}

/** Calls through the dispatcher and holds the answer to the bound of its outcome. */
async function call(world: World, operation: Operation, args: Any): Promise<Any> {
  const answer = await world.call(operation, args);
  within(operation, answer);
  return answer.json as Any;
}

/** Holds a receipt made here from values no store writes, in both channels. */
function made(operation: Operation, receipt: Any): Any {
  const form = operation === "work_void_session" || operation === "work_link_sessions" ? textResult : sessionTextResult;
  const response = form(receipt) as ReturnType<typeof sessionTextResult>;
  within(operation, {
    outcome: String(receipt.outcome),
    text: response.content[0]!.text.length,
    structured: response.structuredContent ? JSON.stringify(response.structuredContent).length : 0,
  });
  return receipt;
}

/** Text of 30,000 escapes in every text column of the Session; a trigger holds the times to one form. */
function importedText(world: World, sessionId: string): void {
  database(world)
    .prepare(
      "UPDATE sessions SET title = @long, commit_sha = @long, git_branch = @long, void_reason = @long WHERE id = @id",
    )
    .run({ long: IMPORTED, id: sessionId });
}

/** A Session under an id only an import can bring: 200 units, 1,200 characters of JSON text. */
function importedId(world: World, sessionId: string, id = WIDE_ID): string {
  const db = database(world);
  db.exec("PRAGMA foreign_keys = OFF");
  db.prepare("UPDATE sessions SET id = ? WHERE id = ?").run(id, sessionId);
  db.exec("PRAGMA foreign_keys = ON");
  return id;
}

/** The widest value every leaf of a receipt's `session` takes. */
const WIDEST_SESSION = {
  id: "s".repeat(64),
  executionStatus: "completed",
  startedAt: "2026-06-01T08:00:00.000Z",
  completedAt: "2026-06-01T09:00:00.000Z",
  updatedAt: "2026-06-02T09:00:00.000Z",
  writeRevision: `${"h".repeat(8)}.${Number.MAX_SAFE_INTEGER}`,
  verification: { status: "not_run" },
  changedFiles: { length: 9_999_999 },
  voided: { at: "2026-06-03T09:00:00.000Z", reason: IMPORTED },
  title: IMPORTED,
  summary: IMPORTED,
} as unknown as Parameters<typeof toSessionVoidReceipt>[0] extends infer R
  ? Extract<R, { session: unknown }>["session"]
  : never;
const WIDEST_SESSION_RECEIPT = {
  id: "s".repeat(64),
  executionStatus: "completed",
  startedAt: "2026-06-01T08:00:00.000Z",
  completedAt: "2026-06-01T09:00:00.000Z",
  updatedAt: "2026-06-02T09:00:00.000Z",
  writeRevision: `${"h".repeat(8)}.${Number.MAX_SAFE_INTEGER}`,
  verificationStatus: "not_run",
  changedFilesCount: 9_999_999,
  voidedAt: "2026-06-03T09:00:00.000Z",
};
const EVERY_KIND = {
  total: 9_999_999,
  byKind: Object.fromEntries(SENSITIVE_DATA_KINDS.map((kind) => [kind, 9_999_999])),
};
const skipped = {
  outcome: "skipped",
  sessionId: WIDE_ID,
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
const NOT_FOUND_RECEIPT = { outcome: "not_found", idRule: ID_RULE, server: SERVER };

describe("static bounds", () => {
  it("every outcome of every operation is within one Agent answer", () => {
    console.info(`Session receipt bounds (characters): ${JSON.stringify(SESSION_RECEIPT_BOUNDS)}`);
    for (const [operation, outcomes] of Object.entries(SESSION_RECEIPT_BOUNDS)) {
      for (const [outcome, bound] of Object.entries<number>(outcomes)) {
        expect(bound, `${operation}, ${outcome}`).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      }
    }
  });
});

/** Every private tag leaf at its widest: ten names of the longest path, and more names than the store lists. */
const EVERY_TAG = { fields: times(12, () => "a".repeat(40)), unclosed: 9_999_999, stray: 9_999_999 };
const EVERY_TAG_RECEIPT = { ...EVERY_TAG, fields: EVERY_TAG.fields.slice(0, 10), fieldsOmitted: 2 };
const widestUpdate = { session: WIDEST_SESSION, redactions: EVERY_KIND, privateTagWarnings: EVERY_TAG } as any;
const VOIDED_NOTE = { items: [{ code: "voided", say: expect.any(String) }] };
const WIDEST_UPDATE_RECEIPT = {
  session: WIDEST_SESSION_RECEIPT,
  redactions: EVERY_KIND,
  privateTagWarnings: EVERY_TAG_RECEIPT,
  notes: VOIDED_NOTE,
  server: SERVER,
};
const STARTED = { ...(WIDEST_SESSION as object), verification: { status: "in_progress" } };
const HINT = "Start record: finalize again with the same idempotencyKey to complete it.";
const SECRET = `sk-${"a".repeat(40)}`;
const RANK = Array.from({ length: 20 }, (_, index) => index);

describe("work_update_session_metadata", () => {
  const ids = (label: string) => times(30, (index) => `${label}${index}`);

  it("writes every leaf at its widest, and no id, path or sentence", () => {
    const applied = ids("a");
    const contradicted = ids("c");
    const result = {
      outcome: "updated",
      ...widestUpdate,
      gitOmitted: "multiple_worktrees",
      timestampWarnings: [IMPORTED, IMPORTED, IMPORTED],
      timestampWarningCodes: ["completed_before_started", "started_after_completed", "long_segment"],
      changedFileChangesFollowUp: { missingPaths: [IMPORTED], missingCount: 9_999_999, message: IMPORTED },
      knowledgeFeedback: { applied: 9_999_999, contradicted: 9_999_999 },
      knowledgeWarningItems: [
        ...applied.map((id) => ({ id, code: "applied_not_found" })),
        ...contradicted.map((id) => ({ id, code: "contradicted_not_found" })),
        // Ids the request does not hold have no place: they are counted.
        ...times(9, () => ({ id: IMPORTED, code: "applied_not_found" })),
      ],
    };
    const receipt = toSessionMetadataReceipt(
      {
        changedFiles: [IMPORTED],
        appliedKnowledgeIds: applied,
        contradictedKnowledgeIds: contradicted,
      },
      { ...result, session: { ...WIDEST_SESSION, changedFiles: { length: 9_999_999 } } } as any,
      AROUND,
    );
    const places = times(30, (index) => index);
    expect(made("work_update_session_metadata", receipt)).toEqual({
      outcome: "updated",
      ...WIDEST_UPDATE_RECEIPT,
      session: { ...WIDEST_SESSION_RECEIPT, changedFilesDiffer: true },
      gitOmitted: "multiple_worktrees",
      timestampWarnings: ["completed_before_started", "started_after_completed", "long_segment"],
      changedFileChangesFollowUp: { code: "change_status_missing", missingCount: 9_999_999 },
      knowledgeFeedback: { applied: 9_999_999, contradicted: 9_999_999 },
      knowledgeWarnings: { applied_not_found: places, contradicted_not_found: places },
      knowledgeWarningsOmitted: 9,
    });
    const started = toSessionMetadataReceipt({}, { ...result, session: STARTED } as any, AROUND);
    expect(made("work_update_session_metadata", started).hint).toBe(HINT);
  });

  it("names each Knowledge id not recorded by its first place in its list, against the store's own warnings", async () => {
    const world = await opened();
    const known = times(2, (index) => {
      const result = world.store.recordKnowledge(
        {
          projectRoot: world.root,
          idempotencyKey: `known-${index}`,
          kind: "gotcha",
          title: `Known ${index}`,
          body: `Synthetic body ${index}.`,
        },
        "agent",
      );
      if (result.outcome !== "knowledge_recorded") throw new Error(result.outcome);
      return result.knowledge.id;
    });
    const id = world.seedSession("knowledge").id;
    const args = {
      sessionId: id,
      // `x: y` begins with another id and the store's separator.
      appliedKnowledgeIds: ["x", known[0], "x", "x: y", known[1]],
      contradictedKnowledgeIds: [known[1], wide(200)],
    };
    const first = await call(world, "work_update_session_metadata", args);
    expect(first).toMatchObject({
      knowledgeFeedback: { applied: 1, contradicted: 1 },
      knowledgeWarnings: { applied_not_found: [0, 3], in_both_lists: [4], contradicted_not_found: [1] },
    });
    expect(first).not.toHaveProperty("knowledgeWarningsOmitted");
    const again = await call(world, "work_update_session_metadata", args);
    // Nothing is written by the second call, but the store counts it as a write of the row.
    const { updatedAt, writeRevision } = again.session;
    expect(again).toEqual({ ...first, session: { ...first.session, updatedAt, writeRevision } });
  });

  it("says which time was not applied, and that a segment is long", async () => {
    const world = await opened();
    const times_ = { startedAt: "2026-05-01T08:00:00.000Z", completedAt: "2026-05-01T09:00:00.000Z" };
    const id = world.seedSession("times", times_).id;
    const correct = async (args: Any) =>
      (await call(world, "work_update_session_metadata", { sessionId: id, ...args })).timestampWarnings;
    expect(await correct({ completedAt: "2026-05-01T08:30:00+00:00" })).toBeUndefined();
    expect(await correct({ completedAt: "2026-04-01T09:00:00.000Z" })).toEqual(["completed_before_started"]);
    expect(await correct({ startedAt: "2026-05-02T09:00:00.000Z" })).toEqual(["started_after_completed"]);
    expect(await correct({ startedAt: "2026-04-01T09:00:00.000Z" })).toEqual(["long_segment"]);
    expect(await correct({ completedAt: "2026-03-01T09:00:00.000Z" })).toEqual([
      "completed_before_started",
      "long_segment",
    ]);
    expect(world.store.getSessionById(id)).toMatchObject({
      startedAt: "2026-04-01T09:00:00.000Z",
      completedAt: "2026-05-01T08:30:00.000Z",
    });
    expect(await correct({ completedAtNow: true })).toEqual(["long_segment"]);
  });

  it("a start sent with another UTC offset is not said to be refused, though its segment is long", async () => {
    const world = await opened();
    const id = world.seedSession("offset", {
      startedAt: "2026-05-01T08:00:00.000Z",
      completedAt: "2026-05-01T09:00:00.000Z",
    }).id;
    const receipt = await call(world, "work_update_session_metadata", {
      sessionId: id,
      startedAt: "2026-04-01T17:00:00+08:00",
    });
    expect(receipt.session.startedAt).toBe("2026-04-01T09:00:00.000Z");
    expect(receipt.timestampWarnings).toEqual(["long_segment"]);
  });

  it("holds over an imported record with the widest request", async () => {
    const world = await opened();
    const id = world.seedSession("wide", { changedFiles: times(200, (index) => `src/${index}.ts`) }).id;
    importedText(world, id);
    const args = {
      sessionId: id,
      changedFiles: times(200, (index) => `lib/${index}/${wide(150)}.ts`),
      changedFilesMode: "merge",
      verification: { status: "failed", summary: wide(2_000), gaps: times(10, (index) => `${index}${wide(290)}`) },
      appliedKnowledgeIds: times(30, (index) => `${wide(190)}${index}`),
      contradictedKnowledgeIds: times(30, (index) => `${wide(190)}c${index}`),
    };
    const receipt = await call(world, "work_update_session_metadata", args);
    expect(receipt).toMatchObject({
      session: { changedFilesCount: 400, changedFilesDiffer: true },
      changedFileChangesFollowUp: { code: "change_status_missing", missingCount: 400 },
      knowledgeWarnings: { applied_not_found: times(30, (index) => index) },
    });
    const wideId = importedId(world, id);
    const renamed = await call(world, "work_update_session_metadata", { ...args, sessionId: wideId });
    expect(renamed.session).toMatchObject({ idOmitted: "too_wide" });
  });

  it("each refusal has its own shape", async () => {
    const receipt = (result: Any) =>
      made("work_update_session_metadata", toSessionMetadataReceipt({}, result as any, AROUND));
    expect(receipt(skipped)).toEqual(SKIPPED_RECEIPT);
    expect(receipt({ outcome: "not_found", sessionId: WIDE_ID })).toEqual(NOT_FOUND_RECEIPT);
    expect(
      receipt({
        outcome: "rejected",
        code: "commit_unresolvable",
        field: "git.commitSha",
        reason: IMPORTED,
        fix: IMPORTED,
      }),
    ).toEqual({
      outcome: "rejected",
      code: "commit_unresolvable",
      field: "git.commitSha",
      action: "git.commitSha did not name one commit here: send the full id or omit it",
      server: SERVER,
    });
    const world = await opened();
    const id = world.seedSession("refused").id;
    expect(
      await call(world, "work_update_session_metadata", { sessionId: id, git: { commitSha: "abcdef1" } }),
    ).toMatchObject({ outcome: "rejected", code: expect.stringMatching(/^commit_/), field: "git.commitSha" });
    world.store.updateProject(world.projectId, { status: "paused" });
    expect(await call(world, "work_update_session_metadata", { sessionId: id, changedFiles: [] })).toMatchObject({
      outcome: "skipped",
      projectStatus: "paused",
    });
  });
});

describe("work_update_session_summary", () => {
  it("writes every leaf at its widest, and no text", () => {
    const result = { outcome: "summary_updated", duplicate: false, ...widestUpdate, maskedRequest: IMPORTED };
    const receipt = (more: Any) =>
      made("work_update_session_summary", toSessionSummaryReceipt({ summary: "x" }, { ...result, ...more }, AROUND));
    expect(receipt({})).toEqual({
      outcome: "summary_updated",
      duplicate: false,
      masked: true,
      ...WIDEST_UPDATE_RECEIPT,
    });
    expect(receipt({ session: STARTED }).hint).toBe(HINT);
  });

  it("holds over an imported record, and says the same of the request sent again", async () => {
    const world = await opened();
    const id = world.seedSession("summary").id;
    importedText(world, id);
    const args = { sessionId: id, idempotencyKey: wide(300), summary: `${SECRET} ${wide(19_900)}` };
    const first = await call(world, "work_update_session_summary", args);
    expect(first).toMatchObject({ duplicate: false, masked: true, redactions: { total: 1 } });
    expect(await call(world, "work_update_session_summary", args)).toEqual({ ...first, duplicate: true });
    const wideId = importedId(world, id);
    const plain = await call(world, "work_update_session_summary", {
      sessionId: wideId,
      idempotencyKey: "plain",
      summary: "As sent.",
    });
    expect(plain.session).toMatchObject({ idOmitted: "too_wide" });
    expect(plain).not.toHaveProperty("masked");
  });

  it("each refusal has its own shape, and keeps what the next request needs", async () => {
    const receipt = (result: Any) =>
      made("work_update_session_summary", toSessionSummaryReceipt({ summary: "x" }, result as any, AROUND));
    expect(receipt(skipped)).toEqual(SKIPPED_RECEIPT);
    expect(receipt({ outcome: "not_found" })).toEqual(NOT_FOUND_RECEIPT);
    const refused = { sessionId: WIDE_ID, idempotencyKey: IMPORTED, message: IMPORTED };
    const currentVersion = WIDEST_SESSION_RECEIPT.writeRevision;
    expect(
      receipt({ outcome: "private_selection_rejected", reason: "field_not_written", currentVersion, ...refused }),
    ).toEqual({ outcome: "private_selection_rejected", reason: "field_not_written", currentVersion, server: SERVER });
    expect(
      receipt({ outcome: "summary_update_idempotency_conflict", cause: "unconfirmed", reason: IMPORTED, ...refused }),
    ).toEqual({
      outcome: "summary_update_idempotency_conflict",
      cause: "unconfirmed",
      server: SERVER,
    });

    const world = await opened();
    const id = world.seedSession("refused").id;
    const update = (args: Any) =>
      call(world, "work_update_session_summary", { sessionId: id, idempotencyKey: "key", summary: "One.", ...args });
    await update({});
    expect(await update({ summary: "Two." })).toMatchObject({
      outcome: "summary_update_idempotency_conflict",
      cause: "content_differs",
    });
    database(world).prepare("UPDATE session_summary_updates SET summary = 'kept by an earlier version'").run();
    expect(await update({})).toMatchObject({ cause: "unconfirmed" });

    const revision = () => world.store.getSessionById(id)!.writeRevision!;
    const selection = (blocks: Any[], baseVersion = revision()) => ({ privateSelection: { baseVersion, blocks } });
    const text = { idempotencyKey: "private", summary: "One <private>a</private>." };
    const block = { start: 4, end: 24 };
    const rejected = { outcome: "private_selection_rejected" };
    const required = await update(text);
    expect(required).toMatchObject({ ...rejected, reason: "version_required" });
    expect(required).not.toHaveProperty("currentVersion");
    for (const [reason, sent] of [
      ["stale_version", selection([block], "00000000.1")],
      ["not_a_block", selection([{ start: 0, end: 3 }])],
      ["field_not_written", selection([{ ...block, field: "gaps" }])],
    ] as const) {
      expect(await update({ ...text, ...sent }), reason).toMatchObject({
        ...rejected,
        reason,
        currentVersion: revision(),
      });
    }
    // Nothing was written by the refusals: the selection made against that version is taken.
    const taken = await update({ ...text, ...selection([block]) });
    expect(taken).toMatchObject({ outcome: "summary_updated", masked: true });
    expect(taken.session.writeRevision).toBe(revision());
    world.store.updateProject(world.projectId, { status: "ignored" });
    expect(await update({})).toMatchObject({ outcome: "skipped", projectStatus: "ignored" });
  });

  it("names the fields that hold a tag as text", async () => {
    const world = await opened();
    const id = world.seedSession("tags").id;
    const receipt = await call(world, "work_update_session_summary", {
      sessionId: id,
      idempotencyKey: "tags",
      summary: "One <private>open and </private></private>",
      privateSelection: { baseVersion: world.store.getSessionById(id)!.writeRevision, blocks: [] },
    });
    expect(receipt.privateTagWarnings).toMatchObject({ fields: ["summary"], unclosed: expect.any(Number) });
  });
});

describe("work_update_session_title", () => {
  it("cuts both titles to a display text and marks each cut", () => {
    const result = { outcome: "title_updated", duplicate: false, ...widestUpdate, previousTitle: IMPORTED };
    const receipt = made("work_update_session_title", toSessionTitleReceipt({ title: "x" }, result as any, AROUND));
    // 33 escapes of six characters, the mark and the quotes: 201 of 202.
    const cut = `${wide(33)}…`;
    expect(receipt).toEqual({
      outcome: "title_updated",
      duplicate: false,
      previousTitle: cut,
      previousTitleTruncated: true,
      title: cut,
      titleTruncated: true,
      ...WIDEST_UPDATE_RECEIPT,
    });
    // 200 characters are whole; one more is cut.
    const at = (title: string) =>
      made(
        "work_update_session_title",
        toSessionTitleReceipt({ title: "x" }, { ...result, previousTitle: title } as any, AROUND),
      );
    expect(at("t".repeat(200))).toMatchObject({ previousTitle: "t".repeat(200) });
    expect(at("t".repeat(200))).not.toHaveProperty("previousTitleTruncated");
    expect(at("t".repeat(201)).previousTitleTruncated).toBe(true);
    const started = toSessionTitleReceipt({ title: "x" }, { ...result, session: STARTED } as any, AROUND);
    expect(made("work_update_session_title", started).hint).toBe(HINT);
  });

  it("holds over an imported record, and says the same of the request sent again", async () => {
    const world = await opened();
    const id = world.seedSession("title").id;
    importedText(world, id);
    const args = { sessionId: id, title: `${SECRET} ${wide(240)}` };
    const first = await call(world, "work_update_session_title", args);
    expect(first).toMatchObject({ duplicate: false, previousTitleTruncated: true, titleTruncated: true });
    expect(first.title).toContain("[REDACTED:");
    const again = await call(world, "work_update_session_title", args);
    // A title has no key: sent again it replaces itself, so the title before it is itself.
    expect(again).toMatchObject({ duplicate: true, previousTitle: first.title, title: first.title });
    const wideId = importedId(world, id);
    const renamed = await call(world, "work_update_session_title", { sessionId: wideId, title: "Short" });
    expect(renamed.session).toMatchObject({ idOmitted: "too_wide" });
    expect(renamed).not.toHaveProperty("title");
  });

  it("each refusal has its own shape, and a voided Session is written and said to be voided", async () => {
    const receipt = (result: Any) =>
      made("work_update_session_title", toSessionTitleReceipt({ title: "x" }, result as any, AROUND));
    expect(receipt(skipped)).toEqual(SKIPPED_RECEIPT);
    expect(receipt({ outcome: "not_found" })).toEqual(NOT_FOUND_RECEIPT);
    const world = await opened();
    const id = world.seedSession("voided").id;
    world.store.setSessionVoid({ sessionId: id, voided: true, reason: "Test" });
    expect(await call(world, "work_update_session_title", { sessionId: id, title: "New" })).toMatchObject({
      outcome: "title_updated",
      notes: VOIDED_NOTE,
    });
    world.store.updateProject(world.projectId, { status: "paused" });
    const paused = await call(world, "work_update_session_title", { sessionId: id, title: "New" });
    expect(paused).toMatchObject({ outcome: "skipped", projectStatus: "paused" });
    expect(paused).not.toHaveProperty("cause");
  });
});

describe("work_update_session_work_summary", () => {
  const sections = (make: (label: string, index: number) => string) =>
    Object.fromEntries(
      ["outcomes", "scope", "decisions", "verification", "nextSteps"].map((name) => [
        name,
        RANK.map((index) => make(name, index)),
      ]),
    );

  it("writes every leaf at its widest, and no text but the first words of a decision it asks about", () => {
    const decision = "words ".repeat(5_000);
    const ASKED = RANK.map((index) => ({ index, text: clipToJsonWidth(decision, 72).text }));
    const result = {
      outcome: "work_summary_updated",
      duplicate: false,
      ...widestUpdate,
      session: { ...WIDEST_SESSION, workSummary: { decisions: RANK.map(() => decision) } },
      maskedRequest: {},
      outstandingItems: { created: 9_999_999, retained: 9_999_999, reworded: 9_999_999, closed: 9_999_999 },
      nextStepsWarnings: {
        items: RANK.map((index) => ({ index, category: index === 3 ? IMPORTED : "unverified_platform" })),
        message: IMPORTED,
      },
      decisionsUnsaid: RANK,
      originUnsaid: RANK,
      placesAllChanged: RANK,
    };
    const input = { workSummary: sections(() => IMPORTED) };
    const receipt = made("work_update_session_work_summary", toSessionWorkSummaryReceipt(input, result as any, AROUND));
    expect(receipt).toEqual({
      outcome: "work_summary_updated",
      duplicate: false,
      masked: { outcomes: RANK, scope: RANK, decisions: RANK, verification: RANK, nextSteps: RANK },
      outstandingItems: { created: 9_999_999, retained: 9_999_999, reworded: 9_999_999, notNeeded: 9_999_999 },
      nextStepsWarnings: { unverified_platform: RANK.filter((index) => index !== 3), other: [3] },
      decisionsUnsaid: RANK,
      originUnsaid: { question: expect.stringContaining("Did the user ask for it?"), items: ASKED },
      placesAllChanged: { question: expect.stringContaining("Every place you listed"), items: ASKED },
      ...WIDEST_UPDATE_RECEIPT,
    });
    const unread = { ...result, session: { ...WIDEST_SESSION, workSummary: undefined } } as any;
    expect(made("work_update_session_work_summary", toSessionWorkSummaryReceipt(input, unread, AROUND))).toMatchObject({
      originUnsaid: { omitted: RANK.length },
      placesAllChanged: { omitted: RANK.length },
    });
    const started = toSessionWorkSummaryReceipt(input, { ...result, session: STARTED } as any, AROUND);
    expect(made("work_update_session_work_summary", started).hint).toBe(HINT);
  });

  it("holds over an imported record, and says the same of the request sent again", async () => {
    const world = await opened();
    const id = world.seedSession("work").id;
    importedText(world, id);
    // The places are those of the list sent: the first, the last and two between.
    const secret = (index: number) => [0, 3, 10, 19].includes(index);
    const workSummary = sections((name, index) => `${name} ${index} ${secret(index) ? SECRET : wide(1_500)}`);
    const args = { sessionId: id, idempotencyKey: wide(300), workSummary };
    const first = await call(world, "work_update_session_work_summary", args);
    const places = [0, 3, 10, 19];
    expect(first).toMatchObject({
      duplicate: false,
      masked: { outcomes: places, scope: places, decisions: places, verification: places, nextSteps: places },
      redactions: { total: 20, byKind: { openai_token: 20 } },
      outstandingItems: { created: 20, retained: 0, reworded: 0, notNeeded: 0 },
    });
    const again = await call(world, "work_update_session_work_summary", args);
    // What the first write did to the outstanding items is not kept: a repeat does nothing to them.
    const { outstandingItems: _once, ...same } = first;
    expect(again).toEqual({ ...same, duplicate: true });
    const wideId = importedId(world, id);
    const patched = await call(world, "work_update_session_work_summary", {
      sessionId: wideId,
      idempotencyKey: "patch",
      mode: "patch",
      workSummary: { decisions: [{ text: `Use ${SECRET}`, origin: "user_requested" }, "Plain."] },
    });
    expect(patched).toMatchObject({ session: { idOmitted: "too_wide" }, masked: { decisions: [0] } });
  });

  it("each refusal has its own shape, and keeps what the next request needs", async () => {
    const receipt = (result: Any) =>
      made("work_update_session_work_summary", toSessionWorkSummaryReceipt({ workSummary: {} }, result as any, AROUND));
    expect(receipt(skipped)).toEqual(SKIPPED_RECEIPT);
    expect(receipt({ outcome: "not_found" })).toEqual(NOT_FOUND_RECEIPT);
    const world = await opened();
    const id = world.seedSession("refused").id;
    const update = (args: Any) =>
      call(world, "work_update_session_work_summary", {
        sessionId: id,
        idempotencyKey: "key",
        mode: "patch",
        workSummary: { scope: ["One."] },
        ...args,
      });
    await update({});
    const other = { workSummary: { scope: ["Two."] } };
    const conflict = { outcome: "work_summary_update_idempotency_conflict" };
    expect(await update(other)).toMatchObject({ ...conflict, cause: "content_differs" });
    database(world).prepare("UPDATE session_work_summary_updates SET work_summary_json = '{}'").run();
    expect(await update(other)).toMatchObject({ ...conflict, cause: "unconfirmed" });
    const tagged = { idempotencyKey: "tags", workSummary: { scope: ["One <private>a</private>."] } };
    expect(await update(tagged)).toMatchObject({ outcome: "private_selection_rejected", reason: "version_required" });
    const stale = { privateSelection: { baseVersion: "00000000.1", blocks: [] } };
    expect(await update({ ...tagged, ...stale })).toMatchObject({
      reason: "stale_version",
      currentVersion: world.store.getSessionById(id)!.writeRevision,
    });
    world.store.setSessionVoid({ sessionId: id, voided: true, reason: "Test" });
    expect(await update(other)).toMatchObject({ ...conflict, cause: "unconfirmed" });
    expect(await update({ ...other, idempotencyKey: "voided" })).toMatchObject({
      outcome: "work_summary_updated",
      notes: { items: [{ code: "voided" }] },
    });
  });
});

describe("work_void_session", () => {
  it("writes every leaf at its widest, and no text of the record", () => {
    const rules = Array.from({ length: 12 }, (_, index) => String(index).padStart(64, "k"));
    const result = {
      outcome: "session_void_updated",
      duplicate: false,
      session: WIDEST_SESSION,
      conventionsWithdrawn: rules,
      conventionsStillWithdrawn: rules,
      outstandingItems: { pending: 9_999_999, closed: 9_999_999 },
      redactions: EVERY_KIND,
    } as const;
    const named = { say: expect.any(String), knowledgeIds: rules.slice(0, 3), more: 9 };
    expect(made("work_void_session", toSessionVoidReceipt(result, AROUND))).toEqual({
      outcome: "session_void_updated",
      duplicate: false,
      session: WIDEST_SESSION_RECEIPT,
      outstandingItems: { pending: 9_999_999, closed: 9_999_999 },
      notes: {
        items: [
          { code: "convention_withdrawn", ...named },
          { code: "convention_stays_withdrawn", ...named },
          { code: "closed_items_stay", say: named.say },
        ],
      },
      redactions: EVERY_KIND,
      server: SERVER,
    });
    // Exactly the widest answer: every leaf is at its width but the codes, whose widest member excludes another key,
    // and the two counts of one digit.
    const bound = SESSION_RECEIPT_BOUNDS.work_void_session.session_void_updated;
    const [text] = textResult(toSessionVoidReceipt(result, AROUND)).content;
    const idOmitted = `,"idOmitted":"too_wide"`.length;
    const structured = JSON.stringify(textResult(toSessionVoidReceipt(result, AROUND)).structuredContent).length;
    const partial = `,"partiallyVerified":true`.length;
    const unreadable = `,"unreadable":["changedFiles","verification"]`.length;
    const counts = 2 * ("9999999".length - "9".length);
    expect(bound - structured).toBe(
      idOmitted + partial + unreadable + 2 * ("in_progress".length - "not_run".length) + counts,
    );
    expect(text!.text.length).toBeLessThan(structured);
  });

  it("marks an id too wide, a time that is not one and a status it does not know", () => {
    const session = {
      ...WIDEST_SESSION,
      id: WIDE_ID,
      startedAt: IMPORTED,
      completedAt: "2026-06-01",
      verification: { status: IMPORTED },
      voided: { at: IMPORTED },
    } as unknown as typeof WIDEST_SESSION;
    const receipt = made(
      "work_void_session",
      toSessionVoidReceipt({ outcome: "session_void_updated", duplicate: true, session }, AROUND),
    );
    expect(receipt.session).toMatchObject({
      idOmitted: "too_wide",
      startedAt: "other",
      completedAt: "other",
      verificationStatus: "other",
      voidedAt: "other",
    });
    expect(receipt.session).not.toHaveProperty("id");
  });

  it("holds over an imported record, and says the same of the request sent again", async () => {
    const world = await opened();
    const id = world.seedSession("void").id;
    const args = { sessionId: id, voided: true, reason: `token sk-${"a".repeat(40)} ${wide(900)}` };
    const first = await call(world, "work_void_session", args);
    expect(first).toMatchObject({ duplicate: false, session: { id }, redactions: { byKind: { openai_token: 1 } } });
    expect(first.session.voidedAt).toBe(world.store.getSessionById(id)!.voided!.at);
    expect(await call(world, "work_void_session", args)).toEqual({ ...first, duplicate: true });

    importedText(world, id);
    const imported = await call(world, "work_void_session", args);
    // The direct updates above raised the revision; nothing else of the answer follows the stored text.
    expect(imported).toMatchObject({
      ...first,
      duplicate: imported.duplicate,
      session: { ...first.session, writeRevision: imported.session.writeRevision },
    });
    const wideId = importedId(world, id);
    const renamed = await call(world, "work_void_session", { sessionId: wideId, voided: true, reason: "Again" });
    expect(renamed.session).toMatchObject({ idOmitted: "too_wide" });
  });

  it("answers a record in progress without a completion", async () => {
    const world = await opened();
    const id = world.seedSession("start", { verification: { status: "in_progress" }, changedFiles: [] }).id;
    const receipt = await call(world, "work_void_session", { sessionId: id, voided: true, reason: "Test" });
    expect(receipt.session).toMatchObject({ verificationStatus: "in_progress" });
    expect(receipt.session).not.toHaveProperty("executionStatus");
  });

  it("each refusal has its own shape", async () => {
    expect(made("work_void_session", toSessionVoidReceipt(skipped, AROUND))).toEqual(SKIPPED_RECEIPT);
    expect(
      made("work_void_session", toSessionVoidReceipt({ outcome: "not_found", sessionId: WIDE_ID }, AROUND)),
    ).toEqual(NOT_FOUND_RECEIPT);
    const world = await opened();
    const id = world.seedSession("paused").id;
    world.store.updateProject(world.projectId, { status: "paused" });
    expect(await call(world, "work_void_session", { sessionId: id, voided: false })).toMatchObject({
      outcome: "skipped",
      projectStatus: "paused",
    });
  });
});

describe("work_link_sessions", () => {
  it("writes every leaf at its widest, and no link", () => {
    const receipt = toSessionLinkReceipt(
      {
        outcome: "session_link_updated",
        duplicate: false,
        sessionId: WIDE_ID,
        relation: "continued_by",
        links: { items: [], completeness: { state: "partial" }, total: 9_999_999 },
      } as any,
      AROUND,
    );
    expect(made("work_link_sessions", receipt)).toEqual({
      outcome: "session_link_updated",
      duplicate: false,
      relation: "continued_by",
      links: 9_999_999,
      server: SERVER,
    });
  });

  it("counts the stored links, and says the same of the request sent again", async () => {
    const world = await opened();
    const [a, b, c] = ["a", "b", "c"].map((key) => world.seedSession(key, { title: wide(300) }).id) as [
      string,
      string,
      string,
    ];
    world.store.linkSessions({ sessionId: a, relatedSessionId: c, relation: "related", linked: true }, "agent");
    const first = await call(world, "work_link_sessions", { sessionId: a, relatedSessionId: b });
    expect(first).toMatchObject({ outcome: "session_link_updated", duplicate: false, links: 2 });
    expect(first).not.toHaveProperty("session");
    expect(await call(world, "work_link_sessions", { sessionId: a, relatedSessionId: b })).toEqual({
      ...first,
      duplicate: true,
    });
    importedText(world, a);
    importedText(world, b);
    // Nothing of the answer follows the stored text.
    const again = { ...first, duplicate: true };
    expect(await call(world, "work_link_sessions", { sessionId: a, relatedSessionId: b })).toEqual(again);
    const wideId = importedId(world, a);
    const renamed = await call(world, "work_link_sessions", { sessionId: wideId, relatedSessionId: c });
    expect(renamed).toMatchObject({ outcome: "session_link_updated" });
  });

  it("says the stored relation from either side, also when the request names none", async () => {
    const world = await opened();
    const [a, b] = ["a", "b"].map((key) => world.seedSession(key).id) as [string, string];
    const link = (sessionId: string, relatedSessionId: string, rest: Any = {}) =>
      call(world, "work_link_sessions", { sessionId, relatedSessionId, ...rest });
    expect(await link(a, b, { relation: "continues" })).toMatchObject({ duplicate: false, relation: "continues" });
    expect(await link(a, b)).toMatchObject({ duplicate: true, relation: "continues" });
    expect(await link(b, a)).toMatchObject({ duplicate: true, relation: "continued_by" });
    expect(await link(a, b, { linked: false })).not.toHaveProperty("relation");
    expect(await link(a, b)).toMatchObject({ duplicate: false, relation: "related" });
  });

  it("a link that was written is answered without another read of the Session", async () => {
    const world = await opened();
    const [a, b] = ["a", "b"].map((key) => world.seedSession(key).id) as [string, string];
    const read = vi.spyOn(world.store, "getSessionById").mockImplementation(() => {
      throw new Error("read after the write");
    });
    const receipt = await call(world, "work_link_sessions", { sessionId: a, relatedSessionId: b });
    expect(receipt).toMatchObject({ outcome: "session_link_updated", links: 1 });
    expect(read).not.toHaveBeenCalled();
  });

  it("counts every link of the Session: within one page, exactly one page, one more, and many pages", async () => {
    const world = await opened();
    const [one, ...others] = Array.from({ length: 104 }, (_, index) => world.seedSession(`many-${index}`).id);
    const counted: number[] = [];
    for (const relatedSessionId of others) {
      const receipt = await call(world, "work_link_sessions", { sessionId: one, relatedSessionId });
      expect(Object.keys(receipt)).not.toContain("linksPartial");
      counted.push(receipt.links);
    }
    expect(counted).toEqual(others.map((_, index) => index + 1));
    // A page of the Session's links ends within the counts above.
    expect(world.store.getSessionDetail(one!)!.links.items).toHaveLength(50);
  });

  it("each refusal has its own shape, and names why the link was refused", async () => {
    expect(made("work_link_sessions", toSessionLinkReceipt(skipped, AROUND))).toEqual(SKIPPED_RECEIPT);
    const world = await opened();
    const id = world.seedSession("one").id;
    const link = (args: Any) => call(world, "work_link_sessions", args);
    expect(await link({ sessionId: WIDE_ID, relatedSessionId: id })).toMatchObject({
      outcome: "not_found",
      idRule: ID_RULE,
    });
    const same = await link({ sessionId: id, relatedSessionId: id });
    expect(same).toMatchObject({ outcome: "invalid_link", code: "same_session" });
    expect(same).not.toHaveProperty("idRule");
    expect(await link({ sessionId: id, relatedSessionId: WIDE_ID })).toMatchObject({
      outcome: "invalid_link",
      code: "related_not_found",
      idRule: ID_RULE,
    });
    const root = world.folder();
    const other = world.store.addProject("Other", root);
    world.store.updateProject(other.id, { status: "tracked" });
    const elsewhere = world.seedSession("elsewhere", { projectRoot: root }).id;
    world.store.updateProject(other.id, { status: "paused" });
    expect(await link({ sessionId: id, relatedSessionId: elsewhere })).toMatchObject({
      outcome: "invalid_link",
      code: "related_not_tracked",
    });
    world.store.updateProject(world.projectId, { status: "ignored" });
    expect(await link({ sessionId: id, relatedSessionId: elsewhere })).toMatchObject({
      outcome: "skipped",
      projectStatus: "ignored",
    });
  });
});

describe("measured", () => {
  it("prints the largest answer of each outcome", () => {
    console.info(`Session receipt sizes (characters): ${JSON.stringify(Object.fromEntries(largest))}`);
    expect(largest.size).toBeGreaterThan(0);
  });
});
