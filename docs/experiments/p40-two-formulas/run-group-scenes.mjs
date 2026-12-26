// Formula two on the product, one scene for each question of the brief: what happens after a pick, a third computer in
// the middle, cycles, links across projects, rows the file has not, a root that is gone, and the four sizes.
//   node run-group-scenes.mjs
import { performance } from "node:perf_hooks";
import { WHY } from "./product.mjs";
import { activeNow, groupsEmptied } from "./groups.mjs";

const { flag, lib } = await import("../p40-import-answer/lab.mjs");
const { chainWorld } = await import("../p40-import-answer/replay.mjs");
const { RULES } = await import("../p40-import-answer/rule.mjs");
const { check, finish } = lib;
const S = "O<N, O<M";

for (const rule of ["answer + formula", "formula"]) {
  console.log(`--- ${rule}`);
  const scene = (shape, start, count = 2) => {
    flag.start(RULES[rule], undefined, "own");
    const chain = chainWorld(shape, start, { count, rule });
    const { world, find, step, views } = chain;
    const named = (id) => world.machines[0].store.db.prepare("SELECT title FROM knowledge WHERE id = ?").get(id)?.title ?? id;
    // What the formula lists in the steps given, as names.
    const run = (text) => {
      const from = world.lists.length;
      text.split(" ").filter(Boolean).forEach(step);
      return world.lists.slice(from).filter(({ why }) => why === WHY).map(({ key }) => named(key.slice(10))).sort().join("");
    };
    const sql = (text, ...values) => world.machines.forEach(({ store }) => store.db.prepare(text).run(...values));
    const id = (name) => find(world.machines[0], name).id;
    // The rows the product's own import refuses and names, because what they replace is not in the file.
    const refused = (machine) => machine.outcome.result.conflictDetails.filter(({ table }) => table === "knowledge").map((one) => named(one.id)).sort().join("");
    const each = (test) => views().split(" ").every(test);
    return { ...chain, run, sql, id, each, refused, all: (view) => each((one) => one === view) };
  };
  const say = (name, ok, at) => check(name, ok, at?.views());

  {
    const at = scene(S, "011");
    const first = at.run("A-N B-M");
    const file = at.world.export(at.world.machines[0]);
    const listed = [at.world.import(at.world.machines[1], file), at.world.import(at.world.machines[1], file)].map((all) => [...all.values()].filter(({ why }) => why === WHY).length);
    say("listed by the first import, not by the same file again", first === "" && listed[0] > 0 && listed[1] === 0, at);
    const again = at.run("B+N B>A A>B B>A A>B");
    const rows = JSON.stringify(at.world.machines.map(({ store }) => store.db.prepare("SELECT id, status, status_overridden, updated_at FROM knowledge ORDER BY id").all()));
    at.run("B>A A>B");
    const still = rows === JSON.stringify(at.world.machines.map(({ store }) => store.db.prepare("SELECT id, status, status_overridden, updated_at FROM knowledge ORDER BY id").all()));
    say("one is picked: both show it, nothing is listed again, two more exchanges change no row", again === "" && at.all("010") && still, at);
    say("an old file after the pick lists nothing and takes nothing back", [...at.world.import(at.world.machines[1], file).values()].every(({ why }) => why !== WHY) && at.all("010"), at);
    at.world.close();
  }
  {
    const at = scene(S, "011", 3);
    const listed = at.run("A-N B-M A>C B>C");
    const rest = at.run("C+M C>A C>B A>B B>A A>C B>C");
    say("a third computer carries both files: it is asked, its pick reaches the others and none of them is", listed !== "" && rest === "" && at.all("001"), at);
    at.world.close();
  }
  {
    const at = scene("O<N", "01");
    at.sql("UPDATE knowledge SET supersedes_id = ? WHERE id = ?", at.id("N"), at.id("O"));
    at.sql("UPDATE knowledge SET status = 'active', status_overridden = 0");
    say("a cycle of two, each computer archives one: listed, and the walk ends", at.run("A-N B-O A>B") !== "", at);
    at.world.close();
  }
  {
    // M names a row of another project in place of O: N and M share nothing any more.
    const at = scene(S, "011");
    at.sql("INSERT INTO projects (id, name, root_path, status, created_at, updated_at) SELECT 'other', 'other', '/other', status, created_at, updated_at FROM projects LIMIT 1");
    const { store } = at.world.machines[0];
    const columns = store.db.prepare("SELECT name FROM pragma_table_info('knowledge') WHERE name NOT IN ('walk_seq', 'change_seq')").all().map(({ name }) => name);
    const values = columns.map((name) => (name === "id" ? "'there'" : name === "project_id" ? "'other'" : name === "supersedes_id" ? "NULL" : name === "title" ? "'X'" : /key/.test(name) ? "'there'" : name));
    at.sql(`INSERT INTO knowledge (${columns}) SELECT ${values} FROM knowledge WHERE id = ?`, at.id("O"));
    at.sql("UPDATE knowledge SET supersedes_id = 'there' WHERE id = ?", at.id("M"));
    at.run("A-N B-M A>B");
    // The product refuses such a row today, with a line of its own: it keeps what it says on each computer.
    say("a link to another project: the import refuses that row and names it, the g without it is not listed", at.refused(at.world.machines[1]) === "M" && at.world.lists.every(({ why }) => why !== WHY), at);
    store.db.prepare("UPDATE knowledge SET status = 'archived' WHERE id = ?").run(at.id("M"));
    const lone = groupsEmptied(store.db, new Set([at.id("M"), "there"]), new Set([at.id("M"), "there"]));
    say("and the other project's active row does not join this one, though one import archived both", lone.groups.map((g) => g.join()).sort().join(" ") === [at.id("M"), "there"].sort().join(" "), at);
    at.world.close();
  }
  {
    // B alone replaces N by L and archives L again. L is not in A's file; it is of the g, and what it did to N counts.
    const at = scene(S, "011");
    const [, b] = at.world.machines;
    at.add(b, "L", at.id("N"));
    say("the replacing row is not in the file: listed all the same", at.run("B-L A-M A>B") !== "", at);
    at.world.close();
    const other = scene(S, "011");
    other.add(other.world.machines[1], "L", other.id("N"));
    say("and while that row is active there is nothing to list", other.run("A-N B-M A>B") === "", other);
    other.world.close();
  }
  {
    const at = scene(S, "011");
    at.sql("DELETE FROM knowledge WHERE id = ?", at.id("O"));
    const listed = at.run("A-N B-M A>B");
    say("the root is gone on both: the import refuses both rows and names them, so nobody is left without a version", listed === "" && at.refused(at.world.machines[1]) === "MN" && at.each((one) => one.includes("1")), at);
    const { store } = at.world.machines[0];
    store.db.prepare("UPDATE knowledge SET status = 'archived'").run();
    const both = new Set([at.id("N"), at.id("M")]);
    say("were they taken, the ID both name would still make them one g", groupsEmptied(store.db, both, both).groups.map((g) => g.length).join() === "2", at);
    at.world.close();
  }
  {
    const at = scene("O<N", "00");
    say("empty: no row active anywhere, nothing listed", at.run("A>B B>A") === "", at);
    at.world.close();
    const one = scene("O<N", "1-");
    say("single: one row archived on one side", one.run("A-O A>B B>A") === "" && one.all("0-"), one);
    one.world.close();
  }
}

