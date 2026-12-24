// B, C and E: what the enumerations do not have, one short scene each. Each returns [what was seen, what must be seen].
//   node run-scenes.mjs
import { existsSync } from "node:fs";
import { join } from "node:path";
import { flag, history, lib, pending, places, questionOf, rederive, chainsOf, settle, versions } from "./lab.mjs";
import { chainWorld, replay } from "./replay.mjs";
import { RULES } from "./rule.mjs";

const { check, finish } = lib;
const { World } = await import("../p40-import-rule/truth.mjs");
history.useClock();

const note = (world, machine, title, supersedesId, extra = {}) => world.edit(machine, (store) => lib.knowledge({ store, root: world.root }, title, { ...(supersedesId ? { supersedesId } : {}), ...extra })).id;
const change = (world, machine, knowledgeId, fields) => world.edit(machine, (store) => lib.expect(store.updateKnowledge({ projectRoot: world.root, knowledgeId, ...fields }), "knowledge_updated"));
const archive = (world, machine, id) => change(world, machine, id, { status: "archived" });
const activate = (world, machine, id) => change(world, machine, id, { status: "active" });
const byHand = (world, machine, sql, args, touched) => world.edit(machine, ({ db }) => { db.prepare(sql).run(...args); settle(db, touched); });
const exchange = (world) => { const [a, b] = world.machines; world.import(b, world.export(a)); world.import(a, world.export(b)); };
const state = ({ store }, id) => {
  const row = store.db.prepare("SELECT status, status_overridden AS held FROM knowledge WHERE id = ?").get(id);
  return row ? (row.held ? "held" : row.status) : "gone";
};
const states = (machine, ids) => ids.map((id) => state(machine, id)).join(" ");
const vv = ({ store }, id) => versions.read(store.db, "knowledge", id);
const listed = (world, ids) => world.machines.map((machine) => ids.filter((id) => machine.listed?.has(`knowledge ${id}`)).length).join("/");
const trace = ({ store }) => JSON.stringify([store.db.prepare("SELECT data_revision AS n FROM change_revisions").all(), ...["knowledge_audit", "knowledge_feedback"].map((table) => store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n), store.db.prepare("SELECT * FROM row_versions ORDER BY tbl, id").all(), store.db.prepare("SELECT * FROM knowledge ORDER BY id").all()]);
/** A chain of `titles`, on both computers, all archived; then A brings back the first and B the last, and both exchange. */
function question(world, titles = ["O", "N"], extra = []) {
  const [a, b] = world.machines;
  const ids = titles.reduce((made, title, at) => [...made, note(world, a, title, made.at(-1), extra[at])], []);
  archive(world, a, ids.at(-1));
  world.import(b, world.export(a));
  activate(world, a, ids[0]);
  activate(world, b, ids.at(-1));
  exchange(world);
  return { a, b, ids };
}
/** The computer's disk is put back to what it was: `keep` goes on as the same author, which the design forbids. */
function restore(world, machine, copy, author) {
  machine.store.close();
  machine.store = new lib.WorkIntelligenceStore(copy.file);
  machine.facts = copy.facts;
  if (author) machine.store.db.prepare("UPDATE version_local SET replica = ?").run(author);
}
function backup(world, machine) {
  const file = join(lib.scratch, `backup-${world.root.split("/").at(-2)}.sqlite`);
  if (!existsSync(file)) machine.store.db.prepare("VACUUM INTO ?").run(file);
  return { file, facts: new Map(machine.facts) };
}
/** A answers "O", B hears it; A is put back to before the answer, and answers "N" with as many versions. */
const restored = (author) => (world) => {
  const { a, b, ids } = question(world);
  const [o, n] = ids;
  const copy = backup(world, a);
  archive(world, a, n);
  world.import(b, world.export(a));
  const first = states(b, ids);
  restore(world, a, copy, author);
  archive(world, a, o);
  exchange(world);
  return `${first} | ${states(a, ids)} and ${states(b, ids)}, listed ${listed(world, ids)}`;
};
const confirmation = ({ store }, id) => store.db.prepare("SELECT last_confirmed_at AS at, last_confirmed_session_id AS session, review_json AS review FROM knowledge WHERE id = ?").get(id);
const seen = (machine, id) => { const { at, review } = confirmation(machine, id); return `${at ? "confirmed" : "not confirmed"}${review ? ", in doubt" : ""}`; };
const withdraw = (world, machine, id) => world.edit(machine, (store) => store.knowledgeService.withdrawConfirmation(world.projectId, id, "2000-01-01T00:00:00.000Z"));
const report = (world, machine, key, field, id) => world.edit(machine, (store) => lib.finalize({ store, root: world.root }, key, { [field]: [id] })).id;
/** The confirmation of one item on both computers, then A withdraws it and B confirms it again. */
function twoAnswers(world, pick) {
  const [a, b] = world.machines;
  const o = note(world, a, "O");
  change(world, a, o, { confirm: true });
  world.import(b, world.export(a));
  withdraw(world, a, o);
  change(world, b, o, { confirm: true });
  if (pick) change(world, a, o, { body: "Edited on A." });
  if (pick) change(world, b, o, { body: "Edited on B." });
  const own = confirmation(b, o).at;
  world.import(b, world.export(a), pick ? new Map([[`knowledge ${o}`, pick]]) : new Map());
  const kept = confirmation(b, o).at === own;
  world.import(a, world.export(b));
  return `B ${kept ? "keeps its own" : "lost its own"}: ${seen(b, o)} | A: ${seen(a, o)}`;
}
const conventions = (world) => {
  const [a, b] = world.machines;
  const mark = (id) => world.edit(b, (store) => store.setKnowledgeConvention({ projectRoot: world.root, knowledgeId: id, confirmed: true })).outcome;
  const o = note(world, a, "O");
  world.import(b, world.export(a));
  // O diverges, so its new replacement holds it on B and its mark stays. An edit takes a mark away, so it goes first.
  change(world, b, o, { body: "Edited on B." });
  lib.expect({ outcome: mark(o) }, "knowledge_updated");
  const n = note(world, a, "N", o);
  world.import(b, world.export(a));
  return { b, o, n, mark };
};
const HISTORIES = {
  "the 4 histories of the brief: only the freed row is not enough": ["O<N", "00 A+O B+N B>A B-N A>B AxO"],
  "the 16 histories of the last round": ["O<N", "00 A+O B+N A>B B>A A-N BxO"],
  "three generations: each answers another way": ["O<N<R", "000 A+O B+R A>B B>A A-R BxO"],
  "three generations: the middle one is asked too": ["O<N<R", "000 A+O B+N A>B B>A B+R A-N B>A"],
  "a choice, then an answer": ["O<N", "00 A+O B+N A>B B>A BbN A-N A>B(N:file) B-O B>A"],
  "a choice, then an answer the other way": ["O<N", "00 A+O B+N A>B B>A BbN A-N A>B(N:local) BxO B>A"],
  "both choose, then both answer": ["O<N", "00 A+O B+N A>B B>A AbN BbN A>B(N:local) B>A(N:file) A-N BxO"],
};

