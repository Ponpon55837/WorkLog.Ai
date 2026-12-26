// Wrong versions of the press for all: each must fail the check named beside it, and the right one must pass them all.
//   node run-wrong.mjs
import { applyPlan, bulk, content, inQuestion, lib, planOf, rowOf, timeOf, versions } from "./bulk.mjs";
import * as lab from "./bulk.mjs";
import { fork } from "./apart.mjs";
import { clock, fileOf, on, pair } from "./use.mjs";

const { check, finish } = lib;
const MOMENT = Date.UTC(2031, 0, 1);
const run = (how) => (machine, file, choices) => ((clock.now = MOMENT), on(machine), lab[how](machine, file, choices));
const [apply, preview] = [run("apply"), run("preview")];
const note = (machine, id, fields) => (on(machine), lib.expect(machine.store.updateKnowledge({ projectRoot: machine.root, knowledgeId: id, ...fields }), "knowledge_updated"));

// Both changed 45 Sessions, 45 next steps, 45 decisions and the page; one note ends with no active version; one row has
// equal versions and other content; one replaced note is held.
const [a, b] = pair({ sessions: 45 });
const rows = (sql) => b.store.db.prepare(sql).all().map(({ id }) => id);
const [sessions, items, decisions, notes] = ["sessions", "outstanding_items", "session_decisions", "knowledge"].map((table) => rows(`SELECT id FROM ${table} ORDER BY id`));
on(a);
const [o, n] = [notes[0], lib.knowledge(a, "newer", { supersedesId: notes[0] }).id];
apply(b, fileOf(a));
for (const [at, machine] of [a, b].entries()) {
  on(machine);
  const name = machine.name;
  // Every other row was written last on the other computer.
  sessions.forEach((id, i) => ((clock.now += i % 2 === at ? 60_000 : 0), machine.store.updateSessionTitle({ sessionId: id, title: `${name} ${i}` })));
  items.forEach((id) => machine.store.updateOutstandingItemStatus(id, at ? "completed" : "not_needed"));
  decisions.forEach((id) => machine.store.reviewSessionDecision({ projectRoot: machine.root, decisionId: id, reviewStatus: at ? "confirmed" : "rejected" }));
  const { id } = machine.store.db.prepare("SELECT id FROM knowledge_pages").get();
  machine.store.updateKnowledgePage({ pageId: id, title: `Page ${name}`, sections: [{ heading: "Fictional", content: `Text ${name}.`, sourceSessionIds: [sessions[0]] }] });
}
// A new item replaces one that is active here: the import holds it, which is a notice.
on(a), lib.knowledge(a, "held", { supersedesId: notes[2] });
// `o` and `n`: here the old one is active, in the file the new one, each archived on the other side; the old one was edited on both.
note(b, n, { status: "archived" }), note(b, o, { status: "active", body: "B." });
note(a, o, { body: "A." });
const same = notes[5];
note(a, same, { body: "Same versions, A." });
b.store.db.prepare("UPDATE knowledge SET body = 'Same versions, B.' WHERE id = ?").run(same);
versions.write(b.store.db, "knowledge", same, versions.read(a.store.db, "knowledge", same));
const file = fileOf(a);
const before = preview(b, file);
const keys = inQuestion(before.listed);
const why = (listed) => Object.entries(Object.groupBy(listed.values(), ({ why: each }) => each)).map(([name, all]) => `${name} ${all.length}`).join(", ");
console.log(`listed: ${why(before.listed)}; S = ${keys.length}; what the versions say of every row: ${Object.entries(Object.groupBy(before.verdicts.values(), (each) => each)).map(([name, all]) => `${name} ${all.length}`).join(", ")}`);

