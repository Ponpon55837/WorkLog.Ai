/*
 * node run-cases.mjs [name part] : the smallest examples. "green / red with <fault>": the same case passes on the
 * prototype and fails with that wrong version (or the spec as written). "shows": what a rule of the spec does today,
 * asserted, with no version of the prototype that avoids it.
 */
import assert from "node:assert/strict";
import { combineCompleteness } from "../../../packages/core/dist/query-contract.js";
import { appliesToStrength } from "../../../packages/storage/dist/applies-to-match.js";
import { normalizePath } from "../../../packages/storage/dist/search-text.js";
import { resetProjection } from "../../../packages/storage/dist/projector/projector.js";
import { runImmediateTransaction } from "../../../packages/storage/dist/sqlite-transaction.js";
import { CaseWorld, DAY, START } from "./case-world.mjs";
import { pathExact, pathKey } from "./projection.mjs";

let wrong = 0;
const say = (good, text) => {
  wrong += Number(!good);
  console.log(`${good ? "ok   " : "WRONG"} ${text}`);
};
const attempt = (act, fault, options) => {
  const world = new CaseWorld(options);
  try {
    act(world, fault);
  } catch (error) {
    return String(error.message).split("\n")[0].slice(0, 110);
  } finally {
    world.close();
  }
};
const only = process.argv[2] ?? "";
function example(name, act, faults = [], options) {
  if (!name.includes(only)) return;
  const problem = attempt(act, undefined, options);
  say(problem === undefined, `${name}: ${problem ?? "green"}`);
  for (const fault of faults) {
    const found = attempt(act, fault, options);
    say(found !== undefined, `  red with ${fault}: ${found ?? "it stays green"}`);
  }
}
const ids = (answer) => answer.items.map((item) => item.id);

// ---- candidates and cursors ----

example("F1 a literal file name appears between two pages", (w, fault) => {
  const p = w.project("p");
  for (const at of [1, 2, 3]) w.session(p, ["a.ts"], { at });
  const ask = (cursor) => w.readers({ fault }).fileHistory({ project: p, paths: ["a.ts:12"], limit: 1, cursor });
  w.settle();
  const { recent } = ask().files[0];
  w.session(p, ["a.ts:12"], { at: 9 });
  const next = ask(recent.completeness.nextCursor);
  assert.equal(next.outcome, "file_history_page", `the second page of an unchanged list: ${next.outcome}`);
  assert.deepEqual(ids(next), ["s2"]);
}, ["as-written:candidates-on-each-page"]);

example("F1 on the product of today: the same steps, the list goes on", (w) => {
  const p = w.project("p");
  for (const at of [1, 2, 3]) w.session(p, ["a.ts"], { at });
  const ask = (cursor) => w.store.getFileHistory({ projectRoot: p.rootPath, paths: ["a.ts:12"], limit: 1, cursor });
  const { recent } = ask().files[0];
  w.session(p, ["a.ts:12"], { at: 9 });
  const next = ask(recent.completeness.nextCursor);
  assert.deepEqual([next.outcome, ids(next)], ["file_history_page", ["s2"]]);
});

example("F1 the literal file name goes away between two pages", (w, fault) => {
  const p = w.project("p");
  const literal = [1, 2, 3].map((at) => w.session(p, ["a.ts:12"], { at }));
  w.session(p, ["a.ts"], { at: 9 });
  const ask = (cursor) => w.readers({ fault }).fileHistory({ project: p, paths: ["a.ts:12"], limit: 1, cursor });
  w.settle();
  const { recent } = ask().files[0];
  literal.forEach((id) => w.void(id));
  const next = ask(recent.completeness.nextCursor);
  assert.equal(next.outcome, "file_history_page", `the second page: ${next.outcome}`);
  assert.deepEqual([ids(next), next.completeness.state], [[], "complete"]);
}, ["as-written:candidates-on-each-page"]);

