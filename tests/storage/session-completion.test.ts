/*
 * One rule for a record that passes from in progress to done, whichever entry does it:
 *   completes(prev, next) <=> prev.status = in_progress and next.status != in_progress
 * and then, in the same transaction: the receipt revision moves, G becomes what is known at completion (unknown for the
 * Web and REST verification writes), the value replaced is kept in a server event, the identity of the checkout goes.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { at, fixture, type Fixture } from "../helpers/repro-fixture.js";

const OID = "a".repeat(40);
const LATER_OID = "b".repeat(40);
const FILE = "src/a.ts";

afterEach(() => {
  vi.useRealTimers();
});

/** A start record whose commit is a claim (no start source says it), with the identity facts a start leaves. */
function start(f: Fixture, name: string) {
  const owner = f.project(name);
  const make = () =>
    f.store.finalizeSession({
      projectRoot: owner.root,
      idempotencyKey: `${name}-key`,
      title: "Fictional start",
      summary: "Fictional work begins.",
      git: { commitSha: OID, branch: "main" },
      changedFiles: [FILE],
      verification: { status: "in_progress" },
    });
  const made = make();
  if (made.outcome !== "finalized") throw new Error("Expected a finalized Session.");
  const id = made.session.id;
  const insert = f.db.prepare(
    `INSERT INTO work_events (id, session_id, type, summary, details_json, occurred_at, origin)
     VALUES (?, ?, 'note', 'fact', ?, ?, 'server')`,
  );
  insert.run(`${id}-base`, id, JSON.stringify({ field: "segmentBase", local: "c".repeat(64) }), at(1));
  insert.run(`${id}-print`, id, JSON.stringify({ field: "baselineFingerprint", worktree: "d".repeat(64) }), at(1));
  return { owner, id, key: `${name}-key` };
}

function stored(db: DatabaseSync, id: string) {
  const row = db
    .prepare(
      `SELECT commit_sha, git_branch, checkout, receipt_revision, completed_at,
              json_extract(verification_json, '$.status') AS status FROM sessions WHERE id = ?`,
    )
    .get(id) as Record<
    "commit_sha" | "git_branch" | "checkout" | "receipt_revision" | "completed_at" | "status",
    unknown
  >;
  const events = db
    .prepare("SELECT details_json FROM work_events WHERE session_id = ? AND origin = 'server' ORDER BY occurred_at")
    .all(id) as Array<{ details_json: string }>;
  const details = events.map((event) => JSON.parse(event.details_json) as Record<string, unknown>);
  return {
    ...row,
    receipt: Number(row.receipt_revision),
    git: details.filter((entry) => entry.field === "git"),
    local: details.filter((entry) => entry.field === "segmentBase" || entry.field === "baselineFingerprint").length,
  };
}

const revision = (db: DatabaseSync) =>
  Number((db.prepare("SELECT data_revision AS r FROM change_revisions").get() as { r: number }).r);

const completion = (s: ReturnType<typeof start>) => ({
  projectRoot: s.owner.root,
  idempotencyKey: s.key,
  title: "Fictional start",
  summary: "Fictional work is done.",
  verification: { status: "passed" as const },
});

/**
 * Every caller that completes a start record, each with the store calls it makes (the transports are not run).
 * The list is `git grep -nE "updateSessionVerification|updateSessionMetadata|saveSessionEdits|finalizeSession\("`
 * over packages/*\/src and apps/*\/src. The eighth caller, the handoff import, only makes new records: below.
 */
