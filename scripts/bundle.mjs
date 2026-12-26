// The esbuild options and file lists the standalone package is built with (scripts/build-standalone.mjs).
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const DESKTOP_INTEGRATION_SCRIPT = join(
  repositoryRoot,
  "plugins/work-intelligence/scripts/desktop-integration.mjs",
);
export const DISPLAY_LANGUAGE_SCRIPT = join(repositoryRoot, "plugins/work-intelligence/scripts/display-language.mjs");
export const NODE_RANGE_SCRIPT = join(repositoryRoot, "plugins/work-intelligence/scripts/node-range.mjs");
/** Copied beside the bundle at the paths apps/mcp/src/agent-resources.ts reads. */
export const AGENT_RESOURCES = [
  ".agents/skills/work-intelligence/SKILL.md",
  ".agents/skills/work-intelligence/references/reading-records.md",
  ".agents/skills/work-intelligence/references/diagrams.md",
  ".agents/skills/work-intelligence/references/private-content.md",
  ".agents/skills/work-intelligence/references/repair-and-backfill.md",
  ".agents/skills/work-intelligence/references/outstanding-cleanup.md",
  ".agents/skills/work-intelligence/references/agent-review.md",
  ".agents/skills/work-intelligence/references/synthesis.md",
  ".agents/skills/work-intelligence/references/knowledge.md",
  "docs/work-record-and-report-format.md",
  ".agents/skills/worklog-report-writing/SKILL.md",
  ".agents/skills/worklog-report-writing/references/en.md",
  ".agents/skills/worklog-report-writing/references/zh-TW.md",
];

/** Resolves `@work-intelligence/*` to TypeScript source, so the bundle does not depend on built workspace packages. */
export const workspaceSources = {
  name: "work-intelligence-workspace-sources",
  setup(builder) {
    builder.onResolve({ filter: /^@work-intelligence\/[^/]+(\/.+)?$/ }, (args) => {
      const [, name, subpath = "index"] = /^@work-intelligence\/([^/]+)(?:\/(.+))?$/.exec(args.path);
      const sources = join(repositoryRoot, "packages", name, "src");
      // Every export of a workspace package has its source where its `dist` target says: `<subpath>.ts`, or the
      // directory's `index.ts`. Falling back to `dist` would bundle whatever an earlier build left there, and fail
      // only where nothing has been built.
      const source = [join(sources, `${subpath}.ts`), join(sources, subpath, "index.ts")].find(existsSync);
      return source
        ? { path: source }
        : { errors: [{ text: `${args.path} has no TypeScript source under ${relative(repositoryRoot, sources)}` }] };
    });
  },
};

export const bundleOptions = {
  bundle: true,
  // Splitting keeps every dynamic import() of a shell a separate file, so a shell links only its own few lines.
  splitting: true,
  platform: "node",
  format: "esm",
  target: "node24",
  logLevel: "warning",
  legalComments: "none",
  define: { __WORK_INTELLIGENCE_STANDALONE__: "true" },
  plugins: [workspaceSources],
  // Some dependencies still call require(); give the ESM bundle one.
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module";const require = __createRequire(import.meta.url);',
  },
};

export function filesUnder(directory) {
  return readdirSync(directory)
    .sort()
    .flatMap((name) => {
      const path = join(directory, name);
      return statSync(path).isDirectory() ? filesUnder(path) : [path];
    });
}
