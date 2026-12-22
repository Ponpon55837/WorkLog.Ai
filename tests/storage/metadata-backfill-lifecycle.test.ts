import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { at, fixture, type Fixture } from "../helpers/repro-fixture.js";

function gap(f: Fixture, owner: { root: string }, key: string): string {
  const id = f.finalize(owner, key, { completedAt: at(1), files: ["src/a.ts"] });
  f.db.prepare("UPDATE sessions SET verification_json = NULL WHERE id = ?").run(id);
  return id;
}

function create(f: Fixture, input: { projectId?: string; idempotencyKey?: string } = {}) {
  const result = f.store.createMetadataBackfillRequest(input);
  if (result.outcome !== "metadata_backfill_request") throw new Error(result.outcome);
  return result;
}

function fill(f: Fixture, sessionId: string, requestId?: string) {
  return f.store.applyMetadataBackfill({
    ...(requestId ? { requestId } : {}),
    updates: [{ sessionId, changedFiles: ["src/a.ts"], verification: { status: "passed" } }],
  });
}

function open(f: Fixture): number {
  const row = f.db
    .prepare("SELECT COUNT(*) AS n FROM metadata_backfill_requests WHERE status IN ('pending', 'processing')")
    .get() as { n: number };
  return row.n;
}

function statusOf(f: Fixture, requestId: string): string {
  const row = f.db.prepare("SELECT status FROM metadata_backfill_requests WHERE id = ?").get(requestId);
  return (row as { status: string }).status;
}

const minutes = (count: number) => vi.advanceTimersByTime(count * 60_000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-03-01T00:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("metadata backfill request creation", () => {
  it("keeps one open request however often it is asked for after a cancel", () => {
    const f = fixture();
    const owner = f.project("a");
    gap(f, owner, "one");
    f.store.cancelMetadataBackfillRequest(create(f).request.id);

    const answers = [create(f), create(f), create(f)];

    expect(open(f)).toBe(1);
    expect(answers.map((answer) => answer.duplicate)).toEqual([false, true, true]);
    expect(new Set(answers.map((answer) => answer.request.id)).size).toBe(1);
  });

  it.each(["completed", "failed", "cancelled"])("opens a new request for the same gaps after one %s", (end) => {
    const f = fixture();
    const owner = f.project("a");
    const id = gap(f, owner, "one");
    const first = create(f).request;
    if (end === "cancelled") f.store.cancelMetadataBackfillRequest(first.id);
    if (end === "failed") {
      f.store.getMetadataBackfillContext({ requestId: first.id });
      minutes(31);
    }
    if (end === "completed") {
      fill(f, id, first.id);
      f.db.prepare("UPDATE sessions SET verification_json = NULL WHERE id = ?").run(id);
    }

    const second = create(f);

    expect(second.duplicate).toBe(false);
    expect(second.request.id).not.toBe(first.id);
    expect(statusOf(f, first.id)).toBe(end);
  });

  it("answers a resent key with its own request, ended or not and with no gap left", () => {
    const f = fixture();
    const owner = f.project("a");
    const id = gap(f, owner, "one");
    const first = create(f, { idempotencyKey: "mine" }).request;
    fill(f, id, first.id);

    expect(f.store.createMetadataBackfillRequest({ idempotencyKey: "mine" })).toMatchObject({
      outcome: "metadata_backfill_request",
      duplicate: true,
      request: { id: first.id, status: "completed" },
    });
  });

  it("refuses a resent key of another scope", () => {
    const f = fixture();
    const owner = f.project("a");
    gap(f, owner, "one");
    create(f, { idempotencyKey: "mine" });

    expect(f.store.createMetadataBackfillRequest({ projectId: owner.id, idempotencyKey: "mine" })).toMatchObject({
      outcome: "idempotency_conflict",
    });
  });

  it("keeps the open requests of a project and of every project apart", () => {
    const f = fixture();
    const owner = f.project("a");
    gap(f, owner, "one");

    const all = create(f);
    const one = create(f, { projectId: owner.id });

    expect(one.duplicate).toBe(false);
    expect(create(f).request.id).toBe(all.request.id);
    expect(create(f, { projectId: owner.id }).request.id).toBe(one.request.id);
  });
});
