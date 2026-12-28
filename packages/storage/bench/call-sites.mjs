// The classes of every query call site, and the update of their lists (docs/testing.md, "每一句查詢都有情境"):
//   node packages/storage/bench/call-sites.mjs [--list=<class>]
//   node packages/storage/bench/call-sites.mjs --update --work=<read-paths --sites file> --scale=<scale report>
// An update writes what the two runs reached and takes out of the ledgers what is no longer owed. It adds to neither:
// a query without a scenario, and a question asked again more often, are written in by hand or not at all.
import console from "node:console";
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import {
  classifySites,
  listPath,
  observationProblems,
  readCallSiteLists,
  registrationProblems,
  repeatCount,
} from "./lib/call-site-lists.mjs";
import { scanCallSites } from "./lib/call-sites.mjs";
import { pointReads } from "./lib/point-reads.mjs";

/** @typedef {import("./lib/call-site-observer.mjs").Observed} Observed */
/** @typedef {import("./lib/call-site-lists.mjs").Lists} Lists */

const args = process.argv.slice(2);
const valueOf = (/** @type {string} */ name) =>
  args.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);

/** The listed repeats, each lowered to what the run saw. @param {Lists["repeats"]["work"]} known @param {Observed} observed */
const lowered = (known, observed) =>
  Object.fromEntries(
    Object.entries(known)
      .map(([entry, sites]) => {
        const seen = Object.entries(sites).map(([site, times]) => [
          site,
          Math.min(times, observed.repeats[entry]?.[site] ?? 0),
        ]);
        return /** @type {const} */ ([entry, Object.fromEntries(seen.filter(([, times]) => Number(times) > 0))]);
      })
      .filter(([, sites]) => Object.keys(sites).length > 0),
  );

/** @param {Lists} lists @param {string[]} keys @param {ReadonlySet<string>} points @param {Record<"scale" | "work", Observed>} runs @returns {Lists} */
function updated(lists, keys, points, { scale, work }) {
  const measured = { scale: scale.reached, work: work.reached };
  const classes = classifySites(keys, points, { ...lists, measured });
  const sites = Object.fromEntries(Object.entries(lists.ledger.sites).filter(([key]) => classes.get(key) === "ledger"));
  const repeats = { scale: lowered(lists.repeats.scale, scale), work: lowered(lists.repeats.work, work) };
  return {
    ...lists,
    measured,
    ledger: { most: Object.keys(sites).length, sites },
    repeats: { most: repeatCount({ most: 0, ...repeats }), ...repeats },
  };
}

const scan = scanCallSites();
const keys = scan.sites.map(({ key }) => key);
const points = await pointReads(scan);
let lists = readCallSiteLists();
/** @type {string[]} */
const problems = [];
if (args.includes("--update")) {
  const [work, scale] = [valueOf("work"), valueOf("scale")];
  if (!work || !scale) throw new Error("--update needs --work=<file> and --scale=<report>.");
  const runs = {
    scale: /** @type {Observed} */ (JSON.parse(readFileSync(scale, "utf8")).results.S.callSites),
    work: /** @type {Observed} */ (JSON.parse(readFileSync(work, "utf8"))),
  };
  lists = updated(lists, keys, points, runs);
  for (const name of /** @type {const} */ (["measured", "ledger", "repeats"]))
    writeFileSync(listPath(name), `${JSON.stringify(lists[name], null, 2)}\n`);
  problems.push(...observationProblems("scale", runs.scale, lists), ...observationProblems("work", runs.work, lists));
}
problems.push(...registrationProblems({ keys, wrappers: scan.wrappers, points, lists }));

const classes = classifySites(keys, points, lists);
const byClass = Map.groupBy(classes, ([, name]) => name ?? "unregistered");
const listed = valueOf("list");
if (listed) for (const [key] of byClass.get(/** @type {any} */ (listed)) ?? []) console.log(key);
else
  console.log(
    `${keys.length} call sites: ${[...byClass].map(([name, sites]) => `${name} ${sites.length}`).join(", ")}; ${repeatCount(lists.repeats)} listed repeats.`,
  );
for (const problem of problems) console.error(`FAIL ${problem}`);
if (problems.length > 0) process.exitCode = 1;
