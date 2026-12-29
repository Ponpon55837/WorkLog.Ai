/*
 * A repeat is proven by the print of the stored request alone:
 *
 *   replay(q, r) <=> r.print = print(q)      a record without a print proves none
 *
 * An import and an upgrade leave completed records without one. A call that names such a record, by its address where a
 * file brought it, is refused as unconfirmed; under the key two computers may both have chosen it is asked which it means.
 */
import { join, resolve } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { FinalizeSessionInput } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { git } from "../helpers/monorepo.js";
import { fixture } from "../helpers/repro-fixture.js";
import { copySample } from "../helpers/sample-copy.js";

const KEY = "fictional-key";

const request = (root: string, change: Partial<FinalizeSessionInput> = {}) =>
  ({
    projectRoot: root,
    idempotencyKey: KEY,
    title: "Fictional title",
    summary: "Fictional work done.",
    workSummary: { outcomes: ["Fictional outcome"], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: ["src/a.ts"],
    verification: { status: "passed" },
    ...change,
  }) as FinalizeSessionInput;

const rowsOf = (db: DatabaseSync, id: string) => ({
  session: db.prepare("SELECT * FROM sessions WHERE id = ?").get(id),
  items: db.prepare("SELECT * FROM outstanding_items ORDER BY id").all(),
  revision: db.prepare("SELECT data_revision FROM change_revisions").get(),
});

const printOf = (db: DatabaseSync, id: string) =>
  (db.prepare("SELECT request_fingerprint AS f FROM sessions WHERE id = ?").get(id) as { f: string | null }).f;

/** A record made in one database file and imported into another one, whose project folder is its own. */
function imported(change: Partial<FinalizeSessionInput> = {}) {
  const a = fixture({ onDisk: true });
  const source = a.project("a");
  const made = a.store.finalizeSession(request(source.root, change));
  if (made.outcome !== "finalized") throw new Error(made.outcome);
  const bundle = a.store.exportProjectData({ projectIds: [source.id] });

  const b = fixture({ onDisk: true });
  const target = b.project("b");
  b.store.importProjectData({ bundle, remap: [{ from: source.root, to: target.root }] } as never);
  expect(printOf(b.db, made.session.id)).toBeNull();
  return { a, source, b, target, id: made.session.id };
}

describe("a completed record imported from another database", () => {
  it.each<[string, Partial<FinalizeSessionInput>]>([
    ["the request as it was", {}],
    ["another verification", { verification: { status: "failed", summary: "Fictional suite failed." } }],
    ["other files", { changedFiles: ["src/b.ts"] }],
    [
      "other next steps",
      {
        workSummary: {
          outcomes: ["Fictional outcome"],
          scope: [],
          decisions: [],
          verification: [],
          nextSteps: ["Check the fictional gate."],
        },
      },
    ],
  ])("refuses %s under its address as unconfirmed, asks under its first key, and writes nothing", (_name, change) => {
    const { b, target, id } = imported();
    const before = rowsOf(b.db, id);

    const answer = b.store.finalizeSession(request(target.root, { ...change, idempotencyKey: `record:${id}` }));

    expect(answer).toMatchObject({ outcome: "idempotency_conflict", cause: "unconfirmed", sessionId: id });
    expect(answer).not.toHaveProperty("suggestedTool");
    expect(b.store.finalizeSession(request(target.root, change))).toMatchObject({
      outcome: "idempotency_conflict",
      cause: "which_record",
      candidates: { items: [{ sessionId: id, madeHere: false }], total: 1, deleted: 0 },
    });
    expect(rowsOf(b.db, id)).toEqual(before);
  });

  it("still replays the request in the database that stored it", () => {
    const { a, source, id } = imported();
    const before = rowsOf(a.db, id);

    expect(a.store.finalizeSession(request(source.root))).toMatchObject({ outcome: "finalized", duplicate: true });
    expect(rowsOf(a.db, id)).toEqual(before);
  });
});

describe("a start record imported from another database", () => {
  it("is completed in place from another checkout, and replays from then on", async () => {
    const { b, target, id } = imported({ verification: { status: "in_progress" } });
    git(target.root, "init", "-q", "-b", "main");
    mkdirSync(join(target.root, "src"));
    writeFileSync(join(target.root, "src/a.ts"), "export {};\n");
    git(target.root, "add", ".");
    git(target.root, "commit", "-q", "-m", "first");
    const worktree = `${target.root}-worktree`;
    git(target.root, "worktree", "add", "-q", "-b", "other", worktree);
    await b.store.setProjectFollowWorktrees(target.id, true);

    const done = request(worktree, { idempotencyKey: `record:${id}` });
    expect(b.store.finalizeSession(done)).toMatchObject({
      outcome: "finalized",
      duplicate: false,
      session: { id, verification: { status: "passed" } },
    });
    expect(b.store.finalizeSession(done)).toMatchObject({ outcome: "finalized", duplicate: true });
  });
});

describe("a record completed before an upgrade", () => {
  it.each(["schema-31.sqlite", "schema-46.sqlite"])("is unconfirmed in %s, and nothing is written", (sample) => {
    const { databasePath, directory } = copySample(resolve(import.meta.dirname, "../fixtures/upgrade", sample));
    const store = new WorkIntelligenceStore(databasePath, { backup: { directory: join(directory, "backups") } });
    try {
      const db = (store as unknown as { db: DatabaseSync }).db;
      const old = db
        .prepare(
          `SELECT s.id, s.idempotency_key AS key, s.title, s.summary, p.root_path AS root
           FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.idempotency_key = 'alpha-session-1'`,
        )
        .get() as { id: string; key: string; title: string; summary: string; root: string };
      expect(printOf(db, old.id)).toBeNull();
      const before = rowsOf(db, old.id);
      const again = request(old.root, { idempotencyKey: old.key, title: old.title, summary: old.summary });

      const answer = store.finalizeSession(again);

      expect(answer).toMatchObject({ outcome: "idempotency_conflict", cause: "unconfirmed", sessionId: old.id });
      expect(answer).not.toHaveProperty("suggestedTool");
      expect(rowsOf(db, old.id)).toEqual(before);
    } finally {
      store.close();
    }
  });
});