const ENTRIES: ReadonlyArray<[string, (f: Fixture, s: ReturnType<typeof start>) => void]> = [
  [
    "MCP finalize",
    (f, s) => {
      const request = completion(s);
      const done = f.store.finalizeSession(request, {}, f.store.observeFinalize(request));
      if (done.outcome !== "finalized") throw new Error(done.outcome);
    },
  ],
  [
    "REST finalize",
    (f, s) => {
      const done = f.store.finalizeSession(completion(s));
      if (done.outcome !== "finalized") throw new Error(done.outcome);
    },
  ],
  [
    "MCP metadata update",
    (f, s) => {
      const request = { sessionId: s.id, verification: { status: "passed" as const } };
      const done = f.store.updateSessionMetadata(request, f.store.observeSessionMetadata(request));
      if (done.outcome !== "updated") throw new Error(done.outcome);
    },
  ],
  [
    "REST metadata update",
    (f, s) => {
      const done = f.store.updateSessionMetadata({ sessionId: s.id, verification: { status: "passed" } });
      if (done.outcome !== "updated") throw new Error(done.outcome);
    },
  ],
  [
    "metadata backfill",
    (f, s) => {
      const done = f.store.applyMetadataBackfill({
        updates: [{ sessionId: s.id, verification: { status: "passed" } }],
      });
      if (done.outcome !== "backfill_applied" || done.updated.length !== 1) throw new Error(JSON.stringify(done));
    },
  ],
  [
    "REST verification",
    (f, s) => {
      const done = f.store.updateSessionVerification(s.id, { status: "passed" }, "web");
      if (done.outcome !== "updated") throw new Error(done.outcome);
    },
  ],
  [
    "web save",
    (f, s) => {
      const read = f.store.getSessionDetail(s.id);
      const done = f.store.saveSessionEdits(
        {
          sessionId: s.id,
          idempotencyKey: "save-1",
          baseVersion: read!.session.writeRevision!,
          verification: { status: "passed" },
        },
        "web",
      );
      if (done.outcome !== "session_edits_saved") throw new Error(done.outcome);
    },
  ],
];

/** A start record, then a page reviewed over later work on the same file; returns what the page has not read yet. */
function startBehindAPage() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse(at(9)));
  const f = fixture();
  const s = start(f, "a");
  const cited = f.finalize(s.owner, "cited", { completedAt: at(10), files: [FILE] });
  f.finalize(s.owner, "latest", { completedAt: at(12), files: ["src/b.ts"] });
  vi.setSystemTime(Date.parse(at(13)));
  const page = { projectRoot: s.owner.root, slug: "architecture" };
  f.store.requestKnowledgePageUpdate(page);
  const context = f.store.getKnowledgePageContext(page);
  if (context.outcome !== "knowledge_page_context" || !("mode" in context)) throw new Error("Expected a full read.");
  const saved = f.store.saveKnowledgePage({
    ...page,
    idempotencyKey: "v1",
    sections: [{ heading: "Fictional", content: "The work is cited here.", sourceSessionIds: [cited] }],
    reviewToken: context.reviewToken,
  });
  if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
  vi.setSystemTime(Date.parse(at(20)));
  const unread = () => {
    const listed = f.store.listKnowledgePages({ projectRoot: s.owner.root });
    if (listed.outcome !== "knowledge_pages") throw new Error(listed.outcome);
    return listed.items[0]?.newSessionCount ?? 0;
  };
  return { f, s, unread };
}

describe.each(ENTRIES)("a start record completed by %s", (_name, complete) => {
  it("moves the receipt revision, keeps the replaced Git value and drops the checkout identity", () => {
    const f = fixture();
    const s = start(f, "a");
    const before = revision(f.db);

    complete(f, s);

    const after = stored(f.db, s.id);
    expect(after.status).toBe("passed");
    expect(after.receipt).toBeGreaterThan(before);
    expect(after.local).toBe(0);
    expect([after.commit_sha, after.git_branch, after.checkout]).toEqual([null, null, null]);
    expect(after.git).toEqual([{ field: "git", previous: { commitSha: OID, branch: "main", checkout: null } }]);
  });

  it("is listed for a page that was reviewed before it was completed", () => {
    const { f, s, unread } = startBehindAPage();
    expect(unread()).toBe(0);

    complete(f, s);

    expect(unread()).toBe(1);
  });

  it("changes nothing at all when the event cannot be written", () => {
    const f = fixture();
    const s = start(f, "a");
    f.db.exec(
      `CREATE TRIGGER refuse_git_event BEFORE INSERT ON work_events
       WHEN json_extract(NEW.details_json, '$.field') = 'git' BEGIN SELECT RAISE(ABORT, 'refused'); END`,
    );
    const before = stored(f.db, s.id);
    const revisionBefore = revision(f.db);

    expect(() => complete(f, s)).toThrow(/refused/);

    expect(stored(f.db, s.id)).toEqual(before);
    expect(revision(f.db)).toBe(revisionBefore);
  });
});

