// What a CI run keeps of a vitest run, so that a red check can be read without running it again (#656): a JUnit file
// with each test's duration, its failure message and stack, and what it printed. The workflow sets
// WI_TEST_REPORT_DIR and uploads the folder; with the variable unset (every local run) the config is left as it was.
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nearLimitReport } from "./near-limit-report.ts";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

/** The `test` options that add the report, keeping the reporters vitest would use by itself. */
export function ciTestReport(env: NodeJS.ProcessEnv = process.env) {
  const directory = env.WI_TEST_REPORT_DIR;
  if (!directory) return {};
  // One file per run: a step runs several packages, and several of them share a script name or a package name.
  const run = [env.npm_package_name, env.npm_lifecycle_event, process.pid]
    .join("-")
    .replace(/^@/, "")
    .replace(/[^\w.-]+/g, "-");
  const junit: [string, Record<string, unknown>] = [
    "junit",
    // With what each test printed (the fixtures are synthetic and no test step has a secret in its environment).
    { outputFile: join(resolve(repositoryRoot, directory), `${run}.xml`), includeConsoleOutput: true },
  ];
  return {
    reporters: ["default", ...(env.GITHUB_ACTIONS === "true" ? ["github-actions"] : []), junit, nearLimitReport],
  };
}