example("shows: the literal path has only a voided Session and the projection is behind", (w) => {
  const p = w.project("p");
  w.session(p, ["a.ts"], { at: 1 });
  const literal = w.session(p, ["a.ts:12"], { at: 2 });
  w.settle();
  w.void(literal);
  const ask = (catchUp) => w.readers({ catchUp }).fileHistory({ project: p, paths: ["a.ts:12"] }).files[0];
  const behind = ask(false);
  // The literal path is chosen by a row the facts no longer hold: an empty list with a count of one, said to be behind.
  assert.deepEqual([behind.resolved, ids(behind.recent), behind.totals.sessions, behind.recent.completeness.reason], ["a.ts:12", [], 1, "behind"]);
  const current = ask({});
  assert.deepEqual([current.resolved, ids(current.recent), current.recent.completeness.state], ["a.ts", ["s1"], "complete"]);
});

example("the candidates in order: literal, line, name; exact never falls back", (w, fault) => {
  const p = w.project("p1");
  w.session(p, ["a.ts:12"], { at: 1 });
  w.session(p, ["a.ts"], { at: 2 });
  w.session(p, ["b.ts"], { at: 3 });
  const ask = (path, match) => ids(w.readers({ fault }).fileHistory({ project: p, paths: [path], match }).files[0].recent);
  w.settle();
  assert.deepEqual(ask("a.ts:12"), ["s1"]);
  assert.deepEqual(ask("b.ts:12"), ["s3"]);
  assert.deepEqual(ask("p1/b.ts#L4"), ["s3"]);
  assert.deepEqual(ask("b.ts:12", "exact"), []);
}, ["always-strip", "exact-falls-back"]);

example("shows: a file whose own name ends in a line, asked with the project's name", (w) => {
  const p = w.project("p1");
  w.session(p, ["notes:12"]);
  const ask = (path) => w.readers().fileHistory({ project: p, paths: [path] }).files[0].totals.sessions;
  w.settle();
  // The three candidates of the spec are "p1/notes:12", "p1/notes", "notes": the stored name is none of them.
  assert.deepEqual([ask("notes:12"), ask("p1/notes:12")], [1, 0]);
});

example("a cursor belongs to its mode, path and project; a v1 cursor to none", (w, fault) => {
  const p = w.project("p");
  const q = w.project("q");
  for (const project of [p, q]) for (const at of [1, 2, 3]) w.session(project, ["src/a.ts", "src/b.ts"], { at });
  const ask = (project, path, match, cursor) => w.readers({ fault }).fileHistory({ project, paths: [path], match, limit: 1, cursor });
  w.settle();
  const { nextCursor } = ask(p, "src/a.ts", "key").files[0].recent.completeness;
  assert.equal(ask(p, "src/a.ts", "key", nextCursor).outcome, "file_history_page");
  assert.equal(ask(p, "src/a.ts", "exact", nextCursor).outcome, "invalid_cursor", "a key cursor in exact");
  assert.equal(ask(p, "src/b.ts", "key", nextCursor).outcome, "invalid_cursor");
  assert.equal(ask(q, "src/a.ts", "key", nextCursor).outcome, "invalid_cursor");
  const old = w.store.getFileHistory({ projectRoot: p.rootPath, paths: ["src/a.ts"], limit: 1 }).files?.[0].recent.completeness.nextCursor;
  assert.ok(old, "the product's own cursor");
  assert.equal(ask(p, "src/a.ts", "key", old).outcome, "invalid_cursor", "a v1 cursor");
}, ["cursor-without-mode"]);

example("a cursor taken before a rebuild goes on after it, and waits while it runs", (w) => {
  const p = w.project("p");
  for (const at of [1, 2, 3]) w.session(p, ["a.ts"], { at });
  const ask = (cursor) => w.readers().fileHistory({ project: p, paths: ["a.ts"], limit: 1, cursor });
  w.settle();
  const { nextCursor } = ask().files[0].recent.completeness;
  runImmediateTransaction(w.db, () => resetProjection(w.db, w.projection));
  const during = ask(nextCursor);
  assert.deepEqual([during.items, during.completeness], [[], { state: "pending", projection: "session_paths", reason: "rebuilding", nextCursor }]);
  w.settle();
  assert.deepEqual(ids(ask(during.completeness.nextCursor)), ["s2"]);
});

