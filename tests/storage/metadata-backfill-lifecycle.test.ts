import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { at, copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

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

  it("answers with the newest open request of a scope an earlier version left two in", () => {
    const f = fixture();
    const owner = f.project("a");
    gap(f, owner, "one");
    const older = create(f).request;
    const template = f.db.prepare("SELECT * FROM metadata_backfill_requests").get() as Record<string, unknown>;
    minutes(1);
    // The state an earlier version left, which the index of this one refuses.
    f.db.exec("DROP INDEX idx_metadata_backfill_requests_open");
    copyRows(
      f.db,
      "metadata_backfill_requests",
      template,
    )({ id: "newer", idempotency_key: "newer", requested_at: new Date().toISOString() });

    const answer = create(f);

    expect(answer).toMatchObject({ duplicate: true, request: { id: "newer" } });
    expect(older.id).not.toBe("newer");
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

describe("metadata backfill request scope", () => {
  it("writes only the Sessions of the request's project, and every project's under a request for all", () => {
    const f = fixture();
    const owner = f.project("own");
    const other = f.project("other");
    const mine = gap(f, owner, "mine");
    const theirs = gap(f, other, "theirs");
    const update = (sessionId: string) => ({ sessionId, verification: { status: "passed" as const } });
    const stored = (sessionId: string) =>
      f.db.prepare("SELECT verification_json, change_seq FROM sessions WHERE id = ?").get(sessionId);
    const untouched = stored(theirs);
    const scoped = create(f, { projectId: owner.id }).request;

    const answer = f.store.applyMetadataBackfill({ requestId: scoped.id, updates: [update(mine), update(theirs)] });

    if (answer.outcome !== "backfill_applied") throw new Error(answer.outcome);
    expect(answer.updated.map((session) => session.id)).toEqual([mine]);
    expect(answer.failures).toEqual([{ sessionId: theirs, code: "not_found", reason: "Session was not found." }]);
    expect(stored(theirs)).toEqual(untouched);

    const all = create(f).request;
    const wide = f.store.applyMetadataBackfill({ requestId: all.id, updates: [update(theirs)] });
    if (wide.outcome !== "backfill_applied") throw new Error(wide.outcome);
    expect(wide.updated.map((session) => session.id)).toEqual([theirs]);
  });
});

describe("metadata backfill request completion", () => {
  /** An every-project request whose two gaps are then hidden: one project paused, the other's Session voided. */
  function hidden(f: Fixture) {
    const kept = f.project("kept");
    const paused = f.project("paused");
    const voided = gap(f, kept, "voided");
    const waiting = gap(f, paused, "waiting");
    const request = create(f).request;
    f.store.updateProject(paused.id, { status: "paused" });
    f.store.setSessionVoid({ sessionId: voided, voided: true, reason: "wrong record" });
    return { kept, paused, waiting, request };
  }

  it("does not count a paused or voided source as filled", () => {
    const f = fixture();
    const { request } = hidden(f);

    const read = f.store.getMetadataBackfillContext({ requestId: request.id });

    expect(read).toMatchObject({ items: [], request: { status: "processing" } });
    expect(statusOf(f, request.id)).toBe("processing");
  });

  it("times a request with nothing to fill out, and lets the new gap be asked for", () => {
    const f = fixture();
    const { kept, request } = hidden(f);
    f.store.getMetadataBackfillContext({ requestId: request.id });
    const added = gap(f, kept, "added");

    minutes(31);
    const next = create(f);

    expect(statusOf(f, request.id)).toBe("failed");
    expect(next.duplicate).toBe(false);
    expect(next.request.sourceSessionIds).toEqual([added]);
  });

  it("completes once the paused project's gap is filled and no live source has one", () => {
    const f = fixture();
    const { paused, waiting, request } = hidden(f);
    f.store.getMetadataBackfillContext({ requestId: request.id });
    f.store.updateProject(paused.id, { status: "tracked" });

    const applied = fill(f, waiting, request.id);

    expect(applied).toMatchObject({ request: { status: "completed" }, remainingItems: [] });
  });
});

describe("metadata backfill request cancelled while it is being read", () => {
  /** A read whose answer budget, first asked for between its row and its write, has another process cancel the request. */
  function readWhileCancelling(f: Fixture, requestId: string) {
    const other = new WorkIntelligenceStore(f.db.location()!);
    onTestFinished(() => other.close());
    let cancelled = false;
    const frame = () => {
      if (!cancelled) other.cancelMetadataBackfillRequest(requestId);
      cancelled = true;
      return 0;
    };
    f.store.getMetadataBackfillContext({
      requestId,
      budget: { capacity: Number.MAX_SAFE_INTEGER, frame, weigh: () => 1 },
    });
    expect(cancelled).toBe(true);
  }

  it("does not put a cancelled pending request back to processing", () => {
    const f = fixture({ onDisk: true });
    gap(f, f.project("a"), "one");
    const request = create(f).request;

    readWhileCancelling(f, request.id);

    expect(statusOf(f, request.id)).toBe("cancelled");
  });

  it("does not complete a cancelled request that has no gap left", () => {
    const f = fixture({ onDisk: true });
    const id = gap(f, f.project("a"), "one");
    const request = create(f).request;
    f.store.getMetadataBackfillContext({ requestId: request.id });
    fill(f, id);
    expect(statusOf(f, request.id)).toBe("processing");

    readWhileCancelling(f, request.id);

    expect(statusOf(f, request.id)).toBe("cancelled");
  });
});

/** A fixed-seed generator (mulberry32). */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

describe("metadata backfill request invariants over random histories", () => {
  interface RequestRow {
    id: string;
    project_id: string | null;
    status: string;
    source_session_ids_json: string;
  }

  const isOpen = (status: string) => status === "pending" || status === "processing";

  it("holds at most one open request a scope, and completes one exactly when no live source keeps a gap", () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 20; seed += 1) {
      const next = random(seed);
      const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
      const f = fixture();
      const owners = [f.project("a"), f.project("b")];
      const sessions: string[] = [];
      let added = 0;
      const tracked = () =>
        owners.filter(
          (owner) =>
            (f.db.prepare("SELECT status FROM projects WHERE id = ?").get(owner.id) as { status: string }).status ===
            "tracked",
        );
      const add = () => {
        const owner = pick(tracked());
        if (owner) sessions.push(gap(f, owner, `s${(added += 1)}`));
      };
      add();
      add();
      const rows = () =>
        f.db
          .prepare("SELECT id, project_id, status, source_session_ids_json FROM metadata_backfill_requests")
          .all() as unknown as RequestRow[];
      /** The sources of `row` that are not voided and still have a gap, in any project whatever its status. */
      const gapsOf = (row: RequestRow) =>
        (JSON.parse(row.source_session_ids_json) as string[]).filter((id) => {
          const session = f.db.prepare("SELECT voided_at, verification_json FROM sessions WHERE id = ?").get(id) as {
            voided_at: string | null;
            verification_json: string | null;
          };
          return session.voided_at === null && session.verification_json === null;
        }).length;
      const steps: Array<() => void> = [
        add,
        () => void f.store.createMetadataBackfillRequest(next() < 0.5 ? {} : { projectId: pick(owners).id }),
        () => {
          const row = pick(rows());
          if (row) f.store.cancelMetadataBackfillRequest(row.id);
        },
        () => minutes(next() < 0.5 ? 10 : 31),
        () => void fill(f, pick(sessions), pick([undefined, ...rows().map((row) => row.id)])),
        () => {
          const row = pick(rows());
          if (!row) return;
          const before = row.status;
          const read = f.store.getMetadataBackfillContext({ requestId: row.id });
          // A read from the start completes an open request with no gap left, and leaves any other open one processing.
          if (read.outcome !== "metadata_backfill_context" || !isOpen(before)) return;
          const after = statusOf(f, row.id);
          if (after !== "failed") expect(after).toBe(gapsOf(row) === 0 ? "completed" : "processing");
        },
        () => void f.store.updateProject(pick(owners).id, { status: next() < 0.5 ? "paused" : "tracked" }),
        () => {
          const id = pick(sessions);
          void f.store.setSessionVoid({ sessionId: id, voided: next() < 0.7, reason: "r" });
        },
      ];

      for (let step = 0; step < 60; step += 1) {
        const before = new Map(rows().map((row) => [row.id, row.status]));
        pick(steps)();
        const scopes = rows()
          .filter((row) => isOpen(row.status))
          .map((row) => row.project_id);
        expect(scopes.length, `seed ${seed} step ${step}`).toBe(new Set(scopes).size);
        for (const row of rows()) {
          seen.add(row.status);
          if (row.status !== "completed" || before.get(row.id) === "completed") continue;
          expect(gapsOf(row), `seed ${seed} step ${step}`).toBe(0);
        }
      }
      // Every open request ends: read it, so it is processing, and let the time pass.
      for (const owner of owners) f.store.updateProject(owner.id, { status: "tracked" });
      for (const row of rows()) f.store.getMetadataBackfillContext({ requestId: row.id });
      minutes(31);
      f.store.listMetadataBackfillRequests();
      expect(rows().filter((row) => isOpen(row.status))).toEqual([]);
    }
    expect([...seen].sort()).toEqual(["cancelled", "completed", "failed", "pending", "processing"]);
  }, 60_000);
});
