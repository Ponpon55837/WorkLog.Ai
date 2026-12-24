// node run-findings.mjs: the smallest counterexample of each finding, on the spec as written (`literal`), beside what
// the product answers today and what the prototype's fix does. Exit 1 when one does not show what the README says.
import console from "node:console";
import process from "node:process";
import { REPORT_SOURCE_SESSION_LIMIT } from "../../../packages/core/dist/index.js";
import { saveReportSummaryInputSchema } from "../../../packages/schema/dist/index.js";
import { B, candidates, issueKey, K, READS, recordRefs } from "./projection.mjs";
import { World } from "./world.mjs";

let failed = 0;
function shows(name, facts, holds) {
  if (!holds) failed += 1;
  console.log(`${holds ? "SHOWN" : "NOT SHOWN"} ${name}\n  ${JSON.stringify(facts)}`);
}
const literal = recordRefs({ literal: true });
const attempt = (work) => {
  try {
    return work() ?? "ok";
  } catch (error) {
    return error.message;
  }
};
const refsOf = (world, id) => world.get("SELECT COUNT(*) AS n FROM record_refs WHERE src_id = ?", id).n;
const editPage = (bundle, edit) => {
  for (const table of ["knowledge_pages", "knowledge_page_versions"])
    for (const row of bundle.tables[table]) row.sections_json = JSON.stringify(edit(JSON.parse(row.sections_json)));
  return bundle;
};

// F1. Two ids with half a surrogate pair are two strings in JavaScript and one key in SQLite.
for (const definition of [literal, recordRefs()]) {
  const source = new World();
  const q = source.session("alpha");
  const page = source.page("alpha", "one", [["Rules", [q]]]);
  const bundle = editPage(source.exported("alpha"), ([section]) => [
    { ...section, sourceSessionIds: [q, "\ud800", "\ud801"] },
  ]);
  const world = new World({ definition, roots: source.roots });
  world.session("beta", ["Close #571"]);
  world.drain();
  const imported = attempt(() => world.imported(bundle).outcome);
  const stored = world.get("SELECT sections_json AS json FROM knowledge_pages WHERE id = ?", page).json;
  const later = world.session("beta", ["Close #572"]);
  const slices = [1, 2, 3].map(() => attempt(() => world.slice("changes")));
  const item = world.get("SELECT id FROM outstanding_items WHERE source_session_id = ?", later).id;
  const facts = {
    spec: definition === literal,
    imported,
    stored: /\\ud800/.test(stored),
    slices,
    current: world.current,
    laterItemRows: refsOf(world, item),
    rebuild: attempt(() => {
      world.run("DELETE FROM projection_state");
      world.drain();
    }),
    today: attempt(
      () => world.store.knowledgePages.pagesCitingSessions(world.project("alpha").id, new Set([q])).length,
    ),
  };
  const stuck = !facts.current && facts.slices.every((each) => /UNIQUE/.test(each)) && /UNIQUE/.test(facts.rebuild);
  shows(`F1 one imported page stops the projection (${facts.spec ? "spec" : "fixed"})`, facts, stuck === facts.spec);
  source.close();
  world.close();
}

// F2. An item that is closed derives no row whatever its text, but its size still makes the items incomplete.
{
  const facts = [literal, recordRefs()].map((definition) => {
    const world = new World({ definition });
    world.session("alpha", ["Close #571"]);
    const { id, project_id: project } = world.get("SELECT * FROM outstanding_items");
    world.run("UPDATE outstanding_items SET text = ? WHERE id = ?", "x".repeat(B + 1), id);
    world.store.updateOutstandingItemStatus(id, "completed");
    world.drain();
    const complete = world.complete("outstanding_item", [project]);
    world.close();
    return complete;
  });
  shows(
    "F2 a closed oversized item keeps the items incomplete",
    { spec: facts[0], fixed: facts[1] },
    !facts[0] && facts[1],
  );
}

// F3. A next step the product accepts names more than K issues, and multiplies its bytes in rows.
{
  const world = new World({ definition: literal });
  const ranges = (count) => Array.from({ length: count }, (_, i) => `#${1000 + 51 * i}-#${1050 + 51 * i}`).join(" ");
  const most = ranges(196);
  const over = ranges(197);
  const [a, b] = [world.session("alpha", [most]), world.session("beta", [over])];
  world.drain();
  const itemOf = (session) => world.get("SELECT * FROM outstanding_items WHERE source_session_id = ?", session);
  const facts = {
    limit: 4_000,
    chars: [most.length, over.length],
    rows: [refsOf(world, itemOf(a).id), refsOf(world, itemOf(b).id)],
    complete: world.complete("outstanding_item", [itemOf(b).project_id]),
    found: candidates(world.db, issueKey(itemOf(b).project_id, 1000), "outstanding_item").length,
  };
  shows("F3 one legal next step is over K", facts, over.length <= 4_000 && facts.rows[0] === 9_996 && !facts.complete);
  world.close();
}

// F4. B is below what the product's own limits let a report hold.
{
  const sources = Array.from({ length: REPORT_SOURCE_SESSION_LIMIT }, (_, i) => `${i}`.padStart(200, "s"));
  const accepted = saveReportSummaryInputSchema.shape.sourceSessionIds.safeParse(sources).success;
  const bytes = JSON.stringify(sources).length;
  const uuids = 39 * REPORT_SOURCE_SESSION_LIMIT + 1;
  shows(
    "F4 a legal list of 10,000 sources is over B",
    { accepted, bytes, B, K, uuids },
    accepted && bytes > B && uuids < B,
  );
}