// ---- order at one instant, 20 and 21 files, projects ----

example("six Sessions of one instant: preview, members and history in one order", (w, fault) => {
  const p = w.project("p");
  const made = ["f", "b", "e", "a", "d", "c"].map((id) => w.session(p, ["a.ts"], { id, status: "failed" }));
  w.session(p, Array.from({ length: 21 }, (_, i) => (i ? `w${i}.ts` : "a.ts")), { id: "wide", at: 1 });
  w.session(p, Array.from({ length: 20 }, (_, i) => (i ? `n${i}.ts` : "a.ts")), { id: "twenty", at: 1 });
  w.settle();
  const readers = w.readers({ fault });
  const wanted = ["twenty", ...made.toReversed()];
  const [top] = readers.hotspots({ projectId: p.id }).items;
  assert.equal(top.sessionCount, 7, "20 files count, 21 do not");
  assert.deepEqual(top.recentSessions.map((each) => each.id), wanted.slice(0, 5));
  const listed = [];
  for (let cursor; ; ) {
    const page = readers.members({ projectId: p.id, key: "a.ts", limit: 2, cursor });
    listed.push(...ids(page));
    if (!(cursor = page.completeness.nextCursor)) break;
  }
  assert.deepEqual(listed, wanted);
  // The recent list ends inside the instant; the attention goes on from there and repeats none of it.
  const [file] = readers.fileHistory({ project: p, paths: ["a.ts"], limit: 4 }).files;
  assert.deepEqual(ids(file.recent), ["twenty", "wide", "c", "d"]);
  assert.deepEqual([file.attention.map((each) => each.id), file.omitted], [["a", "e", "b"], { older: 4, attention: 1 }]);
}, ["preview-by-session-id", "attention-after-the-instant", "time-only-cursor"]);

example("two projects, one path, equal counts (#657)", (w, fault) => {
  for (const id of ["q", "p"]) w.session(w.project(id), ["a.ts"]);
  w.settle();
  for (const range of [undefined, { from: START }])
    assert.deepEqual(w.readers({ fault }).hotspots({ range, limit: 2 }).items.map((each) => each.projectId), ["p", "q"]);
  assert.deepEqual(w.readers({ fault }).hotspots({ limit: 1 }).items.map((each) => each.projectId), ["p"]);
}, ["tie-by-project-reversed"]);

example("the bounds of a period, in milliseconds", (w) => {
  const p = w.project("p");
  for (const at of [-1, 0, 1, DAY - 1, DAY, DAY + 1]) w.session(p, ["src/a.ts"], { at, id: `t${at}` });
  w.settle();
  const range = { from: START, before: START + DAY };
  const wanted = [`t${DAY - 1}`, "t1", "t0"];
  for (const pMax of [0, 20_000]) assert.deepEqual(ids(w.readers({ pMax }).members({ projectId: p.id, groupBy: "directory", key: "src", range })), wanted);
  assert.deepEqual(ids(w.readers().members({ projectId: p.id, key: "src/a.ts", range })), wanted);
  assert.deepEqual(w.readers().hotspots({ projectId: p.id, range }).items[0].recentSessions.map((each) => each.id), wanted);
});

// ---- the three states ----

