// Re-runs the path-search tests against four mutants of the radius proof (external review F2, S1) and fails unless
// each mutant is caught by a test other than the small-budget differential. Run it after any change to the search:
// `pnpm run test:path-search-mutants`. The source file is mutated in place and always restored.
import { spawnSync } from "node:child_process";
import console from "node:console";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { URL, fileURLToPath } from "node:url";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const sourcePath = join(repositoryRoot, "packages", "storage", "src", "graph-path-search.ts");
const testFiles = ["tests/storage/graph-path.test.ts", "tests/redesign/fixed/review-f2-shortest-path.test.ts"];
const DIFFERENTIAL = "under small budgets is complete and equal to the reference, or partial and never wrong";

const MUTANTS = [
  {
    name: "proof rule weakened to + 2",
    find: "best.length <= forward.closed + backward.closed + 1;",
    replace: "best.length <= forward.closed + backward.closed + 2;",
  },
  {
    name: "a cut side still closes its level",
    find: "      if (side.cut) continue;\n      side.closed += 1;\n      side.frontier = next;\n",
    replace: "      side.closed += 1;\n      side.frontier = next;\n      if (side.cut) continue;\n",
  },
  {
    name: "both sides cut with no meeting answers complete",
    find: "      completeness: partial(),\n    };\n  }",
    replace: "      completeness: COMPLETE,\n    };\n  }",
  },
  {
    name: "first meeting returned as proven",
    find: "const proven = () => best !== undefined && best.length <= forward.closed + backward.closed + 1;",
    replace: "const proven = () => best !== undefined;",
  },
];

function failingTests(reportPath) {
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  return report.testResults.flatMap((file) =>
    file.assertionResults.filter((test) => test.status === "failed").map((test) => test.title),
  );
}

const original = readFileSync(sourcePath, "utf8");
const restore = () => writeFileSync(sourcePath, original);
process.on("SIGINT", () => {
  restore();
  process.exit(130);
});
const temporaryRoot = mkdtempSync(join(tmpdir(), "wi-path-mutants-"));
const problems = [];
try {
  for (const mutant of MUTANTS) {
    if (original.split(mutant.find).length !== 2) {
      problems.push(`${mutant.name}: its source text is not in graph-path-search.ts exactly once; update this script`);
      continue;
    }
    writeFileSync(sourcePath, original.replace(mutant.find, mutant.replace));
    const reportPath = join(temporaryRoot, "report.json");
    spawnSync("pnpm", ["exec", "vitest", "run", ...testFiles, "--reporter=json", `--outputFile=${reportPath}`], {
      cwd: repositoryRoot,
      stdio: "ignore",
    });
    const failed = failingTests(reportPath);
    const beyond = failed.filter((title) => title !== DIFFERENTIAL);
    console.log(`${mutant.name}: ${failed.length} failing (${beyond.length} besides the small-budget differential)`);
    for (const title of failed) console.log(`  - ${title}`);
    if (beyond.length === 0)
      problems.push(`${mutant.name}: caught only by the small-budget differential, or not at all`);
  }
} finally {
  restore();
  rmSync(temporaryRoot, { recursive: true, force: true });
}
if (problems.length > 0) {
  for (const problem of problems) console.error(`FAIL ${problem}`);
  process.exit(1);
}
console.log("Every mutant is caught beyond the small-budget differential.");
