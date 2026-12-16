// The script path, `process.argv[1]`, is read by nobody but the files in a closed table (RT5-L2, RT6-L3, RT6-L4, RT7-L1).
// `worklog/script-path` is a whitelist: a spelling the rule does not know is refused. The rewrites below are the ones
// the red team used to get past the blacklist that came before it, and then past the first whitelist. A lint is a help, not a proof; what makes an entry run
// behind a symlink is its structure and tests/scripts/entry-through-symlink.test.ts.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";
import configuration, { lintedExtensions, scriptPathReaders } from "../../eslint.config.js";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const eslint = new ESLint({ cwd: repositoryRoot });
const RULE = "worklog/script-path";

async function hits(code: string, filePath = "scripts/synthetic-entry.mjs"): Promise<number> {
  const [result] = await eslint.lintText(code, { filePath: `${repositoryRoot}/${filePath}` });
  const fatal = (result?.messages ?? []).filter((m) => m.fatal);
  expect(fatal).toEqual([]);
  return (result?.messages ?? []).filter((m) => m.ruleId === RULE).length;
}

const REWRITES: Record<string, string> = {
  "the plain comparison": `if (process.argv[1] === import.meta.url) main();`,
  "import.meta.url kept in a variable": `const self = import.meta.url;\nif (process.argv[1] === self) main();`,
  "import.meta destructured": `const { url } = import.meta;\nif (process.argv[1] === url) main();`,
  "argv destructured from process": `const { argv } = process;\nif (argv[1]) main();`,
  "argv taken as an array pattern": `const [, script] = process.argv;\nif (script) main();`,
  "argv imported by name": `import { argv } from "node:process";\nif (argv[1]) main();`,
  "argv imported by name and renamed": `import { argv as a } from "process";\nif (a[1]) main();`,
  "Object.is": `if (Object.is(process.argv[1], import.meta.url)) main();`,
  "optional chaining": `if (process.argv[1]?.endsWith("entry.mjs")) main();`,
  "optional chaining all the way": `if (process?.argv?.[1]) main();`,
  "argv.at(1)": `if (process.argv.at(1) === import.meta.url) main();`,
  "argv.slice(1)": `const [script] = process.argv.slice(1);\nif (script) main();`,
  "argv.slice(1, 2)": `if (process.argv.slice(1, 2)[0]) main();`,
  "argv.slice(0)": `const [, s] = process.argv.slice(0);\nif (s) main();`,
  "argv.slice(-n)": `const [s] = process.argv.slice(-process.argv.length + 1);\nif (s) main();`,
  "a bracket name": `if (process["argv"][1]) main();`,
  "a string index": `if (process.argv["1"]) main();`,
  "a computed index": `const i = 1;\nif (process.argv[i]) main();`,
  "an index sum": `if (process.argv[0 + 1]) main();`,
  "argv copied, then indexed": `const copy = [...process.argv];\nif (copy[1]) main();`,
  "Array.from": `const a = Array.from(process.argv);\nif (a[1]) main();`,
  concat: `const a = process.argv.concat();\nif (a[1]) main();`,
  "find with the index": `if (process.argv.find((_, i) => i === 1)) main();`,
  "for...of with a counter": `let n = 0;\nfor (const s of process.argv) { if (n++ === 1 && s) main(); }`,
  "entries()": `const m = new Map(process.argv.entries());\nif (m.get(1)) main();`,
  "argv passed to a function": `function f(a) { return a[1]; }\nif (f(process.argv)) main();`,
  "argv returned from a function": `function g() { return process.argv; }\nif (g()[1]) main();`,
  "argv in a conditional": `const a = true ? process.argv : [];\nif (a[1]) main();`,
  "argv in ||": `const a = process.argv || [];\nif (a[1]) main();`,
  structuredClone: `const a = structuredClone(process.argv);\nif (a[1]) main();`,
  "Reflect.get": `if (Reflect.get(process.argv, 1)) main();`,
  "globalThis.process": `if (globalThis.process.argv[1] === import.meta.url) main();`,
  "process in a variable": `const p = process;\nif (p.argv[1]) main();`,
  "a default import under another name": `import proc from "node:process";\nif (proc.argv[1]) main();`,
  "the namespace import": `import * as proc from "node:process";\nif (proc.argv[1]) main();`,
  "the default of the namespace import": `import * as proc from "node:process";\nif (proc.default.argv[1]) main();`,
  "a dynamic import of node:process": `const proc = (await import("node:process")).default;\nif (proc.argv[1]) main();`,
  "require of node:process": `if (require("node:process").argv[1]) main();`,
  "createRequire of node:process": `import { createRequire } from "node:module";\nif (createRequire(import.meta.url)("node:process").argv[1]) main();`,
  "a quoted key in a destructuring": `const { "argv": a } = process;\nif (a[1]) main();`,
  "a renamed key in a destructuring": `const { argv: [, s] } = process;\nif (s) main();`,
  "Object.assign of process": `const o = Object.assign({}, process);\nif (o.argv[1]) main();`,
  "find by value": `if (process.argv.find((a) => a === import.meta.filename)) main();`,
  "find by value, a suffix": `if (process.argv.find((a) => a.endsWith("entry.mjs"))) main();`,
  findLast: `if (process.argv.findLast((a) => a.endsWith(".mjs"))) main();`,
  "find with the index in arguments": `if (process.argv.find(function () { return arguments[1] === 1; })) main();`,
  "find with an outer counter": `let i = 0;\nif (process.argv.find(() => i++ === 1)) main();`,
  "find with a rest parameter": `if (process.argv.find((...a) => a[1] === 1)) main();`,
  some: `if (process.argv.some((a) => a === import.meta.filename)) main();`,
  indexOf: `if (process.argv.indexOf(import.meta.filename) === 1) main();`,
  filter: `const [script] = process.argv.filter((a) => a.endsWith(".mjs"));\nif (script) main();`,
  map: `const [, script] = process.argv.map((a) => a);\nif (script) main();`,
  forEach: `process.argv.forEach((a, i) => { if (i === 1 && a) main(); });`,
  "includes of a value that is not a literal": `if (process.argv.includes(import.meta.filename)) main();`,
  "includes of a number": `if (process.argv.includes(1)) main();`,
  "slice(1) with a second argument": `if (process.argv.slice(1, 3)[0]) main();`,
  "process in an array pattern": `const [p] = [process];\nif (p.argv[1]) main();`,
  "a class field that holds process": `class A { p = process; }\nif (new A().p.argv[1]) main();`,
  "Map of process": `const m = new Map([["p", process]]);\nif (m.get("p").argv[1]) main();`,
  "process.getBuiltinModule": `if (process.getBuiltinModule("process").argv[1]) main();`,
  "Reflect.get of globalThis": `if (Reflect.get(globalThis, "process").argv[1]) main();`,
  "globalThis in a variable": `const g = globalThis;\nif (g.process.argv[1]) main();`,
  "process destructured from globalThis": `const { process: p } = globalThis;\nif (p.argv[1]) main();`,
  "a descriptor of globalThis.process": `if (Object.getOwnPropertyDescriptor(globalThis, "process").value.argv[1]) main();`,
  "globalThis passed to a function": `function f(g) { return g.process; }\nif (f(globalThis).argv[1]) main();`,
  "globalThis.globalThis.process": `if (globalThis.globalThis.process.argv[1]) main();`,
  "global.process": `if (global.process.argv[1]) main();`,
  "globalThis with a computed key": `const k = "process";\nif (globalThis[k].argv[1]) main();`,
  "process.mainModule": `if (process.mainModule?.filename === import.meta.url) main();`,
  "a computed property of process": `const k = "argv";\nif (process[k][1]) main();`,
};

