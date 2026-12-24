// E. The writers of a state: what each of them does to a held row, and which versions an import gives by itself.
//   node run-writers.mjs
import { flag, history, lib, mismatches } from "./lab.mjs";
import { runAll } from "./pool.mjs";
import { RULES } from "./rule.mjs";

const { check, finish } = await import("../p40-version-trigger/lib.mjs");
const { World } = await import("../p40-import-rule/truth.mjs");
history.useClock();

const PATTERNS = [[".", "AB", ".", "BA"], [".", ".", "AB", "BA"], [".", ".", "AB", "."], [".", "AB", ".", "AB"], [".", "BA", ".", "AB"]];
const WAYS = [["product's tail, overruled as it is", "none", undefined], ["product's tail, overruled off", "none", ["overruled", "keepLocalVerdict"]], ["flag", "flag", undefined]];
const ALPHABETS = ["replaced", "confirmed", "items", "verdicts"];
const jobs = WAYS.flatMap(([way, rule, off]) => ALPHABETS.flatMap((alphabet) => PATTERNS.map((pattern) => ({ kind: "chains", way, rule, off, alphabet, pattern, count: 2, counts: true }))));
const answers = await runAll(jobs);
const add = (all, one) => Object.entries(one).reduce((sum, [name, n]) => ({ ...sum, [name]: (sum[name] ?? 0) + n }), all);
const given = {};
console.log("versions an import gave to rows nobody chose, by table");
for (const [way] of WAYS)
  for (const alphabet of ALPHABETS) {
    const own = answers.filter((each) => each.way === way && each.alphabet === alphabet);
    const all = own.map(({ counts }) => counts.given).reduce(add, {});
    given[`${way} ${alphabet}`] = all;
    const placed = own.reduce((n, { counts }) => n + counts.placed, 0);
    const state = own.reduce((n, { counts }) => n + counts.placedState, 0);
    given[`${way} ${alphabet} sets`] = [placed, state];
    console.log(`  ${way} | ${alphabet}: ${Object.entries(all).map(([table, n]) => `${table} ${n}`).join(", ") || "none"}; applyItemSets moved ${placed} rows, ${state} of them with a new state or version; lost in no list ${own.reduce((n, { silent }) => n + silent, 0)}`);
  }
console.log("");

const change = (world, machine, knowledgeId, fields, actor) => world.edit(machine, (store) => store.updateKnowledge({ projectRoot: world.root, knowledgeId, ...fields }, actor));
const stateOf = ({ store }, id) => {
  const { status, status_overridden: held } = store.db.prepare("SELECT status, status_overridden FROM knowledge WHERE id = ?").get(id);
  return held ? "held" : status;
};
const lastAudit = ({ store }, id) => store.db.prepare("SELECT action, changed_fields_json AS fields FROM knowledge_audit WHERE knowledge_id = ? ORDER BY rowid DESC LIMIT 1").get(id);
/** O held on B by N, as after the import of the last round's hole. */
function held(name, wrong, before = () => {}) {
  flag.start(true, wrong);
  const world = new World(`writers-${name}`, 2, { rule: RULES.flag });
  const [a, b] = world.machines;
  const note = (machine, title, extra) => world.edit(machine, (store) => lib.knowledge({ store, root: world.root }, title, extra)).id;
  lib.finalize(a, "seed");
  const old = note(a, "O");
  before({ world, a, b, old, note });
  world.share();
  const next = note(a, "N", { supersedesId: old });
  world.import(b, world.export(a));
  change(world, a, next, { status: "archived" });
  change(world, a, old, { status: "active" });
  change(world, b, next, { body: "Edited on B." });
  world.import(b, world.export(a));
  return { world, a, b, old, next, note };
}
const kept = (scene) => scene.world.close();

