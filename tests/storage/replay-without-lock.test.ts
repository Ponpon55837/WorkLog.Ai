/*
 *   Stored(key) ∧ Allowed(project) ⟹ the call sent again answers what is stored, whether or not the database can be written
 *   the lock not taken = one read transaction { Allowed ∧ replay }, else the error that stopped it
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { databaseUnavailableReason, LongWriteInProgressError } from "../../packages/storage/src/sqlite-errors.js";
import { ANSWERS_WITHIN_MS, holdLongWrite } from "../helpers/held-by-long-write.js";
import { UNWRITABLE, type Unwritable } from "../helpers/unwritable.js";
import { DISTURBANCES, stored, WriteWorlds, type WriteWorld } from "../helpers/write-world.js";

let worlds: WriteWorlds;
beforeAll(() => {
  worlds = new WriteWorlds();
});
afterAll(() => worlds.close());

const submit = (w: WriteWorld, reason = "Seen.") =>
  w.store.submitAgentReviewVerdicts({
    requestId: w.ids.review!,
    idempotencyKey: "again",
    verdicts: [{ itemKind: "decision", itemId: w.ids.decision!, verdict: "confirm", reason }],
  });
const request = (w: WriteWorld, idempotencyKey = "open") =>
  w.store.requestAgentReview({ projectRoot: w.root, idempotencyKey });

/** Each call that a repeat of is answered without the lock; the first is already stored in the world. */
const CALLS = { "a verdict": submit, "a review request": request } as const;
type Name = keyof typeof CALLS;
const NAMES = Object.keys(CALLS) as Name[];
const WAYS = Object.keys(UNWRITABLE) as Unwritable[];
const EVERY = NAMES.flatMap((name) => WAYS.map((way) => [name, way] as const));

