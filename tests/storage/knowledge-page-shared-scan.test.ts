// What the pages cost while their kept state cannot be used (#659): the Sessions of a project are read once for all of
// its pages, and only while nothing can have changed between two of them.
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KNOWLEDGE_PAGE_STATE } from "../../packages/storage/src/projector/knowledge-page-state.js";
import { resetProjection } from "../../packages/storage/src/projector/projector.js";
import { ReadableSessions } from "../../packages/storage/src/projector/readable-sessions.js";
import { runImmediateTransaction, runReadTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { observeReads } from "../helpers/observe-reads.js";
import { run } from "../helpers/projector-toy.js";
import { closeStore, openStore, settle, slice, type Opened } from "../helpers/session-paths-world.js";
import { insertProject } from "../helpers/project-rows.js";

const at = (n: number) => `2026-01-01T00:00:0${n}.000Z`;
const SCAN = /SELECT id, completed_at, receipt_revision/;

let opened: Opened;
let db: DatabaseSync;
beforeEach(() => {
  opened = openStore();
  db = opened.db;
});
afterEach(() => closeStore(opened));

function project(id: string): void {
  insertProject(db, { id, name: id, root_path: `/${id}`, status: "tracked", created_at: at(0), updated_at: at(0) });
}

function sessions(projectId: string, count: number, prefix = "s"): void {
  for (let index = 0; index < count; index += 1) {
    const id = `${projectId}-${prefix}${String(index).padStart(5, "0")}`;
    run(
      db,
      `INSERT INTO sessions (id, project_id, idempotency_key, title, summary, status, completed_at, created_at,
         verification_json, changed_files_json, receipt_revision)
       VALUES (?, ?, ?, 't', 's', 'finalized', ?, ?, '{"status":"passed"}', '["mine"]', 0)`,
      id,
      projectId,
      id,
      at(2),
      at(0),
    );
  }
}

/** Written pages, each past every Session and with nothing to judge. */
function pages(projectId: string, count: number): void {
  for (let index = 0; index < count; index += 1) {
    const id = `${projectId}-k${index}`;
    run(
      db,
      `INSERT INTO knowledge_pages (id, project_id, slug, title, question, version, sections_json, created_at, updated_at,
         covered_through_completed_at, covered_through_session_id, reviewed_through_revision)
       VALUES (?, ?, ?, 't', 'q', 1, '[]', ?, ?, ?, 'z', 1000000)`,
      id,
      projectId,
      id,
      at(0),
      at(1),
      at(3),
    );
  }
}

/** The statements of one old web list while the state is not built, and the rows of the scans of Sessions among them. */
function listing(world: { projects: number; pages: number; sessions: number }) {
  closeStore(opened);
  opened = openStore();
  db = opened.db;
  for (let index = 0; index < world.projects; index += 1) {
    project(`p${index}`);
    sessions(`p${index}`, world.sessions);
    pages(`p${index}`, world.pages);
  }
  runImmediateTransaction(db, () => resetProjection(db, KNOWLEDGE_PAGE_STATE));
  const { reads } = observeReads(db, () => opened.store.listKnowledgePages({}));
  const scans = reads.filter(({ sql }) => SCAN.test(sql));
  return {
    statements: reads.length,
    rows: reads.reduce((sum, { rows }) => sum + rows, 0),
    scans: scans.length,
    scanned: scans.reduce((sum, { rows }) => sum + rows, 0),
  };
}

const scansOf = (read: () => unknown) => observeReads(db, read).reads.filter(({ sql }) => SCAN.test(sql)).length;
const derive = (id: string) =>
  KNOWLEDGE_PAGE_STATE.derive(db, { type: "knowledge_page", id }).rows.knowledge_page_state![0]!;

describe("the pages while their kept state cannot be used", () => {
  it("cost their number plus the Sessions of their projects, not the product", () => {
    const small = listing({ projects: 2, pages: 4, sessions: 40 });
    const morePages = listing({ projects: 2, pages: 8, sessions: 40 });
    const moreSessions = listing({ projects: 2, pages: 4, sessions: 80 });
    const both = listing({ projects: 2, pages: 8, sessions: 80 });
    expect([small, morePages, moreSessions, both].map(({ scans, scanned }) => [scans, scanned])).toStrictEqual([
      [2, 80],
      [2, 80],
      [2, 160],
      [2, 160],
    ]);
    // The Sessions add rows, and no statement; what a page adds is the same however many Sessions there are.
    expect(moreSessions.statements).toBe(small.statements);
    expect(both.statements).toBe(morePages.statements);
    expect(moreSessions.rows - small.rows).toBe(80);
    expect(both.rows - morePages.rows).toBe(80);
    expect(both.rows - moreSessions.rows).toBe(morePages.rows - small.rows);
  });

  it("share one read of the Sessions within a read transaction, and nothing with the next one", () => {
    project("p");
    sessions("p", 3);
    pages("p", 2);
    const both = () =>
      runReadTransaction(db, () => {
        derive("p-k0");
        derive("p-k1");
      });
    expect(scansOf(both)).toBe(1);
    expect(scansOf(both)).toBe(1);
    expect(
      scansOf(() => (derive("p-k0"), derive("p-k1"))),
      "outside a transaction",
    ).toBe(2);
  });

  it("read the Sessions again after a write in the same transaction", () => {
    project("p");
    sessions("p", 3);
    pages("p", 1);
    const seen = runReadTransaction(db, () => {
      const before = derive("p-k0").seen;
      sessions("p", 2, "t");
      return [before, derive("p-k0").seen];
    });
    expect(seen).toStrictEqual([3, 5]);
  });

  it("read the Sessions again in each step of a write transaction", () => {
    project("p");
    sessions("p", 3);
    pages("p", 1);
    const seen = runImmediateTransaction(db, () => {
      const before = derive("p-k0").seen;
      sessions("p", 2, "t");
      return [before, derive("p-k0").seen];
    });
    expect(seen).toStrictEqual([3, 5]);
  });

  it("find the Sessions a page has to judge without looking at each of them", () => {
    project("p");
    sessions("p", 1024);
    run(db, `UPDATE sessions SET receipt_revision = 5 WHERE id = 'p-s00700'`);
    runReadTransaction(db, () => {
      const readable = ReadableSessions.of(db, "p");
      const { revisions } = readable as unknown as { revisions: { max: Float64Array } };
      let looked = 0;
      revisions.max = new Proxy(revisions.max, {
        get: (max, node) => ((looked += 1), Reflect.get(max, node) as unknown),
      });
      expect(readable.receivedAfter(5, 1024)).toStrictEqual([]);
      expect(looked, "none: the root alone").toBe(1);
      expect(readable.receivedAfter(4, 1024).map(({ id }) => id)).toStrictEqual(["p-s00700"]);
      expect(looked, "one: both halves of each range on its way, 1 + 2 log2(1024)").toBe(1 + 21);
    });
  });

  it("leave no Sessions in memory once a walk over them has ended", () => {
    project("p");
    sessions("p", 3);
    pages("p", 2);
    const held = (ReadableSessions as unknown as { last: WeakMap<DatabaseSync, ReadableSessions> }).last;
    settle(db, KNOWLEDGE_PAGE_STATE, 50);
    expect(held.has(db), "after the build").toBe(false);
    sessions("p", 1, "t");
    slice(db, KNOWLEDGE_PAGE_STATE, "changes");
    slice(db, KNOWLEDGE_PAGE_STATE, "walk", 1);
    expect(held.has(db), "in the walk").toBe(true);
    slice(db, KNOWLEDGE_PAGE_STATE, "walk");
    expect(held.has(db), "after the walk of the project's pages").toBe(false);
  });
});