{
  const scene = held("form");
  const { world, b, old, next } = scene;
  // What the edit form of the web sends when only the body was changed: every field, the shown status among them.
  const form = { kind: "gotcha", title: "O", body: "Only the body.", tags: [], references: [], appliesTo: [], status: "archived" };
  change(world, b, old, form, "user");
  const audit = lastAudit(b, old);
  change(world, b, next, { status: "archived" });
  console.log(`edit form on a held row: ${stateOf(b, old)} once the replacement is archived; its audit says ${audit.action} ${audit.fields}`);
  check("the edit form of today archives a held row the person only reworded, and the audit does not say so", stateOf(b, old) === "archived" && !audit.fields.includes("status"));
  kept(scene);
}
{
  const scene = held("body");
  const { world, b, old, next } = scene;
  change(world, b, old, { body: "Only the body." }, "user");
  const first = stateOf(b, old);
  change(world, b, next, { status: "archived" });
  check("a form that sends the state only when it was changed leaves the row held, and it comes back", first === "held" && stateOf(b, old) === "active");
  kept(scene);
}
{
  const scene = held("confirm");
  const { world, b, old } = scene;
  const refused = change(world, b, old, { status: "active" }, "user");
  check("bringing a held row back while its replacement is active is refused, as before", refused.outcome === "rejected" && refused.reason === "superseded_by_active" && stateOf(b, old) === "held");
  kept(scene);
}
{
  const scene = held("overturn", undefined, ({ world, a, old }) => {
    world.edit(a, (store) => lib.finalize({ store, root: world.root }, "against", { contradictedKnowledgeIds: [old] }));
    const { request } = world.edit(a, (store) => store.requestAgentReview({ projectRoot: world.root, idempotencyKey: "review" }));
    world.edit(a, (store) => store.submitAgentReviewVerdicts({ requestId: request.id, idempotencyKey: "submit", verdicts: [{ itemKind: "knowledge", itemId: old, verdict: "confirm", reason: "Still holds." }] }));
  });
  const { world, a, b, old, next } = scene;
  // The page a person has open on A when an import there takes N of B and holds O.
  const listed = () => a.store.listAgentReviewedKnowledge({ projectRoot: world.root }).items.find(({ knowledge }) => knowledge.id === old);
  const seen = listed();
  world.import(a, world.export(b), new Map([[`knowledge ${next}`, "file"]]));
  const answer = world.edit(a, (store) => store.overturnAgentReview({ projectRoot: world.root, itemKind: "knowledge", itemId: old, expectedRequestId: seen.requestId, expectedKnowledgeRevision: seen.knowledgeRevision }));
  const again = listed();
  const second = world.edit(a, (store) => store.overturnAgentReview({ projectRoot: world.root, itemKind: "knowledge", itemId: old, expectedRequestId: again.requestId, expectedKnowledgeRevision: again.knowledgeRevision }));
  console.log(`overturn after a flip: ${answer.outcome} ${answer.reason}; after the list is read again: ${second.outcome}`);
  check("a flip moves change_seq, so an open list of Agent verdicts has to be read again", stateOf(a, old) === "held" && answer.reason === "knowledge_changed" && second.outcome !== "rejected");
  kept(scene);
}
{
  const scene = held("conventions");
  const { world, a, old, next, note } = scene;
  const confirm = (id) => world.edit(a, (store) => store.setKnowledgeConvention({ projectRoot: world.root, knowledgeId: id, confirmed: true }));
  lib.expect(confirm(old), "knowledge_updated");
  world.import(a, world.export(scene.b), new Map([[`knowledge ${next}`, "file"]]));
  const during = stateOf(a, old);
  const others = Array.from({ length: 5 }, (_, at) => confirm(note(a, `C${at}`)).outcome);
  change(world, a, next, { status: "archived" });
  const { total } = a.store.db.prepare("SELECT COUNT(*) AS total FROM knowledge WHERE status = 'active' AND convention_confirmed_at IS NOT NULL").get();
  console.log(`conventions: O ${during} with its mark, five more confirmed (${new Set(others).size} kind of answer), then O freed: ${total} active conventions, the limit is 5`);
  check("a held convention is not counted, so freeing it can pass the limit of five", during === "held" && total === 6);
  kept(scene);
}
{
  flag.start(true);
  const world = new World("writers-supersede", 2, { rule: RULES.flag });
  const [a, b] = world.machines;
  const note = (machine, title, extra) => world.edit(machine, (store) => lib.knowledge({ store, root: world.root }, title, extra)).id;
  lib.finalize(a, "seed");
  const old = note(a, "O");
  world.edit(a, (store) => lib.finalize({ store, root: world.root }, "against", { contradictedKnowledgeIds: [old] }));
  const { request } = world.edit(a, (store) => store.requestAgentReview({ projectRoot: world.root, idempotencyKey: "review" }));
  const draft = { title: "K", body: "What the Agent wrote instead." };
  const { results } = world.edit(a, (store) => store.submitAgentReviewVerdicts({ requestId: request.id, idempotencyKey: "submit", verdicts: [{ itemKind: "knowledge", itemId: old, verdict: "supersede", reason: "Out of date.", knowledge: draft }] }));
  const created = results.find(({ knowledgeId }) => knowledgeId).knowledgeId;
  world.share();
  // B replaces K while A rewords it: K stays active on A as a version of its own, and M of B holds it there.
  const last = note(b, "M", { supersedesId: created });
  change(world, a, created, { body: "Reworded on A." });
  world.import(a, world.export(b));
  const during = stateOf(a, created);
  const seen = a.store.listAgentReviewedKnowledge({ projectRoot: world.root }).items.find(({ knowledge }) => knowledge.id === old);
  const answer = world.edit(a, (store) => store.overturnAgentReview({ projectRoot: world.root, itemKind: "knowledge", itemId: old, expectedRequestId: seen.requestId, expectedKnowledgeRevision: seen.knowledgeRevision }));
  change(world, a, last, { status: "archived" });
  console.log(`a supersede overturned while its new row is ${during}: ${answer.outcome}, the new row ${answer.knowledge?.action}; once the holding row is archived it is ${stateOf(a, created)}`);
  check("archiveCreated reads the shown state, so a held row a person overturned comes back: it has to read own", during === "held" && answer.knowledge?.action === "unchanged" && stateOf(a, created) === "active");
  world.close();
}
console.log("");
check("applyItemSets never writes a state or gives a version", ALPHABETS.every((alphabet) => WAYS.every(([way]) => given[`${way} ${alphabet} sets`][1] === 0)) && given["flag items sets"][0] > 0);
check("under the flag no import gives a version to a chain of replacements", Object.keys(given["flag replaced"]).length === 0);
check("under the flag no import gives a version to items or decisions", Object.keys(given["flag items"]).length + Object.keys(given["flag verdicts"]).length === 0);
console.log("\nwrong versions (each must be caught)");
check(`the product's tail gives versions to replaced rows: ${given["product's tail, overruled as it is replaced"].knowledge ?? 0}`, given["product's tail, overruled as it is replaced"].knowledge > 0);
for (const wrong of ["flag stays", "import keeps the flag"]) {
  let red = "";
  try {
    const scene = held(wrong.replaceAll(" ", "-"), wrong);
    const { world, a, b, old, next } = scene;
    change(world, a, old, { body: "Edited on A." });
    world.import(b, world.export(a));
    change(world, b, old, { status: "archived" });
    if (stateOf(b, old) !== "archived") red = `a row a person archived is still ${stateOf(b, old)}`;
    change(world, b, next, { status: "archived" });
    if (mismatches(b.store.db).length) red ||= "the table is unlike the formula";
    kept(scene);
  } catch (error) {
    red = error.message.slice(0, 80);
  }
  check(`${wrong}: ${red || "nothing"}`, red !== "");
}
finish();