example("a skipped Session of its project, of another, and of none", (w, fault) => {
  const [p, q] = ["p", "q"].map((id) => w.project(id));
  w.session(p, ["a.ts"]);
  const bad = w.session(q, ["a.ts"]);
  w.db.prepare("UPDATE sessions SET changed_files_json = '[' WHERE id = ?").run(bad);
  w.settle();
  const reason = (projectId) => w.readers({ fault }).hotspots({ projectId }).completeness.reason;
  assert.deepEqual([reason("p"), reason("q"), reason()], [undefined, "skipped", "skipped"]);
  w.db.exec("UPDATE projection_skips SET project_id = NULL");
  assert.deepEqual([reason("p"), reason("q")], ["skipped", "skipped"], "a skip of no known project");
}, ["skips-of-every-project", "null-skip-missed"]);

example("a read inside a transaction does not catch up and does not throw", (w, fault) => {
  const p = w.project("p");
  w.settle();
  w.session(p, ["a.ts"]);
  const readers = w.readers({ fault });
  w.db.exec("BEGIN");
  try {
    const answer = readers.fileHistory({ project: p, paths: ["a.ts"] });
    assert.deepEqual([readers.lastCatchUp, answer.completeness.reason], ["in_transaction", "behind"]);
  } finally {
    w.db.exec("ROLLBACK");
  }
}, ["catch-up-in-transaction"]);

example("shows F4: a reset between the check and the slice makes a read start the rebuild", (w) => {
  const p = w.project("p");
  w.settle();
  w.session(p, ["a.ts"]);
  let phase;
  const beforeSlice = () => {
    // Another process, between two statements of the attempt.
    runImmediateTransaction(w.db, () => w.db.exec("DELETE FROM projection_walks; DELETE FROM projection_state; DELETE FROM path_stats; DELETE FROM session_paths"));
    phase = w.db.prepare("SELECT COUNT(*) AS n FROM projection_state").get().n;
  };
  const answer = w.readers({ catchUp: { beforeSlice } }).fileHistory({ project: p, paths: ["a.ts"] });
  assert.equal(phase, 0);
  assert.equal(answer.completeness.reason, "rebuilding");
  // `runProjectionSlice` begins the build when it finds no state row: the read wrote one, and a walk.
  assert.equal(w.db.prepare("SELECT COUNT(*) AS n FROM projection_state").get().n, 1);
  assert.equal(w.db.prepare("SELECT COUNT(*) AS n FROM projection_walks WHERE entity_type = ''").get().n, 1);
});

example("shows F3: combineCompleteness with a pending part", () => {
  const pending = { state: "pending", projection: "session_paths", reason: "behind" };
  const scan = { state: "partial", reason: "work_budget", unresumable: { window: "knowledge_applies_to", examined: 1, limit: 1 } };
  // The projection's state as the page: what the scan of the rules cut is lost.
  assert.deepEqual(combineCompleteness(pending, [scan]), pending);
  // The projection's state merged into another answer (hints into `work_get_context`): it is dropped, and the answer is complete.
  assert.deepEqual(combineCompleteness({ state: "complete" }, [pending]), { state: "complete" });
});

example("shows F5: the rules that apply to a file, asked by the projection's key", (w) => {
  const p = w.project("p");
  const strength = (rule, key) => appliesToStrength(normalizePath(rule, [p]), key);
  const spelled = "src/cafe\u0301.ts";
  const keyOf = (raw) => pathKey(pathExact(raw));
  assert.ok(strength(spelled, normalizePath(spelled, [p])) > 0, "today");
  assert.equal(strength(spelled, keyOf(spelled)), 0, "by path_key");
  assert.ok(strength("src/a.ts", normalizePath("src/a.ts:12", [p])) > 0, "today");
  assert.equal(strength("src/a.ts", keyOf("src/a.ts:12")), 0, "by path_key of the literal candidate");
});

// ---- what a page may leave out or cannot say ----

