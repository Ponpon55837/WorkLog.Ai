// The three declared sets of the load invariants (tests/scripts/thin-entry-imports.test.ts, tests/storage/sqlite-connection-boundary.test.ts).
// Each test states a set by a formula and asserts it equals its declared set, so a row that is no longer true fails as
// surely as a missing one. A row needs a reason; a file that is added to a set must be one a reader can accept.

/** Launch: the loads a→b where b runs on load and a is not such a file. Only a command of a multi-command program may need one. */
export const LAUNCHES: ReadonlyArray<{ from: string; to: string; why: string }> = [
  {
    from: "apps/server/src/standalone-cli.ts",
    to: "apps/mcp/src/index.ts",
    why: "the `mcp` command of the standalone package starts the MCP server in the same process, as the bundle's entry",
  },
];

/**
 * Computed: the module loads whose argument is not a string literal (`import(name)`, a path joined at run time), and every use of a
 * loader (`require`, a `createRequire` function, `x.require`) that is not a direct call (`.call`, `.resolve`, an alias, a destructuring,
 * an argument), which a check that reads literals cannot judge. A row is one load point, (file, the argument as written with whitespace collapsed), so a
 * second computed load in a declared file is a new row, not covered by the first. Each test reads the rows inside its own scope:
 * the product source files (`isProductSource`) for the connection boundary, the scripts that are not entries for the load graph;
 * every row must be in one of the two, or it could never fail.
 */
