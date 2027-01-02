import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, it } from "vitest";
import { KnowledgePageList } from "../../packages/storage/src/knowledge-page-list.js";
import { somePageWaits } from "../../packages/storage/src/knowledge-page-reminder.js";
import { KNOWLEDGE_PAGE_STATE } from "../../packages/storage/src/projector/knowledge-page-state.js";
import { runProjectionSlice } from "../../packages/storage/src/projector/projector.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { pagesHeld, pagesTruth } from "../helpers/knowledge-page-truth.js";
import { all, run } from "../helpers/projector-toy.js";
import { closeStore, openStore, settle, slice, type Opened } from "../helpers/session-paths-world.js";
import { answerPage, askPage } from "../helpers/page-request-rows.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";

const at = (n: number) => `2026-01-01T00:00:0${n}.000Z`;
const PASSED = '{"status":"passed"}';
const DONE = [{ heading: "h", content: "b", sourceSessionIds: ["src"], sourcedThrough: at(9) }];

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
function page(
  id: string,
  completed: string | null,
  upTo: string | null,
  more: Record<string, string | number | null> = {},
) {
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
  return {
    waiting: truth.waiting.map((row) => `${row.page_id}:${row.reason}`),
    news: Object.fromEntries(truth.pages.map((row) => [row.id, row.after + row.late])),
  };
}

const reminds = () => somePageWaits(new KnowledgePageList(db, false), "p");

