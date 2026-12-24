// D and E. What a flip of the flag moves, and what the product's own reads answer before and after it: the store that
// was open and had answered already (its caches are warm) against the row, and against a store opened afterwards.
//   node run-readers.mjs
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { flag, history, lib, settle, versions } from "./lab.mjs";

const { check, finish } = await import("../p40-version-trigger/lib.mjs");
history.useClock();
const FILE = "src/valve.ts";

/** O is active and N, which replaces it, was just made active by hand: only the flip is missing. */
function ready(name, statement) {
  flag.start(true);
  const machine = lib.newMachine(name);
  const { store, root } = machine;
  versions.install(store.db, "A");
  flag.install(store.db);
  const source = lib.finalize(machine, "source");
  const o = lib.knowledge(machine, "Oldrule", { sessionId: source.id, appliesTo: [FILE], references: [FILE] }).id;
  lib.expect(store.setKnowledgeConvention({ projectRoot: root, knowledgeId: o, confirmed: true }), "knowledge_updated");
  const doubt = lib.knowledge(machine, "Doubted", { sessionId: source.id, appliesTo: [FILE] }).id;
  lib.finalize(machine, "against", { contradictedKnowledgeIds: [doubt] });
  const n = lib.knowledge(machine, "Newrule", { sessionId: source.id }).id;
  const d = lib.knowledge(machine, "Newdoubt", { sessionId: source.id }).id;
  store.db.prepare("UPDATE knowledge SET supersedes_id = CASE id WHEN ? THEN ? ELSE ? END WHERE id IN (?, ?)").run(n, o, doubt, n, d);
  store.syncSearchIndex();
  if (statement) store.db.exec(statement);
  return { machine, o, doubt, n, d, source: source.id };
}
const text = (value) => JSON.stringify(value) ?? "";
/** Every read answers whether it shows O (or the doubted row) as an active item. */
const READS = {
  "searchKnowledge, list of active": ({ store, projectId }, { o }) => store.searchKnowledge({ projectId, status: "active" }).items.some(({ id }) => id === o),
  "searchKnowledge, not in the archived list": ({ store, projectId }, { o }) => !store.searchKnowledge({ projectId, status: "archived" }).items.some(({ id }) => id === o),
  "searchKnowledge, by words": ({ store, projectId }, { o }) => store.searchKnowledge({ projectId, status: "active", query: "Oldrule" }).items.some(({ id }) => id === o),
  "searchKnowledge, conventions": ({ store, projectId }, { o }) => store.searchKnowledge({ projectId, status: "active", convention: true }).items.some(({ id }) => id === o),
  "searchKnowledgeForAgent, by words": ({ store, root }, { o }) => text(store.searchKnowledgeForAgent({ projectRoot: root, query: "Oldrule" })).includes(`"${o}"`),
  "getGraph": ({ store, projectId }, { o }) => text(store.getGraph({ projectId }).nodes).includes(o),
  "getGraphPath": ({ store, projectId }, { o, source }) => store.getGraphPath({ projectId, from: `knowledge:${o}`, to: `session:${source}` }).found,
  "getFileHistory": ({ store, root }, { o }) => text(store.getFileHistory({ projectRoot: root, paths: [FILE] })).includes(o),
  "getContext": ({ store, root }, { o }) => text(store.getContext(root)).includes(o),
  "recall": ({ store, root }, { o }) => text(store.recall({ projectRoot: root, q: "Oldrule" })).includes(o),
  "getAttention, Knowledge in doubt (cached)": ({ store, projectId }, { doubt }) => text(store.getAttention({ projectId })).includes(doubt),
  "inDoubt, what the overview and recall count (cached)": ({ store, projectId }, { doubt }) => text(store.knowledgeService.inDoubt(projectId).items).includes(doubt),
};
/** Reads that do not depend on the state: the same words before and after. */
const UNMOVED = {
  "getReport": ({ store, projectId }) => store.getReport({ period: "all", projectId }),
  "getTimeline": ({ store, projectId }) => store.getTimeline({ projectId }),
  "countKnowledgeBySession": ({ store }, { source }) => store.countKnowledgeBySession([source]),
};
const unmovedOf = (machine, ids) => Object.fromEntries(Object.entries(UNMOVED).map(([name, read]) => [name, text(read(machine, ids)).replace(/"generatedAt":"[^"]*"/g, "")]));
const answersOf = (machine, ids) => Object.fromEntries(Object.entries(READS).map(([name, read]) => [name, read(machine, ids)]));
const counters = ({ store }, { o }) => ({
  ...store.db.prepare("SELECT data_revision, audit_revision FROM change_revisions").get(),
  ...store.db.prepare("SELECT change_seq, updated_at FROM knowledge WHERE id = ?").get(o),
  dirty: store.db.prepare("SELECT COUNT(*) AS n FROM search_dirty WHERE doc_id = ?").get(o).n,
  vv: store.db.prepare("SELECT vv FROM row_versions WHERE id = ?").get(o).vv,
});
/** The answers of a store that knows nothing yet, over a copy of the same file. */
function cold(machine, ids) {
  machine.store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const file = join(machine.folder, "copy.sqlite");
  copyFileSync(machine.file, file);
  const store = new lib.WorkIntelligenceStore(file);
  const answers = answersOf({ ...machine, store }, ids);
  store.close();
  return answers;
}
function flips(name, statement) {
  const ids = ready(name, statement);
  const { machine } = ids;
  const before = answersOf(machine, ids);
  const words = unmovedOf(machine, ids);
  const at = counters(machine, ids);
  settle(machine.store.db, [ids.n, ids.d]);
  const after = counters(machine, ids);
  const held = { warm: answersOf(machine, ids), cold: cold(machine, ids), at: after };
  const wordsAfter = unmovedOf(machine, ids);
  machine.store.db.prepare("UPDATE knowledge SET status = 'archived' WHERE id IN (?, ?)").run(ids.n, ids.d);
  answersOf(machine, ids);
  settle(machine.store.db, [ids.n, ids.d]);
  const freed = { warm: answersOf(machine, ids), cold: cold(machine, ids) };
  machine.store.close();
  return { words, wordsAfter, before, at, held, freed };
}
const seen = flips("right");
console.log("read | O active | held | freed");
for (const name of Object.keys(READS)) console.log(`  ${name} | ${seen.before[name]} | ${seen.held.warm[name]} | ${seen.freed.warm[name]}`);
console.log(`two rows flipped, one of them here: ${Object.keys(seen.at).map((key) => `${key} ${seen.at[key]} -> ${seen.held.at[key]}`).join(", ")}`);
for (const name of Object.keys(READS)) check(`${name}: shown, not while held, shown again`, seen.before[name] && !seen.held.warm[name] && seen.freed.warm[name] && !seen.held.cold[name] && seen.freed.cold[name], text([seen.before[name], seen.held, seen.freed].map((x) => x.warm?.[name] ?? x)));
for (const name of Object.keys(UNMOVED)) check(`${name}: does not show the state, the same words (${seen.words[name].length})`, seen.words[name] === seen.wordsAfter[name] && seen.words[name].length > 20);
check("a flip gives no version and no write time", seen.at.vv === seen.held.at.vv && seen.at.updated_at === seen.held.at.updated_at && seen.at.audit_revision === seen.held.at.audit_revision);
console.log("\nwrong versions (each must be caught): the flip without one of the two triggers it relies on");
const still = (statement, name) => {
  const answers = flips(name, statement);
  return Object.keys(READS).filter((read) => answers.held.warm[read] !== answers.held.cold[read]);
};
const unstamped = still("DROP TRIGGER trg_stamp_knowledge_update", "unstamped");
check(`data_revision not moved: ${unstamped.length} reads answer from their cache: ${unstamped.join("; ")}`, unstamped.length > 0);
const clean = still("DROP TRIGGER trg_search_knowledge_update", "clean");
console.log(`search_dirty not marked: ${clean.length} reads differ (the index holds words, the status is read from the row)`);
finish();