const ALLOWED: Record<string, string> = {
  "the arguments after the script path": `const [first, second] = process.argv.slice(2);\nconst third = process.argv[3];`,
  "a flag lookup": `const has = process.argv.includes("--x");\nconst length = process.argv.length;`,
  "a value lookup in the arguments after the script path": `const flag = process.argv.slice(2).find((argument) => argument.startsWith("--x="));`,
  "writing argv": `process.argv = ["node", "entry", "--x"];`,
  "other properties of process": `const { platform, env } = process;\nconst root = process.cwd() + process.execPath + process.env.HOME;`,
  "process passed on or defaulted": `function f(host = process) { return host; }\nf(process);\nvi.spyOn(process, "kill");`,
  "a literal key of an object helper": `Object.defineProperty(process, "platform", { value: "win32" });`,
  "typeof process": `const available = typeof process !== "undefined";`,
  "a cast before a property": `(process as { noAsar?: boolean }).noAsar = true;`,
  "a cast global object read by name": `(globalThis as { flag?: boolean }).flag = true;\nconst Original = (globalThis as { Date: unknown }).Date;`,
  "the helper that asks Node": `import { isMainModule } from "./main-module.mjs";\nif (isMainModule(import.meta)) main();`,
  "the global object read by name": `const timer = globalThis.setTimeout;\nglobalThis.flag = typeof globalThis;\nconst { setImmediate } = globalThis;`,
  "a Symbol key on the global object": `const KEY = Symbol.for("x");\nconst state = globalThis[KEY];\nglobalThis[Symbol("y")] = 1;`,
  "a literal key of an object helper on the global object": `Object.defineProperty(globalThis, "__hook", { value: 1 });`,
  "a variable that is not process": `function f(process) { return process.argv[1]; }`,
};

