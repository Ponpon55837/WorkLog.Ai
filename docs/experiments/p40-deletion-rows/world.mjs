// The seed of the repository's own transfer tests (a row in every project-data table, two projects), loaded outside
// the test runner: its imports of the sources go to the built packages, and `expect` becomes an exception.
import { registerHooks } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "../p40-version-trigger/lib.mjs";

const TESTS = pathToFileURL(join(ROOT, "tests/")).href;
const EXPECT = `data:text/javascript,${encodeURIComponent("export const expect = (value) => ({ toBe(wanted) { if (value !== wanted) throw new Error(`seed: ${value} is not ${wanted}`); } });")}`;
registerHooks({
  resolve(specifier, context, next) {
    if (!context.parentURL?.startsWith(TESTS)) return next(specifier, context);
    if (specifier === "vitest") return { url: EXPECT, shortCircuit: true };
    return next(specifier.replace(/(packages\/\w+)\/src\//, "$1/dist/"), context);
  },
});
export const { seedProjectDataWorld, fixtureId } = await import(`${TESTS}storage/project-data-world.ts`);