const FIRST = 100;
const right = { choose: (side) => bulk(keys, side), seen: preview, digest: undefined, wrote: {} };
const vectorsWrong = (edit) => (machine, side) => {
  for (const key of keys) {
    const [table, ...id] = key.split(" ");
    const [own, sent] = [versions.vectorsOf(b.store.db).get(key), file.vectors.get(key)];
    versions.write(machine.store.db, table, id.join(" "), edit(own, sent, side));
  }
};
const VERSIONS = {
  right: {},
  "only the first 100 of the list are answered": { choose: (side) => bulk(keys.slice(0, FIRST), side) },
  "the side written last, not the side pressed": { choose: () => new Map(keys.map((key) => [key, timeOf(key.split(" ")[0], lab.rowsOfFile(file).get(key)) > timeOf(key.split(" ")[0], rowOf(b.store.db, key)) ? "file" : "local"])) },
  "every row that differs is answered, asked or not": { choose: (side) => bulk([...before.verdicts].filter(([, verdict]) => ["diverged", "unknown", "apply", "keep", "equal"].includes(verdict)).map(([key]) => key), side) },
  "Knowledge left out": { choose: (side) => bulk(keys.filter((key) => !key.startsWith("knowledge ")), side) },
  "\"local\" noted only where the import writes nothing": { fileOnly: true },
  "\"local\" is a skip: no version": { after: (machine, side) => side === "local" && vectorsWrong((own) => own)(machine, side) },
  "the join without + 1": { after: vectorsWrong(versions.joined) },
  "the file's vector is taken as it is": { after: (machine, side) => side === "file" && vectorsWrong((_, sent) => sent)(machine, side) },
  "the press is not previewed again": { seen: (machine, sent) => preview(machine, sent) },
  "the number leaves the answers out": { digest: ["file", "rows"] },
  "the number leaves the rows here out": { digest: ["file", "choices"] },
};
/** The checks, one name each; a wrong version is told by the first ones it fails. */
function judge(name) {
  const version = { ...right, ...VERSIONS[name] };
  const failed = new Set();
  const must = (what, holds) => holds || failed.add(what);
  globalThis.choiceOf.fileOnly = Boolean(version.fileOnly);
  const ends = {};
  for (const side of ["file", "local"]) {
    const choices = version.choose(side);
    const here = fork(b);
    const seen = version.seen(here, file, choices);
    const { listed } = apply(here, file, choices);
    version.after?.(here, side);
    must("nothing of S is open", inQuestion(listed).length === 0);
    must("only S is answered", [...choices.keys()].every((key) => keys.includes(key)));
    const theirs = lab.rowsOfFile(file);
    const want = (key) => (side === "file" ? theirs.get(key) : rowOf(b.store.db, key));
    const own = (key, row) => content.contentOf(key.split(" ")[0], { ...row, ...(key.startsWith("knowledge ") ? { status: row.status_overridden ? "active" : row.status, last_confirmed_at: null, last_confirmed_session_id: null, review_json: null } : {}) });
    must("every row of S is the side pressed", keys.every((key) => own(key, rowOf(here.store.db, key)) === own(key, want(key))));
    const none = (all) => [...all].filter(([, { why: each }]) => each === "no version left").map(([key]) => key).sort().join();
    must("what the press opens was shown before", none(seen.listed) === none(listed));
    must("a choice covers both and is a version of its own", keys.every((key) => { const vv = versions.vectorsOf(here.store.db).get(key); return [versions.vectorsOf(b.store.db).get(key), file.vectors.get(key)].every((each) => versions.covers(vv, each) && !versions.covers(each, vv)); }));
    const other = fork(a);
    must("the other computer is asked nothing", inQuestion(apply(other, fileOf(here)).listed).length === 0);
    ends[side] = here;
    other.store.close();
  }
  // Both pressed "local", each for itself: that is a new question and must be asked, never two contents under one version.
  const other = fork(a);
  const back = fileOf(b);
  const theirChoices = version.choose("local");
  apply(other, back, theirChoices);
  version.after?.(other, "local");
  must("two answers against each other are asked", inQuestion(preview(ends.local, fileOf(other)).listed).length >= keys.length);
  other.store.close();
  // The number of the preview: one press more, or an edit here, and the import stops.
  const plain = fork(b);
  const [one, two] = ["file", "local"].map((side) => version.choose(side));
  const number = planOf(plain, file, one, version.digest);
  must("other answers than previewed stop", applyPlan(plain, file, two, number, version.digest) === "import_plan_changed");
  const changed = fork(b);
  note(changed, notes[4], { body: "Changed meanwhile." });
  must("a change here after the preview stops", applyPlan(changed, file, one, number, version.digest) === "import_plan_changed");
  for (const machine of [plain, changed, ends.file, ends.local]) machine.store.close();
  globalThis.choiceOf.fileOnly = false;
  return [...failed];
}
for (const name of Object.keys(VERSIONS)) {
  const failed = judge(name);
  if (name === "right") check("the right version passes every check", failed.length === 0, failed.join("; "));
  else check(`told: ${name} -> ${failed.join("; ")}`, failed.length > 0);
}
finish();
