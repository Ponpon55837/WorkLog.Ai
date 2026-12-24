// Edits the enumeration of the last round does not have: a person answers a held row, and a chain of three versions.
const row = (store, title) => store.db.prepare("SELECT id, status FROM knowledge WHERE title = ?").get(title);
const set = (which, status) => (store, world, name) => store.updateKnowledge({ projectRoot: world.root, knowledgeId: row(store, `${name} ${which}`).id, status });
const toggle = (which) => (store, world, name) => set(which, row(store, `${name} ${which}`).status === "active" ? "archived" : "active")(store, world, name);
const add = (store, world, title, supersedesId) => store.recordKnowledge({ projectRoot: world.root, idempotencyKey: title, kind: "gotcha", title, body: `Body of ${title}.`, ...(supersedesId ? { supersedesId } : {}) }).knowledge.id;
const chain = (...titles) => (store, world, name) => titles.reduce((earlier, title) => add(store, world, `${name} ${title}`, earlier), undefined);
const then = (...steps) => (store, world, name) => steps.forEach((step) => step(store, world, name));

export const MORE = {
  // `x` archives O whatever it shows: the answer "the replacement stays". `n` on the active N is the other answer.
  answered: {
    ops: { o: toggle("O"), n: toggle("N"), x: set("O", "archived") },
    starts: { "both archived": then(chain("O", "N"), toggle("N")) },
  },
  three: {
    ops: { o: toggle("O"), n: toggle("N"), r: toggle("R") },
    starts: { "O, N and R archived": then(chain("O", "N", "R"), toggle("R")), "R active": chain("O", "N", "R") },
  },
};
