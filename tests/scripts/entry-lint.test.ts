// The script path, `process.argv[1]`, is read nowhere but behind a line that says why (RT5-L2). The rule is on the value,
// not on one spelling of the comparison: each rewrite below is one the red team used to get past the first version.
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const eslint = new ESLint({ cwd: repositoryRoot });

async function messages(code: string, filePath = "scripts/synthetic-entry.mjs"): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: `${repositoryRoot}/${filePath}` });
  return (result?.messages ?? []).filter((m) => m.ruleId === "no-restricted-syntax").map((m) => m.message);
}

const REWRITES: Record<string, string> = {
  "the plain comparison": `if (process.argv[1] === import.meta.url) main();`,
  "import.meta.url kept in a variable": `const self = import.meta.url;\nif (process.argv[1] === self) main();`,
  "import.meta destructured": `const { url } = import.meta;\nif (process.argv[1] === url) main();`,
  "argv destructured from process": `const { argv } = process;\nif (argv[1]) main();`,
  "argv taken as an array pattern": `const [, script] = process.argv;\nif (script) main();`,
  "argv imported by name": `import { argv } from "node:process";\nif (argv[1]) main();`,
  "Object.is": `if (Object.is(process.argv[1], import.meta.url)) main();`,
  "optional chaining": `if (process.argv[1]?.endsWith("entry.mjs")) main();`,
  "argv.at(1)": `if (process.argv.at(1) === import.meta.url) main();`,
  "argv.slice(1)": `const [script] = process.argv.slice(1);\nif (script) main();`,
  "a bracket name": `if (process["argv"][1]) main();`,
  "argv copied, then indexed": `const copy = [...process.argv];\nif (copy[1]) main();`,
};

describe("the script path is not read outside a line that says why", () => {
  it.each(Object.entries(REWRITES))("flags %s", async (_name, code) => {
    expect((await messages(code)).length).toBeGreaterThan(0);
  });

  it("flags it in a test file and in a TypeScript file too", async () => {
    expect((await messages(`if (process.argv[1]) main();`, "tests/synthetic.test.ts")).length).toBeGreaterThan(0);
    expect((await messages(`if (process.argv[1]) main();`, "apps/server/src/synthetic.ts")).length).toBeGreaterThan(0);
  });

  it("lets a line through only when that line is exempted, with a reason", async () => {
    const exempt = `// eslint-disable-next-line no-restricted-syntax -- starts on any Node\nconst script = process.argv[1];`;
    expect(await messages(exempt)).toEqual([]);
    const otherLine = `// eslint-disable-next-line no-restricted-syntax -- starts on any Node\nconst a = 1;\nconst script = process.argv[1];`;
    expect((await messages(otherLine)).length).toBeGreaterThan(0);
  });

  it("does not flag the arguments after the script path, or the helper that asks Node", async () => {
    expect(await messages(`const [first] = process.argv.slice(2);\nconst has = process.argv.includes("--x");`)).toEqual(
      [],
    );
    expect(
      await messages(`import { isMainModule } from "./main-module.mjs";\nif (isMainModule(import.meta)) main();`),
    ).toEqual([]);
  });
});
