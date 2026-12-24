// Short histories in which the import writes a row a second time, or not as the file has it.
import { lib, versions } from "./lab.mjs";
import { World, seedRows } from "./history.mjs";

const idOf = (world, title) => world.machines[0].store.db.prepare("SELECT id FROM knowledge WHERE title = ?").get(title)?.id;
const status = (world, id, value) => (store) =>
  lib.expect(store.updateKnowledge({ projectRoot: world.root, knowledgeId: id, status: value }), "knowledge_updated");
const body = (world, id, text) => (store) =>
  lib.expect(store.updateKnowledge({ projectRoot: world.root, knowledgeId: id, body: text }), "knowledge_updated");

/** A replaced item is brought back on A while its replacement is edited elsewhere: there the import archives it again. */
function replacedItemComesBack(world) {
  const [a, ...others] = world.machines;
  const old = idOf(world, "note-1");
  const { id } = world.edit(a, (store) => lib.knowledge({ store, root: world.root }, "replacement", { supersedesId: old }));
  for (const other of others) world.import(other, world.export(a));
  world.edit(a, status(world, id, "archived"));
  world.edit(a, status(world, old, "active"));
  others.forEach((other, index) => world.edit(other, body(world, id, `Edited on ${index}.`)));
  const file = world.export(a);
  for (const other of others) world.import(other, file);
  return { rows: [`knowledge ${old}`], shown: "status" };
}

/** The same, and A edits the item again before it sees that the others archived it. */
function editedAfterwards(world) {
  const shown = replacedItemComesBack(world);
  world.edit(world.machines[0], body(world, shown.rows[0].split(" ")[1], "Edited on A."));
  return shown;
}

/**
 * A verdict taken back on A with no time, as versions before migration 77 stored it (the product now writes the time).
 * The planner then keeps the verdict of the other computer: the row written is not the row of the file.
 */
function verdictTakenBack(world) {
  const [a, ...others] = world.machines;
  const { id } = a.store.db.prepare("SELECT id FROM session_decisions ORDER BY text LIMIT 1").get();
  world.edit(a, (store) => lib.expect(store.reviewSessionDecision({ projectRoot: world.root, decisionId: id, reviewStatus: "rejected", reason: "Fictional." }), "session_decision_reviewed"));
  for (const other of others) world.import(other, world.export(a));
  world.edit(a, (store) =>
    store.db.prepare("UPDATE session_decisions SET review_status = 'pending', reviewed_at = NULL, reviewed_by = NULL, review_reason = NULL WHERE id = ?").run(id),
  );
  const file = world.export(a);
  for (const other of others) world.import(other, file);
  return { rows: [`session_decisions ${id}`], shown: "review_status" };
}

/** A confirmation withdrawn on A; the others hold the confirmed row. */
function confirmationWithdrawn(world) {
  const [a, ...others] = world.machines;
  const id = idOf(world, "note-2");
  world.edit(a, (store) => lib.expect(store.updateKnowledge({ projectRoot: world.root, knowledgeId: id, confirm: true }), "knowledge_updated"));
  const confirmed = world.export(a);
  for (const other of others) world.import(other, confirmed);
  world.edit(a, (store) => store.knowledgeService.withdrawConfirmation(world.projectId, id, "2000-01-01T00:00:00.000Z"));
  const file = world.export(a);
  for (const other of others) world.import(other, file);
  // An old file with the confirmation, after the withdrawal.
  for (const other of others) world.import(other, confirmed);
  return { rows: [`knowledge ${id}`], shown: "last_confirmed_at" };
}

/** The others delete the Session a note names; then A edits the note, and its file names a Session they do not have. */
function citedSessionDeleted(world) {
  const [a, ...others] = world.machines;
  const id = idOf(world, "note-3");
  const { session_id: cited } = a.store.db.prepare("SELECT session_id FROM knowledge WHERE id = ?").get(id);
  for (const other of others)
    world.edit(other, (store) => {
      lib.expect(store.setSessionVoid({ sessionId: cited, voided: true, reason: "Fictional." }), "session_void_updated");
      return store.deleteSession(cited);
    }, { deletes: true });
  world.edit(a, body(world, id, "Edited on A."));
  const file = world.export(a);
  for (const other of others) world.import(other, file);
  return { rows: [`knowledge ${id}`], shown: "session_id" };
}

