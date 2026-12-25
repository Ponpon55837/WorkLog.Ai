import { World, accept, copyOf, done, importInto, note, storage, symptom } from "./lib.mjs";

const DAY = "2029-12-20";
// A write refuses this pair of times on both builds, so the odd record arrives as an old one does: from a file.
const first = new World();
const ids = [
  first.session("one", { startedAt: `${DAY}T07:00:00.000Z`, completedAt: `${DAY}T08:00:00.000Z` }),
  first.session("late-start", { completedAt: `${DAY}T09:00:00.000Z` }),
  first.session("two", { completedAt: `${DAY}T10:00:00.000Z` }),
];
const file = first.export();
file.tables.sessions.find((row) => row.id === ids[1]).started_at = "2029-12-22T09:00:00.000Z";
const store = new storage.WorkIntelligenceStore(":memory:");
store.importProjectData({ bundle: file });
store.updateProject(first.project.id, { status: "tracked" });
const w = Object.assign(Object.create(World.prototype), { store, db: store.db, root: first.root, project: first.project });
const range = { from: DAY, to: DAY, timeZone: "UTC" };
const items = (world) => {
  const answer = world.store.getTimeline({ projectRoot: world.root, ...range });
  return (answer.items ?? answer.sessions ?? []).map((item) => item.session ?? item);
};
const idsOf = (world) => items(world).map((item) => item.id ?? item.sessionId).sort();
symptom("the day of completion lists all three", idsOf(w), [...ids].sort());
const odd = items(w).find((item) => (item.id ?? item.sessionId) === ids[1]);
accept(2, "its timeline item has no start", odd !== undefined && odd.startedAt === undefined, true);
accept(1, "the stored value is not rewritten", w.db.prepare("SELECT started_at FROM sessions WHERE id = ?").get(ids[1]).started_at, "2029-12-22T09:00:00.000Z");
const copy = copyOf(w);
accept(1, "an imported copy lists all three", idsOf(copy), [...ids].sort());
note("second import", importInto(copy, w.export()).result.conflicts);
done(670);