export const COMPUTED_LOADS: ReadonlyArray<{ file: string; argument: string; why: string }> = [
  {
    file: "scripts/third-party-licenses.mjs",
    argument: 'pathToFileURL(join(root, "node_modules/vite/dist/node/index.js")).href',
    why: "the license list builds the web bundle with the vite of apps/web, which the repository root does not depend on",
  },
  {
    file: "packages/desktop-core/src/runtime/launcher-entry.ts",
    argument: "url",
    why: "importModule(url) loads the runtime bundle the launcher resolved inside its own installation",
  },
  {
    file: "apps/server/src/backup-worker-client.ts",
    argument: "createRequire(import.meta.url)",
    why: 'a createRequire function used only for `.resolve("tsx")`, which returns a path and loads nothing; any use of a loader but a direct call is a row',
  },
  {
    file: "apps/server/src/usage-worker-client.ts",
    argument: "createRequire(import.meta.url)",
    why: 'a createRequire function used only for `.resolve("tsx")`, which returns a path and loads nothing; any use of a loader but a direct call is a row',
  },
  {
    file: "packages/desktop-core/vitest.config.ts",
    argument: "requireFromDesktop",
    why: 'a createRequire function used only for `.resolve("electron")`, which returns a path and loads nothing; any use of a loader but a direct call is a row',
  },
  {
    file: "apps/server/src/standalone-cli.ts",
    argument: 'new URL("../../mcp/dist/index.js", import.meta.url).href',
    why: "loads the sibling MCP bundle by a URL relative to import.meta.url (the edge itself is the Launch row)",
  },
  {
    file: "apps/desktop/electron-builder.config.mjs",
    argument: 'join(desktopDirectory, "package.json")',
    why: "reads the desktop package.json by a path joined from its directory",
  },
  {
    file: "packages/storage/bench/derived-data/build.mjs",
    argument: "pathToFileURL(join(dist, file)).href",
    why: "loads the storage build of the checkout under test, a path given at run time",
  },
  {
    file: "packages/storage/bench/equivalence/format-check.mjs",
    argument: 'pathToFileURL(join(option("build"), "packages", "storage", "dist", "index.js")).href',
    why: "loads the storage build of the checkout under test, a path given at run time",
  },
  {
    file: "packages/storage/bench/lib/point-reads.mjs",
    argument: "pathToFileURL(built).href",
    why: "asks the built module of a SQL fragment's builder for its text; the scan of the source finds which",
  },
  {
    file: "packages/storage/bench/lib/point-reads.mjs",
    argument: 'pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "index.js")).href',
    why: "loads the storage build of the checkout under test, a path given at run time",
  },
  {
    file: "packages/storage/bench/lib/settle-projections.mjs",
    argument: 'pathToFileURL(join(dist, "index.js")).href',
    why: "loads the storage build of the checkout under test, a path given at run time",
  },
  {
    file: "packages/storage/bench/lib/settle-projections.mjs",
    argument: 'pathToFileURL(join(dist, "projector", "projector.js")).href',
    why: "loads the storage build of the checkout under test, a path given at run time",
  },
  {
    file: "packages/storage/bench/lib/synthetic-scale.mjs",
    argument: 'pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "index.js")).href',
    why: "loads the storage build of the checkout under test, a path given at run time",
  },
  {
    file: "packages/storage/bench/lib/synthetic-window.mjs",
    argument: 'pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "index.js")).href',
    why: "loads the storage build of the checkout under test, a path given at run time",
  },
  {
    file: "scripts/bootstrap-core.mjs",
    argument: 'pathToFileURL(resolve(repositoryRoot, "apps/server/dist/user-service.js")).href',
    why: "loads the built user-service from the repository root, a path joined at run time",
  },
  {
    file: "scripts/build-standalone.mjs",
    argument: 'pathToFileURL(join(scratchDirectory, "build-compatibility.js")).href',
    why: "loads a built runtime helper from a scratch directory it writes",
  },
  {
    file: "scripts/build-standalone.mjs",
    argument: 'pathToFileURL(join(scratchDirectory, "mcp-runtime.js")).href',
    why: "loads a built runtime helper from a scratch directory it writes",
  },
  {
    file: "scripts/check-sqlite-version.mjs",
    argument: 'pathToFileURL(resolve(repositoryRoot, "packages/shared/dist/sqlite-version.js")).href',
    why: "loads the built sqlite-version helper from the repository root",
  },
  {
    file: "scripts/check-work-baseline.mjs",
    argument: 'pathToFileURL(resolve(bench, "ledger-history.mjs")).href',
    why: "loads a bench library from the bench directory, a path joined at run time",
  },
  {
    file: "scripts/check-work-baseline.mjs",
    argument: 'pathToFileURL(resolve(bench, "ledger.mjs")).href',
    why: "loads a bench library from the bench directory, a path joined at run time",
  },
  {
    file: "scripts/check-work-baseline.mjs",
    argument: 'pathToFileURL(resolve(bench, "work-gates.mjs")).href',
    why: "loads a bench library from the bench directory, a path joined at run time",
  },
  {
    file: "scripts/runtime-build-finalizer.mjs",
    argument: 'pathToFileURL(resolve(root, "apps/mcp/dist/build-compatibility.js")).href',
    why: "loads a built runtime helper from the root of the build it finalizes",
  },
  {
    file: "scripts/runtime-build-finalizer.mjs",
    argument: 'pathToFileURL(resolve(root, "packages/shared/dist/mcp-runtime.js")).href',
    why: "loads a built runtime helper from the root of the build it finalizes",
  },
];

/** The product source files: the scope of the connection boundary (`packages/*\/src`, `apps/*\/src`). */
export const isProductSource = (file: string): boolean => /^(?:packages|apps)\/[^/]+\/src\//.test(file);

/** A load point as one comparable string: a set of points is a set of these. */
export const loadPointKey = (point: { file: string; argument: string }): string => `${point.file} <- ${point.argument}`;

/** Unresolved: a relative specifier, or a workspace package's name, that names no tracked file and no asset. */
export const UNRESOLVED_LOADS: ReadonlyArray<{ from: string; specifier: string; why: string }> = [
  {
    from: "tests/e2e/session-verification-history.spec.ts",
    specifier: "../../apps/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js",
    why: "loads the MCP client the mcp app installed, which no tracked file is",
  },
  {
    from: "tests/e2e/session-verification-history.spec.ts",
    specifier: "../../apps/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js",
    why: "loads the MCP client the mcp app installed, which no tracked file is",
  },
  {
    from: "tests/schema/instant-contract.test.ts",
    specifier: "../../packages/schema/node_modules/zod/index.js",
    why: "loads the zod copy the schema package installed, which no tracked file is",
  },
];
