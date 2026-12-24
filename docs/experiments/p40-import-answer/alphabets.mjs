// Edits the earlier enumerations do not have: siblings, a person who replaces a held row, and reports of Sessions.
import { MORE } from "../p40-import-flag/alphabets.mjs";
import { lib } from "./lab.mjs";

const row = (store, title) => store.db.prepare("SELECT id, status FROM knowledge WHERE title = ?").get(title);
const set = (store, world, title, status) => row(store, title) && store.updateKnowledge({ projectRoot: world.root, knowledgeId: row(store, title).id, status });
const add = (store, world, title, supersedesId) => store.recordKnowledge({ projectRoot: world.root, idempotencyKey: title, kind: "gotcha", title, body: `Body of ${title}.`, ...(supersedesId ? { supersedesId } : {}) }).knowledge.id;
const toggle = (which) => (store, world, name) => set(store, world, `${name} ${which}`, row(store, `${name} ${which}`).status === "active" ? "archived" : "active");
const session = (key, input) => (store, world, name, step, machine) =>
  lib.finalize({ store, root: world.root }, `${name} ${key}${step}${machine.name}`, { [input]: [row(store, `${name} O`).id] });
const lastSession = (store, name) => store.db.prepare("SELECT s.id, s.voided_at FROM sessions s JOIN knowledge_feedback f ON f.session_id = s.id JOIN knowledge k ON k.id = f.knowledge_id WHERE k.title = ? ORDER BY f.occurred_at DESC, s.id LIMIT 1").get(`${name} O`);

export const ALPHABETS = {
  answered: MORE.answered,
  three: MORE.three,
  // The two answers and an edit of the text of the row that is only confirmed by the answer (part D).
  edited: { ops: { ...MORE.answered.ops, b: (store, world, name, step) => store.updateKnowledge({ projectRoot: world.root, knowledgeId: row(store, `${name} O`).id, body: `Edited at ${step}.` }) }, starts: MORE.answered.starts },
  // `r`: a person replaces O by a new row, held or not.
  replacing: { ops: { o: toggle("O"), n: toggle("N"), r: (store, world, name, step, machine) => add(store, world, `${name} R${step}${machine.name}`, row(store, `${name} O`).id) }, starts: MORE.answered.starts },
  // `p`: this computer's own replacement of O, once. `x`: archives the replacement the other computer made.
  siblings: {
    ops: {
      p: (store, world, name, _step, machine) => row(store, `${name} by${machine.name}`) ?? add(store, world, `${name} by${machine.name}`, row(store, `${name} O`).id),
      x: (store, world, name, _step, machine) => set(store, world, `${name} by${machine.name === "A" ? "B" : "A"}`, "archived"),
    },
    starts: { "O active": (store, world, name) => add(store, world, `${name} O`) },
  },
  reports: {
    ops: {
      c: (store, world, name) => store.updateKnowledge({ projectRoot: world.root, knowledgeId: row(store, `${name} O`).id, confirm: true }),
      w: (store, world, name) => store.knowledgeService.withdrawConfirmation(world.projectId, row(store, `${name} O`).id, "2000-01-01T00:00:00.000Z"),
      a: session("a", "appliedKnowledgeIds"),
      d: session("d", "contradictedKnowledgeIds"),
      v: (store, _world, name) => {
        const last = lastSession(store, name);
        return last && store.setSessionVoid({ sessionId: last.id, voided: !last.voided_at, ...(last.voided_at ? {} : { reason: "Fictional." }) });
      },
    },
    starts: { plain: (store, world, name) => add(store, world, `${name} O`) },
  },
};

/** The orders of edits (".") and imports ("AB": B takes A's file) of `length` steps, as `patterns` of the earlier round. */
export function patterns(length, most, count = 2, least = 1) {
  const names = "ABC".slice(0, count);
  const imports = [...names].flatMap((from) => [...names].filter((to) => to !== from).map((to) => from + to));
  let all = [["."]];
  for (let step = 1; step < length; step += 1) all = all.flatMap((past) => [".", ...imports].filter((next) => next === "." || next !== past.at(-1)).map((next) => [...past, next]));
  const edits = (each) => each.filter((step) => step === ".").length;
  return all.filter((each) => /[BC]/.exec(each.join(""))?.[0] !== "C" && edits(each) >= least && edits(each) <= most && each.some((step) => step !== "."));
}