const SCENES = {
  "B. four generations: the question is every active row, and each answer gives all of them a version": (world) => {
    const { a, b, ids } = question(world, ["O", "N", "R", "S"]);
    const [o, , , s] = ids;
    const asked = questionOf(chainsOf(a.store.db, [s]), s).length;
    archive(world, a, s);
    archive(world, b, o);
    exchange(world);
    return [`${asked} rows asked | ${states(a, ids)} | ${states(b, ids)} | listed ${listed(world, ids)}`, "2 rows asked | active archived archived archived | archived archived archived active | listed 2/2"];
  },
  "B. a person replaces a held row: it is archived by that person, and the other active row gets a version": (world) => {
    const { b, ids } = question(world);
    const [o, n] = ids;
    const before = vv(b, n);
    const r = note(world, b, "R", o);
    return [`${states(b, [o, n, r])}, N ${JSON.stringify(before) === JSON.stringify(vv(b, n)) ? "same" : "new"} version, open ${pending(b.store.db).size}`, "archived active active, N new version, open 0"];
  },
  "B. the replacement is deleted (by hand: the product has no such deletion): the old row comes back without a version": (world) => {
    const { a, b, ids } = question(world);
    const [o, n] = ids;
    const before = JSON.stringify(vv(b, o));
    byHand(world, b, "DELETE FROM knowledge WHERE id = ?", [n], [o]);
    const first = `${states(b, ids)}, ${before === JSON.stringify(vv(b, o)) ? "same" : "new"} version`;
    world.import(b, world.export(a));
    return [`${first} | A's file again: ${states(b, ids)}`, "active gone, same version | A's file again: held active"];
  },
  "B. a row on a cycle is in no question, so an answer frees it without a version (by hand)": (world) => {
    const [a, b] = world.machines;
    const [x, y] = [note(world, a, "X"), note(world, a, "Y")];
    byHand(world, a, "UPDATE knowledge SET supersedes_id = CASE id WHEN ?1 THEN ?2 ELSE ?1 END WHERE id IN (?1, ?2)", [x, y], [x, y]);
    const z = note(world, b, "Z");
    world.import(a, world.export(b));
    byHand(world, a, "UPDATE knowledge SET supersedes_id = ? WHERE id = ?", [y, z], [z]);
    const first = states(a, [x, y, z]);
    archive(world, a, z);
    return [`${first} | ${states(a, [x, y, z])}, freed here without a version ${flag.flipped.localSilent}`, "held held active | active active archived, freed here without a version 2"];
  },
  "B. put back from a backup, a new author code: the other answer is listed": (world) => [restored("A2")(world), "active archived | archived active and active archived, listed 2/2"],
  "B. forty questions in one import": (world) => {
    const [a, b] = world.machines;
    const chains = Array.from({ length: 40 }, (_, at) => { const o = note(world, a, `O${at}`); const n = note(world, a, `N${at}`, o); archive(world, a, n); return [o, n]; });
    world.import(b, world.export(a));
    for (const [o, n] of chains) { activate(world, a, o); activate(world, b, n); }
    exchange(world);
    const open = pending(a.store.db).size;
    for (const [o, n] of chains) { archive(world, a, n); archive(world, b, o); }
    exchange(world);
    const quiet = chains.filter((ids) => !world.machines.some((machine) => ids.some((id) => machine.listed.has(`knowledge ${id}`)))).length;
    return [`open ${open}, answered against each other and not listed ${quiet}, unlike the formula ${flag.unlike.length}`, "open 40, answered against each other and not listed 0, unlike the formula 0"];
  },
  "B. the same file again writes nothing": (world) => {
    const { a, b, ids } = question(world);
    report(world, a, "against", "contradictedKnowledgeIds", ids[0]);
    archive(world, a, ids[1]);
    archive(world, b, ids[0]);
    const file = world.export(a);
    world.import(b, file);
    const before = trace(b);
    world.import(b, file);
    return [String(trace(b) === before), "true"];
  },
  "C. A withdraws, B confirms again, B takes A's file": (world) => [twoAnswers(world), "B keeps its own: confirmed | A: confirmed"],
  "C. the same, and B chooses the row of the file": (world) => [twoAnswers(world, "file"), "B keeps its own: confirmed | A: confirmed"],
  "C. the same, and B chooses its own row": (world) => [twoAnswers(world, "local"), "B keeps its own: confirmed | A: confirmed"],
  "C. a withdrawal reaches the other computer, and an older file does not undo it": (world) => {
    const [a, b] = world.machines;
    const o = note(world, a, "O");
    change(world, a, o, { confirm: true });
    world.import(b, world.export(a));
    const older = world.export(b);
    withdraw(world, a, o);
    world.import(b, world.export(a));
    const first = seen(b, o);
    world.import(a, older);
    world.import(b, older);
    return [`${first} | ${seen(a, o)} | ${seen(b, o)}, undone ${flag.reports.revived}`, "not confirmed | not confirmed | not confirmed, undone 0"];
  },
  "C. confirmed and contradicted at the same time: the confirmation counts, on both, in either order": (world) => {
    const [a, b] = world.machines;
    const o = note(world, a, "O");
    world.import(b, world.export(a));
    const session = report(world, b, "against", "contradictedKnowledgeIds", o);
    change(world, a, o, { confirm: true });
    const { at } = confirmation(a, o);
    world.edit(b, ({ db }) => db.prepare("UPDATE knowledge_feedback SET occurred_at = ? WHERE session_id = ?").run(at, session));
    exchange(world);
    return [`${seen(a, o)} | ${seen(b, o)}`, "confirmed | confirmed"];
  },
  "C. one Session applied it and contradicts it later: in doubt, and a person's confirmation does not end it": (world) => {
    const [a, b] = world.machines;
    const o = note(world, a, "O");
    const session = report(world, a, "both", "appliedKnowledgeIds", o);
    world.edit(a, (store) => lib.expect(store.updateSessionMetadata({ sessionId: session, projectRoot: world.root, contradictedKnowledgeIds: [o] }), "updated"));
    const first = seen(a, o);
    change(world, a, o, { confirm: true });
    const second = seen(a, o);
    world.import(b, world.export(a));
    world.edit(a, (store) => store.setSessionVoid({ sessionId: session, voided: true, reason: "Fictional." }));
    return [`${first} | a person confirms: ${second} | on B: ${seen(b, o)} | the Session is voided: ${seen(a, o)}`, "not confirmed, in doubt | a person confirms: confirmed, in doubt | on B: confirmed, in doubt | the Session is voided: confirmed"];
  },
  "C. a Session voided on one computer only: the confirmation differs until the Session is the same": (world) => {
    const [a, b] = world.machines;
    const o = note(world, a, "O");
    const session = report(world, a, "applied", "appliedKnowledgeIds", o);
    world.import(b, world.export(a));
    world.edit(a, (store) => store.setSessionVoid({ sessionId: session, voided: true, reason: "Fictional." }));
    const first = `${seen(a, o)} / ${seen(b, o)}`;
    world.import(b, world.export(a));
    return [`${first} | ${seen(b, o)}`, "not confirmed / confirmed | not confirmed"];
  },
  "C. a confirmation of an item the import does not write still counts": (world) => {
    const [a, b] = world.machines;
    const o = note(world, a, "O");
    world.import(b, world.export(a));
    change(world, b, o, { body: "Edited on B." });
    change(world, a, o, { confirm: true });
    world.import(b, world.export(a));
    return [seen(b, o), "confirmed"];
  },
  "C. one Session reported on by both computers, one a minute later (the time by hand: the product takes the Session's): the same time on both afterwards": (world) => {
    const [a, b] = world.machines;
    const o = note(world, a, "O");
    const session = report(world, a, "plain", "appliedKnowledgeIds", note(world, a, "P"));
    world.import(b, world.export(a));
    for (const machine of [a, b]) world.edit(machine, (store) => lib.expect(store.updateSessionMetadata({ sessionId: session, projectRoot: world.root, contradictedKnowledgeIds: [o] }), "updated"));
    world.edit(b, ({ db }) => {
      db.prepare("UPDATE knowledge_feedback SET occurred_at = '2030-06-01T00:00:00.000Z' WHERE knowledge_id = ?").run(o);
      rederive(db, [o]);
    });
    const at = (machine) => JSON.parse(confirmation(machine, o).review).at;
    const first = at(a) === at(b);
    exchange(world);
    return [`${first ? "same" : "other"} time | ${at(a) === at(b) ? "same" : "other"} time`, "other time | same time"];
  },
  "C. a Session voided in the file, and a report on it only this computer has": (world) => {
    const [a, b] = world.machines;
    const o = note(world, a, "O");
    const session = report(world, a, "plain", "appliedKnowledgeIds", note(world, a, "P"));
    world.import(b, world.export(a));
    world.edit(b, (store) => lib.expect(store.updateSessionMetadata({ sessionId: session, projectRoot: world.root, contradictedKnowledgeIds: [o] }), "updated"));
    const first = seen(b, o);
    world.edit(a, (store) => store.setSessionVoid({ sessionId: session, voided: true, reason: "Fictional." }));
    world.import(b, world.export(a), new Map([[`sessions ${session}`, "file"]]));
    return [`${first} | ${seen(b, o)}`, "not confirmed, in doubt | not confirmed"];
  },
  "E. five marks and one held: the places are taken by what a person said": (world) => {
    const { b, o, n, mark } = conventions(world);
    const outcomes = Array.from({ length: 5 }, (_, at) => mark(note(world, b, `C${at}`)));
    const before = places(b.store.db);
    const shown = places(b.store.db, true);
    archive(world, b, n);
    return [`O ${state(b, o)}, of five more ${outcomes.filter((each) => each === "knowledge_updated").length} marked; places ${before} -> ${places(b.store.db)}; read from status ${shown} -> ${places(b.store.db, true)}`, "O active, of five more 4 marked; places 5 -> 5; read from status 4 -> 5"];
  },
  "E. a held row that is archived by a person loses its mark": (world) => {
    const { b, o } = conventions(world);
    const before = places(b.store.db);
    archive(world, b, o);
    return [`${before} -> ${places(b.store.db)}, mark ${b.store.db.prepare("SELECT convention_confirmed_at AS at FROM knowledge WHERE id = ?").get(o).at ?? "gone"}`, "1 -> 0, mark gone"];
  },
  "E. an import puts a marked row in doubt: it loses its mark, so a later confirmation cannot make six": (world) => {
    const [a, b] = world.machines;
    const o = note(world, a, "O");
    world.import(b, world.export(a));
    const mark = (id) => world.edit(b, (store) => store.setKnowledgeConvention({ projectRoot: world.root, knowledgeId: id, confirmed: true })).outcome;
    mark(o);
    report(world, a, "against", "contradictedKnowledgeIds", o);
    world.import(b, world.export(a));
    const during = places(b.store.db);
    for (let at = 0; at < 5; at += 1) mark(note(world, b, `C${at}`));
    change(world, b, o, { confirm: true });
    return [`${during}, then ${places(b.store.db)}`, "0, then 5"];
  },
};
/** Two rows, both open on both computers; A answers, B edits the text of one row; then one choice on B. */
function answerAndEdit(rule, answer, edit) {
  flag.start(RULES[rule], undefined, "own");
  const { world, step, find, views } = chainWorld("O<N", "00", { rule });
  "A+O B+N A>B B>A".split(" ").forEach(step);
  step(answer);
  step(edit);
  const asked = () => ["O", "N"].filter((name) => world.machines.some((machine) => [...(machine.listed ?? [])].some(([key, { why }]) => key === `knowledge ${find(machine, name).id}` && !/held/.test(why))));
  const open = () => world.machines.reduce((n, { store }) => n + pending(store.db).size, 0);
  ["A>B", "B>A"].forEach(step);
  const first = asked();
  if (first.length > 0) { step(`A>B(${first.map((name) => `${name}:local`).join(",")})`); ["B>A", "A>B"].forEach(step); }
  const saw = `rows in conflict ${first.join() || "none"}; after ${first.length ? 1 : 0} choice: ${views()}, in conflict ${asked().length}, open ${open()}`;
  const after = asked().length + open();
  world.close();
  return { asked: first.length, saw, after };
}
let made = 0;
function run(name, rule = "answer", wrong) {
  flag.start(RULES[rule], wrong, "own");
  const world = new World(`scene-${(made += 1)}`, 2, { rule: RULES[rule] });
  world.share();
  try {
    const [saw, wanted] = SCENES[name](world);
    return { saw, wanted, unlike: flag.unlike.length + flag.reports.unlike, silent: flag.flipped.localSilent, drift: flag.drift };
  } catch (error) {
    return { saw: `stopped: ${error.message.slice(0, 160)}`, wanted: "", unlike: 0 };
  } finally {
    world.close();
  }
}

