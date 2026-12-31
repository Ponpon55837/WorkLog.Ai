import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import type { MetadataBackfillRequest } from "../../packages/core/src/index.js";
import { METADATA_BACKFILL_SOURCE_LIMIT } from "../../packages/storage/src/metadata-backfill-service.js";
import { at, copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

const LIMIT = METADATA_BACKFILL_SOURCE_LIMIT;

type Owner = ReturnType<Fixture["project"]>;

/** Adds `count` Sessions with a gap to a project. */
function addGaps(f: Fixture, owner: Owner, count: number): void {
  const id = f.finalize(owner, `${owner.id}-template`, { completedAt: at(1), files: ["src/a.ts"] });
  f.db.prepare("UPDATE sessions SET verification_json = NULL WHERE id = ?").run(id);
  const row = f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Record<string, unknown>;
  const copy = copyRows(f.db, "sessions", row);
  for (let index = 1; index < count; index += 1) {
    copy({ id: `${owner.id}-${index}`, idempotency_key: `${owner.id}-${index}` });
  }
}

function create(f: Fixture, input: { projectId?: string; idempotencyKey?: string } = {}) {
  const result = f.store.createMetadataBackfillRequest(input);
  if (result.outcome !== "metadata_backfill_request") throw new Error(result.outcome);
  return result;
}

function fill(f: Fixture, request: MetadataBackfillRequest, sessionIds: readonly string[]) {
  const result = f.store.applyMetadataBackfill({
    requestId: request.id,
    updates: sessionIds.map((sessionId) => ({
      sessionId,
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
    })),
  });
  if (result.outcome !== "backfill_applied") throw new Error(result.outcome);
  return result;
}

/** Fills Sessions behind the service, as another Agent does. */
function filledElsewhere(db: DatabaseSync, sessionIds: readonly string[]): void {
  const passed = db.prepare(`UPDATE sessions SET verification_json = '{"status":"passed"}' WHERE id = ?`);
  for (const id of sessionIds) passed.run(id);
}

function gapsOf(f: Fixture, owner?: Owner): number {
  const preview = f.store.previewMetadataBackfill({ ...(owner ? { projectRoot: owner.root } : {}), limit: 1 });
  if (preview.outcome !== "backfill_preview") throw new Error(preview.outcome);
  return preview.totals.needsBackfill;
}

/** More gaps in a project that has some. */
function addGapsLater(f: Fixture, owner: Owner, count: number): void {
  const row = f.db.prepare("SELECT * FROM sessions WHERE project_id = ? LIMIT 1").get(owner.id);
  const copy = copyRows(f.db, "sessions", row as Record<string, unknown>);
  for (let index = 0; index < count; index += 1) {
    copy({ id: `${owner.id}-later-${index}`, idempotency_key: `${owner.id}-later-${index}` });
  }
}

describe("the gaps a metadata backfill request left out", () => {
  it.each([
    ["one gap", 1, 0],
    ["as many as a request takes", LIMIT, 0],
    ["one more", LIMIT + 1, 1],
    ["three more", LIMIT + 3, 3],
  ])("says how many of %s a new request did not take", (_name, gaps, left) => {
    const f = fixture();
    addGaps(f, f.project("a"), gaps);

    const created = create(f);

    expect(created.request.sourceSessionIds).toHaveLength(gaps - left);
    expect(created.notCollected).toBe(left);
  });

  it("says the same of a resent key, of the open request another key meets and of a completed one", () => {
    const f = fixture();
    addGaps(f, f.project("a"), LIMIT + 3);
    const { request } = create(f, { idempotencyKey: "first" });

    expect(create(f, { idempotencyKey: "first" })).toMatchObject({ duplicate: true, notCollected: 3 });
    expect(create(f, { idempotencyKey: "second" })).toMatchObject({ duplicate: true, notCollected: 3 });

    const [last, ...others] = request.sourceSessionIds;
    filledElsewhere(f.db, others);
    expect(create(f, { idempotencyKey: "first" })).toMatchObject({ notCollected: 3 });

    const completed = fill(f, request, [last!]);
    expect(completed).toMatchObject({ request: { status: "completed" }, remainingItems: [], notCollected: 3 });
    expect(create(f, { idempotencyKey: "first" })).toMatchObject({ duplicate: true, notCollected: gapsOf(f) });
  });

  it("says the gaps still open when a read of the context completes the request", () => {
    const f = fixture();
    addGaps(f, f.project("a"), LIMIT + 3);
    const { request } = create(f);
    filledElsewhere(f.db, request.sourceSessionIds);

    expect(f.store.getMetadataBackfillContext({ requestId: request.id })).toMatchObject({
      request: { status: "completed" },
      items: [],
      notCollected: 3,
    });
  });

  it("counts a project's request against that project alone", () => {
    const f = fixture();
    const [a, b] = [f.project("a"), f.project("b")];
    addGaps(f, a, 2);
    addGaps(f, b, 5);

    expect(create(f, { projectId: a.id }).notCollected).toBe(0);
    addGapsLater(f, a, 4);
    expect(create(f, { projectId: a.id })).toMatchObject({ duplicate: true, notCollected: 4 });
  });

  it("is never negative when a project of the request is paused", () => {
    const f = fixture();
    const [a, b] = [f.project("a"), f.project("b")];
    addGaps(f, a, 4);
    addGaps(f, b, 2);
    const { request } = create(f, { idempotencyKey: "mine" });
    f.store.updateProject(a.id, { status: "paused" });

    expect(request.sourceSessionIds).toHaveLength(6);
    expect(create(f, { idempotencyKey: "mine" })).toMatchObject({ duplicate: true, notCollected: 0 });
    addGapsLater(f, b, 3);
    expect(create(f, { idempotencyKey: "mine" })).toMatchObject({ duplicate: true, notCollected: 3 });
  });

  it("does not count a source voided since", () => {
    const f = fixture();
    addGaps(f, f.project("a"), 3);
    const { request } = create(f, { idempotencyKey: "mine" });
    f.db.prepare("UPDATE sessions SET voided_at = ? WHERE id = ?").run(at(2), request.sourceSessionIds[0]!);

    expect(create(f, { idempotencyKey: "mine" }).notCollected).toBe(0);
  });

  it("reads both counts in one snapshot, whichever receipt says them", () => {
    const f = fixture();
    addGaps(f, f.project("a"), 3);
    const { request } = create(f, { idempotencyKey: "mine" });
    filledElsewhere(f.db, request.sourceSessionIds.slice(1));
    const prepare = f.db.prepare.bind(f.db);
    const counts: boolean[] = [];
    vi.spyOn(f.db, "prepare").mockImplementation((sql) => {
      if (/needs_backfill|COUNT\(\*\) AS count FROM json_each/.test(sql)) counts.push(f.db.isTransaction);
      return prepare(sql);
    });

    create(f, { idempotencyKey: "mine" });
    fill(f, request, request.sourceSessionIds.slice(0, 1));
    f.store.getMetadataBackfillContext({ requestId: request.id });

    expect(counts).toHaveLength(6);
    expect(counts).not.toContain(false);
  });
});
