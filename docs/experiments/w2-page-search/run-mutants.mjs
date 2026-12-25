// Every wrong version must turn the cases or a random history red. Names as arguments run only those.
import console from "node:console";
import process from "node:process";
import { runCases, runSequence } from "./checks.mjs";

const MUTANTS = {
  "all-projects": "reads paused projects",
  history: "reads old versions",
  "any-word": "one word of the query is enough",
  "terms-any-unit": "the pieces of one word may lie in different sections",
  "exact-tokens": "no match by the start of a word",
  "title-ignored": "the title is not searched",
  "heading-ignored": "headings are not searched",
  "document-order": "sections in page order, not by words matched",
  "rank-no-title": "a title match gains nothing",
  "oldest-first": "older pages first",
  "three-rows": "a title match still lists two sections",
  "rank-as-index": "the place in the result is used as the place in the page",
  "excerpt-head": "the excerpt is the start of the section",
  "budget-ignored": "reads on past the budget",
  "silent-cut": "a cut read says it is complete",
  "always-unique": "a repeated heading counts as unique",
  "index-only": "opens by position alone",
  "version-ignored": "trusts the position in another version",
  "first-heading": "opens the first section with the heading",
};
const chosen = process.argv.slice(2);
let alive = 0;
for (const [bug, meaning] of Object.entries(MUTANTS)) {
  if (chosen.length > 0 && !chosen.includes(bug)) continue;
  const cases = runCases(bug).length;
  let seed = 0;
  for (let next = 1; next <= 40 && seed === 0; next += 1) if (runSequence(next, { bug }).failures.length > 0) seed = next;
  if (cases === 0 && seed === 0) alive += 1;
  console.log(`${cases + seed > 0 ? "red  " : "ALIVE"} ${bug}: ${meaning} (cases ${cases}, first seed ${seed || "none"})`);
}
process.exitCode = alive > 0 ? 1 : 0;