/** The seeded database after both calls, with an Agent that took the review half an hour ago and went away. */
function sent(): WriteWorld {
  const w = worlds.open({ input: () => ({}) });
  expect(submit(w)).toMatchObject({ duplicate: false });
  w.store.databaseHandle
    .prepare("UPDATE agent_review_requests SET status = 'processing', started_at = ? WHERE id = ?")
    .run(new Date(Date.now() - 31 * 60_000).toISOString(), w.ids.review!);
  return w;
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

/** Fails the next `BEGIN IMMEDIATE` that waits for the lock with `errcode`, after `act`; then counts what is read how. */
function failingLock(store: WorkIntelligenceStore, errcode: number, act: () => void = () => undefined) {
  const db = store.databaseHandle;
  const exec = db.exec.bind(db);
  const prepare = db.prepare.bind(db);
  const waits = () => (prepare("PRAGMA busy_timeout").get() as { timeout: number }).timeout > 0;
  const after = { failed: false, transactions: 0, outside: [] as string[] };
  vi.spyOn(db, "exec").mockImplementation((sql) => {
    if (sql === "BEGIN IMMEDIATE" && waits()) {
      act();
      after.failed = true;
      throw Object.assign(new Error("synthetic"), { errcode });
    }
    if (after.failed && sql.startsWith("BEGIN")) after.transactions += 1;
    exec(sql);
  });
  vi.spyOn(db, "prepare").mockImplementation((sql) => {
    if (after.failed && !db.isTransaction) after.outside.push(sql);
    return prepare(sql);
  });
  return after;
}

describe("a call sent again while the database cannot be written", () => {
  it.each(EVERY)("answers %s that is stored: %s", (name, way) => {
    const w = sent();
    const before = stored(w);
    const call = () => CALLS[name](w);
    expect(UNWRITABLE[way](w.store.databaseHandle, call)).toMatchObject({ duplicate: true });
    expect(stored(w)).toBe(before);
  });

  it.each(WAYS)("tells other verdicts under the same key apart: %s", (way) => {
    const w = sent();
    const answer = UNWRITABLE[way](w.store.databaseHandle, () => submit(w, "Other words."));
    expect(answer).toMatchObject({ outcome: "rejected", reason: "idempotency_conflict" });
  });

  it.each(WAYS)("tells a key another project's request holds apart: %s", (way) => {
    const w = sent();
    const other = w.store.addProject("Meadow", `${w.root}/../meadow`);
    w.store.updateProject(other.id, { status: "tracked" });
    const call = () => w.store.createAgentReviewRequest({ projectId: other.id, idempotencyKey: "open" });
    expect(UNWRITABLE[way](w.store.databaseHandle, call)).toMatchObject({ reason: "idempotency_conflict" });
  });

  it.each(WAYS)("says why when nothing is stored under the key: %s", (way) => {
    const w = worlds.open({ input: () => ({}) });
    const before = stored(w);
    expect(reasonOf(() => UNWRITABLE[way](w.store.databaseHandle, () => submit(w)))).toBe(way);
    expect(stored(w)).toBe(before);
  });

  it.each(["busy", "read_only"] as const)("does not take the open request for the one of a new key: %s", (way) => {
    const w = sent();
    expect(reasonOf(() => UNWRITABLE[way](w.store.databaseHandle, () => request(w, "new")))).toBe(way);
  });
});

describe("a call sent again for a project that changed while it waited", () => {
  const CHANGES = {
    paused: DISTURBANCES.pause,
    deleted: DISTURBANCES.delete,
    recreated: DISTURBANCES.recreate,
    moved: (w: WriteWorld) =>
      void w.user.databaseHandle
        .prepare("UPDATE projects SET root_path = ? WHERE id = ?")
        .run(`${w.root}-elsewhere`, w.projectId),
  };
  const cases = NAMES.flatMap((name) =>
    (Object.keys(CHANGES) as Array<keyof typeof CHANGES>).map((c) => [name, c] as const),
  );

  it.each(cases)("does not answer %s from before: %s", (name, change) => {
    const w = sent();
    const after = failingLock(w.store, 5, () => CHANGES[change](w));
    expect(reasonOf(() => CALLS[name](w))).toBe("busy");
    expect(after.failed).toBe(true);
  });
});

describe("the read that stands in for the lock", () => {
  it.each(NAMES)("asks for the project and the stored answer of %s in one transaction", (name) => {
    const w = sent();
    const after = failingLock(w.store, 5);
    expect(CALLS[name](w)).toMatchObject({ duplicate: true });
    expect(after).toMatchObject({ transactions: 1, outside: [] });
  });

  it.each(NAMES)("is not made for an error that is not about writing: %s", (name) => {
    const w = sent();
    failingLock(w.store, 11);
    expect(() => CALLS[name](w)).toThrow("synthetic");
  });
});

describe("a call sent again while another process announces a long write and holds the lock", () => {
  const WAIT_MS = 300;
  const late = <T>(w: WriteWorld, call: () => T) => w.store.enterWrite(call, performance.now() + WAIT_MS);

  it.each(NAMES)("answers %s from what is stored once the wait at the entry is over", async (name) => {
    const w = sent();
    const before = stored(w);
    const holder = holdLongWrite(w.store.databaseHandle.location()!);
    const started = performance.now();
    try {
      expect(await late(w, () => CALLS[name](w))).toMatchObject({ duplicate: true });
    } finally {
      holder.release();
    }
    expect(performance.now() - started).toBeGreaterThan(WAIT_MS);
    expect(performance.now() - started).toBeLessThan(WAIT_MS + ANSWERS_WITHIN_MS);
    expect(stored(w)).toBe(before);
  });

  it("says what is running when nothing is stored under the key", async () => {
    const w = worlds.open({ input: () => ({}) });
    const holder = holdLongWrite(w.store.databaseHandle.location()!);
    try {
      await expect(late(w, () => submit(w))).rejects.toThrow(LongWriteInProgressError);
    } finally {
      holder.release();
    }
    expect(await late(w, () => submit(w))).toMatchObject({ duplicate: false });
  });
});

describe("under the lock", () => {
  it("recovers a request left half an hour ago before a new key is told it is open", () => {
    const w = sent();
    expect(request(w, "new")).toMatchObject({ duplicate: true, request: { id: w.ids.review, status: "failed" } });
  });
});
