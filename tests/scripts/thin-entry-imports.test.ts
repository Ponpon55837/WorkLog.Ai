// A file that runs its work when it is loaded must never be loaded by a file that is not one of them: the load would run it inside
// the importer (RT5-L2/L3, RT6-L2, RT7-L4). Every set here is a formula over the syntax trees and a declared set it must equal:
//   E = a script ∧ ¬export          the files that run on load. Such a file exports nothing, so nothing can use it but by running it.
//   {(a, b) : b ∈ E ∧ a ∉ E} = Launch      over every load a→b, wherever in a it stands
//   {(a, argument) : a ∈ scripts ∖ E, a has a load whose argument is not a literal} = Computed   (one row per load point)
//   {a specifier that names no tracked file and no asset} = Unresolved
// A load is a static import or re-export, import(), require(), createRequire, a package name of the workspace, and a literal path
// built by new URL(…, import.meta.url) or pathToFileURL(…) inside one of them; dist/X.js is src/X.ts, and a packaged layout
// (libexec/, server/) is a prefix. There is no "at load time": the position of a load is not read, because what a function
// does when it is called cannot be known from the file that holds it (a library that exports `() => import(entry)` and a library
// that calls it at its top level). The declared sets are in tests/helpers/load-declarations.ts, each row with its reason.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  COMPUTED_LOADS,
  LAUNCHES,
  UNRESOLVED_LOADS,
  isProductSource,
  loadPointKey,
} from "../helpers/load-declarations.ts";
import { codeOf, loadGraph, moduleFacts, type LoadEdge } from "../helpers/module-loads.ts";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const SOURCE = /\.(?:mjs|js|ts|vue)$/;

/** The workspace packages' directories (`apps/*`, `packages/*` in pnpm-workspace.yaml): their `package.json` say which file a package name is. */
const workspaceDirectories = [
  ...readFileSync(resolve(repositoryRoot, "pnpm-workspace.yaml"), "utf8").matchAll(/^\s+-\s+(\S+\/)\*\s*$/gm),
].map((match) => match[1] ?? "");
const isManifest = (file: string): boolean =>
  workspaceDirectories.some(
    (directory) => file.startsWith(directory) && /^[^/]+\/package\.json$/.test(file.slice(directory.length)),
  );

const tracked = execFileSync("git", ["ls-files", "-z"], {
  cwd: repositoryRoot,
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
})
  .split("\0")
  .filter((file) => SOURCE.test(file) || isManifest(file));

/** The scripts that are not tests, not type declarations, and not documentation experiments. `.vue` components are imported by design. */
const SCRIPT = /^(?!tests\/|docs\/|.*\/tests\/).*\.(?:mjs|js|ts)$/;
const isScript = (file: string): boolean => SCRIPT.test(file) && !/\.d\.m?ts$/.test(file);

const withoutExtension = (path: string): string => path.replace(/\.(?:mjs|js|ts)$/, "");

/** The thin entries: every tracked file whose `<name>-core` sits next to it. */
const thinEntries = tracked.filter((file) => {
  const stem = withoutExtension(file);
  return !stem.endsWith("-core") && tracked.some((other) => withoutExtension(other) === `${stem}-core`);
});

const repository = new Map(tracked.map((file) => [file, readFileSync(resolve(repositoryRoot, file), "utf8")] as const));
const graph = loadGraph(repository, isScript);
const runOnLoad = graph.runOnLoad;

const describeEdge = (edge: LoadEdge): string => `${edge.from} -> ${edge.to}`;

