// C. What the histories do not have: long chains, cycles, replacements that go away, many chains in one file, the same
// file again. After every import and every local edit the whole table is compared with the formula, read separately.
//   node run-tail.mjs
import { flag, history, lib, mismatches, pending, settle } from "./lab.mjs";
import { RULES } from "./rule.mjs";

// Not static imports: they load the product, which must meet all the hooks.
const { check, finish } = await import("../p40-version-trigger/lib.mjs");
const { World } = await import("../p40-import-rule/truth.mjs");
history.useClock();

const note = (world, machine, title, supersedesId, extra = {}) => world.edit(machine, (store) => lib.knowledge({ store, root: world.root }, title, { ...(supersedesId ? { supersedesId } : {}), ...extra })).id;
const change = (world, machine, knowledgeId, fields) => world.edit(machine, (store) => lib.expect(store.updateKnowledge({ projectRoot: world.root, knowledgeId, ...fields }), "knowledge_updated"));
/** What no operation of the product does: written by hand, then settled as a product that did it would. */
const byHand = (world, machine, sql, args, touched) =>
  world.edit(machine, ({ db }) => {
    db.prepare(sql).run(...args);
    settle(db, touched, flag.wrong);
  });
const state = ({ store }, id) => {
  const row = store.db.prepare("SELECT status, status_overridden AS held FROM knowledge WHERE id = ?").get(id);
  return row ? (row.held ? "held" : row.status) : "gone";
};
const states = (machine, ids) => ids.map((id) => state(machine, id)).join(" ");
const revision = ({ store }) => store.db.prepare("SELECT data_revision AS n FROM change_revisions").get().n;
const audits = ({ store }) => store.db.prepare("SELECT COUNT(*) AS n FROM knowledge_audit").get().n;
const vectors = ({ store }) => JSON.stringify(store.db.prepare("SELECT * FROM row_versions ORDER BY tbl, id").all());

/** O with a replacement N on both; A brings O back, B edits N: N diverges and stays active on B, so O is held there. */
function heldOnB(world, extra) {
  const [a, b] = world.machines;
  const old = note(world, a, "O", undefined, extra?.old);
  const id = note(world, a, "N", old, extra?.next);
  world.import(b, world.export(a));
  change(world, a, id, { status: "archived" });
  change(world, a, old, { status: "active" });
  change(world, b, id, { body: "Edited on B." });
  world.import(b, world.export(a));
  return { a, b, old, id };
}

