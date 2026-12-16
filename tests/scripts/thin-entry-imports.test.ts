// A file that runs its work when it is loaded must never be loaded by a library: the load would run it inside the importer
// (RT5-L2/L3, RT6-L2, RT7-L4). The set is a formula over the syntax tree of the file itself, not a list and not a guess about its text:
//   runs on load = a script ∧ ¬export.
// Such a file exports nothing, so nothing can use it but by running it, and whatever it contains runs whenever it is loaded.
// A file that carries an isMainModule / import.meta.main guard is a library with a main, so the formula holds only if
//   guarded ⇒ exports
// for every script, and that is asserted on the data (a guarded script that exports nothing is listed, and the list must be empty).
// The invariant, over every load edge a→b (static import or re-export, import(), require(), createRequire, a package name of the
// workspace, and a literal path built by new URL(…, import.meta.url) or pathToFileURL(…) inside one of them; dist/X.js is src/X.ts):
//   b runs on load ⇒ a runs on load, for every load that runs while a is loaded: written at the top level, or in a function the
//   top level reaches (calls by name, calls where it is written, hands over as an argument; breadth-first over the file's own
//   call graph). A function nothing reaches runs when it is called, which is a use, not a side effect of loading a; the branch
//   of a guard runs when the file is started, not when it is loaded.
//   A library's load at load time whose target is not a literal may be any entry, so it fails closed: only an entry may make one.
// An entry may start an entry at its top level (scripts/start.mjs → apps/server/dist/index.js); a library may load one only
// inside a function that runs when it is called (standalone-cli.ts → apps/mcp/dist/index.js, in the handler of the mcp command).
// There is no exception list. The thin entries (a file with its library beside it as X-core) are the designed members of the set.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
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

const NOT_A_LITERAL = "(a target that is not a literal)";
const describeEdge = (edge: LoadEdge): string => `${edge.from} -> ${edge.to ?? NOT_A_LITERAL}`;

/** A synthetic repository: the files given, judged by the same formula as the real one. */
const violationsIn = (files: Record<string, string>): string[] =>
  loadGraph(new Map(Object.entries(files)), (file) => /^(?:scripts|lib|apps|packages)\//.test(file)).violations.map(
    describeEdge,
  );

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

  it("are in the run-on-load set, with the scripts that call their main unconditionally or are started by name", () => {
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
    // A file that exports something is a library: importing it is its use, and a guarded file is one with a main.
    expect(runOnLoad).not.toContain("scripts/main-module.mjs");
    expect(runOnLoad).not.toContain("packages/storage/bench/equivalence/run.mjs");
  });

  it("hold the invariant the formula rests on: a script with a guard exports something", () => {
    expect(graph.guardedWithoutExport).toEqual([]);
  });

  it("are loaded at load time only by files that run on load: for every such edge a→b, b runs on load ⇒ a runs on load", () => {
    expect(graph.violations.map(describeEdge)).toEqual([]);
  });

  it("see the two designed entry-to-entry loads, by the URL and the path spellings, and judge them legal", () => {
    const find = (from: string, to: string) => graph.edges.find((edge) => edge.from === from && edge.to === to);
    // In a function body: runs when the command is called. At the top level of an entry: the entry starts the entry.
    expect(find("apps/server/src/standalone-cli.ts", "apps/mcp/src/index.ts")?.atLoad).toBe(false);
    expect(find("scripts/start.mjs", "apps/server/src/index.ts")?.atLoad).toBe(true);
    expect(runOnLoad).toContain("apps/mcp/src/index.ts");
    expect(runOnLoad).toContain("apps/server/src/index.ts");
    expect(runOnLoad).toContain("scripts/start.mjs");
    expect(runOnLoad).not.toContain("apps/server/src/standalone-cli.ts");
  });
});

