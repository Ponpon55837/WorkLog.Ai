/*
 *   Stored(key) ∧ Allowed(project) ⟹ the call sent again answers what is stored, whether or not the database can be written
 *   the lock not taken = one read transaction { Allowed ∧ replay }, else the error that stopped it
 */
import { StatementSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { databaseUnavailableReason, LongWriteInProgressError } from "../../packages/storage/src/sqlite-errors.js";
import { ANSWERS_WITHIN_MS, holdLongWrite } from "../helpers/held-by-long-write.js";
import { UNWRITABLE, type Unwritable } from "../helpers/unwritable.js";
import { diagramInput, DISTURBANCES, stored, WriteWorlds, type WriteWorld } from "../helpers/write-world.js";
import { asRead } from "../helpers/submit-as-read.js";
import { appendToRootSql } from "../helpers/project-rows.js";

let worlds: WriteWorlds;
beforeAll(() => {
  worlds = new WriteWorlds();
});
afterAll(() => worlds.close());
afterEach(() => vi.restoreAllMocks());

/** A call sent under a key: the same one, one with other content under the same key, or one under a key not stored. */
type Sent = "same" | "other content" | "new key";
interface Keyed {
  /** What the seed lacks for it. */
  readonly given?: (w: WriteWorld) => Record<string, string> | void;
  readonly send: (w: WriteWorld, sent: Sent) => object;
  /** The answer to other content; left out when the call carries nothing but its key and its scope. */
  readonly conflict?: object;
}

const keyOf = (sent: Sent): string => (sent === "new key" ? "new" : "again");
const words = (sent: Sent): string => (sent === "other content" ? "Other words." : "Seen.");
const versionOf = (w: Pick<WriteWorld, "store">, sessionId: string): string =>
  w.store.getSessionDetail(sessionId)!.session.writeRevision!;

/** Each write a key names; a call sent again under its key is answered without the lock. */
const CALLS = {
  "a verdict": {
    send: (w, sent) =>
      w.store.submitAgentReviewVerdicts(
        asRead(w.store, {
          requestId: w.ids.review!,
          idempotencyKey: keyOf(sent),
          verdicts: [{ itemKind: "decision", itemId: w.ids.decision!, verdict: "confirm", reason: words(sent) }],
        }),
      ),
    conflict: { outcome: "rejected", reason: "idempotency_conflict" },
  },
  "a Session": {
    send: (w, sent) =>
      w.store.finalizeSession({
        projectRoot: w.root,
        idempotencyKey: keyOf(sent),
        title: "Again",
        summary: words(sent),
        changedFiles: ["src/again.ts"],
        diagrams: [diagramInput("Again")],
        relatedSessionIds: [w.ids.first!, "no such Session"],
        resolvedOutstandingItemIds: ["no such item"],
        verification: { status: "passed" },
      }),
    conflict: { outcome: "idempotency_conflict" },
  },
  "a Session's summary": {
    send: (w, sent) =>
      w.store.updateSessionSummary({ sessionId: w.ids.first!, idempotencyKey: keyOf(sent), summary: words(sent) }),
    conflict: { outcome: "summary_update_idempotency_conflict" },
  },
  "a Session's work summary": {
    send: (w, sent) =>
      w.store.updateSessionWorkSummary(
        {
          sessionId: w.ids.first!,
          idempotencyKey: keyOf(sent),
          mode: "patch",
          workSummary: { outcomes: [words(sent)] },
        },
        "web",
      ),
    conflict: { outcome: "work_summary_update_idempotency_conflict" },
  },
  "an editor's save": {
    given: (w) => ({ version: versionOf(w, w.ids.first!) }),
    send: (w, sent) =>
      w.store.saveSessionEdits(
        {
          sessionId: w.ids.first!,
          idempotencyKey: keyOf(sent),
          baseVersion: w.found.version!,
          title: words(sent),
        },
        "web",
      ),
    conflict: { outcome: "session_edits_idempotency_conflict" },
  },
  "a piece of evidence": {
    send: (w, sent) =>
      w.store.attachEvidence({ sessionId: w.ids.first!, kind: "log", reference: keyOf(sent), summary: words(sent) }),
    conflict: { outcome: "idempotency_conflict" },
  },
  "a diagram": {
    send: (w, sent) =>
      w.store.attachDiagram({ sessionId: w.ids.first!, idempotencyKey: keyOf(sent), ...diagramInput(words(sent)) }),
    conflict: { outcome: "idempotency_conflict" },
  },
  "a Knowledge record": {
    send: (w, sent) =>
      w.store.recordKnowledge(
        {
          projectRoot: w.root,
          idempotencyKey: keyOf(sent),
          kind: "pattern",
          title: "Again",
          body: words(sent),
          sessionId: w.ids.first!,
          appliesTo: ["src/first.ts"],
        },
        "agent",
      ),
    conflict: { outcome: "idempotency_conflict" },
  },
  "a Knowledge page": {
    send: (w, sent) =>
      w.store.saveKnowledgePage({
        projectRoot: w.root,
        slug: "gates",
        idempotencyKey: keyOf(sent),
        sections: [{ heading: "All", content: words(sent), sourceSessionIds: [w.ids.first!] }],
      }),
    conflict: { outcome: "idempotency_conflict" },
  },
  "a section of a Knowledge page, checked through a Session": {
    given: (w) => {
      const read = w.store.getKnowledgePageContext({ projectRoot: w.root, slug: "gates" });
      if (read.outcome !== "knowledge_page_context") throw new Error(read.outcome);
      return { token: read.reviewToken! };
    },
    send: (w, sent) =>
      w.store.saveKnowledgePage({
        projectRoot: w.root,
        slug: "gates",
        idempotencyKey: keyOf(sent),
        reviewToken: w.found.token!,
        checkedThroughSessionId: w.ids.gap!,
        upsertSections: [{ heading: "Some", content: words(sent), sourceSessionIds: [w.ids.first!] }],
      }),
    conflict: { outcome: "idempotency_conflict" },
  },
  "a review request": {
    given: (w) => void w.store.cancelAgentReviewRequest(w.ids.review!),
    send: (w, sent) => w.store.requestAgentReview({ projectRoot: w.root, idempotencyKey: keyOf(sent) }),
  },
  "a report request": {
    send: (w, sent) =>
      w.store.createReportSynthesisRequest({
        projectId: w.projectId,
        period: sent === "other content" ? "month" : "day",
        idempotencyKey: keyOf(sent),
      }),
    conflict: { outcome: "idempotency_conflict" },
  },
  "a report request of an Agent": {
    send: (w, sent) =>
      w.store.requestReportSynthesis({
        projectRoot: w.root,
        period: sent === "other content" ? "month" : "day",
        idempotencyKey: keyOf(sent),
      }),
    conflict: { outcome: "idempotency_conflict" },
  },
  "a backfill request": {
    given: (w) => void w.store.cancelMetadataBackfillRequest(w.ids.backfill!),
    send: (w, sent) => w.store.createMetadataBackfillRequest({ projectId: w.projectId, idempotencyKey: keyOf(sent) }),
  },
  "a backfill request of an Agent": {
    given: (w) => void w.store.cancelMetadataBackfillRequest(w.ids.backfill!),
    send: (w, sent) => w.store.requestMetadataBackfill({ projectRoot: w.root, idempotencyKey: keyOf(sent) }),
  },
  "a cleanup request": {
    given: (w) => void w.store.cancelOutstandingCleanupRequest(w.ids.cleanup!),
    send: (w, sent) => w.store.createOutstandingCleanupRequest({ projectId: w.projectId, idempotencyKey: keyOf(sent) }),
  },
  "a cleanup request of an Agent": {
    given: (w) => void w.store.cancelOutstandingCleanupRequest(w.ids.cleanup!),
    send: (w, sent) => w.store.requestOutstandingCleanup({ projectRoot: w.root, idempotencyKey: keyOf(sent) }),
  },
  "a cleanup submission": {
    send: (w, sent) =>
      w.store.submitOutstandingCleanupProposals({
        requestId: w.ids.cleanup!,
        idempotencyKey: keyOf(sent),
        examinedItemIds: [w.ids.item!],
        proposals: [
          {
            itemId: w.ids.item!,
            status: "completed",
            reason: words(sent),
            evidenceSessionIds: [w.ids.gap!],
          },
        ],
      }),
    conflict: { outcome: "rejected", reason: "idempotency_conflict" },
  },
  // No key is sent: the items a Session closed before name the call.
  "items a Session closes": {
    given: (w) => void w.store.cancelOutstandingCleanupRequest(w.ids.cleanup!),
    send: (w, sent) =>
      w.store.resolveOutstandingItems({
        sessionId: w.ids.gap!,
        resolvedOutstandingItemIds: sent === "new key" ? [w.ids.item!, "no such item"] : [w.ids.item!],
      }),
  },
} as const satisfies Record<string, Keyed>;
type Name = keyof typeof CALLS;
const NAMES = Object.keys(CALLS) as Name[];
const WAYS = Object.keys(UNWRITABLE) as Unwritable[];
const EVERY = NAMES.flatMap((name) => WAYS.map((way) => [name, way] as const));
const call = (name: Name) => CALLS[name] as Keyed;
const send = (name: Name, w: WriteWorld, sent: Sent = "same") => call(name).send(w, sent);

/** The seeded database with what the call lacks, before the call is made. */
const unsent = (name: Name): WriteWorld => worlds.open({ input: () => ({}), ...call(name) });

/** The same after the call, and what the call sent again answers while the database can be written. */
function sent(name: Name): WriteWorld & { readonly answer: object } {
  const w = unsent(name);
  const first = send(name, w);
  expect(first).not.toHaveProperty("duplicate", true);
  const answer = send(name, w);
  expect(answer).toHaveProperty("duplicate", true);
  return { ...w, answer };
}

/** What `call` throws, by the reason the database gave; "nothing" when it answers. */
function reasonOf(call: () => unknown): string | undefined {
  try {
    call();
    return "nothing";
  } catch (error) {
    return databaseUnavailableReason(error);
  }
}

/** Fails the next `BEGIN IMMEDIATE` that waits for the lock with `errcode`, after `act`; then notes what is run where. */
function failingLock(store: WorkIntelligenceStore, errcode: number, act: () => void = () => undefined) {
  const db = store.databaseHandle;
  const exec = db.exec.bind(db);
  const timeout = db.prepare("PRAGMA busy_timeout");
  const waits = () => (timeout.get() as { timeout: number }).timeout > 0;
  const after = { failed: false, inside: [] as string[][], outside: [] as string[] };
  vi.spyOn(db, "exec").mockImplementation((sql) => {
    if (sql === "BEGIN IMMEDIATE" && waits()) {
      act();
      after.failed = true;
      throw Object.assign(new Error("synthetic"), { errcode });
    }
    if (after.failed && sql.startsWith("BEGIN")) after.inside.push([]);
    exec(sql);
  });
  // What is run, not what is compiled: a statement of before the failure is kept and run again.
  for (const way of ["get", "all", "run", "iterate"] as const) {
    const original = StatementSync.prototype[way] as (...values: unknown[]) => never;
    vi.spyOn(StatementSync.prototype, way).mockImplementation(function (this: StatementSync, ...values: unknown[]) {
      if (after.failed && this !== timeout)
        (db.isTransaction ? after.inside.at(-1)! : after.outside).push(this.sourceSQL);
      return original.apply(this, values);
    });
  }
  return after;
}

describe("a call sent again while the database cannot be written", () => {
  it.each(EVERY)("answers %s that is stored, and writes nothing: %s", (name, way) => {
    const w = sent(name);
    const before = stored(w);
    expect(UNWRITABLE[way](w.store.databaseHandle, () => send(name, w))).toEqual(w.answer);
    expect(stored(w)).toBe(before);
  });

  it.each(EVERY.filter(([name]) => call(name).conflict))(
    "tells other content under the key of %s apart: %s",
    (name, way) => {
      const w = sent(name);
      const { conflict } = call(name);
      const answer = send(name, w, "other content");
      expect(answer).toMatchObject(conflict!);
      expect(UNWRITABLE[way](w.store.databaseHandle, () => send(name, w, "other content"))).toEqual(answer);
    },
  );

  it.each(["a review request", "a report request", "a backfill request", "a cleanup request"] as const)(
    "tells a key that %s of another project holds apart",
    (name) => {
      const w = sent(name);
      const other = w.store.addProject("Meadow", `${w.root}/../meadow`);
      w.store.updateProject(other.id, { status: "tracked" });
      const meadow = { ...w, root: other.rootPath, projectId: other.id };
      for (const way of WAYS)
        expect(JSON.stringify(UNWRITABLE[way](w.store.databaseHandle, () => send(name, meadow)))).toContain(
          "idempotency_conflict",
        );
    },
  );

  it.each(EVERY)("says why when nothing is stored for %s: %s", (name, way) => {
    const w = unsent(name);
    const before = stored(w);
    expect(reasonOf(() => UNWRITABLE[way](w.store.databaseHandle, () => send(name, w)))).toBe(way);
    expect(stored(w)).toBe(before);
  });

  it.each(NAMES.flatMap((name) => (["busy", "read_only"] as const).map((way) => [name, way] as const)))(
    "says why when %s is sent under a key not stored, though one like it is open: %s",
    (name, way) => {
      const w = sent(name);
      expect(reasonOf(() => UNWRITABLE[way](w.store.databaseHandle, () => send(name, w, "new key")))).toBe(way);
    },
  );

  it.each(["busy", "read_only"] as const)("says what a Session's call still lacks, and fills in nothing: %s", (way) => {
    const w = sent("a Session");
    const { linked } = w.store.databaseHandle.prepare("SELECT COUNT(*) AS linked FROM session_links").get() as {
      linked: number;
    };
    // Its answer is the one of a call that left links and items out, whatever became of them since.
    const answer = UNWRITABLE[way](w.store.databaseHandle, () => send("a Session", w));
    expect(JSON.stringify(answer)).toContain("no such item");
    expect(JSON.stringify(answer)).toContain("no such Session");
    expect(w.store.databaseHandle.prepare("SELECT COUNT(*) AS linked FROM session_links").get()).toEqual({ linked });
  });

  it.each(["busy", "read_only"] as const)(
    "leaves a repeated page save that would move the page's progress to a call that can write: %s",
    (way) => {
      const w = worlds.open({ input: () => ({}) });
      const read = w.store.getKnowledgePageContext({ projectRoot: w.root, slug: "gates" });
      if (read.outcome !== "knowledge_page_context") throw new Error(read.outcome);
      const { reviewToken } = read;
      const save = (through?: { checkedThroughSessionId: string }) =>
        w.store.saveKnowledgePage({
          projectRoot: w.root,
          slug: "gates",
          idempotencyKey: "again",
          reviewToken,
          upsertSections: [{ heading: "Some", content: "Seen.", sourceSessionIds: [w.ids.first!] }],
          ...through,
        });
      expect(save()).toMatchObject({ duplicate: false });
      const through = { checkedThroughSessionId: w.ids.gap! };
      const before = stored(w);
      expect(reasonOf(() => UNWRITABLE[way](w.store.databaseHandle, () => save(through)))).toBe(way);
      expect(stored(w)).toBe(before);
      expect(save(through)).toMatchObject({ duplicate: true });
      expect(stored(w)).not.toBe(before);
    },
  );
});

describe("a call sent again for a project that changed while it waited", () => {
  const CHANGES = {
    paused: DISTURBANCES.pause,
    ignored: DISTURBANCES.ignore,
    deleted: DISTURBANCES.delete,
    recreated: DISTURBANCES.recreate,
    moved: (w: WriteWorld) =>
      void w.user.databaseHandle.prepare(`${appendToRootSql("-elsewhere")} WHERE id = ?`).run(w.projectId),
  };
  const cases = NAMES.flatMap((name) =>
    (Object.keys(CHANGES) as Array<keyof typeof CHANGES>).map((c) => [name, c] as const),
  );

  /**
   * These name the project by an ID, and first ask the gate inside their own transaction: nothing was decided before
   * the folder moved, so they are answered from the project as it is now, with the lock or without it.
   */
  const DECIDED_ONCE: readonly Name[] = [
    "a Session's summary",
    "a Session's work summary",
    "a piece of evidence",
    "a diagram",
    "a cleanup request",
    "a cleanup submission",
    "items a Session closes",
  ];
  const takesMoved = (name: Name, change: keyof typeof CHANGES) => change === "moved" && DECIDED_ONCE.includes(name);

  it.each(cases.filter((one) => !takesMoved(...one)))("does not answer %s from before: %s", (name, change) => {
    const w = sent(name);
    const after = failingLock(w.store, 5, () => CHANGES[change](w));
    expect(reasonOf(() => send(name, w))).toBe("busy");
    expect(after.failed).toBe(true);
  });

  it.each(DECIDED_ONCE)("answers %s from the project where it is now", (name) => {
    const w = sent(name);
    const after = failingLock(w.store, 5, () => CHANGES.moved(w));
    const answer = send(name, w);
    expect(after.failed).toBe(true);
    vi.restoreAllMocks();
    expect(answer).toEqual(send(name, w));
  });
});

describe("the read that stands in for the lock", () => {
  /** What the stored answer is read by, where it is not the key. */
  const HELD_IN: Partial<Record<Name, string>> = {
    "a piece of evidence": "FROM evidence",
    "items a Session closes": "FROM outstanding_item_events",
  };
  /** Their answers also say what later work says of them, read once the answer stands, as after a commit. */
  const SAYS_MORE: readonly Name[] = ["a Session", "a Knowledge record"];

  it.each(NAMES)("asks for the project and the stored answer of %s in one transaction", (name) => {
    const w = sent(name);
    const after = failingLock(w.store, 5);
    expect(send(name, w)).toMatchObject({ duplicate: true });
    const first = after.inside[0]!.join("\n");
    expect(first).toMatch(/FROM projects WHERE (id|root_path) = /);
    expect(first).toContain(HELD_IN[name] ?? "idempotency_key");
    if (!SAYS_MORE.includes(name)) expect(after).toMatchObject({ inside: { length: 1 }, outside: [] });
  });

  it.each(NAMES)("is not made for an error that is not about writing: %s", (name) => {
    const w = sent(name);
    failingLock(w.store, 11);
    expect(() => send(name, w)).toThrow("synthetic");
  });
});

describe("a call sent again while another process announces a long write and holds the lock", () => {
  const WAIT_MS = 300;
  const late = <T>(w: WriteWorld, make: () => T) => w.store.enterWrite(make, performance.now() + WAIT_MS);

  it.each(NAMES)("answers %s from what is stored once the wait at the entry is over", async (name) => {
    const w = sent(name);
    const before = stored(w);
    const holder = holdLongWrite(w.store.databaseHandle.location()!);
    const started = performance.now();
    try {
      expect(await late(w, () => send(name, w))).toEqual(w.answer);
    } finally {
      holder.release();
    }
    expect(performance.now() - started).toBeGreaterThan(WAIT_MS);
    expect(performance.now() - started).toBeLessThan(WAIT_MS + ANSWERS_WITHIN_MS);
    expect(stored(w)).toBe(before);
  });

  it("says what is running when nothing is stored under the key", async () => {
    const w = unsent("a verdict");
    const holder = holdLongWrite(w.store.databaseHandle.location()!);
    try {
      await expect(late(w, () => send("a verdict", w))).rejects.toThrow(LongWriteInProgressError);
    } finally {
      holder.release();
    }
    expect(await late(w, () => send("a verdict", w))).toMatchObject({ duplicate: false });
  });
});

describe("a request an Agent took half an hour ago and left", () => {
  const TABLES = {
    "a review request": "agent_review_requests",
    "a report request": "report_synthesis_requests",
    "a backfill request": "metadata_backfill_requests",
  } as const satisfies Partial<Record<Name, string>>;
  const left = (name: keyof typeof TABLES) => {
    const w = sent(name);
    w.store.databaseHandle
      .prepare(`UPDATE ${TABLES[name]} SET status = 'processing', started_at = ? WHERE idempotency_key = 'again'`)
      .run(new Date(Date.now() - 31 * 60_000).toISOString());
    return w;
  };
  const names = Object.keys(TABLES) as Array<keyof typeof TABLES>;

  it.each(names)("is told as failed when %s is sent again", (name) => {
    expect(send(name, left(name))).toMatchObject({ duplicate: true, request: { status: "failed" } });
  });

  // What a request is told as goes by the clock, not by who holds the lock: the row stays as it is until a call can write.
  it.each(names)("is told as failed while nothing can be written, and stays as it is stored: %s", (name) => {
    const w = left(name);
    const before = stored(w);
    expect(UNWRITABLE.busy(w.store.databaseHandle, () => send(name, w))).toMatchObject({
      duplicate: true,
      request: { status: "failed" },
    });
    expect(stored(w)).toBe(before);
  });

  // A failed review can still be answered, so it stays the one a new key is given; a failed backfill cannot.
  it.each([
    ["a review request", true],
    ["a backfill request", false],
  ] as const)("is told as failed to a new key of %s: given again %s", (name, givenAgain) => {
    const w = left(name);
    const db = w.store.databaseHandle;
    const { id } = db.prepare(`SELECT id FROM ${TABLES[name]} WHERE idempotency_key = 'again'`).get() as { id: string };
    const answer = send(name, w, "new key") as { duplicate: boolean; request: { id: string } };
    expect([answer.duplicate, answer.request.id === id]).toEqual([givenAgain, givenAgain]);
    expect(db.prepare(`SELECT status FROM ${TABLES[name]} WHERE id = ?`).get(id)).toEqual({ status: "failed" });
  });
});