describe("the script path is read nowhere outside the closed table", () => {
  it.each(Object.entries(REWRITES))("refuses %s", async (_name, code) => {
    expect(await hits(code)).toBeGreaterThan(0);
  });

  it("refuses them in a test file and in a TypeScript file too", async () => {
    expect(await hits(`if (process.argv[1]) main();`, "tests/synthetic.test.ts")).toBeGreaterThan(0);
    expect(await hits(`if (process.argv[1]) main();`, "apps/server/src/synthetic.ts")).toBeGreaterThan(0);
    expect(await hits(`if (process.argv[1]) main();`, "packages/storage/src/synthetic.ts")).toBeGreaterThan(0);
    // A cast changes the type, not the value: the global object under a cast is still the global object.
    const cast = `if ((globalThis as { process: typeof process }).process.argv[1]) main();`;
    expect(await hits(cast, "apps/server/src/synthetic.ts")).toBeGreaterThan(0);
    expect(await hits(`const g = globalThis as object;\nvoid g;`, "apps/server/src/synthetic.ts")).toBeGreaterThan(0);
  });

  // RT7-L3: the rule and the scan read one list of extensions (eslint.config.js), so a file ESLint lints is a file they cover.
  it.each(lintedExtensions)(
    "refuses the script path in a .%s file, in the file's own module system",
    async (extension) => {
      const path = `scripts/synthetic-entry.${extension}`;
      expect(await hits(`if (process.argv[1]) main();`, path)).toBeGreaterThan(0);
      expect(await hits(`if (globalThis.process.argv[1]) main();`, path)).toBeGreaterThan(0);
      if (extension === "cjs")
        expect(await hits(`if (require("node:process").argv[1]) main();`, path)).toBeGreaterThan(0);
      expect(await hits(`const [first] = process.argv.slice(2);\nvoid first;`, path)).toBe(0);
    },
  );

  it.each(Object.entries(ALLOWED))("allows %s", async (name, code) => {
    // A TypeScript spelling needs the TypeScript parser; the rest is the same.
    const filePath = name.startsWith("a cast") ? "apps/server/src/synthetic.ts" : "scripts/synthetic-entry.mjs";
    expect(await hits(code, filePath)).toBe(0);
  });
});

describe("the closed table", () => {
  it("lists exactly the files that were decided, each with a reason", () => {
    expect(Object.keys(scriptPathReaders).sort()).toEqual([
      "apps/desktop/src/main/index.ts",
      "apps/desktop/src/main/legacy.ts",
      "apps/mcp/src/launcher.ts",
    ]);
    for (const reason of Object.values(scriptPathReaders)) expect(reason.length).toBeGreaterThan(40);
  });

  it("is the only place the rule is turned off", () => {
    const off = configuration.filter((block) => block.rules?.[RULE] === "off");
    expect(off).toHaveLength(1);
    expect(off[0]?.files).toEqual(Object.keys(scriptPathReaders));
    const on = configuration.filter((block) => block.rules?.[RULE] !== undefined && block.rules[RULE] !== "off");
    expect(on.map((block) => block.rules?.[RULE])).toEqual(["error"]);
  });

  it("really lets those files read argv whole, and no neighbour", async () => {
    for (const file of Object.keys(scriptPathReaders)) {
      const config = (await eslint.calculateConfigForFile(`${repositoryRoot}/${file}`)) as {
        rules?: Record<string, unknown>;
      };
      expect(config.rules?.[RULE]).toEqual([0]);
    }
    const neighbour = (await eslint.calculateConfigForFile(
      `${repositoryRoot}/apps/desktop/src/main/second-instance.ts`,
    )) as {
      rules?: Record<string, unknown>;
    };
    expect(neighbour.rules?.[RULE]).toEqual([2]);
  });
});