/** One edit on each side, of different rows, and one of the same row. */
function plainEdits(world) {
  const [a, b] = world.machines;
  world.edit(a, body(world, idOf(world, "note-1"), "From A."));
  world.edit(b, body(world, idOf(world, "note-2"), "From B."));
  world.edit(a, body(world, idOf(world, "note-3"), "From A."));
  world.edit(b, body(world, idOf(world, "note-3"), "From B."));
  world.import(b, world.export(a));
  return { rows: [`knowledge ${idOf(world, "note-3")}`], shown: "body" };
}

export const CASES = { plainEdits, replacedItemComesBack, editedAfterwards, verdictTakenBack, confirmationWithdrawn, citedSessionDeleted };

export function runCase(name, mode, count, options) {
  const world = new World(`case-${name}-${mode}-${count}-${JSON.stringify(options ?? {}).length}`, count, mode, options);
  seedRows(world);
  world.share();
  const { rows, shown } = CASES[name](world);
  const view = () =>
    rows.map((key) =>
      world.machines.map((machine) => {
        const [table, id] = key.split(" ");
        const row = machine.store.db.prepare(`SELECT t.${shown} AS value, v.vv FROM ${table} t JOIN row_versions v ON v.tbl = '${table}' AND v.id = t.id WHERE t.id = ?`).get(id);
        return `${machine.name} ${row.value === null ? "none" : row.value} ${row.vv}`;
      }).join("  |  "),
    ).join("\n");
  const first = view();
  const { rounds, listed } = world.settle();
  const { columns, ...end } = world.compare(listed);
  const result = { first, last: view(), rounds, end, columns: Object.fromEntries(columns), found: Object.fromEntries(Object.entries(world.found).map(([kind, set]) => [kind, set.size])), listed: Math.max(0, ...[...listed.values()].map((set) => (rows.some((key) => set.has(key)) ? 1 : 0))) };
  world.close();
  return result;
}

/**
 * Two computers that edited and exchanged one note with the version before the upgrade (`past`), and go on after it
 * (`next`). Steps: `a`, `b` an edit there; `<` A takes B's file; `>` B takes A's; `o` B takes a file A made before the
 * upgrade. `start`: what an old row starts with, "empty" or "content" (an author named by the content).
 */
export function runUpgrade({ past, next, start, rule }) {
  const world = new World(`upgrade-${past}-${next}-${start}-${rule ? "wrong" : "right"}`.replace(/[<>]/g, (c) => (c === "<" ? "l" : "r")), 2, "product", { rule });
  const [a, b] = world.machines;
  const id = world.edit(a, (store) => lib.knowledge({ store, root: world.root }, "note")).id;
  world.share();
  const base = start === "content" ? versions.contentBase : () => ({});
  const old = world.export(a);
  const take = (step, before) => {
    if (step === "a" || step === "b") world.edit(step === "a" ? a : b, body(world, id, `Text ${step} ${before ? "before" : "after"} ${(steps += 1)}.`));
    else if (step === "<") world.import(a, world.export(b));
    else if (step === ">") world.import(b, world.export(a));
    else world.import(b, old);
  };
  let steps = 0;
  for (const step of past) take(step, true);
  Object.assign(old, world.export(a));
  old.vectors = versions.basesOf(a.store.db, base);
  for (const { store } of world.machines) for (const [key, vv] of versions.basesOf(store.db, base)) versions.write(store.db, ...key.split(" "), vv);
  for (const kind of Object.values(world.found)) kind.clear();
  world.mode = "compared";
  for (const step of next) take(step, false);
  const { rounds, listed } = world.settle();
  const end = world.compare(listed);
  delete end.columns;
  const found = Object.fromEntries(Object.entries(world.found).map(([kind, set]) => [kind, set.size]));
  world.close();
  return { past, next, start, wrong: rule !== undefined, rounds, end, found, listed: [...listed.values()].some((set) => set.size > 0) };
}