/** A synthetic repository: the files given, judged by the same formulas as the real one. */
const graphOf = (files: Record<string, string>) =>
  loadGraph(new Map(Object.entries(files)), (file) => /^(?:scripts|lib|apps|packages)\//.test(file));
const launchesIn = (files: Record<string, string>): string[] => graphOf(files).launches.map(describeEdge);

describe("thin entries", () => {
  it("are the seven that were decided", () => {
    expect(thinEntries.sort()).toEqual([
      "apps/mcp/src/codex-finalize-reminder.ts",
      "apps/mcp/src/eval-recall.ts",
      "apps/mcp/src/finalize-reminder.ts",
      "apps/server/src/cli.ts",
      "apps/server/src/doctor.ts",
      "apps/server/src/service-cli.ts",
      "scripts/bootstrap.mjs",
    ]);
  });

  it("are thin: imports and one call, no function, no condition", () => {
    for (const entry of thinEntries) {
      const code = codeOf(entry, repository.get(entry) ?? "");
      expect(code.length, entry).toBeLessThan(500);
      expect(code, entry).not.toMatch(/\bfunction\b|\bclass\b|=>|\bif\s*\(|\bfor\s*\(|\btry\b/);
    }
  });

  it("are in the run-on-load set, with the scripts that are started by name", () => {
    expect(runOnLoad).toEqual(expect.arrayContaining(thinEntries));
    expect(runOnLoad).toEqual(
      expect.arrayContaining([
        "scripts/dashboard.mjs",
        "plugins/work-intelligence/scripts/launch.mjs",
        // RT8-L1: started by another script, by a workflow or by a launcher, and found by no call-and-manifest rule.
        "packages/storage/bench/lib/wal-peer.mjs",
        "packages/storage/bench/worker-cold-start.bench.mjs",
        "scripts/service-runner.mjs",
        "scripts/mcpb-launch.mjs",
      ]),
    );
    // A file that exports something is a library: importing it is its use.
    expect(runOnLoad).not.toContain("scripts/main-module.mjs");
    expect(runOnLoad).not.toContain("packages/storage/bench/equivalence/run.mjs");
  });

  it("are loaded from a file outside the set only by the declared launches: {(a, b) : b ∈ E ∧ a ∉ E} = Launch", () => {
    expect(graph.launches.map(describeEdge).sort()).toEqual(LAUNCHES.map((row) => `${row.from} -> ${row.to}`).sort());
  });

  it("see the designed loads of one entry by another, by the URL, path, package-name and packaged-layout spellings", () => {
    const has = (from: string, to: string) => graph.edges.some((edge) => edge.from === from && edge.to === to);
    expect(has("apps/server/src/standalone-cli.ts", "apps/mcp/src/index.ts")).toBe(true);
    expect(has("scripts/start.mjs", "apps/server/src/index.ts")).toBe(true);
    // The packaged launcher's `server/` prefix, which the `libexec/` special case did not see.
    expect(has("scripts/mcpb-launch.mjs", "apps/mcp/src/index.ts")).toBe(true);
    expect(runOnLoad).toEqual(expect.arrayContaining(["apps/mcp/src/index.ts", "apps/server/src/index.ts"]));
    expect(runOnLoad).not.toContain("apps/server/src/standalone-cli.ts");
  });

  it("have the computed loads that were declared, each by its place: {(a, argument)} over scripts that are not entries", () => {
    const inScope = COMPUTED_LOADS.filter((row) => isScript(row.file) && !runOnLoad.includes(row.file));
    expect(graph.computed.map(loadPointKey).sort()).toEqual(inScope.map(loadPointKey).sort());
    for (const row of COMPUTED_LOADS) expect(row.why.length, loadPointKey(row)).toBeGreaterThan(20);
  });

  it("have no declared computed load outside every scope: a row that no test reads could never fail", () => {
    const unread = COMPUTED_LOADS.filter(
      (row) => !isProductSource(row.file) && !(isScript(row.file) && !runOnLoad.includes(row.file)),
    );
    expect(unread.map(loadPointKey)).toEqual([]);
  });

  it("name every relative specifier and workspace package name: the unresolved are the declared ones", () => {
    expect(graph.unresolved.map((load) => `${load.from} ${load.specifier}`).sort()).toEqual(
      UNRESOLVED_LOADS.map((row) => `${row.from} ${row.specifier}`).sort(),
    );
  });
});

describe("the load invariant", () => {
  const entry = { "scripts/entry.mjs": `console.log("started");\n` };
  const dynamicLoads: Array<[string, string, string]> = [
    ["import() of a literal", "", `import("../scripts/entry.mjs")`],
    ["require()", "", `require("../scripts/entry.mjs")`],
    [
      "a createRequire function",
      `import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);\n`,
      `load("../scripts/entry.mjs")`,
    ],
    [
      "a renamed createRequire function (RT12-L1)",
      `import { createRequire as makeRequire } from "node:module";\nconst load = makeRequire(import.meta.url);\n`,
      `load("../scripts/entry.mjs")`,
    ],
    [
      "module.createRequire (RT12-L1)",
      `import module from "node:module";\n`,
      `module.createRequire(import.meta.url)("../scripts/entry.mjs")`,
    ],
    [
      "a createRequire function called as (0, load) (RT12-L1)",
      `import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);\n`,
      `(0, load)("../scripts/entry.mjs")`,
    ],
    [
      "a createRequire function assigned after its declaration (RT12-L1)",
      `import { createRequire } from "node:module";\nlet load;\nload = createRequire(import.meta.url);\n`,
      `load("../scripts/entry.mjs")`,
    ],
    ["vi.importActual (RT12-L1)", "", `vi.importActual("../scripts/entry.mjs")`],
    ["vi.importMock (RT12-L1)", "", `vi.importMock("../scripts/entry.mjs")`],
    ["new URL(literal, import.meta.url)", "", `import(new URL("../scripts/entry.mjs", import.meta.url).href)`],
    [
      "pathToFileURL(resolve(dir, literal))",
      `import { resolve } from "node:path";\nimport { pathToFileURL } from "node:url";\n`,
      `import(pathToFileURL(resolve(directory, "../scripts/entry.mjs")).href)`,
    ],
    [
      "pathToFileURL of a constant that holds the path",
      `const target = resolve(directory, "../scripts/entry.mjs");\n`,
      `import(pathToFileURL(target).href)`,
    ],
  ];

  it.each([
    ["a static import", `import "../scripts/entry.mjs";\nexport const x = 1;`],
    ["a re-export", `export * from "../scripts/entry.mjs";`],
    ...dynamicLoads.map(([name, setup, load]) => [
      `${name} at the top level`,
      `${setup}export const x = await ${load};`,
    ]),
  ])("catches a library that loads an entry by %s", (_name, library) => {
    expect(launchesIn({ ...entry, "lib/library.ts": library })).toEqual(["lib/library.ts -> scripts/entry.mjs"]);
  });

  // RT12 (semantic change, a tightening): these were accepted while a function nothing calls at load time was "a use". Where a
  // load stands says nothing about when it runs, so no position is exempt (see the next test for what a file cannot know).
  it.each(dynamicLoads)(
    "catches a library that loads an entry by %s inside a function, wherever the function is",
    (_name, setup, load) => {
      for (const body of [
        `export const x = () => ${load};`,
        `export async function x() { return ${load}; }`,
        `export const o = { async m() { return ${load}; } };`,
        `export class C { constructor() { void ${load}; } get g() { return ${load}; } }`,
        `export const f = function () { return ${load}; };`,
        `function unused() { return ${load}; }\nexport const x = 1;`,
        `export const x = (() => ${load})();`,
        `export const library = 1;\nit("loads it", async () => { await ${load}; });`,
      ])
        expect(launchesIn({ ...entry, "lib/library.ts": `${setup}${body}` }), body).toEqual([
          "lib/library.ts -> scripts/entry.mjs",
        ]);
    },
  );

  // The counterexample that rules out "only at load time": A's function runs the entry, and B, which loads nothing that looks
  // like an entry, calls it at its top level. No analysis of one file sees it; the edge A → entry is the whole of what can be said.
  it("catches the library whose exported function loads an entry, which another library calls at its top level", () => {
    const files = {
      ...entry,
      "lib/a.ts": `export const start = () => import("../scripts/entry.mjs");`,
      "lib/b.ts": `import { start } from "./a.ts";\nexport const running = await start();`,
    };
    expect(launchesIn(files)).toEqual(["lib/a.ts -> scripts/entry.mjs"]);
  });

  it("accepts a load of an entry by an entry, wherever it stands, and by a library that is declared", () => {
    expect(
      launchesIn({
        ...entry,
        "scripts/start.mjs": `await import(new URL("./entry.mjs", import.meta.url).href);`,
        "scripts/main.mjs": `const { run } = await import("../lib/launched.mjs");\nrun();`,
        "scripts/lazy.mjs": `const go = () => import("./entry.mjs");\ngo();`,
        "lib/launched.mjs": `export const run = () => 1;`,
      }),
    ).toEqual([]);
  });

  it("does not take a load of something that is not an entry, or a type-only import, for a launch", () => {
    expect(
      launchesIn({
        ...entry,
        "lib/other.ts": `export const y = 2;`,
        "lib/library.ts": `import type { X } from "../scripts/entry.mjs";\nimport { y } from "./other.ts";\nexport const x = y;`,
      }),
    ).toEqual([]);
  });

  it("judges a test or a fixture like a library: a literal load of an entry runs it in the test's process", () => {
    expect(launchesIn({ ...entry, "tests/a.test.ts": `import "../scripts/entry.mjs";` })).toEqual([
      "tests/a.test.ts -> scripts/entry.mjs",
    ]);
  });

  // A load whose argument is not a literal cannot be judged: the file that makes one is declared (Computed).
  const notLiteral: Array<[string, string, string]> = [
    ["import(name)", "", `import(name)`],
    ["import() of a template with a substitution", "", "import(`./${name}.mjs`)"],
    ["require(name)", "", `require(name)`],
    ["module.require(name)", "", `module.require(name)`],
    ["vi.importActual(name) (RT12-L1)", "", `vi.importActual(name)`],
    [
      "module.createRequire(url)(name) (RT12-L1)",
      `import module from "node:module";\n`,
      `module.createRequire(url)(name)`,
    ],
    [
      "a renamed createRequire function called as (0, load)(name) (RT12-L1)",
      `import { createRequire as makeRequire } from "node:module";\nconst load = makeRequire(import.meta.url);\n`,
      `(0, load)(name)`,
    ],
    [
      "a createRequire function called with a name",
      `import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);\n`,
      `load(name)`,
    ],
    // RT13-L-d: a loader is only ever a direct callee, so every other way of holding or using one is a computed load.
    ["require.call(null, name)", "", `require.call(null, name)`],
    ["require.apply(null, [name])", "", `require.apply(null, [name])`],
    ["module.require.call(null, name)", "", `module.require.call(null, name)`],
    ["require.resolve(name), a use that is not a call", "", `require.resolve(name)`],
    ["a loader passed as an argument", "", `run(require)`],
    ["a loader stored in an object", "", `({ load: require })`],
    ["a loader with new", "", `new require(name)`],
    [
      "a copy of a createRequire function",
      `import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);\n`,
      `((copy) => copy(name))(load)`,
    ],
    [
      "a createRequire function called through .call",
      `import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);\n`,
      `load.call(null, name)`,
    ],
    [
      "a createRequire result that is not bound or called",
      `import { createRequire } from "node:module";\n`,
      `run(createRequire(import.meta.url))`,
    ],
    [
      "createRequire destructured from module",
      `import module from "node:module";\nconst { createRequire: make } = module;\n`,
      `make(import.meta.url)("./entry.mjs")`,
    ],
    [
      "createRequire read from module as a value",
      `import module from "node:module";\n`,
      `module.createRequire.call(null, import.meta.url)`,
    ],
    [
      "a createRequire function passed as an argument",
      `import { createRequire } from "node:module";\n`,
      `run(createRequire)`,
    ],
    ["new URL(name, import.meta.url)", "", `import(new URL(name, import.meta.url).href)`],
    ["pathToFileURL(join(dir, name))", "", `import(pathToFileURL(join(directory, name)).href)`],
  ];

  it.each(notLiteral)("lists a script that is not an entry and loads %s, wherever it stands", (_name, setup, load) => {
    for (const body of [`export const x = await ${load};`, `export const run = () => ${load};`])
      expect(
        graphOf({ ...entry, "lib/library.ts": `${setup}${body}` }).computed.map((point) => point.file),
        body,
      ).toEqual(["lib/library.ts"]);
  });

  // RT12-M1: the declared unit is the load point (file, argument as written), not the file.
  it("lists each computed load of a file by its argument, whitespace collapsed", () => {
    const text = `export const a = () => import(first);\nexport const b = () => import(\n  join(directory,\n    second),\n);\nexport const c = () => require();`;
    expect(graphOf({ ...entry, "lib/library.ts": text }).computed).toEqual([
      { file: "lib/library.ts", argument: "first" },
      { file: "lib/library.ts", argument: "join(directory, second)" },
      { file: "lib/library.ts", argument: "" },
    ]);
  });

  it("goes red when a file that is declared gets one more computed load (the red team's check-work-baseline probe)", () => {
    const file = "scripts/check-work-baseline.mjs";
    const declared = COMPUTED_LOADS.filter((row) => row.file === file).map(loadPointKey);
    expect(declared).toHaveLength(3);
    const added = `await import(pathToFileURL(resolve(root, "scripts/dashboard.mjs")).href);\n`;
    const changed = loadGraph(new Map([...repository, [file, `${repository.get(file)}\n${added}`]]), isScript);
    const computed = changed.computed.filter((point) => point.file === file).map(loadPointKey);
    expect(computed).toHaveLength(4);
    expect(computed.sort()).not.toEqual([...declared].sort());
    expect(computed).toContain(
      loadPointKey({ file, argument: 'pathToFileURL(resolve(root, "scripts/dashboard.mjs")).href' }),
    );
  });

  it.each(notLiteral)("does not list an entry, a test or a fixture that loads %s", (_name, setup, load) => {
    const files = {
      ...entry,
      "scripts/other.mjs": `${setup}await ${load};`,
      "tests/a.test.ts": `${setup}export const x = await ${load};`,
      "tests/fixtures/f.mjs": `${setup}export const x = await ${load};`,
    };
    expect(graphOf(files).computed).toEqual([]);
  });

  it("does not list a script whose loads are all literals", () => {
    const files = {
      ...entry,
      "lib/library.ts": `export const x = () => import("./other.ts");`,
      "lib/other.ts": `export const y = 1;`,
    };
    expect(graphOf(files).computed).toEqual([]);
  });

  // A package name is a load too: its file is what the workspace's package.json says (name → main / exports).
  const manifests = {
    "apps/mcp/package.json": JSON.stringify({ name: "@work-intelligence/mcp", main: "dist/index.js" }),
    "packages/tool/package.json": JSON.stringify({
      name: "@work-intelligence/tool",
      exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" }, "./run": { import: "./dist/run.js" } },
    }),
    "apps/mcp/src/index.ts": `console.log("mcp started");`,
    "packages/tool/src/run.ts": `console.log("tool started");`,
    "packages/tool/src/index.ts": `export const tool = 1;`,
  };

  it.each([
    [
      "a static import of the package name",
      `import "@work-intelligence/mcp";\nexport const x = 1;`,
      "apps/mcp/src/index.ts",
    ],
    [
      "import() of the package name",
      `export const x = await import("@work-intelligence/mcp");`,
      "apps/mcp/src/index.ts",
    ],
    ["a subpath of exports", `import "@work-intelligence/tool/run";\nexport const x = 1;`, "packages/tool/src/run.ts"],
  ])("catches a library that loads an entry by its package name: %s", (_name, library, entryFile) => {
    expect(launchesIn({ ...manifests, "lib/library.ts": library })).toEqual([`lib/library.ts -> ${entryFile}`]);
  });

  it("takes a package that is not a workspace package, and a package that is not an entry, for no launch", () => {
    const files = {
      ...manifests,
      "lib/library.ts": `import "typescript";\nimport "@work-intelligence/tool";\nexport const x = 1;`,
    };
    expect(launchesIn(files)).toEqual([]);
    expect(graphOf(files).unresolved).toEqual([]);
  });

  // The real manifests, with only the two entries the names resolve to: the graph of the whole repository is built once, above.
  it.each(["@work-intelligence/mcp", "@work-intelligence/server"])(
    "reads the real manifests: a library that loads %s is a launch, an entry may",
    (name) => {
      const small = new Map(
        [...repository].filter(
          ([file]) => isManifest(file) || file === "apps/mcp/src/index.ts" || file === "apps/server/src/index.ts",
        ),
      );
      const withFile = (path: string, text: string) => loadGraph(new Map([...small, [path, text]]), isScript);
      const library = withFile("lib-check/library.ts", `import "${name}";\nexport const x = 1;`).launches;
      expect(library.map((edge) => edge.from)).toEqual(["lib-check/library.ts"]);
      expect(library[0]?.to).toMatch(/^apps\/(?:mcp|server)\/src\/index\.ts$/);
      expect(withFile("lib-check/entry.mjs", `import "${name}";`).launches).toEqual([]);
    },
  );
});

describe("the load graph resolves every load, or says it did not", () => {
  const files = {
    "scripts/entry.mjs": `console.log("started");`,
    "packages/tool/package.json": JSON.stringify({
      name: "@x/tool",
      exports: {
        ".": { node: { import: "./dist/a.js" }, default: "./dist/b.js" },
        "./*": { types: "./dist/*.d.ts", default: "./dist/*.js" },
      },
    }),
    "packages/tool/src/a.ts": `export const a = 1;`,
    "packages/tool/src/b.ts": `console.log("b started");`,
    "packages/tool/src/run.ts": `console.log("run started");`,
    "packages/none/package.json": JSON.stringify({ name: "@x/none" }),
  };

  it("reads nested conditions and patterns of exports, every condition but types", () => {
    expect(launchesIn({ ...files, "lib/library.ts": `import "@x/tool";\nexport const x = 1;` })).toEqual([
      "lib/library.ts -> packages/tool/src/b.ts",
    ]);
    expect(launchesIn({ ...files, "lib/library.ts": `import "@x/tool/run";\nexport const x = 1;` })).toEqual([
      "lib/library.ts -> packages/tool/src/run.ts",
    ]);
  });

  it("looks a target up by the tails of its path: a packaged layout prefix and dist read as src", () => {
    for (const specifier of [
      "../libexec/apps/mcp/dist/index.js",
      "../server/apps/mcp/dist/index.js",
      "../apps/mcp/dist/index.js",
    ])
      expect(
        launchesIn({
          "apps/mcp/src/index.ts": `console.log("mcp");`,
          "lib/library.ts": `import "${specifier}";\nexport const x = 1;`,
        }),
        specifier,
      ).toEqual(["lib/library.ts -> apps/mcp/src/index.ts"]);
  });

  it("reports a specifier that names no file, and a tail that names several", () => {
    const loads = (text: string) =>
      graphOf({
        ...files,
        "apps/a/src/index.ts": `export const a = 1;`,
        "apps/b/src/index.ts": `export const b = 1;`,
        "lib/library.ts": text,
      }).unresolved;
    expect(loads(`import "./missing.mjs";\nexport const x = 1;`)).toEqual([
      { from: "lib/library.ts", specifier: "./missing.mjs" },
    ]);
    expect(loads(`import "@x/none";\nexport const x = 1;`)).toEqual([{ from: "lib/library.ts", specifier: "@x/none" }]);
    expect(loads(`import "../vendor/dist/index.js";\nexport const x = 1;`)).toEqual([
      { from: "lib/library.ts", specifier: "../vendor/dist/index.js" },
    ]);
  });

  // RT12-L2: a stem that names two source files names neither; it is unresolved, not silently no edge. A path with its extension
  // that names one of them is exact.
  it("reports a stem that names two source files, and takes the exact path of one of them", () => {
    const both = {
      "scripts/e.mjs": `console.log("started");`,
      "scripts/e.ts": `console.log("started too");`,
    };
    const load = (specifier: string) =>
      graphOf({ ...both, "lib/library.ts": `import "${specifier}";\nexport const x = 1;` });
    for (const specifier of ["../scripts/e", "../scripts/e.js"]) {
      expect(load(specifier).unresolved, specifier).toEqual([{ from: "lib/library.ts", specifier }]);
      expect(load(specifier).edges, specifier).toEqual([]);
    }
    expect(load("../scripts/e.mjs").edges).toEqual([{ from: "lib/library.ts", to: "scripts/e.mjs" }]);
    expect(load("../scripts/e.mjs").unresolved).toEqual([]);
  });

  it("does not report an asset, an external package or a path that is only a directory part", () => {
    const text = `import "./data.json";\nimport "node:fs";\nimport "typescript";\nexport const x = await import(resolve(dir, "../..", name));`;
    expect(graphOf({ ...files, "lib/library.ts": text }).unresolved).toEqual([]);
  });
});

describe("the load graph does not depend on the platform's path separator", () => {
  // The nodes are git's paths, always `/`. With node:path as its Windows flavour, a graph built from the platform's path
  // functions has no edge at all, and "no violation" holds because there is nothing to judge (RT10-H1).
  it("holds the same edge when node:path is the win32 flavour", async () => {
    const files = new Map([
      ["scripts/entry.mjs", `console.log("started");`],
      ["lib/library.ts", `import "../scripts/entry.mjs";\nexport const x = 1;`],
    ]);
    vi.resetModules();
    vi.doMock("node:path", async () => {
      const { win32 } = await vi.importActual<typeof import("node:path")>("node:path");
      return { ...win32, default: win32 };
    });
    try {
      const windows = await import("../helpers/module-loads.ts");
      const isScript = (file: string): boolean => file.startsWith("scripts/");
      expect(windows.loadGraph(files, isScript).edges).toEqual(loadGraph(files, isScript).edges);
      expect(windows.loadGraph(files, isScript).edges).toHaveLength(1);
    } finally {
      vi.doUnmock("node:path");
      vi.resetModules();
    }
  });
});

describe("the facts of a file are read from the syntax tree", () => {
  it("takes a mention of a load or an export in a comment or a string for neither", () => {
    expect(moduleFacts("scripts/a.mjs", `// export const x = 1; import("./b.mjs")\nconsole.log(1);`)).toEqual({
      exportsSomething: false,
      computed: [],
      loads: [],
    });
    expect(
      moduleFacts("scripts/a.mjs", `/* require("./b.mjs") */\nconsole.log("export const x", 'import("./c.mjs")');`)
        .loads,
    ).toEqual([]);
  });

  it("is not disturbed by a trailing comment, or by a glob string that holds /* and */", () => {
    const swallowed = `const glob = "src/*";\nexport const x = 1;\nconst end = "*/dist";`;
    expect(moduleFacts("scripts/a.mjs", swallowed).exportsSomething).toBe(true);
    const hidden = `const glob = "src/*";\nimport("./b.mjs");\nconst end = "*/dist";`;
    expect(moduleFacts("scripts/a.mjs", hidden).loads).toEqual(["./b.mjs"]);
  });

  it("counts every form of export, type-only ones included", () => {
    for (const text of [
      `export const x = 1;`,
      `export function f() {}`,
      `export default 1;`,
      `export type T = string;`,
      `export { a } from "./a.mjs";`,
      `export * from "./a.mjs";`,
      `const a = 1; export { a };`,
    ])
      expect(moduleFacts("scripts/a.ts", text).exportsSomething, text).toBe(true);
    expect(moduleFacts("scripts/a.ts", `const a = 1; run(a);`).exportsSomething).toBe(false);
  });

  // RT12-L6: the facts of a file are read once, by its path, as long as its text is the same.
  it("reads a file once: the same path and text give the same facts, a changed text gives new ones", () => {
    const text = `import "./b.mjs";\nexport const x = 1;`;
    const first = moduleFacts("scripts/memo.mjs", text);
    expect(moduleFacts("scripts/memo.mjs", text)).toBe(first);
    const changed = moduleFacts("scripts/memo.mjs", `import "./c.mjs";`);
    expect(changed).not.toBe(first);
    expect(changed.loads).toEqual(["./c.mjs"]);
    expect(moduleFacts("scripts/memo.mjs", `import "./c.mjs";`)).toBe(changed);
  });

  it("reads the script blocks of a component", () => {
    const facts = moduleFacts(
      "apps/web/src/A.vue",
      `<template><i/></template>\n<script setup lang="ts">\nimport "../../../scripts/entry.mjs";\n</script>`,
    );
    expect(facts.loads).toEqual(["../../../scripts/entry.mjs"]);
  });
});
