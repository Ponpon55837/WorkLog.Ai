// node docs/experiments/p26-path-tails/run-cases.mjs [--compare-left-over] : hand-written smallest cases, each with its answer written here
import console from "node:console";
import process from "node:process";
import { has } from "./flags.mjs";
import { SearchRepository } from "../../../packages/storage/dist/search-repository.js";
import { deepPath } from "./data.mjs";
import { World, tableProblems } from "./maintenance.mjs";
import { TailsRepository, attach, settings } from "./tails.mjs";

attach();
settings.compareLeftOver = has("compare-left-over");
/** [name, stored paths by Session, queried path, expected score / 4 by Session, is the new answer complete, score / 4 when --compare-left-over
 *  makes it complete]. */
const CASES = [
  ["equal", { a: ["x/y.ts"] }, "x/y.ts", { a: 1 }, true],
  ["stored longer", { a: ["r/x/y.ts"], b: ["rx/y.ts"] }, "x/y.ts", { a: 0.8 }, true],
  [
    "query longer, by one and by many",
    { a: ["x/y.ts"], b: ["y.ts"], c: ["z/y.ts"] },
    "q/r/x/y.ts",
    { a: 0.8, b: 0.8 },
    true,
  ],
  [
    "directory first and in the middle",
    { a: ["d/x.ts"], b: ["r/d/x.ts"], c: ["dd/x.ts"], d: ["d0/x.ts"] },
    "d",
    { a: 0.6, b: 0.6 },
    true,
  ],
  ["one path in two classes takes the stronger", { a: ["d/e/d"] }, "d", { a: 0.8 }, true],
  ["two paths of one document take the stronger", { a: ["d/x.ts", "r/d"] }, "d", { a: 0.8 }, true],
  ["no wildcards", { a: ["a_b/x"], b: ["axb/x"], c: ["100%/x"] }, "a_b", { a: 0.6 }, true],
  ["empty segments and a leading slash", { a: ["/d//x"], b: ["d/x"] }, "d/", { a: 0.6, b: 0.6 }, true],
  ["composed and decomposed are different", { a: ["\u00e9/x"], b: ["e\u0301/x"] }, "\u00e9", { a: 0.6 }, true],
  ["case and backslash go through normalizePath", { a: ["Src\\App.ts"] }, "SRC/app.ts:12", { a: 1 }, true],
  [
    "astral characters sort by code point in the range",
    { a: ["\u{1f600}/x"], b: ["\u{1f600}0"] },
    "\u{1f600}",
    { a: 0.6 },
    true,
  ],
  [
    "65 segments: left out, and said so",
    { a: [deepPath(65)], b: ["x/leaf.ts"] },
    "leaf.ts",
    { b: 0.8 },
    false,
    { a: 0.8, b: 0.8 },
  ],
  [
    "a NUL: left out, and said so",
    { a: ["n\u0000m/d/x.ts"], b: ["d/x.ts"] },
    "d",
    { b: 0.6 },
    false,
    { a: 0.6, b: 0.6 },
  ],
];

let wrong = 0;
for (const mode of ["code", "trigger"]) {
  settings.mode = mode;
  for (const [name, documents, queried, tailsOnly, tailsComplete, compared] of CASES) {
    const expected = (settings.compareLeftOver && compared) || tailsOnly;
    const complete = tailsComplete || settings.compareLeftOver;
    const world = new World(mode);
    try {
      const project = world.addProject("cases");
      const names = new Map();
      for (const [key, files] of Object.entries(documents)) {
        const id = world.finalize(world.store, project.root, ["other.ts"]);
        world.setFiles(id, files);
        names.set(id, key);
      }
      world.store.syncSearchIndex();
      const read = (Repository) => {
        const { ranked, pathScanSkipped } = new Repository(world.db).rank({
          paths: [queried],
          projectId: project.id,
          limit: 10,
        });
        const scores = ranked.map(({ doc }) => [names.get(doc.id), Math.round((doc.pathScore / 4) * 1000) / 1000]);
        return {
          scores: JSON.stringify(Object.fromEntries(scores.sort(([a], [b]) => (a < b ? -1 : 1)))),
          complete: pathScanSkipped === 0,
        };
      };
      const [old, now] = [read(SearchRepository), read(TailsRepository)];
      const table = tableProblems(world.db);
      const ok = now.scores === JSON.stringify(expected) && now.complete === complete && table.length === 0;
      if (!ok) wrong += 1;
      const differs =
        old.scores !== now.scores || old.complete !== now.complete
          ? ` | old: ${old.scores} complete ${old.complete}`
          : "";
      console.log(
        `${ok ? "ok   " : "WRONG"} ${mode} | ${name} | ${now.scores} complete ${now.complete}${differs}${table.length > 0 ? ` | ${table.join("; ").slice(0, 200)}` : ""}`,
      );
    } finally {
      world.close();
    }
  }
}
console.log(`wrong: ${wrong}`);
process.exitCode = wrong > 0 ? 1 : 0;
