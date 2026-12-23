import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { ID_RULE } from "../../apps/mcp/src/agent-form.js";
import type { ReceiptSurroundings } from "../../apps/mcp/src/receipt-blocks.js";
import { sessionTextResult, textResult } from "../../apps/mcp/src/result.js";
import {
  SESSION_RECEIPT_BOUNDS,
  toSessionLinkReceipt,
  toSessionVoidReceipt,
} from "../../apps/mcp/src/session-update-receipt.js";
import { AGENT_ANSWER_CHARACTERS, SENSITIVE_DATA_KINDS } from "../../packages/core/src/index.js";
import { openWorld, wide, type Answer, type World } from "./write-receipt-bounds/harness.js";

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

describe("work_void_session", () => {
  it("writes every leaf at its widest, and no text of the record", () => {
    const result = {
      outcome: "session_void_updated",
      duplicate: false,
      session: WIDEST_SESSION,
      redactions: EVERY_KIND,
    } as const;
    expect(made("work_void_session", toSessionVoidReceipt(result, AROUND))).toEqual({
      outcome: "session_void_updated",
      duplicate: false,
      session: WIDEST_SESSION_RECEIPT,
      redactions: EVERY_KIND,
      server: SERVER,
    });
    // Exactly the widest answer: every leaf is at its width but the codes, whose widest member excludes another key.
    const bound = SESSION_RECEIPT_BOUNDS.work_void_session.session_void_updated;
    const [text] = textResult(toSessionVoidReceipt(result, AROUND)).content;
    const idOmitted = `,"idOmitted":"too_wide"`.length;
    const structured = JSON.stringify(textResult(toSessionVoidReceipt(result, AROUND)).structuredContent).length;
    expect(bound - structured).toBe(idOmitted + 2 * ("in_progress".length - "not_run".length));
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
      { sessionId: WIDE_ID, relatedSessionId: WIDE_ID },
      {
        outcome: "session_link_updated",
        duplicate: false,
        sessionId: WIDE_ID,
        session: WIDEST_SESSION,
        links: { items: { length: 9_999_999 }, completeness: { state: "partial" } },
      } as any,
      AROUND,
    );
    expect(made("work_link_sessions", receipt)).toEqual({
      outcome: "session_link_updated",
      duplicate: false,
      session: WIDEST_SESSION_RECEIPT,
      links: 9_999_999,
      linksPartial: true,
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
    world.store.linkSessions({ sessionId: a, relatedSessionId: c, relation: "related", linked: true });
    const first = await call(world, "work_link_sessions", { sessionId: a, relatedSessionId: b });
    expect(first).toMatchObject({ duplicate: false, session: { id: a }, links: 2 });
    // The next private selection is made against the revision this write left.
    expect(first.session.writeRevision).toBe(world.store.getSessionById(a)!.writeRevision);
    expect(await call(world, "work_link_sessions", { sessionId: a, relatedSessionId: b })).toEqual({
      ...first,
      duplicate: true,
    });
    importedText(world, a);
    importedText(world, b);
    const imported = await call(world, "work_link_sessions", { sessionId: a, relatedSessionId: b });
    // The direct updates above raised the revision; nothing else of the answer follows the stored text.
    expect(imported).toMatchObject({
      ...first,
      duplicate: imported.duplicate,
      session: { ...first.session, writeRevision: imported.session.writeRevision },
    });
    const wideId = importedId(world, a);
    const renamed = await call(world, "work_link_sessions", { sessionId: wideId, relatedSessionId: c });
    expect(renamed.session).toMatchObject({ idOmitted: "too_wide" });
  });

  it("a Session with more links than one page says so", async () => {
    const world = await opened();
    const ids = Array.from({ length: 103 }, (_, index) => world.seedSession(`many-${index}`).id);
    for (const id of ids.slice(2)) {
      world.store.linkSessions({ sessionId: ids[0]!, relatedSessionId: id, relation: "related", linked: true });
    }
    const receipt = await call(world, "work_link_sessions", { sessionId: ids[0], relatedSessionId: ids[1] });
    expect(receipt.linksPartial).toBe(true);
    expect(receipt.links).toBe(world.store.getSessionDetail(ids[0]!)!.links.items.length);
  });

  it("each refusal has its own shape, and names why the link was refused", async () => {
    expect(
      made("work_link_sessions", toSessionLinkReceipt({ sessionId: "a", relatedSessionId: "b" }, skipped, AROUND)),
    ).toEqual(SKIPPED_RECEIPT);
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