/** Each returns [what was seen, what must be seen]. */
const SCENES = {
  "three generations, the last one active": (world) => {
    const [a, b] = world.machines;
    const o = note(world, a, "O");
    const n = note(world, a, "N", o);
    const r = note(world, a, "R", n);
    world.import(b, world.export(a));
    change(world, a, r, { status: "archived" });
    change(world, a, o, { status: "active" });
    change(world, b, r, { body: "Edited on B." });
    world.import(b, world.export(a));
    const first = states(b, [o, n, r]);
    change(world, b, r, { status: "archived" });
    return [`${first} | ${states(b, [o, n, r])}`, "held archived active | active archived archived"];
  },
  "the replacement is archived here": (world) => {
    const { b, old, id } = heldOnB(world);
    const first = states(b, [old, id]);
    change(world, b, id, { status: "archived" });
    return [`${first} | ${states(b, [old, id])}`, "held active | active archived"];
  },
  "the replacement is archived by an import": (world) => {
    const { a, b, old, id } = heldOnB(world);
    world.import(b, world.export(a), new Map([[`knowledge ${id}`, "file"]]));
    return [states(b, [old, id]), "active archived"];
  },
  "the source Session of the replacement is voided": (world) => {
    const [a] = world.machines;
    const session = world.edit(a, (store) => lib.finalize({ store, root: world.root }, "source")).id;
    const { b, old, id } = heldOnB(world, { next: { sessionId: session } });
    world.edit(b, (store) => store.setSessionVoid({ sessionId: session, voided: true, reason: "Fictional." }));
    const first = states(b, [old, id]);
    world.edit(b, (store) => store.deleteSession(session), { deletes: true });
    return [`${first} | ${states(b, [old, id])}`, "held active | held active"];
  },
  "the replacement is deleted (by hand: the product deletes only whole projects)": (world) => {
    const { b, old, id } = heldOnB(world);
    byHand(world, b, "DELETE FROM knowledge WHERE id = ?", [id], [old]);
    return [states(b, [old, id]), "active gone"];
  },
  "a person archives the held row: it stays archived when the replacement goes": (world) => {
    const { b, old, id } = heldOnB(world);
    change(world, b, old, { status: "archived" });
    const first = states(b, [old, id]);
    change(world, b, id, { status: "archived" });
    return [`${first} | ${states(b, [old, id])}`, "archived active | archived archived"];
  },
  "a person brings the replacement back: that archives the old one, as before": (world) => {
    const { a, old, id } = heldOnB(world);
    change(world, a, id, { status: "active" });
    return [states(a, [old, id]), "archived active"];
  },
  "a third computer takes the file of the one that holds it": (world) => {
    const { b, old, id } = heldOnB(world);
    const [, , c] = world.machines;
    world.import(c, world.export(b));
    const first = states(c, [old, id]);
    change(world, c, id, { status: "archived" });
    return [`${first} | ${states(c, [old, id])}`, "held active | active archived"];
  },
  "a person replaces a held row again": (world) => {
    const { b, old, id } = heldOnB(world);
    const next = note(world, b, "N2", old);
    return [states(b, [old, id, next]), "held active active"];
  },
  "a cycle holds nothing, what leads into it holds all of it (by hand)": (world) => {
    const [a, b] = world.machines;
    const x = note(world, a, "X");
    const y = note(world, a, "Y");
    world.import(b, world.export(a));
    // On both: a file that would make a cycle is refused.
    for (const each of [a, b]) byHand(world, each, "UPDATE knowledge SET supersedes_id = CASE id WHEN ?1 THEN ?2 ELSE ?1 END WHERE id IN (?1, ?2)", [x, y], [x, y]);
    const first = states(b, [x, y]);
    const z = note(world, a, "Z");
    byHand(world, a, "UPDATE knowledge SET supersedes_id = ? WHERE id = ?", [y, z], [z]);
    world.import(b, world.export(a));
    return [`${first} | ${states(b, [x, y, z])}`, "active active | held held active"];
  },
  "the replacement names another row (by hand)": (world) => {
    const [a, b] = world.machines;
    const { old, id } = heldOnB(world);
    const other = note(world, b, "P");
    world.import(a, world.export(b), new Map([[`knowledge ${id}`, "file"]]));
    byHand(world, a, "UPDATE knowledge SET supersedes_id = ? WHERE id = ?", [other, id], [id, old]);
    world.import(b, world.export(a));
    return [states(b, [old, other, id]), "active held active"];
  },
  "merge: only a new row is taken, and it holds the one here": (world) => {
    const [a, b] = world.machines;
    const o = note(world, a, "O");
    world.import(b, world.export(a));
    const n = note(world, a, "N", o);
    world.options.strategy = "merge";
    world.import(b, world.export(a));
    return [states(b, [o, n]), "held active"];
  },
  "a file without versions: what it says is own": (world) => {
    const [a, b] = world.machines;
    const o = note(world, a, "O");
    const n = note(world, a, "N", o);
    world.import(b, { ...world.export(a), vectors: new Map() });
    return [states(b, [o, n]), "archived active"];
  },
  "a held row leaves no trace: no version, no audit, no convention taken": (world) => {
    const [a, b] = world.machines;
    const o = note(world, a, "O");
    world.import(b, world.export(a));
    // O diverges, so it stays active here, and the new row N holds it.
    change(world, b, o, { body: "Edited on B." });
    world.edit(b, (store) => lib.expect(store.setKnowledgeConvention({ projectRoot: world.root, knowledgeId: o, confirmed: true }), "knowledge_updated"));
    note(world, a, "N", o);
    const trace = () => JSON.stringify(b.store.db.prepare("SELECT vv, updated_at, convention_confirmed_at, (SELECT COUNT(*) FROM knowledge_audit a WHERE a.knowledge_id = k.id AND a.action = 'archived') AS archived FROM knowledge k JOIN row_versions v ON v.id = k.id WHERE k.id = ?").get(o));
    const before = trace();
    const file = world.export(a);
    const sent = file.bundle.tables.knowledge_audit.filter((row) => row.knowledge_id === o && row.action === "archived").length;
    world.import(b, file);
    const same = trace().replace(`"archived":${sent}`, '"archived":0') === before;
    const { convention_confirmed_at: kept } = b.store.db.prepare("SELECT convention_confirmed_at FROM knowledge WHERE id = ?").get(o);
    return [`${state(b, o)} ${same} ${kept !== null}`, "held true true"];
  },
  "forty chains in one file": (world) => {
    const [a, b] = world.machines;
    const chains = Array.from({ length: 40 }, (_, at) => {
      const o = note(world, a, `O${at}`);
      return [o, note(world, a, `N${at}`, o)];
    });
    world.import(b, world.export(a));
    for (const [o, n] of chains) {
      change(world, a, n, { status: "archived" });
      change(world, a, o, { status: "active" });
      change(world, b, n, { body: "Edited on B." });
    }
    world.import(b, world.export(a));
    return [`${chains.filter(([o]) => state(b, o) === "held").length} held, ${pending(b.store.db).size} listed`, "40 held, 40 listed"];
  },
  "the same file again writes nothing": (world) => {
    const { a, b, old } = heldOnB(world);
    const file = world.export(a);
    const before = [world.state(), vectors(b), revision(b), audits(b)].join();
    const listed = world.import(b, file);
    const same = before === [world.state(), vectors(b), revision(b), audits(b)].join();
    return [`${same} ${b.outcome.result.changed} ${listed.has(`knowledge ${old}`)}`, "true false true"];
  },
};

