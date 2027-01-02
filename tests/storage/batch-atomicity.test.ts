/*
 * The two batch writes of the store, called without an outer transaction (the REST entries):
 *
 *   an item recorded as failed => nothing of that item is stored
 *   the call throws          => the database is as it was, the request's status included
 *   Git is asked, and every file read, before the write transaction opens
 *   an error of the environment (a SQLite result code that is not about the row) ends the batch; it is not an item's
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { git } from "../helpers/monorepo.js";
import { at, fixture, type Fixture } from "../helpers/repro-fixture.js";

const REFUSED = "synthetic refusal";
/** What a full disk says. */
const FULL = "database or disk is full";

/** Every row of every table, the search index's own tables included. */
function dump(db: DatabaseSync): Record<string, unknown[]> {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all() as Array<{ name: string }>;
  return Object.fromEntries(tables.map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]));
}

const count = (db: DatabaseSync, table: string) =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

/** Text that compresses nowhere and matches no secret shape, to make each item take pages of its own. */
const bulk = (seed: number) =>
  Array.from({ length: 1_500 }, (_, line) => `pruned cache line ${seed} of ${line} rows.`).join("\n");

function fillTheDisk(db: DatabaseSync, spare: number): void {
  const { page_count: pages } = db.prepare("PRAGMA page_count").get() as { page_count: number };
  db.exec(`PRAGMA max_page_count = ${pages + spare}`);
}

const freeTheDisk = (db: DatabaseSync) => db.exec("PRAGMA max_page_count = 1000000");

/** `count` completed handoffs named h1..hN in the project's handoff folder. */
function handoffs(f: Fixture, total: number, content: (n: number) => string = () => "Pruned the synthetic cache.") {
  const owner = f.project("orchard");
  mkdirSync(join(owner.root, ".openspec/handoffs"), { recursive: true });
  const paths = Array.from({ length: total }, (_, index) => `.openspec/handoffs/h${index + 1}.md`);
  paths.forEach((path, index) =>
    writeFileSync(
      join(owner.root, path),
      `# H${index + 1}\n\nStatus: complete\nRecorded date: 2026-09-14\n\n## Summary\n${content(index + 1)}\n`,
    ),
  );
  return { owner, run: () => f.store.importHandoffs({ projectRoot: owner.root, sourcePaths: paths }) };
}

/** `total` Sessions with no changed files and no verification, and a request for them. */
function gaps(f: Fixture, total: number) {
  const owner = f.project("orchard");
  const ids = Array.from({ length: total }, (_, index) => {
    const id = f.finalize(owner, `gap-${index}`, { completedAt: at(1), files: [] });
    f.db.prepare("UPDATE sessions SET verification_json = NULL, changed_files_json = '[]' WHERE id = ?").run(id);
    return id;
  });
  const created = f.store.createMetadataBackfillRequest({ projectId: owner.id });
  if (created.outcome !== "metadata_backfill_request") throw new Error(created.outcome);
  return { owner, ids, requestId: created.request.id };
}

const update = (sessionId: string, seed = 0) => ({
  sessionId,
  changedFiles: Array.from({ length: 60 }, (_, file) => `src/area-${seed}/module-${file}-${"x".repeat(80)}.ts`),
  verification: { status: "passed" as const, summary: "Synthetic check passed." },
});

const statusOf = (f: Fixture, requestId: string) =>
  (
    f.db.prepare("SELECT status FROM metadata_backfill_requests WHERE id = ?").get(requestId) as {
      status: string;
    }
  ).status;

