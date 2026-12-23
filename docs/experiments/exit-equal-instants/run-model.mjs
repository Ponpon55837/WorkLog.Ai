// The contract against SQLite's row comparison and its own laws, and every wrong predicate against both the laws and
// the judge that judges the product.
import { DatabaseSync } from "node:sqlite";
import { FLAGS, check, finish, step } from "./report.mjs";
import { SITES, judge } from "./sites.mjs";
import { MUTANTS, after, brokenLaws, generate, randomOf, show, shrink } from "./truth.mjs";

const count = Number(FLAGS.count ?? 5000);
const random = randomOf(Number(FLAGS.seed));
const worlds = Array.from({ length: count }, () => generate(random, { most: 9 }));
const pairs = (entries) => entries.flatMap((a) => entries.map((b) => [a, b]));
const tied = worlds.filter((entries) => new Set(entries.map((entry) => entry.at)).size < entries.length).length;
console.log(`${count} worlds, ${tied} of them with equal instants`);

step("SQLite");
const db = new DatabaseSync(":memory:");
const row = db.prepare("SELECT (?, ?) > (?, ?) AS later");
const agrees = worlds
  .slice(0, 1000)
  .every((entries) => pairs(entries).every(([s, a]) => Boolean(row.get(s.at, s.id, a.at, a.id).later) === after(s, a)));
db.close();
check("the contract is SQLite's (at, id) > (at, id)", agrees);
check(
  "the contract holds every law",
  worlds.every((entries) => brokenLaws(entries, after).size === 0),
);

for (const [name, mutant] of Object.entries(MUTANTS)) {
  step(name);
  const broken = new Set(worlds.flatMap((entries) => [...brokenLaws(entries, mutant.after)]));
  const same = broken.size === mutant.breaks.length && mutant.breaks.every((law) => broken.has(law));
  console.log(`\nmutant: ${name}\n  breaks ${[...broken].sort().join(", ")}`);
  for (const law of mutant.breaks) {
    const fails = (entries) => brokenLaws(entries, mutant.after).has(law);
    const found = worlds.find(fails);
    if (found) console.log(`  RED ${law}: ${show(shrink(found, fails))}`);
  }
  check(`${name}: breaks exactly its laws`, same, [...broken].join(", "));

  const caught = Object.values(SITES).filter((site) => {
    const fails = (entries) => judge(site, entries, site.answer(entries, mutant.after, after)) !== undefined;
    return worlds.some(fails);
  });
  const names = caught.map((site) => site.name.replace(/ \(.*/, ""));
  console.log(`  the product's judge is red at ${caught.length} of ${Object.keys(SITES).length}: ${names.join(", ")}`);
  check(`${name}: caught by the product's judge`, caught.length > 0);
}
finish();
