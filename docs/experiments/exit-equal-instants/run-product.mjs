// The built product against the contract: random worlds per site, shrunk to the smallest one that fails, then the
// places whose bound is a time or whose order is total already.
import { boundaryCases } from "./boundaries.mjs";
import { FLAGS, check, finish, step } from "./report.mjs";
import { SITES, judge } from "./sites.mjs";
import { ORDERS, generate, placed, randomOf, show, shrink } from "./truth.mjs";

const count = Number(FLAGS.count ?? 80);
const distinctInstants = (entries) => new Set(entries.map((entry) => entry.at)).size === entries.length;

for (const [name, site] of Object.entries(SITES)) {
  // The same worlds for every site. `apart` has no two equal instants: today's product must hold there, or the driver
  // itself is wrong.
  const random = randomOf(Number(FLAGS.seed));
  const tally = { tied: 0, apart: 0 };
  const orders = Object.values(site.orders ?? ORDERS);
  const failed = { tied: orders.map(() => []), apart: orders.map(() => []) };
  const wrong = (entries) => judge(site, entries, site.product(entries));
  for (let index = 0; index < count; index += 1) {
    step(`${name}, world ${index}`);
    const world = generate(random);
    for (const [kind, entries] of [
      ["tied", world],
      ["apart", placed(world.map((entry, place) => ({ ...entry, at: (entry.at * 7 + place) % 29 })))],
    ]) {
      if (kind === "apart" && !distinctInstants(entries)) continue;
      tally[kind] += 1;
      const answer = site.product(entries);
      orders.forEach((order, at) => {
        if (judge(site, entries, answer, order)) failed[kind][at].push(entries);
      });
    }
  }
  for (const kind of ["apart", "tied"]) {
    // Green when one order, the same in every world, explains every answer.
    const [worlds] = failed[kind];
    const holds = failed[kind].some((list) => list.length === 0);
    let detail;
    if (!holds) {
      step(`${name}, shrinking`);
      const least = shrink(worlds[0], (entries) => wrong(entries) !== undefined);
      const { lost } = site;
      detail = `${worlds.length} of ${tally[kind]} worlds; smallest: ${show(least)}\n        ${JSON.stringify(wrong(least))}: ${lost}`;
    }
    check(`${name}: ${kind === "tied" ? "equal instants" : "distinct instants"}`, holds, detail);
  }
}
boundaryCases();
finish();
