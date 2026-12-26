// The path lists that decide whether a change reaches the desktop runtime (#705), derived from what builds it: the
// workspace packages the bundled apps depend on, the scripts the build runs and imports, and the files they read.
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");
const files = (pattern: string) => globSync(pattern, { cwd: root }).map((path) => path.replaceAll("\\", "/"));

interface Manifest {
  name: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}
const manifests = new Map(
  files("{apps,packages}/*/package.json").map((path) => [dirname(path).replaceAll("\\", "/"), JSON.parse(read(path))]),
) as Map<string, Manifest>;

function workspaceClosure(roots: string[]) {
  const directories = new Set(roots);
  for (const directory of directories) {
    const manifest = manifests.get(directory)!;
    for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
      const found = [...manifests].find(([, other]) => other.name === name);
      if (found) directories.add(found[0]);
    }
  }
  return [...directories];
}

/** The repository scripts reachable from `entries` through relative imports and `scripts/…` names in the source. */
function scriptClosure(entries: string[]) {
  const reached = new Set(entries);
  for (const file of reached) {
    // A name of a file in the built package, not of one in the repository.
    if (!existsSync(join(root, file))) continue;
    const source = read(file);
    for (const [, specifier] of source.matchAll(/(?:from |import\()"(\.[^"]+\.mjs)"/g)) {
      reached.add(posix.join(posix.dirname(file), specifier!));
    }
    for (const [, path] of source.matchAll(/"((?:scripts|plugins)\/[\w./-]+\.mjs)"/g)) reached.add(path!);
  }
  return [...reached].filter((path) => existsSync(join(root, path)));
}

/** The runtime bundles these (scripts/build-standalone.mjs, scripts/desktop-runtime-spike/build.mjs). */
const packages = workspaceClosure(["apps/server", "apps/mcp", "apps/web", "packages/desktop-core"]);
const buildScripts = packages.flatMap((directory) =>
  [...(manifests.get(directory)!.scripts?.build ?? "").matchAll(/\.\.\/\.\.\/(scripts\/[\w-]+\.mjs)/g)].map(
    ([, path]) => path!,
  ),
);
const scripts = scriptClosure([
  "scripts/build.mjs",
  ...buildScripts,
  ...files("scripts/desktop-runtime-spike/*.mjs"),
]).filter((path) => !path.includes("/dist/"));
const inputs = [
  ...packages.flatMap((directory) => [`${directory}/package.json`, `${directory}/src/index.ts`]),
  ...scripts,
  ...files("scripts/standalone/*.mjs"),
  "plugins/work-intelligence/.claude-plugin/plugin.json",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
  "LICENSE",
  "THIRD_PARTY_LICENSES.txt",
];

type Workflow = {
  on: { pull_request?: { paths?: string[] } };
  jobs: Record<string, { steps: { id?: string; env?: { RELEVANT?: string } }[] }>;
};
const workflow = (name: string) => parse(read(`.github/workflows/${name}`)) as Workflow;

describe("desktop runtime inputs", () => {
  it("finds the inputs that are only reached through another one", () => {
    expect(inputs).toEqual(
      expect.arrayContaining([
        "packages/project-policy/src/index.ts",
        "packages/ui-tokens/package.json",
        "scripts/build-marker.mjs",
        "scripts/check-sqlite-version.mjs",
        "plugins/work-intelligence/scripts/node-range.mjs",
      ]),
    );
  });

  it("are all matched by the runtime spike", () => {
    const step = workflow("desktop-runtime-spike.yml").jobs.spike!.steps.find(({ id }) => id === "scope")!;
    const relevant = new RegExp(step.env!.RELEVANT!);
    const all = [...inputs, ".github/workflows/desktop-runtime-spike.yml"];

    expect(all.filter((path) => !relevant.test(path))).toEqual([]);
    expect(
      ["docs/testing.md", "tests/storage/a.test.ts", "apps/desktop/src/main.ts"].filter((path) => relevant.test(path)),
    ).toEqual([]);
  });

  it.each(["desktop-smoke.yml", "desktop-package.yml"])("are all listed by %s", (name) => {
    const paths = workflow(name).on.pull_request!.paths!;
    const listed = (path: string) =>
      paths.some((pattern) => (pattern.endsWith("/**") ? path.startsWith(pattern.slice(0, -2)) : path === pattern));

    expect(inputs.filter((path) => !listed(path))).toEqual([]);
  });
});