console.log("histories replayed with the design (h: held)");
for (const [name, [shape, text]] of Object.entries(HISTORIES)) {
  flag.start(RULES.answer, undefined, "own");
  const { before, after, listed: open, fault, silent, later, twoActive } = replay(shape, 2, "answer", text);
  console.log(`  ${text}: ${before} -> ${after}, listed ${open}`);
  check(`B. ${name}`, fault === undefined && silent + later + twoActive + flag.unlike.length === 0 && flag.flipped.localSilent + flag.flipped.importedGave === 0, JSON.stringify({ fault, silent, later }));
}
console.log("");
for (const name of Object.keys(SCENES)) {
  const { saw, wanted, unlike, drift } = run(name);
  console.log(`  ${saw}`);
  check(name, saw === wanted && unlike === 0, `wanted ${wanted}; ${unlike} unlike the formula`);
  if (/^C/.test(name) && drift?.length) console.log(`      the product of today would show ${JSON.stringify(drift.map(({ was }) => was))}`);
}

console.log("\nD. one answers, the other edits the text of a row of the same question");
for (const [answer, edit, name] of [["A-N", "BbO", "O stays, and O is edited"], ["A-N", "BbN", "O stays, and N is edited"], ["AxO", "BbN", "N stays, and N is edited"], ["AxO", "BbO", "N stays, and O is edited"]]) {
  const [flagged, now] = ["flag", "answer"].map((rule) => answerAndEdit(rule, answer, edit));
  console.log(`  ${name}: last round ${flagged.saw} | now ${now.saw}`);
  // Keeping an edited row that the answer archived opens the question again: a second answer, as in the last round.
  check(`D. ${name}: one row to choose (last round ${flagged.asked}), then ${now.after > 0 ? "the question once more" : "nothing"}, as in the last round`, now.asked === 1 && now.after === flagged.after);
}

