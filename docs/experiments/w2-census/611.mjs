import { World, accept, copyOf, done, symptom } from "./lib.mjs";

const w = new World();
const a = w.record("a");
const b = w.record("b", { supersedesId: a });
const c = w.record("c", { supersedesId: b });
const audits = () => w.history(a).length;
const before = audits();
const direct = w.setStatus(b, "active");
accept(1, "restoring the direct predecessor is refused, naming C", [direct.reason, direct.successorId], ["superseded_by_active", c]);
const indirect = w.setStatus(a, "active");
symptom("restoring A while C is active leaves only C active", w.activeIds(), [c]);
accept(1, "the refusal names C", [indirect.reason, indirect.successorId], ["superseded_by_active", c]);
accept(1, "nothing is added to the history", audits(), before);
accept(
  1,
  "recall gives C alone",
  w.store
    .searchKnowledgeForAgent({ projectRoot: w.root, limit: 20 })
    .items.map((item) => item.id),
  [c],
);
const lone = w.record("lone");
w.setStatus(c, "archived");
if (w.knowledge(a).status === "active") w.setStatus(a, "archived");
accept(2, "with every successor archived A is restored", w.setStatus(a, "active").outcome, "knowledge_updated");
accept(2, "unrelated Knowledge stays active", w.activeIds(), [a, lone].sort());

// A branch: B1 and B2 both replaced R (two computers); only B2's side is active.
const x = new World();
const r = x.record("r");
const y = copyOf(x);
const b1 = x.record("b1", { supersedesId: r });
y.record("b2", { supersedesId: r });
x.store.importProjectData({ bundle: y.export(), strategy: "newer-wins" });
x.setStatus(b1, "archived");
accept(3, "a branch: one active successor refuses", x.setStatus(r, "active").reason, "superseded_by_active");
done(611);