example("shows F6: above P_max a page may be short or empty, so the two ways are not equal page by page", (w) => {
  const p = w.project("p");
  w.session(p, ["src/a.ts", "src/b.ts"]);
  for (let i = 0; i < 6; i += 1) w.session(p, ["other.ts"], { at: 1 + i });
  w.settle();
  const page = (pMax) => w.readers({ pMax, driveSessions: 5 }).members({ projectId: "p", groupBy: "directory", key: "src", limit: 1 });
  assert.deepEqual([page(2).driver, ids(page(2))], ["merge", ["s1"]]);
  const cut = page(1);
  assert.deepEqual([cut.driver, ids(cut), cut.completeness.reason], ["sessions", [], "work_budget"]);
  assert.deepEqual(ids(w.readers({ pMax: 1 }).members({ projectId: "p", groupBy: "directory", key: "src", limit: 1, cursor: cut.completeness.nextCursor })), ["s1"]);
});

example("subdirectories are jumped over", (w, fault) => {
  const p = w.project("p");
  for (const file of ["src/a.ts", "src/sub/x.ts", "src/sub0.ts", "srcx/y.ts", "src0.ts", "top.ts"]) w.session(p, [file]);
  w.session(p, ["src/a.ts", "src/sub0.ts"]);
  w.settle();
  for (const pMax of [0, 20_000]) {
    const of = (key) => ids(w.readers({ fault, pMax }).members({ projectId: "p", groupBy: "directory", key }));
    assert.deepEqual([of("src"), of("."), of("src/sub")], [["s7", "s3", "s1"], ["s6", "s5"], ["s2"]]);
  }
  const [top] = w.readers({ fault }).hotspots({ groupBy: "directory" }).items;
  assert.deepEqual([top.key, top.sessionCount], ["src", 3], "one Session of two files counts once");
}, ["subtree-as-members", "merge-keeps-repeats", "directories-by-adding-stats", "directory-without-distinct"]);

example("a stored time that is no instant (an older database) and the Session-driven list", (w, fault) => {
  const p = w.project("p");
  const old = w.session(p, ["src/a.ts"]);
  w.session(p, ["src/a.ts"]);
  const { sql } = w.db.prepare("SELECT sql FROM sqlite_master WHERE name = 'trg_instant_sessions_update'").get();
  w.db.exec("DROP TRIGGER trg_instant_sessions_update");
  w.db.prepare("UPDATE sessions SET completed_at = 'soon' WHERE id = ?").run(old);
  w.db.exec(sql);
  w.settle();
  const page = w.readers({ fault, pMax: 0, driveSessions: 1 }).members({ projectId: "p", groupBy: "directory", key: "src" });
  assert.deepEqual([ids(page), page.completeness.reason], [["s2"], "skipped"]);
}, ["as-written:drive-reads-any-time"]);

example("shows: LIMIT 6 spellings, and a seventh nobody is told of", (w) => {
  const p = w.project("p");
  ["aa.ts", "aA.ts", "Aa.ts", "AA.ts", "aa.Ts", "aa.tS", "aa.TS"].forEach((file) => w.session(p, [file]));
  w.settle();
  const [file] = w.readers().fileHistory({ project: p, paths: ["aa.ts"] }).files;
  assert.deepEqual([file.totals.sessions, file.spellings.length, file.moreSpellings], [7, 5, true]);
});

example("shows: hint and derive read one parser; the size bound answers `omitted` for a rename of another file", (w) => {
  const p = w.project("p");
  const long = Array.from({ length: 300 }, (_, i) => ({ path: `${"x".repeat(900)}${i}`, status: "modified" }));
  w.session(p, ["a.ts"], { changes: [{ path: "A.ts", previousPath: "a.ts", status: "renamed" }] });
  w.session(p, ["a.ts"], { changes: [{ path: "a.ts", previousPath: "o.ts", status: "renamed" }] });
  w.session(p, ["a.ts"], { changes: long });
  w.settle();
  const [file] = w.readers().fileHistory({ project: p, paths: ["a.ts"] }).files;
  assert.deepEqual(file.recent.items.map((each) => each.hint), [{ omitted: true }, { previousPaths: ["o.ts"], uncertain: false }, undefined]);
});

process.exitCode = wrong ? 1 : 0;