console.log("--- cost: rows read by the formula, whatever else the import holds");
{
  flag.start(RULES.formula, undefined, "own");
  const { world, find } = chainWorld(S, "011", { rule: "formula" });
  const { db } = world.machines[0].store;
  const columns = db.prepare("SELECT name FROM pragma_table_info('knowledge') WHERE name NOT IN ('walk_seq', 'change_seq')").all().map(({ name }) => name);
  const seed = find(world.machines[0], "O").id;
  const fill = (prefix, n, earlier, status) => {
    const values = columns.map((name) => ({ id: `'${prefix}' || n`, supersedes_id: earlier, status: `'${status}'`, status_overridden: "0" })[name] ?? (/key/.test(name) ? `'${prefix}' || n` : `k.${name}`));
    db.exec(`WITH RECURSIVE c(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM c WHERE n < ${n - 1}) INSERT INTO knowledge (${columns}) SELECT ${values} FROM c, knowledge k WHERE k.id = '${seed}'`);
    return Array.from({ length: n }, (_, i) => `${prefix}${i}`);
  };
  db.exec("BEGIN");
  const lone = fill("lone", 100_000, "NULL", "active");
  fill("line", 5_000, "CASE WHEN n = 0 THEN NULL ELSE 'line' || (n - 1) END", "archived");
  fill("star", 20_000, "CASE WHEN n = 0 THEN NULL ELSE 'star0' END", "archived");
  db.exec("COMMIT");
  const measure = (name, was, read) => {
    const start = performance.now();
    const got = groupsEmptied(db, new Set(was), new Set(was));
    console.log(`  ${name}: read ${got.read}, listed ${got.groups.length} g, ${(performance.now() - start).toFixed(0)} ms`);
    check(name, got.read === read, String(got.read));
  };
  measure("nothing in the file", [], 0);
  measure("100,000 active rows, none archived by this import", lone, 0);
  measure("one g of 20,000 siblings, one of them archived", ["star7"], 20_000);
  measure("the last of a line of 5,000 versions", ["line4999"], 5_000);
  measure("the first of a line of 5,000 versions", ["line0"], 5_000);
  db.exec("UPDATE knowledge SET status = 'archived' WHERE id LIKE 'lone%'");
  measure("100,000 rows alone, all archived by one import", lone, 100_000);
  const start = performance.now();
  activeNow(db, lone);
  console.log(`  reading which of 100,000 are active: ${(performance.now() - start).toFixed(0)} ms`);
  console.log(`  ${db.prepare("EXPLAIN QUERY PLAN SELECT k.id FROM json_each('[]') ids CROSS JOIN knowledge k INDEXED BY idx_knowledge_supersedes ON k.supersedes_id = ids.value").all().map(({ detail }) => detail).join(" / ")}`);
  world.close();
}
finish();
