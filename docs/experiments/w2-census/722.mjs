import { World, accept, copyOf, done, importInto, note, symptom } from "./lib.mjs";

const a = new World();
const old = a.record("old", { title: "Water the fictional trees", appliesTo: ["src/orchard/**"] });
const b = copyOf(a);
const left = a.record("left", { title: "Water at dawn", supersedesId: old, appliesTo: ["src/orchard/**"] });
const right = b.record("right", { title: "Never water at dawn", supersedesId: old, appliesTo: ["src/orchard/**"] });
importInto(a, b.export());
importInto(b, a.export());
/** Whether what a reader gets for `id` names the other replacement. */
const names = (value, other) => JSON.stringify(value).includes(other);
for (const [name, w] of Object.entries({ a, b })) {
  accept(2, `${name}: both replacements are active, the old one archived`, [w.activeIds(), w.knowledge(old).status], [[left, right].sort(), "archived"]);
  const attention = w.store.getAttention({ projectId: w.project.id });
  symptom(`${name}: "needs attention" lists the pair`, names(attention.items, left) && names(attention.items, right), true);
  const card = (id) => w.knowledge(id);
  accept(1, `${name}: each replacement in the list names the other`, [names(card(left), right), names(card(right), left)], [true, true]);
  const agent = w.store.searchKnowledgeForAgent({ projectRoot: w.root, limit: 20 }).items;
  accept(4, `${name}: the Agent's read of one names the other`, [names(agent.find((i) => i.id === left), right), names(agent.find((i) => i.id === right), left)], [true, true]);
  const history = w.store.getKnowledgeHistory({ projectRoot: w.root, knowledgeId: old });
  note(`${name}: the old record's history names`, { left: names(history, left), right: names(history, right) });
}
const one = new World();
const root = one.record("root");
const x = one.record("x", { supersedesId: root });
let again;
try {
  again = one.store.recordKnowledge({ projectRoot: one.root, idempotencyKey: "y", kind: "gotcha", title: "Rule y", body: "y body.", supersedesId: root });
} catch (error) {
  again = { outcome: `error: ${error.message}` };
}
note("replacing a replaced record on one computer", { outcome: again.outcome, active: one.activeIds().length, namesX: names(again, x) });
done(722);