/** Refuses a row of `table` written for one item: the events of a handoff, the verification history of a backfill. */
function refuse(
  f: Fixture,
  table: "work_events" | "session_verification_updates",
  where: string,
  message: string,
  errcode?: number,
) {
  f.db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON ${table} WHEN ${where}
    BEGIN SELECT RAISE(ABORT, '${message}'); END`);
  if (errcode === undefined) return;
  // A trigger always answers SQLITE_CONSTRAINT; the statement throws the code asked for instead.
  const prepare = f.db.prepare.bind(f.db);
  vi.spyOn(f.db, "prepare").mockImplementation((sql) => {
    const statement = prepare(sql);
    const run = statement.run.bind(statement) as (...values: unknown[]) => ReturnType<typeof statement.run>;
    statement.run = ((...values: unknown[]) => {
      try {
        return run(...values);
      } catch (error) {
        throw (error as Error).message === message ? Object.assign(error as Error, { errcode }) : error;
      }
    }) as typeof statement.run;
    return statement;
  });
}

const titled = (title: string) => `(SELECT title FROM sessions WHERE id = NEW.session_id) = '${title}'`;

describe("a full disk at the k-th item", () => {
  it("throws it, stores nothing of the handoff batch, and a resend stores all of it once", () => {
    const f = fixture({ onDisk: true });
    const batch = handoffs(f, 5, bulk);
    const before = dump(f.db);
    const finalize = vi.spyOn(f.store, "finalizeSession");

    fillTheDisk(f.db, 30);
    expect(() => batch.run()).toThrow(/database or disk is full/);
    // Some items were written before the one that did not fit.
    expect(finalize.mock.calls.length).toBeGreaterThan(1);
    expect(finalize.mock.calls.length).toBeLessThan(5);
    expect(dump(f.db)).toEqual(before);

    freeTheDisk(f.db);
    const again = batch.run();
    expect(again).toMatchObject({ outcome: "imported", skipped: [], failures: [] });
    expect(count(f.db, "sessions")).toBe(5);
  });

  it("throws it, leaves Sessions and request as they were, and a resend writes all of it once", () => {
    const f = fixture({ onDisk: true });
    const { ids, requestId } = gaps(f, 5);
    const input = { requestId, updates: ids.map((id, index) => update(id, index)) };
    const before = dump(f.db);
    const written = vi.spyOn(f.store, "updateSessionMetadata");

    fillTheDisk(f.db, 10);
    expect(() => f.store.applyMetadataBackfill(input)).toThrow(/database or disk is full/);
    expect(written.mock.calls.length).toBeGreaterThan(1);
    expect(written.mock.calls.length).toBeLessThan(5);
    expect(statusOf(f, requestId)).toBe("pending");
    expect(dump(f.db)).toEqual(before);

    freeTheDisk(f.db);
    const again = f.store.applyMetadataBackfill(input);
    expect(again).toMatchObject({ outcome: "backfill_applied", failures: [] });
    expect(again).toMatchObject({ request: { status: "completed" } });
    expect(count(f.db, "session_verification_updates")).toBe(5);
  });
});

describe("a failure after the items of a backfill", () => {
  it("undoes the batch and the claim when the request cannot be marked completed", () => {
    const f = fixture();
    const { ids, requestId } = gaps(f, 2);
    f.db.exec(`CREATE TRIGGER refuse BEFORE UPDATE ON metadata_backfill_requests WHEN NEW.status = 'completed'
      BEGIN SELECT RAISE(ABORT, '${REFUSED}'); END`);
    const before = dump(f.db);

    expect(() => f.store.applyMetadataBackfill({ requestId, updates: ids.map((id) => update(id)) })).toThrow(REFUSED);

    expect(statusOf(f, requestId)).toBe("pending");
    expect(dump(f.db)).toEqual(before);
  });

  it("undoes the batch and the claim when the remaining items cannot be read", () => {
    const f = fixture();
    const { ids, requestId } = gaps(f, 2);
    const service = (f.store as unknown as { metadataBackfillService: { contextPage: () => unknown } })
      .metadataBackfillService;
    vi.spyOn(service, "contextPage").mockImplementation(() => {
      throw new Error(REFUSED);
    });
    const before = dump(f.db);

    expect(() => f.store.applyMetadataBackfill({ requestId, updates: ids.map((id) => update(id)) })).toThrow(REFUSED);

    expect(statusOf(f, requestId)).toBe("pending");
    expect(dump(f.db)).toEqual(before);
  });
});

describe("an ordinary error", () => {
  it("fails only the handoff it belongs to", () => {
    const f = fixture();
    const batch = handoffs(f, 3);
    refuse(f, "work_events", titled("H2"), REFUSED);

    const result = batch.run();

    expect(result).toMatchObject({ failures: [{ sourcePath: ".openspec/handoffs/h2.md", detail: REFUSED }] });
    expect(count(f.db, "sessions")).toBe(2);
  });

  it("fails only the Session it belongs to", () => {
    const f = fixture();
    const { ids, requestId } = gaps(f, 3);
    refuse(f, "session_verification_updates", `NEW.session_id = '${ids[1]}'`, REFUSED);

    const result = f.store.applyMetadataBackfill({ requestId, updates: ids.map((id) => update(id)) });

    expect(result).toMatchObject({ failures: [{ sessionId: ids[1], reason: REFUSED }] });
    expect(count(f.db, "session_verification_updates")).toBe(2);
    expect(statusOf(f, requestId)).toBe("processing");
  });

  it("answers every item when all of them fail", () => {
    const f = fixture();
    const batch = handoffs(f, 2);
    refuse(f, "work_events", "1", REFUSED);

    expect(batch.run()).toMatchObject({ imported: [], failures: [{ detail: REFUSED }, { detail: REFUSED }] });
    expect(count(f.db, "sessions")).toBe(0);
  });
});

describe("an error of the environment", () => {
  it.each([
    ["the first item", 1],
    ["the last item", 3],
  ])("ends a handoff batch at %s", (_name, item) => {
    const f = fixture();
    const batch = handoffs(f, 3);
    refuse(f, "work_events", titled(`H${item}`), FULL, 13);
    const before = dump(f.db);

    expect(() => batch.run()).toThrow(FULL);
    expect(dump(f.db)).toEqual(before);
  });

  it.each([
    ["the first item", 0],
    ["the last item", 2],
  ])("ends a backfill at %s", (_name, item) => {
    const f = fixture();
    const { ids, requestId } = gaps(f, 3);
    refuse(f, "session_verification_updates", `NEW.session_id = '${ids[item]}'`, FULL, 13);
    const before = dump(f.db);

    expect(() => f.store.applyMetadataBackfill({ requestId, updates: ids.map((id) => update(id)) })).toThrow(FULL);
    expect(dump(f.db)).toEqual(before);
  });
});

describe("words of an environment error in an item's own failure", () => {
  // The path is the caller's text, and the refusal quotes it.
  const outside = "../SQLITE_BUSY ENOSPC disk I/O error file is not a database/a.ts";

  it("fails only the Session it belongs to", () => {
    const f = fixture();
    const { ids, requestId } = gaps(f, 3);
    const updates = ids.map((id, index) => (index === 1 ? { ...update(id), changedFiles: [outside] } : update(id)));

    expect(f.store.applyMetadataBackfill({ requestId, updates })).toMatchObject({
      updated: [{ id: ids[0] }, { id: ids[2] }],
      failures: [{ sessionId: ids[1], reason: expect.stringContaining("SQLITE_BUSY") }],
    });
  });

  it("fails only the handoff it belongs to", () => {
    const f = fixture();
    const batch = handoffs(f, 3);
    refuse(f, "work_events", titled("H2"), "SQLITE_FULL: database is locked");

    expect(batch.run()).toMatchObject({
      imported: [{ title: "H1" }, { title: "H3" }],
      failures: [{ sourcePath: ".openspec/handoffs/h2.md", reason: "import_failed" }],
    });
  });
});

describe("the edges of a batch", () => {
  it("answers an empty handoff batch and an empty backfill", () => {
    const f = fixture();
    const batch = handoffs(f, 1);
    expect(f.store.importHandoffs({ projectRoot: batch.owner.root, sourcePaths: [] })).toMatchObject({
      outcome: "imported",
      imported: [],
      failures: [],
    });
    expect(f.store.applyMetadataBackfill({ updates: [] })).toMatchObject({
      outcome: "backfill_applied",
      requestedCount: 0,
      updated: [],
      failures: [],
    });
  });

  it("writes a batch of one", () => {
    const f = fixture();
    const batch = handoffs(f, 1);
    expect(batch.run()).toMatchObject({ imported: [{ title: "H1" }], failures: [] });
    const [id] = (f.db.prepare("SELECT id FROM sessions").all() as Array<{ id: string }>).map((row) => row.id);
    expect(f.store.applyMetadataBackfill({ updates: [update(id!)] })).toMatchObject({ updated: [{ id }] });
  });

  it("writes nothing for a request that does not exist, the recovery of a stale one included", () => {
    const f = fixture();
    const { ids, requestId } = gaps(f, 1);
    f.db
      .prepare("UPDATE metadata_backfill_requests SET status = 'processing', started_at = ? WHERE id = ?")
      .run("2000-01-01T00:00:00.000Z", requestId);
    const before = dump(f.db);

    expect(f.store.applyMetadataBackfill({ requestId: "no-such-request", updates: [update(ids[0]!)] })).toEqual({
      outcome: "not_found",
      requestId: "no-such-request",
    });
    expect(dump(f.db)).toEqual(before);
  });

  it("writes nothing for a cancelled request, and does not throw", () => {
    const f = fixture();
    const { ids, requestId } = gaps(f, 1);
    f.store.cancelMetadataBackfillRequest(requestId);
    const before = dump(f.db);

    expect(f.store.applyMetadataBackfill({ requestId, updates: [update(ids[0]!)] })).toMatchObject({
      outcome: "metadata_backfill_request_not_ready",
    });
    expect(dump(f.db)).toEqual(before);
  });
});

describe("Git of a batch", () => {
  it("is asked before the write transaction, for a commit prefix sent without an observation", () => {
    const f = fixture();
    const owner = f.project("orchard");
    git(owner.root, "init", "-q", "-b", "main");
    writeFileSync(join(owner.root, "a.txt"), "a\n");
    git(owner.root, "add", ".");
    git(owner.root, "commit", "-q", "-m", "first");
    const head = String(git(owner.root, "rev-parse", "HEAD")).trim();
    const id = f.finalize(owner, "prefix", { completedAt: at(1), files: ["a.txt"] });

    const result = f.store.applyMetadataBackfill({
      updates: [{ sessionId: id, git: { commitSha: head.slice(0, 10) } }],
    });

    expect(result).toMatchObject({ failures: [], updated: [{ id, commitSha: head }] });
  });
});

describe("the files of a handoff batch", () => {
  it("are read before the write transaction opens", () => {
    const f = fixture();
    const batch = handoffs(f, 3);
    const inside: string[] = [];
    const observe = f.store.observeFinalize.bind(f.store);
    vi.spyOn(f.store, "observeFinalize").mockImplementation((input, context) => {
      if (f.db.isTransaction) inside.push(input.title);
      return observe(input, context);
    });

    expect(batch.run()).toMatchObject({ imported: [{ title: "H1" }, { title: "H2" }, { title: "H3" }] });
    expect(f.store.observeFinalize).toHaveBeenCalledTimes(3);
    expect(inside).toEqual([]);
  });
});

describe("a record that cannot be read back after its write", () => {
  const unreadable = (f: Fixture, id: string) => {
    const read = f.store.getSessionById.bind(f.store);
    vi.spyOn(f.store, "getSessionById").mockImplementation((sessionId) =>
      sessionId === id ? undefined : read(sessionId),
    );
  };

  it("is a failed item that stored nothing", () => {
    const f = fixture();
    const { ids, requestId } = gaps(f, 2);
    const session = () => ({
      row: f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(ids[1]!),
      events: f.db.prepare("SELECT * FROM work_events WHERE session_id = ? ORDER BY id").all(ids[1]!),
    });
    const before = session();
    unreadable(f, ids[1]!);

    const result = f.store.applyMetadataBackfill({ requestId, updates: ids.map((id) => update(id)) });

    expect(result).toMatchObject({
      failures: [{ sessionId: ids[1], reason: "Session metadata was updated but could not be loaded." }],
    });
    expect(session()).toEqual(before);
  });

  it.each([
    [
      "metadata",
      (f: Fixture, id: string) => f.store.updateSessionMetadata(update(id)),
      /metadata was updated but could not be loaded/,
    ],
    [
      "verification",
      (f: Fixture, id: string) => f.store.updateSessionVerification(id, { status: "failed" }, "agent"),
      /verification was updated but could not be loaded/,
    ],
  ])("leaves the %s as it was", (_name, write, message) => {
    const f = fixture();
    const { ids } = gaps(f, 1);
    const before = dump(f.db);
    unreadable(f, ids[0]!);

    expect(() => write(f, ids[0]!)).toThrow(message);
    expect(dump(f.db)).toEqual(before);
  });
});
