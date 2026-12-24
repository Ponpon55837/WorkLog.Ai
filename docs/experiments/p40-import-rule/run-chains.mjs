// A. Every short history of one chain of Knowledge: replaced rows, new replacements, confirmations.
//   node run-chains.mjs two
//   node run-chains.mjs three none|brief|told|causes [replaced|added]   (one rule and alphabet at a time: under a minute each)
import { check, finish } from "../p40-version-trigger/lib.mjs";
import { patterns } from "./chains.mjs";
import { clean, group, line, shortest, total } from "./print.mjs";
import { runAll } from "./pool.mjs";

const [only, one, which] = process.argv.slice(2);
const RULES = ["none", "brief", "told", "causes", "agreed"];
// Two computers: up to 4 steps, 3 of them edits. Three: up to 4 steps, 2 edits, and only the rules that matter.
const jobs = [];
if (only !== "three") for (const rule of RULES) for (const alphabet of ["replaced", "added", "confirmed"]) for (const pattern of patterns(4, 2, alphabet === "replaced" ? 2 : 3)) jobs.push({ kind: "chains", rule, alphabet, pattern, count: 2 });
if (only !== "two") for (const rule of one ? [one] : ["none", "brief", "told", "causes"]) for (const alphabet of which ? [which] : ["replaced", "added"]) for (const pattern of patterns(4, 3, 2)) jobs.push({ kind: "chains", rule, alphabet, pattern, count: 3 });
const answers = await runAll(jobs);
const groups = group(answers, ({ rule, count }) => `${rule} ${count}`);
for (const [key, own] of groups) {
  console.log(key);
  for (const [alphabet, part] of group(own, (each) => each.alphabet)) {
    console.log(`  ${alphabet.padEnd(10)}${line(total(part))}`);
    const example = shortest(part);
    if (example) console.log(`    shortest: ${example.example}   [${example.first}]`);
    const later = shortest(part, "laterExample");
    if (later) console.log(`    lost later: ${later.laterExample}`);
    // Listed on one computer, then taken by another that was never asked. `causes` leaves this only where the row that
    // replaces the old one is new here: it is not in question, so it cannot be held back.
    if (key.startsWith("causes") && alphabet === "replaced") check(`${key} computers, ${alphabet}: no edit is lost later either`, total(part).later === 0);
  }
}
console.log("");
for (const [key, own] of groups) {
  const sum = total(own);
  if (/^(told|causes)/.test(key)) check(`${key} computers: nothing lost unlisted, one active version, every history stops`, clean(sum));
  else check(`wrong version, caught: ${key} computers, ${sum.silent} of ${sum.histories} histories lose an edit in no list`, sum.silent > 0);
}
finish();