function runScene(name, wrong) {
  flag.start(true, wrong);
  const world = new World(`tail-${Object.keys(SCENES).indexOf(name)}-${wrong ?? "right"}`.replace(/\W+/g, "-"), 3, { rule: RULES.flag });
  lib.finalize(world.machines[0], "seed");
  world.share();
  let seen;
  try {
    const [is, must] = SCENES[name](world);
    for (const { store } of world.machines) flag.unlike.push(...mismatches(store.db));
    seen = { is, must, unlike: flag.unlike.length, compared: flag.compared };
  } catch (error) {
    seen = { is: `failed: ${error.message.slice(0, 90)}`, must: "", unlike: flag.unlike.length, compared: flag.compared };
  }
  world.close();
  return seen;
}

/** Any chains at all, written by hand: links, cycles, another project, changes and deletions; `settle` against the formula. */
function randomChains(wrong, rounds) {
  flag.start(true, wrong);
  const below = history.random(7);
  const world = new World(`chains-${wrong ?? "right"}`.replace(/\W+/g, "-"), 1, { rule: RULES.flag });
  const [{ store }] = world.machines;
  const other = store.addProject("Other", lib.scratch).id;
  const { db } = store;
  const ids = Array.from({ length: 30 }, (_, at) => note(world, world.machines[0], `K${at}`));
  db.prepare(`UPDATE knowledge SET project_id = ? WHERE id IN (${ids.slice(0, 4).map(() => "?").join()})`).run(other, ...ids.slice(0, 4));
  const link = db.prepare("SELECT supersedes_id AS id FROM knowledge WHERE id = ?");
  let bad = 0;
  let held = 0;
  let cycles = 0;
  let walked = 0;
  for (let round = 0; round < rounds; round += 1) {
    const touched = [];
    for (let n = 1 + below(3); n > 0; n -= 1) {
      const id = ids[below(ids.length)];
      const past = link.get(id)?.id;
      touched.push(id, ...(past && wrong !== "new link only" ? [past] : []));
      const next = below(5) === 0 ? null : ids[below(ids.length)];
      if (below(2)) db.prepare("UPDATE knowledge SET supersedes_id = ?, status = CASE WHEN status_overridden THEN 'active' ELSE status END, status_overridden = 0 WHERE id = ?").run(next === id ? null : next, id);
      else db.prepare("UPDATE knowledge SET status = ?, status_overridden = 0 WHERE id = ?").run(below(2) ? "active" : "archived", id);
    }
    walked = Math.max(walked, settle(db, touched, wrong).walked);
    bad += Number(mismatches(db).length > 0);
    held += db.prepare("SELECT COUNT(*) AS n FROM knowledge WHERE status_overridden = 1").get().n;
    cycles += Number(db.prepare("WITH RECURSIVE r(s, id) AS (SELECT id, supersedes_id FROM knowledge UNION SELECT s, k.supersedes_id FROM r JOIN knowledge k ON k.id = r.id) SELECT EXISTS (SELECT 1 FROM r WHERE s = id) AS n").get().n);
  }
  world.close();
  return { bad, held, cycles, walked, rounds };
}

let compared = 0;
for (const name of Object.keys(SCENES)) {
  const seen = runScene(name);
  compared += seen.compared;
  check(`${name}: ${seen.is}`, seen.is === seen.must && seen.unlike === 0, `must be ${seen.must}; ${seen.unlike} rows unlike the formula`);
}
const right = randomChains(undefined, 600);
check(`random chains: ${right.rounds} changes, ${right.cycles} with a cycle, ${right.held} held rows in all, at most ${right.walked} rows walked: every stored value is the formula's (${compared} rows compared in the scenes)`, right.bad === 0 && right.held > 0 && right.cycles > 0);
console.log("\nwrong versions (each must be caught)");
for (const wrong of ["never", "written only", "cycles count", "one step", "new link only", "imports only", "flag stays", "held before archived", "raw status in the file", "flips are versions"]) {
  const red = Object.keys(SCENES).filter((name) => {
    const seen = runScene(name, wrong);
    return seen.is !== seen.must || seen.unlike > 0;
  });
  const chains = ["never", "written only", "cycles count", "one step", "new link only"].includes(wrong) ? randomChains(wrong, 200).bad : undefined;
  check(`${wrong}: ${red.length} scenes${chains === undefined ? "" : `, ${chains} of 200 random changes`}; first: ${red[0] ?? "none"}`, red.length + (chains ?? 0) > 0);
}
finish();