describe("the load invariant", () => {
  const entry = { "scripts/entry.mjs": `console.log("started");\n` };
  /** The same dynamic load as a top-level statement (`atLoad`) and inside a function body (runs when called). */
  const dynamicLoads: Array<[string, string, string]> = [
    ["import() of a literal", "", `import("../scripts/entry.mjs")`],
    ["require()", "", `require("../scripts/entry.mjs")`],
    [
      "a createRequire function",
      `import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);\n`,
      `load("../scripts/entry.mjs")`,
    ],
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
    expect(violationsIn({ ...entry, "lib/library.ts": library })).toEqual(["lib/library.ts -> scripts/entry.mjs"]);
  });

  it.each(dynamicLoads)("accepts a library that loads an entry by %s inside a function", (_name, setup, load) => {
    for (const body of [
      `export const x = () => ${load};`,
      `export async function x() { return ${load}; }`,
      `export const o = { async m() { return ${load}; } };`,
      `export class C { constructor() { void ${load}; } get g() { return ${load}; } }`,
      `export const f = function () { return ${load}; };`,
    ])
      expect(violationsIn({ ...entry, "lib/library.ts": `${setup}${body}` }), body).toEqual([]);
  });

  // RT10-L1: "at load" is what the top level reaches, not "not written inside a function". The same dynamic loads, written in
  // a function that runs while the file is loaded: all are violations.
  const runsAtLoad: Array<[string, (load: string) => string]> = [
    ["an arrow function called where it is written", (load) => `export const x = (() => ${load})();`],
    ["an async arrow function called where it is written", (load) => `export const x = await (async () => ${load})();`],
    ["a function expression called where it is written", (load) => `(function () { ${load}; })();`],
    ["a function expression called with .call", (load) => `(function () { ${load}; }).call(globalThis);`],
    [
      "a named function the top level calls",
      (load) => `function boot() { return ${load}; }\nexport const x = await boot();`,
    ],
    [
      "a named function reached through another one",
      (load) => `const inner = () => ${load};\nfunction boot() { return inner(); }\nawait boot();`,
    ],
    [
      "a function the top level passes on (.then)",
      (load) => `export const x = await Promise.resolve().then(() => ${load});`,
    ],
    ["a function a test registers (it)", (load) => `it("loads it", async () => { await ${load}; });`],
    [
      "a function inside a callback (describe, it)",
      (load) => `describe("d", () => { it("i", () => { void ${load}; }); });`,
    ],
    [
      "the constructor of a class the top level creates",
      (load) => `class C { constructor() { void ${load}; } }\nexport const x = new C();`,
    ],
    ["a named function handed over by its name", (load) => `function boot() { return ${load}; }\nsetup(boot);`],
  ];

  it.each(
    dynamicLoads.flatMap(([loadName, setup, load]) =>
      runsAtLoad.map(
        ([shapeName, shape]) =>
          [`${loadName}, in ${shapeName}`, `export const library = 1;\n${setup}${shape(load)}`] as const,
      ),
    ),
  )("catches a library whose load runs at load: %s", (_name, library) => {
    expect(violationsIn({ ...entry, "lib/library.ts": library })).toEqual(["lib/library.ts -> scripts/entry.mjs"]);
  });

  // The other side, kept: a function nothing reaches at load time runs when it is called, and that is a use.
  it.each(dynamicLoads)("accepts a library whose %s sits in a function nothing calls at load", (_name, setup, load) => {
    for (const body of [
      `function boot() { return ${load}; }\nexport const run = boot;`,
      `const inner = () => ${load};\nexport function run() { return inner(); }`,
      `function unused() { return ${load}; }\nexport const x = 1;`,
      `const handler = () => ${load};\nexport const o = { handler };`,
      `export class C { run = () => ${load}; static make() { return new C(); } }`,
    ])
      expect(violationsIn({ ...entry, "lib/library.ts": `${setup}${body}` }), body).toEqual([]);
  });

  // RT10-L2: a load at load time whose target is not a literal may be any entry. Fail closed: only an entry may make one.
  const notLiteral: Array<[string, string, string]> = [
    ["import(name)", "", `import(name)`],
    ["import() of a template with a substitution", "", "import(`./${name}.mjs`)"],
    ["require(name)", "", `require(name)`],
    [
      "a createRequire function called with a name",
      `import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);\n`,
      `load(name)`,
    ],
    ["new URL(name, import.meta.url)", "", `import(new URL(name, import.meta.url).href)`],
    ["pathToFileURL(join(dir, name))", "", `import(pathToFileURL(join(directory, name)).href)`],
  ];

  it.each(notLiteral)("catches a library that loads %s at the top level", (_name, setup, load) => {
    expect(violationsIn({ ...entry, "lib/library.ts": `${setup}export const x = await ${load};` })).toEqual([
      `lib/library.ts -> ${NOT_A_LITERAL}`,
    ]);
  });

  it.each(notLiteral)("catches a library that loads %s in a function it calls at load", (_name, setup, load) => {
    expect(
      violationsIn({ ...entry, "lib/library.ts": `${setup}export const x = await (async () => ${load})();` }),
    ).toEqual([`lib/library.ts -> ${NOT_A_LITERAL}`]);
  });

  it.each(notLiteral)(
    "accepts %s in an entry, in a function nothing calls, and in the branch of the guard",
    (_name, setup, load) => {
      expect(violationsIn({ ...entry, "scripts/other.mjs": `${setup}await ${load};` })).toEqual([]);
      expect(violationsIn({ "lib/library.ts": `${setup}export const run = () => ${load};` })).toEqual([]);
      expect(
        violationsIn({ "lib/library.ts": `${setup}export const x = 1;\nif (import.meta.main) await ${load};` }),
      ).toEqual([]);
      expect(
        violationsIn({
          "lib/library.ts": `${setup}export const x = 1;\nif (isMainModule(import.meta)) { await ${load}; }`,
        }),
      ).toEqual([]);
    },
  );

  it("does not judge the non-literal load of a test or a fixture, which is a consumer, not a library; a literal load of an entry it does", () => {
    expect(violationsIn({ ...entry, "tests/a.test.ts": `export const x = await import(name);` })).toEqual([]);
    // A literal load of an entry is judged wherever it stands: a test that loads one runs it in the test's process.
    expect(violationsIn({ ...entry, "tests/a.test.ts": `import "../scripts/entry.mjs";` })).toEqual([
      "tests/a.test.ts -> scripts/entry.mjs",
    ]);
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
    expect(violationsIn({ ...manifests, "lib/library.ts": library })).toEqual([`lib/library.ts -> ${entryFile}`]);
  });

  it("takes a package that is not a workspace package, and a package that is not an entry, for no violation", () => {
    expect(
      violationsIn({
        ...manifests,
        "lib/library.ts": `import "typescript";\nimport "@work-intelligence/tool";\nimport("@work-intelligence/mcp");\nexport const x = () => import("@work-intelligence/mcp");`,
      }),
    ).toEqual(["lib/library.ts -> apps/mcp/src/index.ts"]);
  });

  it.each(["@work-intelligence/mcp", "@work-intelligence/server"])(
    "reads the real manifests: a library that loads %s is a violation, an entry may",
    (name) => {
      const withLibrary = (path: string, text: string) => loadGraph(new Map([...repository, [path, text]]), isScript);
      const library = withLibrary("lib-check/library.ts", `import "${name}";\nexport const x = 1;`).violations;
      expect(library.map((edge) => edge.from)).toEqual(["lib-check/library.ts"]);
      expect(library[0]?.to).toMatch(/^apps\/(?:mcp|server)\/src\/index\.ts$/);
      expect(withLibrary("lib-check/entry.mjs", `import "${name}";`).violations).toEqual([]);
    },
  );

  it("accepts an entry that starts an entry at its top level, and an entry that loads a library", () => {
    expect(
      violationsIn({
        ...entry,
        "scripts/start.mjs": `await import(new URL("./entry.mjs", import.meta.url).href);`,
        "scripts/main.mjs": `const { run } = await import("../lib/launched.mjs");\nrun();`,
        "lib/launched.mjs": `export const run = () => import(new URL("../scripts/entry.mjs", import.meta.url).href);`,
      }),
    ).toEqual([]);
  });

  it("does not take a load of something that is not an entry, or a type-only import, for a violation", () => {
    expect(
      violationsIn({
        ...entry,
        "lib/other.ts": `export const y = 2;`,
        "lib/library.ts": `import type { X } from "../scripts/entry.mjs";\nimport { y } from "./other.ts";\nexport const x = y;`,
      }),
    ).toEqual([]);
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

describe("the run-on-load formula is read from the syntax tree", () => {
  it("takes a mention of import.meta.main in a comment or a string for no guard", () => {
    expect(
      moduleFacts("scripts/a.mjs", `// guarded by import.meta.main in the real one\nconsole.log(1);`).guarded,
    ).toBe(false);
    expect(
      moduleFacts("scripts/a.mjs", `/* isMainModule(import.meta) */\nconsole.log("import.meta.main", 'isMainModule(');`)
        .guarded,
    ).toBe(false);
    expect(moduleFacts("scripts/a.mjs", "console.log(`isMainModule(import.meta)`);").guarded).toBe(false);
  });

  it("takes isMainModule(...) and import.meta.main as the guard of a library, not as a reason to leave the set", () => {
    expect(moduleFacts("scripts/a.mjs", `export const x = 1;\nif (import.meta.main) run();`).guarded).toBe(true);
    expect(moduleFacts("scripts/a.mjs", `export const x = 1;\nif (isMainModule(import.meta)) run();`).guarded).toBe(
      true,
    );
    const guarded = (files: Record<string, string>) =>
      loadGraph(new Map(Object.entries(files)), (file) => file.startsWith("scripts/"));
    // A guarded library is not in the set; a guard on a file that exports nothing breaks the invariant and is listed.
    const library = guarded({ "scripts/a.mjs": `export const x = 1;\nif (import.meta.main) run();` });
    expect(library.runOnLoad).toEqual([]);
    expect(library.guardedWithoutExport).toEqual([]);
    const script = guarded({ "scripts/a.mjs": `if (import.meta.main) run();` });
    expect(script.runOnLoad).toEqual(["scripts/a.mjs"]);
    expect(script.guardedWithoutExport).toEqual(["scripts/a.mjs"]);
  });

  it("is not disturbed by a trailing comment, or by a glob string that holds /* and */", () => {
    expect(moduleFacts("scripts/a.mjs", `run(); // export const x = 1; isMainModule(import.meta)`)).toMatchObject({
      exportsSomething: false,
      guarded: false,
    });
    const swallowed = `const glob = "src/*";\nexport const x = 1;\nconst end = "*/dist";`;
    expect(moduleFacts("scripts/a.mjs", swallowed).exportsSomething).toBe(true);
    const hidden = `const glob = "src/*";\nif (import.meta.main) run();\nconst end = "*/dist";`;
    expect(moduleFacts("scripts/a.mjs", hidden).guarded).toBe(true);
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

  it("reads the script blocks of a component", () => {
    const facts = moduleFacts(
      "apps/web/src/A.vue",
      `<template><i/></template>\n<script setup lang="ts">\nimport "../../../scripts/entry.mjs";\n</script>`,
    );
    expect(facts.loads).toEqual([{ specifier: "../../../scripts/entry.mjs", atLoad: true }]);
  });
});
