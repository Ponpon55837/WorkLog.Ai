// The spec's must-test list as directed cases. Each gets `open()`, a world with the projection under test, and throws
// on a wrong answer; every one also compares the table with the truth.
import assert from "node:assert/strict";
import { B, K, candidates, issueKey, pagesCiting } from "./projection.mjs";

const refs = (world, type, id) =>
  world
    .all("SELECT dst_id FROM record_refs WHERE src_type = ? AND src_id = ? ORDER BY dst_id", type, id)
    .map((row) => row.dst_id);
const skips = (world, id) =>
  world
    .all("SELECT reason FROM projection_skips WHERE name = 'record_refs' AND entity_id = ? ORDER BY reason", id)
    .map((row) => row.reason);
const settle = (world) => {
  world.drain();
  assert.equal(world.difference(), undefined);
};
const setPage = (world, id, json) => world.run("UPDATE knowledge_pages SET sections_json = ? WHERE id = ?", json, id);
const setReport = (world, id, json) =>
  world.run("UPDATE report_summaries SET source_session_ids_json = ? WHERE id = ?", json, id);
const numbers = (world, text) => {
  const session = world.session("alpha", [text]);
  settle(world);
  const { id, project_id: projectId } = world.get(
    "SELECT * FROM outstanding_items WHERE source_session_id = ?",
    session,
  );
  return refs(world, "outstanding_item", id)
    .map((key) => {
      assert.ok(key.startsWith(`${projectId}#`), key);
      return Number(key.slice(projectId.length + 1));
    })
    .sort((a, b) => a - b);
};

