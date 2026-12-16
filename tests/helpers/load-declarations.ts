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
 * Computed: the files with a module load whose argument is not a string literal (`import(name)`, a path joined at run time),
 * which a check that reads literals cannot judge. Each test reads the rows inside its own scope: the product source files
 * (`packages/*\/src`, `apps/*\/src`) for the connection boundary, the scripts that are not entries for the load graph.
 */
export const COMPUTED_LOADS: ReadonlyMap<string, string> = new Map([
  [
    "packages/desktop-core/src/runtime/launcher-entry.ts",
    "importModule(url) loads the runtime bundle the launcher resolved inside its own installation",
  ],
  [
    "apps/server/src/standalone-cli.ts",
    "loads the sibling MCP bundle by a URL relative to import.meta.url (the edge itself is the Launch row)",
  ],
  ["apps/desktop/electron-builder.config.mjs", "reads the desktop package.json by a path joined from its directory"],
  [
    "packages/storage/bench/equivalence/format-check.mjs",
    "loads the storage build of the checkout under test, a path given at run time",
  ],
  [
    "packages/storage/bench/lib/synthetic-scale.mjs",
    "loads the storage build of the checkout under test, a path given at run time",
  ],
  [
    "packages/storage/bench/lib/synthetic-window.mjs",
    "loads the storage build of the checkout under test, a path given at run time",
  ],
  ["scripts/bootstrap-core.mjs", "loads the built user-service from the repository root, a path joined at run time"],
  ["scripts/build-standalone.mjs", "loads built runtime helpers from a scratch directory it writes"],
  ["scripts/check-sqlite-version.mjs", "loads the built sqlite-version helper from the repository root"],
  ["scripts/check-work-baseline.mjs", "loads the bench libraries from the bench directory, paths joined at run time"],
  ["scripts/runtime-build-finalizer.mjs", "loads the built runtime helpers from the root of the build it finalizes"],
]);

/** Unresolved: a relative specifier, or a workspace package's name, that names no tracked file and no asset. */
export const UNRESOLVED_LOADS: ReadonlyArray<{ from: string; specifier: string; why: string }> = [
  {
    from: "tests/schema/instant-contract.test.ts",
    specifier: "../../packages/schema/node_modules/zod/index.js",
    why: "loads the zod copy the schema package installed, which no tracked file is",
  },
];