// F5. Deleting a project deletes its reports, and those of other scopes that name its Sessions.
{
  const world = new World({ definition: literal });
  const [a, b] = [world.session("alpha"), world.session("beta")];
  const reports = [world.report("alpha", [a]), world.report(undefined, [a, b]), world.report("beta", [b])];
  world.drain();
  world.store.deleteProject(world.project("alpha").id, "alpha");
  world.drain();
  const left = reports.map((id) => refsOf(world, id));
  shows("F5 a deleted project takes its reports along", { left, spec: [1, 2, 1] }, String(left) === "0,0,1");
  world.close();
}

// F6. A corrected Session whose next steps change does write rows.
{
  const world = new World({ definition: literal });
  const session = world.session("alpha", ["Close #571"]);
  const writes = world.refWrites(() => world.nextSteps(session, ["Close #572"]));
  shows("F6 a corrected Session writes rows", { writes, spec: 0 }, writes > 0);
  world.close();
}

// F7. An import accepts a section without the key; the product reads it as no source, the spec as damage.
{
  const source = new World();
  const q = source.session("alpha");
  source.page("alpha", "one", [
    ["Rules", [q]],
    ["Empty", [q]],
  ]);
  const bundle = editPage(source.exported("alpha"), ([first, second]) => {
    const bare = { ...second };
    delete bare.sourceSessionIds;
    return [first, bare];
  });
  const world = new World({ definition: literal, roots: source.roots });
  const imported = attempt(() => world.imported(bundle).outcome);
  world.drain();
  const { id } = world.project("alpha");
  const facts = {
    imported,
    complete: world.complete("knowledge_page", [id]),
    today: world.store.knowledgePages.pagesCitingSessions(id, new Set([q])).length,
  };
  shows(
    "F7 a section without sourceSessionIds is imported and is a skip for good",
    facts,
    !facts.complete && facts.today === 1,
  );
  source.close();
  world.close();
}

// F8. The items of voided Sessions stay pending, so they fill a page of 7c that is cut before they are passed over.
{
  const world = new World({ definition: literal });
  const limit = 3;
  const gone = Array.from({ length: limit + 1 }, () => world.session("alpha", ["Close #571"]));
  const kept = world.session("alpha", ["Close #571"]);
  const rename = (session, id) => {
    world.db.exec("PRAGMA foreign_keys = OFF");
    world.run("UPDATE outstanding_items SET id = ? WHERE source_session_id = ?", id, session);
  };
  gone.forEach((session, index) => rename(session, `a${index}`));
  rename(kept, "b");
  for (const session of gone) world.voided(session);
  world.drain();
  const { id: projectId } = world.project("alpha");
  const page = world.db.prepare(READS.candidates).all(issueKey(projectId, 571), "outstanding_item", "", limit + 1);
  const facts = {
    firstPage: page.map((row) => row.src_id),
    liveInIt: page.filter((row) => row.src_id === "b").length,
    today: world.store.outstandingItems.relatedPending({ projectId, nextSteps: ["#571"] }).items.map((each) => each.id),
  };
  shows("F8 items of voided Sessions fill the 7c page", facts, facts.liveInIt === 0 && String(facts.today) === "b");
  world.close();
}

// F9. Today's "possibly done" also matches version numbers, which are no issue and have no row.
{
  const world = new World({ definition: literal });
  world.session("alpha", ["Release 1.7.36", "Close #0571"]);
  world.drain();
  const { id: projectId } = world.project("alpha");
  const today = (identifierText) => world.store.outstandingItems.relatedPending({ projectId, identifierText }).total;
  const facts = {
    today: { "1.7.36": today("1.7.36"), "#571": today("#571"), "#0571": today("#0571") },
    refs: { "1.7.36": 0, "#571": candidates(world.db, issueKey(projectId, 571), "outstanding_item").length },
  };
  shows(
    "F9 version numbers are read today and not in the table",
    facts,
    facts.today["1.7.36"] === 1 && facts.today["#571"] === 0,
  );
  world.close();
}

// F10. The spec counts the numbers after it has expanded all of them; an import does not bound the text of an item.
{
  const source = new World();
  source.session("alpha", ["Close #571"]);
  const bundle = source.exported("alpha");
  let text = "";
  for (let n = 1_000_000; text.length < 1_048_500; n += 51) text += `#${n}-#${n + 50} `;
  for (const row of bundle.tables.outstanding_items) row.text = text.trim();
  const facts = { chars: text.trim().length };
  for (const [name, definition] of Object.entries({ spec: literal, fixed: recordRefs() })) {
    const world = new World({ definition, roots: source.roots });
    world.drain();
    facts.imported = attempt(() => world.imported(JSON.parse(JSON.stringify(bundle))).outcome);
    facts.stored = world.get("SELECT length(text) AS n FROM outstanding_items")?.n;
    const start = Date.now();
    world.slice("changes");
    facts[`${name}Ms`] = Date.now() - start;
    world.close();
  }
  shows("F10 one imported text holds the write lock for seconds", facts, facts.specMs > 1_000 && facts.fixedMs < 500);
  source.close();
}
process.exitCode = failed ? 1 : 0;