export const CASES = {
  "a page moves its citation from Q to R, then Q is deleted"(open) {
    const world = open();
    const [q, r] = [world.session("alpha"), world.session("alpha")];
    const page = world.page("alpha", "one", [["Rules", [q]]]);
    settle(world);
    assert.deepEqual(refs(world, "knowledge_page", page), [q]);
    world.page("alpha", "one", [["Rules", [r]]]);
    settle(world);
    assert.deepEqual(refs(world, "knowledge_page", page), [r]);
    assert.equal(
      world.refWrites(() => world.deleteSession(q)),
      0,
    );
    world.page("alpha", "one", [
      ["Rules", [r]],
      ["Scope", [world.session("alpha")]],
    ]);
    settle(world);
  },
  "a deleted target keeps its rows, and comes back by an import"(open) {
    const world = open();
    const q = world.session("alpha");
    const page = world.page("alpha", "one", [["Rules", [q]]]);
    const report = world.report("alpha", [q]);
    const file = world.exported("alpha");
    settle(world);
    assert.equal(
      world.refWrites(() => world.deleteSession(q)),
      0,
    );
    settle(world);
    assert.deepEqual([refs(world, "knowledge_page", page), refs(world, "report", report)], [[q], [q]]);
    world.imported(file);
    settle(world);
    assert.deepEqual(refs(world, "knowledge_page", page), [q]);
  },
  "a page is imported before the Session it cites"(open) {
    const world = open();
    const q = world.session("alpha");
    const page = world.page("alpha", "one", [["Rules", [q]]]);
    const whole = world.exported("alpha");
    const early = JSON.parse(JSON.stringify(whole));
    for (const table of Object.keys(early.tables))
      if (!["projects", "knowledge_pages", "knowledge_page_versions"].includes(table)) early.tables[table] = [];
    const other = open({ roots: world.roots });
    other.drain();
    other.imported(early);
    settle(other);
    assert.equal(other.get("SELECT 1 FROM sessions"), undefined);
    assert.deepEqual(refs(other, "knowledge_page", page), [q]);
    assert.equal(
      other.refWrites(() => other.imported(whole)),
      0,
    );
    settle(other);
    assert.ok(other.get("SELECT 1 FROM sessions WHERE id = ?", q));
  },
  "two sections of a page cite one Session: one row"(open) {
    const world = open();
    const q = world.session("alpha");
    const page = world.page("alpha", "one", [
      ["Rules", [q]],
      ["Scope", [q]],
    ]);
    settle(world);
    assert.deepEqual(refs(world, "knowledge_page", page), [q]);
  },
  "a page and a report share an id"(open) {
    const world = open();
    const [a, b] = [world.session("alpha"), world.session("alpha")];
    const page = world.page("alpha", "one", [["Rules", [a]]]);
    world.run("UPDATE report_summaries SET id = ? WHERE id = ?", page, world.report("alpha", [a, b]));
    settle(world);
    world.page("alpha", "one", [["Rules", [b]]]);
    settle(world);
    assert.deepEqual(refs(world, "report", page), [a, b].sort());
    world.store.deleteReportSummary(page);
    settle(world);
    assert.deepEqual(refs(world, "knowledge_page", page), [b]);
  },
  "an item is closed and opened again"(open) {
    const world = open();
    world.session("alpha", ["Close #571"]);
    const { id, project_id: project } = world.get("SELECT * FROM outstanding_items");
    settle(world);
    for (const [status, rows] of [
      ["completed", 0],
      ["pending", 1],
      ["not_needed", 0],
      ["pending", 1],
    ]) {
      world.store.updateOutstandingItemStatus(id, status);
      settle(world);
      assert.deepEqual(refs(world, "outstanding_item", id), rows ? [issueKey(project, 571)] : []);
    }
  },
  "issue numbers in every spelling"(open) {
    const world = open();
    const upTo = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
    for (const [text, wanted] of [
      ["#0571 and #571", [571]],
      ["#10-#12", [10, 11, 12]],
      ["#100-#150", upTo(100, 150)],
      ["#100-#151", [100, 151]],
      ["#9-#4", [4, 9]],
      ["#1-#3-#5", [1, 2, 3, 5]],
      ["https://github.com/x/y/issues/7 and https://github.com/x/y/pull/8/files", [7, 8]],
      ["```\n#5\n``` and `#6`", [5, 6]],
      ["a#8 &#9; #10.5 #12345678 #0", [0]],
      ["Version 1.7.36", []],
    ])
      assert.deepEqual(numbers(world, text), wanted, text);
  },
  "two projects, one of them named with a #, mention one number"(open) {
    const world = open();
    world.session("alpha", ["Close #571"]);
    world.session("beta", ["Close #571"]);
    settle(world);
    const { id: alpha } = world.project("alpha");
    const mine = world.get("SELECT id FROM outstanding_items WHERE project_id = ?", alpha).id;
    assert.deepEqual(candidates(world.db, issueKey(alpha, 571), "outstanding_item"), [mine]);
    world.db.exec("PRAGMA foreign_keys = OFF");
    world.run("UPDATE outstanding_items SET project_id = 'p#5', text = '#71' WHERE id = ?", mine);
    world.run("UPDATE outstanding_items SET project_id = 'p', text = '#571' WHERE id <> ?", mine);
    settle(world);
    assert.deepEqual(candidates(world.db, issueKey("p#5", 71), "outstanding_item"), [mine]);
  },
  "K and K + 1 targets, B and B + 1 bytes"(open) {
    const world = open();
    const q = world.session("alpha");
    const page = world.page("alpha", "one", [["Rules", [q]]]);
    const report = world.report("alpha", [q]);
    const ids = (count) => Array.from({ length: count }, (_, index) => `s${index}`);
    const pad = (bytes) => `["${q}"]`.padEnd(bytes);
    for (const [json, rows, reasons] of [
      [JSON.stringify(ids(K)), K, []],
      [JSON.stringify([...ids(K), "s0"]), K, []],
      [JSON.stringify(ids(K + 1)), 0, ["oversized"]],
      [pad(B), 1, []],
      [pad(B + 1), 0, ["oversized"]],
      [JSON.stringify([q]), 1, []],
    ]) {
      setReport(world, report, json);
      settle(world);
      assert.equal(refs(world, "report", report).length, rows);
      assert.deepEqual(skips(world, report), reasons);
      const { id } = world.project("alpha");
      const whole = (type) => world.complete(type, [id]);
      assert.equal(whole("report"), reasons.length === 0);
      assert.equal(whole("knowledge_page"), true);
      assert.deepEqual(refs(world, "knowledge_page", page), [q]);
    }
  },
  "damaged JSON leaves its own skip and every other owner alone"(open) {
    const world = open();
    const [q, r] = [world.session("alpha"), world.session("alpha")];
    const [bad, good] = ["one", "two"].map((slug) => world.page("alpha", slug, [["Rules", [q]]]));
    const report = world.report(undefined, [q]);
    settle(world);
    for (const [json, rows, reasons] of [
      ["", [], ["invalid_json"]],
      ["[{", [], ["invalid_json"]],
      ["null", [], ["json_null"]],
      [`{"sourceSessionIds":["${q}"]}`, [], ["invalid_json"]],
      [`[null,3,"x",{"sourceSessionIds":["${q}"]}]`, [q], ["invalid_json"]],
      [`[{"sourceSessionIds":["${q}",5,"","${r}",null]}]`, [q, r].sort(), ["invalid_json"]],
      [`[{"sourceSessionIds":[" ${q} ","${q.toUpperCase()}"]}]`, [` ${q} `, q.toUpperCase()].sort(), []],
      ["[]", [], []],
    ]) {
      setPage(world, bad, json);
      settle(world);
      assert.deepEqual(refs(world, "knowledge_page", bad), rows, json);
      assert.deepEqual(skips(world, bad), reasons, json);
    }
    for (const [json, rows, reasons] of [
      ["null", [], ["json_null"]],
      [`["${q}",{},""]`, [q], ["invalid_json"]],
    ]) {
      setReport(world, report, json);
      settle(world);
      assert.deepEqual([refs(world, "report", report), skips(world, report)], [rows, reasons], json);
    }
    // A report of all projects makes reports incomplete for each of them.
    const { id } = world.project("alpha");
    assert.equal(world.complete("report", [id]), false);
    assert.deepEqual([refs(world, "knowledge_page", good), skips(world, good)], [[q], []]);
  },
  "half a surrogate pair in an id does not stop the projection"(open) {
    const world = open();
    const q = world.session("alpha");
    const [bad, good] = ["one", "two"].map((slug) => world.page("alpha", slug, [["Rules", [q]]]));
    settle(world);
    setPage(world, bad, `[{"sourceSessionIds":["\\ud800","\\ud801","${q}"]}]`);
    world.page("alpha", "two", [["Rules", [q, world.session("alpha")]]]);
    settle(world);
    assert.equal(refs(world, "knowledge_page", good).length, 2);
    assert.deepEqual(refs(world, "knowledge_page", bad), [q]);
  },
  "writes that change no reference write no row"(open) {
    const world = open();
    const [q, r] = [world.session("alpha", ["Close #571", "Read #5"]), world.session("alpha")];
    world.page("alpha", "one", [["Rules", [q]]]);
    world.report("alpha", [q, r]);
    const { root_path: projectRoot } = world.project("alpha");
    const quiet = {
      void: () => world.voided(q),
      restore: () => world.voided(q, false),
      title: () => world.store.updateSessionTitle({ sessionId: q, title: "Another" }),
      completedAt: () => world.store.updateSessionMetadata({ sessionId: r, completedAt: "2026-09-10T11:00:00.000Z" }),
      pageRequest: () =>
        world.store.requestKnowledgePageUpdate({ projectRoot, slug: "one", title: "T", question: "Q?" }),
      positions: () => world.run("UPDATE outstanding_items SET position = position + 100"),
      deleteSession: () => world.deleteSession(r),
      again: () => {
        for (const table of ["knowledge_pages", "report_summaries", "outstanding_items"])
          world.run(`UPDATE ${table} SET id = id`);
      },
    };
    for (const [name, write] of Object.entries(quiet)) assert.equal(world.refWrites(write), 0, name);
    assert.equal(
      world.refWrites(() => world.deleteSession(q)),
      2,
      "the items of a deleted Session",
    );
    settle(world);
  },
  "rows go with a deleted project or report request"(open) {
    const world = open();
    const [a, b] = [world.session("alpha", ["#1"]), world.session("beta", ["#1"])];
    world.page("beta", "one", [["Rules", [b]]]);
    const [mine, both, theirs] = [
      world.report("alpha", [a]),
      world.report(undefined, [a, b]),
      world.report("beta", [b]),
    ];
    settle(world);
    world.run(
      "DELETE FROM report_synthesis_requests WHERE id = (SELECT request_id FROM report_summaries WHERE id = ?)",
      mine,
    );
    settle(world);
    assert.deepEqual(refs(world, "report", mine), []);
    world.run("DELETE FROM projects WHERE name = 'beta'");
    settle(world);
    assert.deepEqual(refs(world, "report", theirs), [b]);
    assert.equal(world.get("SELECT COUNT(*) AS n FROM record_refs WHERE src_type = 'knowledge_page'").n, 0);
    assert.equal(world.get("SELECT COUNT(*) AS n FROM record_refs WHERE src_type = 'outstanding_item'").n, 1);
    assert.equal(world.store.deleteProject(world.project("alpha").id, "alpha").outcome, "project_deleted");
    settle(world);
    assert.deepEqual(refs(world, "report", both), []);
  },
  "a rebuild finds every owner, whatever its id"(open) {
    const world = open();
    const q = world.session("alpha", ["#1", "#2", "#3"]);
    for (const slug of ["one", "two", "three"]) world.page("alpha", slug, [["Rules", [q]]]);
    for (let count = 0; count < 3; count += 1) world.report("alpha", [q]);
    const ids = ["", "a:b", "0:"];
    for (const table of ["knowledge_pages", "outstanding_items", "report_summaries"])
      world.all(`SELECT id FROM ${table}`).forEach(({ id }, index) => {
        world.db.exec("PRAGMA foreign_keys = OFF");
        world.run(`UPDATE ${table} SET id = ? WHERE id = ?`, ids[index], id);
      });
    for (const limit of [1, 2, 3, 4, 100]) {
      world.run("DELETE FROM projection_state");
      world.drain(limit);
      assert.equal(world.difference(), undefined);
      assert.equal(world.get("SELECT COUNT(DISTINCT src_type || '/' || src_id) AS n FROM record_refs").n, 9);
    }
  },
  "the pages reader answers what the product answers"(open) {
    const world = open();
    const [q, r] = [world.session("alpha"), world.session("alpha")];
    world.page("alpha", "one", [["Rules", [q]]]);
    world.page("alpha", "two", [["Rules", [q, r]]]);
    world.page("alpha", "three", [["Rules", [r]]]);
    settle(world);
    const { id } = world.project("alpha");
    const slugs = (pages) => pages.map((page) => page.slug);
    assert.deepEqual(slugs(pagesCiting(world.db, id, [q])), ["one", "two"]);
    assert.deepEqual(
      slugs(pagesCiting(world.db, id, [q, r])),
      slugs(world.store.knowledgePages.pagesCitingSessions(id, new Set([q, r]))),
    );
  },
};
