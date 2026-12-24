/* node run-mutants.mjs [--part i/n] : every wrong version must turn a random history red; the two controls stay green. */
import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import { fileURLToPath, URL } from "node:url";

const READER = [
  "read-while-rebuilding", "newer-as-current", "behind-as-complete", "no-fact-check", "skips-of-every-project",
  "catch-up-rebuilds", "totals-on-every-page", "always-strip", "exact-falls-back", "head-not-asked", "case-only-hint",
  "time-only-cursor", "inclusive-cursor", "attention-after-the-instant", "preview-by-session-id", "broad-in-period",
  "directory-without-distinct", "directories-by-adding-stats", "tie-by-utf16", "subtree-as-members",
  "merge-keeps-repeats", "as-written:candidates-on-each-page",
];
const PROJECTION = ["stats-count-broad", "stats-count-renames", "add-only", "no-requery", "keep-voided", "truncate-at-k", "rename-new-name-only"];
/** Shown red by another script, because no history of this kind can tell them. */
export const ELSEWHERE = {
  "null-skip-missed": "run-cases.mjs", "tie-by-project-reversed": "run-cases.mjs", "as-written:drive-reads-any-time": "run-cases.mjs",
  "catch-up-in-transaction": "run-cases.mjs", "cursor-without-mode": "run-cases.mjs", "as-written:subdirectories-uncounted": "run-cost.mjs",
};
const script = fileURLToPath(new URL("./run-history.mjs", import.meta.url));
const run = ([flag, fault, histories]) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...(flag ? [flag, fault] : []), "--histories", String(histories), "--seed", "500"], { timeout: 50_000 });
    let output = "";
    child.stdout.on("data", (data) => (output += data));
    child.on("close", (code) => resolve({ flag, fault, code, output }));
  });
const waiting = [[undefined, "(control) no change", 3], ...READER.map((name) => ["--fault", name, 24]), ...PROJECTION.map((name) => ["--projection-fault", name, 24])];
let wrong = 0;
await Promise.all(
  Array.from({ length: availableParallelism() }, async () => {
    while (waiting.length > 0) {
      const { flag, fault, code, output } = await run(waiting.shift());
      // Neither code nor output when the time ran out: that is no red.
      const good = flag ? code === 1 && output.startsWith("seed") : code === 0;
      wrong += Number(!good);
      const [where, error] = output.split("\n");
      console.log(`${good ? "ok   " : "WRONG"} ${fault}: ${code === 0 ? "green" : `red, ${where.split(":")[0]} | ${error}`}`);
    }
  }),
);
process.exitCode = wrong ? 1 : 0;