console.log("\nwrong versions, each caught by the scene named");
const WRONG = [
  ["the same author code after a restore", undefined, undefined, () => { flag.start(RULES.answer, undefined, "own"); const world = new World("same-author", 2, { rule: RULES.answer }); world.share(); const saw = restored(undefined)(world); world.close(); return { saw, wanted: "active archived | archived active and active archived, listed 2/2" }; }],
  ["only the freed row", "B. a person replaces a held row: it is archived by that person, and the other active row gets a version"],
  ["no other row", "B. four generations: the question is every active row, and each answer gives all of them a version"],
  ["asked after the write", "B. four generations: the question is every active row, and each answer gives all of them a version"],
  ["chains read status", "B. a person replaces a held row: it is archived by that person, and the other active row gets a version"],
  ["reports not merged", "C. one Session reported on by both computers, one a minute later (the time by hand: the product takes the Session's): the same time on both afterwards"],
  ["only written items", "C. a confirmation of an item the import does not write still counts"],
  ["sessions forgotten", "C. a Session voided in the file, and a report on it only this computer has"],
  ["places read status", "E. five marks and one held: the places are taken by what a person said"],
  ["mark stays", "E. a held row that is archived by a person loses its mark"],
  ["doubt keeps the mark", "E. an import puts a marked row in doubt: it loses its mark, so a later confirmation cannot make six"],
];
for (const [wrong, name, , other] of WRONG) {
  const { saw, wanted, unlike } = other ? { ...other(), unlike: 0 } : run(name, "answer", wrong);
  console.log(`  ${wrong}: ${saw}${unlike ? `; ${unlike} unlike the formula` : ""}`);
  check(`caught: ${wrong}`, saw !== wanted || unlike > 0);
}
finish();