describe("a handoff import while a start record is open", () => {
  it("makes its own record and leaves the start record in progress with its facts", () => {
    const f = fixture();
    const s = start(f, "a");
    mkdirSync(join(s.owner.root, ".openspec", "handoffs"), { recursive: true });
    writeFileSync(
      join(s.owner.root, ".openspec", "handoffs", "done.md"),
      "# Fictional start\n\nStatus: completed\nCompleted: 2026-01-02\n\n## Summary\n\nFictional work is done.\n",
    );
    const before = stored(f.db, s.id);

    const imported = f.store.importHandoffs({
      projectRoot: s.owner.root,
      sourcePaths: [".openspec/handoffs/done.md"],
    });

    if (imported.outcome !== "imported") throw new Error(imported.outcome);
    expect(imported.imported).toHaveLength(1);
    expect(imported.imported[0]!.id).not.toBe(s.id);
    expect(stored(f.db, s.id)).toEqual(before);
  });
});

describe("what a completion does not do", () => {
  it("keeps G and writes nothing more on a change between done states, or on a replayed finalize", () => {
    const f = fixture();
    const owner = f.project("a");
    const request = {
      projectRoot: owner.root,
      idempotencyKey: "done",
      title: "Fictional done",
      summary: "Fictional work.",
      git: { commitSha: OID, branch: "main" },
      verification: { status: "passed" as const },
    };
    const made = f.store.finalizeSession(request);
    if (made.outcome !== "finalized") throw new Error(made.outcome);
    const id = made.session.id;
    const untouched = stored(f.db, id);
    const data = revision(f.db);
    expect(f.store.finalizeSession(request)).toMatchObject({ outcome: "finalized", duplicate: true });
    expect(stored(f.db, id)).toEqual(untouched);
    expect(revision(f.db)).toBe(data);

    f.store.updateSessionVerification(id, { status: "failed" }, "agent");
    f.store.updateSessionMetadata({ sessionId: id, verification: { status: "passed" } });
    const after = stored(f.db, id);
    expect([after.commit_sha, after.git_branch]).toEqual([OID, "main"]);
    expect(after.git).toEqual([]);
  });

  it("keeps the identity facts when a rewrite gives a completion time and stays in progress", () => {
    const f = fixture();
    const s = start(f, "a");
    // A fingerprint that reads back, as a start leaves one.
    f.db.prepare("UPDATE work_events SET details_json = ? WHERE id = ?").run(
      JSON.stringify({
        field: "baselineFingerprint",
        capturedAt: at(1),
        worktree: "d".repeat(64),
        paths: [{ path: "src/a.ts", index: "e".repeat(40), worktree: "f".repeat(40) }],
      }),
      `${s.id}-print`,
    );

    const rewritten = f.store.finalizeSession({
      projectRoot: s.owner.root,
      idempotencyKey: s.key,
      title: "Fictional start",
      summary: "Fictional work goes on.",
      completedAt: at(2),
      verification: { status: "in_progress" },
    });

    expect(rewritten).toMatchObject({ outcome: "finalized", duplicate: false });
    expect(stored(f.db, s.id)).toMatchObject({ status: "in_progress", local: 2 });
  });

  it("keeps the value observed at an earlier completion when the record is opened and completed again", () => {
    const f = fixture();
    const s = start(f, "a");
    // The start source says the start's HEAD; the record holds the HEAD of a completion that came after it.
    f.db
      .prepare(
        `INSERT INTO work_events (id, session_id, type, summary, details_json, occurred_at, origin)
         VALUES (?, ?, 'note', 'fact', ?, ?, 'server')`,
      )
      .run(
        `${s.id}-start`,
        s.id,
        JSON.stringify({ field: "startSource", ref: "main", headCommit: OID, branch: "main", observedAt: at(1) }),
        at(1),
      );
    f.db.prepare("UPDATE sessions SET commit_sha = ?, checkout = 'main' WHERE id = ?").run(LATER_OID, s.id);

    f.store.updateSessionVerification(s.id, { status: "passed" }, "agent");

    expect(stored(f.db, s.id).git).toEqual([
      { field: "git", previous: { commitSha: LATER_OID, branch: "main", checkout: "main" } },
    ]);
    // Opened again and completed in place: the event of the earlier completion stays.
    f.store.updateSessionVerification(s.id, { status: "in_progress" }, "agent");
    f.store.finalizeSession({
      projectRoot: s.owner.root,
      idempotencyKey: s.key,
      title: "Fictional start",
      summary: "Fictional work is done again.",
      verification: { status: "passed" },
    });
    expect(stored(f.db, s.id).git).toHaveLength(1);
  });

  it("does not keep a value the start source already says", () => {
    const f = fixture();
    const s = start(f, "a");
    f.db
      .prepare(
        `INSERT INTO work_events (id, session_id, type, summary, details_json, occurred_at, origin)
         VALUES (?, ?, 'note', 'fact', ?, ?, 'server')`,
      )
      .run(
        `${s.id}-start`,
        s.id,
        JSON.stringify({ field: "startSource", ref: "main", headCommit: OID, branch: "main", observedAt: at(1) }),
        at(1),
      );
    f.db.prepare("UPDATE sessions SET checkout = 'main' WHERE id = ?").run(s.id);

    f.store.updateSessionVerification(s.id, { status: "passed" }, "agent");

    expect(stored(f.db, s.id).git).toEqual([]);
  });
});

