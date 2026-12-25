import { PATHS, World, accept, copyOf, done, importInto, note, symptom, tick } from "./lib.mjs";

const link = (w, sessionId, relatedSessionId, relation) => {
  tick();
  w.store.linkSessions({ sessionId, relatedSessionId, relation, linked: true }, "web");
};
const rows = (w) => w.export().tables.session_links.filter((row) => !row.removed_at);
const see = (w) => rows(w).map((row) => [row.session_id, row.related_session_id, row.relation]);
/** Two computers with C -> A `related`. */
function common() {
  const one = new World();
  const a = one.session("a");
  const c = one.session("c");
  link(one, c, a, "related");
  return { one, two: copyOf(one), a, c };
}
const counts = (part) => [part.additions?.session_links ?? 0, part.updates?.session_links ?? 0, part.conflicts];

for (const path of PATHS) {
  const { one, two, a, c } = common();
  const old = one.export();
  const id = rows(one)[0].id;
  link(one, c, a, "continues");
  accept(1, `${path}: the correction keeps the link's id`, rows(one).map((row) => row.id), [id]);
  const { preview, result } = importInto(two, one.export(), path);
  symptom(`${path}: newer-wins takes the corrected relation`, see(two), [[c, a, "continues"]]);
  accept(1, `${path}: preview and import say one update`, [counts(preview), counts(result)], [[0, 1, 0], [0, 1, 0]]);
  accept(1, `${path}: a resend changes nothing`, counts(importInto(two, one.export(), path).result), [0, 0, 0]);
  const back = importInto(two, old, path).result;
  accept(2, `${path}: the older file does not undo it`, see(two), [[c, a, "continues"]]);
  note(`${path}: counts of the older file`, counts(back));

  const adds = common();
  link(adds.one, adds.c, adds.a, "continues");
  importInto(adds.two, adds.one.export(), path, "merge");
  accept(3, `${path}: add-only (merge) keeps the local relation`, see(adds.two), [[adds.c, adds.a, "related"]]);

  // Both computers corrected the shared link, apart.
  const fork = common();
  link(fork.one, fork.c, fork.a, "continues");
  tick();
  fork.two.store.linkSessions({ sessionId: fork.c, relatedSessionId: fork.a, relation: "related", linked: false }, "web");
  link(fork.two, fork.c, fork.a, "related");
  const forked = importInto(fork.one, fork.two.export(), path).result;
  accept(2, `${path}: changed on both sides: a conflict, the local row kept`, [see(fork.one), forked.conflicts], [[[fork.c, fork.a, "continues"]], 1]);

  // Both computers made the same pair by themselves.
  const base = new World();
  const [x, y] = [base.session("x"), base.session("y")];
  const other = copyOf(base);
  link(other, y, x, "related");
  link(base, y, x, "continues");
  const apart = importInto(other, base.export(), path).result;
  accept(2, `${path}: the same pair made on both: a conflict, the local row kept`, [see(other), apart.conflicts], [[[y, x, "related"]], 1]);

  // The correction turned the link around.
  const turned = common();
  link(turned.one, turned.a, turned.c, "continues");
  importInto(turned.two, turned.one.export(), path);
  accept(1, `${path}: a correction that turns the link around leaves one live link`, see(turned.two), [[turned.a, turned.c, "continues"]]);

  // A 1.7 file: the correction had a new id and no change time.
  const legacy = common();
  link(legacy.one, legacy.c, legacy.a, "continues");
  const file = legacy.one.export();
  for (const row of file.tables.session_links) {
    row.id = "00000000-0000-4000-8000-000000000614";
    delete row.changed_at;
    delete row.removed_at;
  }
  const taken = importInto(legacy.two, file, path).result;
  accept(3, `${path}: an old file with no proof of order: a conflict, the local row kept`, [see(legacy.two), taken.conflicts], [[[legacy.c, legacy.a, "related"]], 1]);
}
done(614);