describe("the state of a Knowledge page", () => {
  beforeEach(() => {
    opened = openStore();
    db = opened.db;
    insert("projects", {
      id: "p",
      name: "p",
      root_path: canonicalizeProjectRoot("/p"),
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
    assert.equal(reminds(), true);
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
    assert.equal(reminds(), true);
    run(db, "UPDATE sessions SET voided_at = ? WHERE id = 'c'", at(8));
    assert.deepStrictEqual(state(), { waiting: [], news: { k: 2 } });
    assert.equal(reminds(), false);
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
    assert.equal(reminds(), true);
    run(db, "DELETE FROM knowledge_pages WHERE id IN ('first', 'start')");
    assert.equal(reminds(), false);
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

  it("dates a save by the page's current version, so a request, its end and a new title move nothing", () => {
    page("k", at(3), "src");
    page("unwritten", null, null, { version: 0, created_at: at(4), sections_json: "[]" });
    const saved = () => {
      state();
      return Object.fromEntries(pagesHeld(db).pages.map((held) => [held.id, held.savedAt]));
    };
    insert("knowledge_page_versions", {
      id: "v1",
      page_id: "k",
      project_id: "p",
      version: 1,
      title: "t",
      question: "q",
      sections_json: "[]",
      author: "agent",
      created_at: at(6),
    });
    const before = { k: Date.parse(at(6)), unwritten: Date.parse(at(4)) };
    assert.deepStrictEqual(saved(), before);
    const changes = [
      () => askPage(db, "k", at(9)),
      () => answerPage(db, "k"),
      () => run(db, "UPDATE knowledge_pages SET title = 'new'"),
    ];
    for (const change of changes) {
      change();
      run(db, "UPDATE knowledge_pages SET updated_at = ?", at(9));
      assert.deepStrictEqual(saved(), before);
    }
  });

  it("takes nothing from a transaction that was rolled back, though the next write has its revision", () => {
    page("k", at(3), "src");
    assert.deepStrictEqual(state().news, { k: 0 });
    assert.throws(
      () =>
        runImmediateTransaction(db, () => {
          session("undone", 2, { receipt_revision: 1_000 });
          slice(db, KNOWLEDGE_PAGE_STATE, "changes");
          slice(db, KNOWLEDGE_PAGE_STATE, "walk");
          assert.deepStrictEqual(pagesHeld(db), pagesTruth(db));
          throw new Error("undone");
        }),
      /undone/,
    );
    session("kept", 2);
    assert.deepStrictEqual(state().news, { k: 0 });
  });

  it("keeps nothing it read in a transaction of the caller, whose revision is given again to other facts", () => {
    page("k", at(3), "src");
    state();
    const late = () =>
      KNOWLEDGE_PAGE_STATE.derive(db, { type: "knowledge_page", id: "k" }).rows.knowledge_page_state![0]!.late;
    const revision = () => all<{ n: number }>(db, "SELECT data_revision AS n FROM change_revisions")[0]!.n;
    let undone = 0;
    assert.throws(
      () =>
        runImmediateTransaction(db, () => {
          session("undone", 2, { receipt_revision: 1_000 });
          undone = revision();
          assert.equal(late(), 1);
          throw new Error("undone");
        }),
      /undone/,
    );
    session("kept", 2);
    assert.equal(revision(), undone);
    assert.equal(late(), 0);
  });

  it("reads the files of many Sessions in parts, and ends though a write comes between any two slices", () => {
    runImmediateTransaction(db, () => {
      for (let i = 0; i < 4_100; i += 1)
        session(`s${i}`, 2, { receipt_revision: 1, changed_files_json: `["f${i % 3}"]` });
    });
    page("k", at(3), "src", {
      review_basis_json: JSON.stringify({ lack: false, cited: ["src"], files: [], linked: [], h: 0 }),
    });
    state();
    const once = () =>
      runProjectionSlice(db, KNOWLEDGE_PAGE_STATE, "walk", { maxEntities: 500, budgetMs: 0, now: () => 0 });
    // A part a slice: two of 2,000, then the rest with the page, then the end of the walk.
    run(db, "UPDATE sessions SET changed_files_json = '[\"mine\"]' WHERE id = 's7'");
    slice(db, KNOWLEDGE_PAGE_STATE, "changes");
    const units = Array.from({ length: 4 }, () => once());
    assert.deepStrictEqual(
      units.map((result) => !result.busy && result.units),
      [0, 0, 1, 0],
    );
    assert.deepStrictEqual(state().news, { k: 1 });
    run(db, "UPDATE sessions SET changed_files_json = '[\"mine\"]' WHERE id = 's8'");
    slice(db, KNOWLEDGE_PAGE_STATE, "changes");
    const walks = () => all(db, "SELECT 1 FROM projection_walks").length;
    let slices = 0;
    for (; walks() > 0 && slices < 20; slices += 1) {
      once();
      run(db, "UPDATE projects SET name = ?", `n${slices}`);
    }
    assert.equal(slices, 3);
    assert.deepStrictEqual(state().news, { k: 2 });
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

  it("prepares what keeps the totals once in a slice, however many pages the slice takes in", () => {
    for (let i = 0; i < 30; i += 1) page(`k${i}`, at(3), "src");
    state();
    const preparedFor = (pages: number, requested: string | null): string[] => {
      for (const { id } of all<{ id: string }>(db, `SELECT id FROM knowledge_pages ORDER BY id LIMIT ${pages}`)) {
        if (requested) askPage(db, id, requested);
        else answerPage(db, id);
      }
      const texts: string[] = [];
      const prepare = db.prepare.bind(db);
      db.prepare = (sql: string) => {
        if (/knowledge_page_counts|SET reason|SELECT readable/.test(sql)) texts.push(sql);
        return prepare(sql);
      };
      try {
        slice(db, KNOWLEDGE_PAGE_STATE, "changes");
      } finally {
        db.prepare = prepare;
      }
      return texts.sort();
    };
    // One slice whose pages start to wait and one whose pages stop, for 2 pages and for 30.
    const [few, back] = [preparedFor(2, at(4)), preparedFor(2, null)];
    assert.ok(few.length > 0 && back.length > 0);
    assert.deepStrictEqual([preparedFor(30, at(4)), preparedFor(30, null)], [few, back]);
    state();
  });

  describe.each([
    { name: "the project's totals gone", sql: "DELETE FROM knowledge_page_counts" },
    { name: "too few pages", sql: "UPDATE knowledge_page_counts SET pages = 0" },
    { name: "too few waiting pages", sql: "UPDATE knowledge_page_counts SET waiting = 0" },
    { name: "a waiting page gone from the list", sql: "UPDATE knowledge_page_state SET reason = NULL" },
  ])("$name, written from outside", ({ sql }) => {
    /** Two pages wait for their request; the kept rows are damaged and one request ends. */
    function damaged(): void {
      for (const id of ["k1", "k2"]) {
        page(id, at(3), "src");
        askPage(db, id, at(4));
      }
      assert.deepStrictEqual(state().waiting, ["k1:0", "k2:0"]);
      run(db, sql);
      answerPage(db, "k1");
    }
    const isReset = () => {
      assert.deepStrictEqual(pagesHeld(db), { pages: [], readable: [], waiting: [], counts: [], sources: [] });
      assert.deepStrictEqual(all(db, "SELECT 1 FROM projection_state WHERE name = 'knowledge_page_state'"), []);
    };

    it("clears the state, which the next slices build from the facts", () => {
      damaged();
      slice(db, KNOWLEDGE_PAGE_STATE, "changes");
      isReset();
      assert.deepStrictEqual(state().waiting, ["k2:0"]);
    });

    it("does not stop a permanent deletion", () => {
      damaged();
      run(db, "UPDATE sessions SET voided_at = ? WHERE id = 'src'", at(5));
      opened.store.deleteSession("src");
      assert.deepStrictEqual(all(db, "SELECT 1 FROM sessions"), []);
      isReset();
      state();
    });
  });
});