describe("a restore and a corrected completion time", () => {
  function done() {
    const f = fixture();
    const owner = f.project("a");
    const id = f.finalize(owner, "one", { completedAt: at(5), files: ["src/a.ts"] });
    return { f, id };
  }

  it("moves the receipt revision when a restore makes the record readable again", () => {
    const { f, id } = done();
    f.store.setSessionVoid({ sessionId: id, voided: true, reason: "fictional" });
    const before = revision(f.db);

    f.store.setSessionVoid({ sessionId: id, voided: false });

    expect(stored(f.db, id).receipt).toBeGreaterThan(before);
  });

  it("leaves it on a voided record that finalize completes, and moves it when that record is restored", () => {
    const f = fixture();
    const s = start(f, "a");
    f.store.setSessionVoid({ sessionId: s.id, voided: true, reason: "fictional" });
    const voided = stored(f.db, s.id).receipt;

    f.store.finalizeSession(completion(s));

    expect(stored(f.db, s.id)).toMatchObject({ status: "passed", receipt: voided });
    f.store.setSessionVoid({ sessionId: s.id, voided: false });
    expect(stored(f.db, s.id).receipt).toBeGreaterThan(voided);
  });

  it("moves it for a completion time corrected to earlier, and not to later", () => {
    const { f, id } = done();
    const start = stored(f.db, id).receipt;

    f.store.updateSessionMetadata({ sessionId: id, completedAt: at(6) });
    expect(stored(f.db, id).receipt).toBe(start);

    const before = revision(f.db);
    f.store.updateSessionMetadata({ sessionId: id, completedAt: at(2) });
    expect(stored(f.db, id).receipt).toBeGreaterThan(before);
  });
});
