// A thin entry runs its process function when it is loaded, with no question about being started (RT5-L2/L3). So it may
// be run and never imported: an import would run the process inside the importer (RT6-L2). The set of thin entries is
// not a list kept by hand but a relation: X is a thin entry exactly when its library sits beside it as X-core.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const SOURCE = /\.(?:mjs|js|ts|vue)$/;
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'](?<specifier>\.{1,2}\/[^"']+)["']/g;

const tracked = execFileSync("git", ["ls-files", "-z"], {
  cwd: repositoryRoot,
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
})
  .split("\0")
  .filter((file) => SOURCE.test(file));

const withoutExtension = (path: string): string => path.replace(/\.(?:mjs|js|ts)$/, "");

/** The thin entries: every tracked file whose `<name>-core` sits next to it. */
const thinEntries = tracked.filter((file) => {
  const stem = withoutExtension(file);
  return !stem.endsWith("-core") && tracked.some((other) => withoutExtension(other) === `${stem}-core`);
});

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
      const code = readFileSync(resolve(repositoryRoot, entry), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      expect(code.length, entry).toBeLessThan(500);
      expect(code, entry).not.toMatch(/\bfunction\b|\bclass\b|=>|\bif\s*\(|\bfor\s*\(|\btry\b/);
    }
  });

  it("are imported by no file in the repository", () => {
    const entries = new Set(thinEntries.map((entry) => resolve(repositoryRoot, withoutExtension(entry))));
    const importers: string[] = [];
    for (const file of tracked) {
      const text = readFileSync(resolve(repositoryRoot, file), "utf8");
      for (const match of text.matchAll(SPECIFIER)) {
        const target = resolve(dirname(resolve(repositoryRoot, file)), withoutExtension(match.groups?.specifier ?? ""));
        if (entries.has(target)) importers.push(`${file} imports ${match.groups?.specifier}`);
      }
    }
    expect(importers).toEqual([]);
  });

  it("would be caught: a file that imports a thin entry is found by the same scan", () => {
    const text = `import { runDoctorProcess } from "./doctor.js";\nconst lazy = () => import("../src/cli.js");`;
    const specifiers = [...text.matchAll(SPECIFIER)].map((match) => match.groups?.specifier);
    expect(specifiers).toEqual(["./doctor.js", "../src/cli.js"]);
  });
});
