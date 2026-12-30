/*
 * The comparisons the phase 4 issues ask for, on synthetic data: a release against this checkout, on this machine, in turn.
 *   pnpm build && node docs/experiments/p4-close/compare.mjs [an issue, such as 526] [--out=<file>]
 * The first run fetches, installs and builds 1.7.0 and 1.7.36 beside the equivalence base (some minutes, about 3 GiB).
 * 571, 579 and 582 drive Chromium (Playwright's own, or the one WI_PLAYWRIGHT_CHROMIUM names).
 */
import console from "node:console";
import process from "node:process";
import { writeFileSync } from "node:fs";
import { availableParallelism, cpus } from "node:os";
import { removeWorkspaces } from "./compare/builds.mjs";
import { knowledgeReads } from "./compare/knowledge-reads.mjs";
import { pageSearch } from "./compare/page-search.mjs";
import { weekReview } from "./compare/week-review.mjs";
import { voidDialog } from "./compare/void-dialog.mjs";
import { oneSpelling, renamedFiles } from "./compare/file-reads.mjs";

const COMPARISONS = {
  526: knowledgeReads,
  571: voidDialog,
  572: renamedFiles,
  579: weekReview,
  582: pageSearch,
  592: oneSpelling,
};
const args = process.argv.slice(2);
const only = args.find((arg) => !arg.startsWith("--"));
const out = args.find((arg) => arg.startsWith("--out="))?.slice("--out=".length);
if (only && !COMPARISONS[only]) throw new Error(`No comparison for ${only}: ${Object.keys(COMPARISONS).join(", ")}`);

const results = { node: process.version, cpu: `${cpus()[0].model} × ${availableParallelism()}` };
try {
  for (const [issue, compare] of Object.entries(COMPARISONS)) {
    if (only && only !== issue) continue;
    results[`#${issue}`] = await compare();
    console.error(`#${issue} done`);
  }
} finally {
  removeWorkspaces();
}
const text = `${JSON.stringify(results, null, 2)}\n`;
if (out) writeFileSync(out, text);
else console.log(text);
