import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, it } from "vitest";
import { KnowledgePageList } from "../../packages/storage/src/knowledge-page-list.js";
import { somePageWaits } from "../../packages/storage/src/knowledge-page-reminder.js";
import { KNOWLEDGE_PAGE_STATE } from "../../packages/storage/src/projector/knowledge-page-state.js";
import { pagesHeld, pagesTruth } from "../helpers/knowledge-page-truth.js";
import { all, run } from "../helpers/projector-toy.js";
import { closeStore, openStore, settle, type Opened } from "../helpers/session-paths-world.js";

const at = (n: number) => `2026-01-01T00:00:0${n}.000Z`;
const PASSED = '{"status":"passed"}';
const DONE = [{ heading: "h", body: "b", sourceSessionIds: ["src"], sourcedThrough: at(9) }];

let opened: Opened;
let db: DatabaseSync;

function insert(table: string, values: Record<string, string | number | null>): void {
  const names = Object.keys(values);
  run(
    db,
    `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    ...Object.values(values),
  );
}

function session(id: string, when: number, more: Record<string, string | number | null> = {}): void {
  insert("sessions", {
    id,
    project_id: "p",
    idempotency_key: id,
    title: "t",
    summary: "s",
    status: "finalized",
    completed_at: at(when),
    created_at: at(0),
    verification_json: PASSED,
    changed_files_json: '["mine"]',
    ...more,
  });
}

/** A written page that knows its one source, reviewed through every revision so far, at a position. */
function page(id: string, completed: string | null, upTo: string | null, more: Record<string, string | null> = {}) {
  const { n } = all<{ n: number }>(db, "SELECT data_revision AS n FROM change_revisions")[0]!;
  insert("knowledge_pages", {
    id,
    project_id: "p",
    slug: id,
    title: "t",
    question: "q",
    version: 1,
    created_at: at(0),
    updated_at: at(1),
    covered_through_completed_at: completed,
    covered_through_session_id: upTo,
    reviewed_through_revision: n,
    review_basis_json: JSON.stringify({ lack: false, cited: ["src"], files: ["mine"], linked: [], h: 0 }),
    sections_json: JSON.stringify(DONE),
    source_marks_json: JSON.stringify([{ k: n, stale: [] }]),
    ...more,
  });
}

/** Settled and equal to the facts; then what waits, as `page:reason`, and the counts of new work. */
function state(): { waiting: string[]; news: Record<string, number> } {
  settle(db, KNOWLEDGE_PAGE_STATE);
  const truth = pagesTruth(db);
  assert.deepStrictEqual(pagesHeld(db), truth);
  const list = new KnowledgePageList(db, false).waiting("p", 100);
  assert.equal(list.total, truth.waiting.length);
  assert.deepStrictEqual(
    list.items.map(({ id }) => id).sort(),
    truth.waiting.map((row) => row.page_id),
  );
  return {
    waiting: truth.waiting.map((row) => `${row.page_id}:${row.reason}`),
    news: Object.fromEntries(truth.pages.map((row) => [row.id, row.after + row.late])),
  };
}

describe("the state of a Knowledge page", () => {
  beforeEach(() => {
    opened = openStore();
    db = opened.db;
    insert("projects", {
      id: "p",
      name: "p",
      root_path: "/p",
      status: "tracked",
      created_at: at(0),
      updated_at: at(0),
    });
    session("src", 1);
  });
  afterEach(() => closeStore(opened));

  it("waits from two ordinary Sessions and one written with an earlier time", () => {
    page("k", at(3), "src");
    session("a", 5);
    session("b", 6);
    assert.deepStrictEqual(state(), { waiting: [], news: { k: 2 } });
    session("early", 2, { receipt_revision: 1_000 });
    assert.deepStrictEqual(state(), { waiting: ["k:4"], news: { k: 3 } });
    // The reminder is of the Sessions after a position alone, by the decision of the owner.
    assert.equal(somePageWaits(db, "p"), false);
  });

  it("waits for a source check with no new Session at all", () => {
    page("k", at(3), "src");
    assert.deepStrictEqual(state(), { waiting: [], news: { k: 0 } });
    run(db, "UPDATE sessions SET title = 'corrected' WHERE id = 'src'");
    assert.deepStrictEqual(state(), { waiting: ["k:3"], news: { k: 0 } });
  });

  it("stops waiting when the third Session is voided, and waits again when it is restored", () => {
    page("k", at(3), "src");
    for (const [id, when] of [
      ["a", 5],
      ["b", 6],
      ["c", 7],
    ] as const)
      session(id, when);
    assert.deepStrictEqual(state().waiting, ["k:4"]);
    assert.equal(somePageWaits(db, "p"), true);
    run(db, "UPDATE sessions SET voided_at = ? WHERE id = 'c'", at(8));
    assert.deepStrictEqual(state(), { waiting: [], news: { k: 2 } });
    assert.equal(somePageWaits(db, "p"), false);
    run(db, "UPDATE sessions SET voided_at = NULL WHERE id = 'c'");
    assert.deepStrictEqual(state().waiting, ["k:4"]);
  });

  it("counts the Sessions of the position's own instant by their id, and none when the position has no id", () => {
    for (const id of ["b1", "b2", "b3", "b4"]) session(id, 5);
    page("first", at(5), "b1");
    page("second", at(5), "b2");
    page("whole", at(5), null);
    page("nothing", null, null);
    page("start", "", null);
    assert.deepStrictEqual(state().news, { first: 3, nothing: 0, second: 2, start: 5, whole: 0 });
    assert.equal(somePageWaits(db, "p"), true);
    run(db, "DELETE FROM knowledge_pages WHERE id IN ('first', 'start')");
    assert.equal(somePageWaits(db, "p"), false);
  });

  it("follows a link that ties an earlier arrival to a source, by either end", () => {
    for (const [from, to] of [
      ["src", "late"],
      ["late", "src"],
    ] as const) {
      run(db, "DELETE FROM knowledge_pages");
      run(db, "DELETE FROM sessions WHERE id = 'late'");
      page("k", at(3), "src");
      session("late", 2, { receipt_revision: 1_000, changed_files_json: '["theirs"]' });
      assert.deepStrictEqual(state().news, { k: 0 });
      insert("session_links", {
        id: `${from}-${to}`,
        session_id: from,
        related_session_id: to,
        relation: "related",
        source: "web",
        created_at: at(4),
      });
      assert.deepStrictEqual(state().news, { k: 1 });
      run(db, "UPDATE session_links SET removed_at = ?", at(5));
      assert.deepStrictEqual(state().news, { k: 0 });
    }
  });

  it("names requested pages first by the time of the request, then a source to check, then new work", () => {
    for (const [id, when] of [
      ["a", 5],
      ["b", 6],
      ["c", 7],
    ] as const)
      session(id, when);
    page("work-new", at(3), "src", { updated_at: at(4) });
    page("work-old", at(3), "src", { updated_at: at(2) });
    page("asked-late", at(9), null, { updated_at: at(1), update_requested_at: at(8) });
    page("asked-soon", at(9), null, { updated_at: at(9), update_requested_at: at(7) });
    page("fixed", at(9), null, { source_marks_json: '[{"k":0,"stale":["src"]}]' });
    page("fresh", at(9), null);
    settle(db, KNOWLEDGE_PAGE_STATE);
    const waiting = new KnowledgePageList(db, false).waiting("p", 3);
    assert.deepStrictEqual(
      waiting.items.map(({ id }) => id),
      ["asked-soon", "asked-late", "fixed"],
    );
    assert.equal(waiting.total, 5);
  });

  it("keeps one row per page and right totals when every page crosses the threshold at once", () => {
    session("a", 5);
    session("b", 6);
    for (let i = 0; i < 40; i += 1) page(`k${i}`, at(3), "src");
    assert.equal(state().waiting.length, 0);
    session("c", 7);
    assert.equal(state().waiting.length, 40);
    run(db, "DELETE FROM sessions WHERE id = 'c'");
    assert.equal(state().waiting.length, 0);
  });
});