describe("no comment switches the rule off", () => {
  // The rule is off only where eslint.config.js says so. Any comment ESLint reads (`eslint-disable`, `eslint-enable`, the
  // `/* eslint rule: off */` configuration comment, in any spelling) can hide a hit, so the scan does not list the
  // spellings: it lints every tracked file that mentions `eslint` again with `allowInlineConfig: false`, which ignores
  // every such comment, and asserts that the rule has no hit. A hit that only a comment hides is then a failure, whatever
  // the comment looks like (RT7-L2). A comment is the only way to name ESLint in a file, so a file without the word
  // `eslint` cannot hide anything.
  const ignoringComments = new ESLint({ cwd: repositoryRoot, allowInlineConfig: false });

  async function hitsIgnoringComments(code: string, filePath = "scripts/synthetic-entry.mjs"): Promise<number> {
    const [result] = await ignoringComments.lintText(code, { filePath: `${repositoryRoot}/${filePath}` });
    return (result?.messages ?? []).filter((message) => message.ruleId === RULE).length;
  }

  async function mentioningEslint(): Promise<string[]> {
    const files = execFileSync(
      "git",
      ["ls-files", "-z", "--", ...lintedExtensions.map((extension) => `*.${extension}`)],
      {
        cwd: repositoryRoot,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    const mentioning = files
      .split("\0")
      .filter(Boolean)
      .filter((file) => readFileSync(`${repositoryRoot}/${file}`, "utf8").includes("eslint"));
    const kept: string[] = [];
    for (const file of mentioning)
      if (!(await ignoringComments.isPathIgnored(`${repositoryRoot}/${file}`))) kept.push(file);
    return kept;
  }

  it("hides no hit in any tracked file", async () => {
    const files = await mentioningEslint();
    expect(files.length).toBeGreaterThan(0);
    const results = await ignoringComments.lintFiles(files.map((file) => `${repositoryRoot}/${file}`));
    const offenders = results.flatMap((result) =>
      result.messages
        .filter((message) => message.ruleId === RULE)
        .map((message) => `${result.filePath.slice(repositoryRoot.length)}:${message.line}`),
    );
    expect(offenders).toEqual([]);
  });

  const COMMENTS: Record<string, string> = {
    "disable-next-line naming the rule": `// eslint-disable-next-line ${RULE} -- starts on any Node\n`,
    "disable-line naming the rule": `const script = process.argv[1]; // eslint-disable-line ${RULE}\n`,
    "a block disable naming the rule": `/* eslint-disable ${RULE} */\n`,
    "a block disable with no rule (every rule)": `/* eslint-disable */\n`,
    "a disable-next-line with no rule": `// eslint-disable-next-line\n`,
    "a configuration comment, off": `/* eslint ${RULE}: off */\n`,
    "a configuration comment, 0": `/* eslint ${RULE}: 0 */\n`,
    "a configuration comment, an array": `/* eslint ${RULE}: ["off"] */\n`,
    "a disable after an enable": `/* eslint-enable ${RULE} */\n/* eslint-disable ${RULE} */\n`,
  };

  it.each(Object.entries(COMMENTS))("%s: ESLint honours it, and the scan sees through it", async (_name, comment) => {
    const code = comment.includes("process.argv") ? comment : `${comment}const script = process.argv[1];\n`;
    expect(await hits(code)).toBe(0);
    expect(await hitsIgnoringComments(code)).toBeGreaterThan(0);
  });
});
