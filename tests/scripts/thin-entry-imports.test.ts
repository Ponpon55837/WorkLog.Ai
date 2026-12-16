// A thin entry runs its process function when it is loaded, with no question about being started (RT5-L2/L3). So it may
// be run and never imported: an import would run the process inside the importer (RT6-L2). The set of thin entries is
// not a list kept by hand but a relation: X is a thin entry exactly when its library sits beside it as X-core.
// A script with no `-core` runs on load too when it calls its main unconditionally (dashboard.mjs, launch.mjs: RT7-L4).
// That set is a relation as well: a file that exports nothing, calls something at the top level, and is named by a
// manifest (a package.json script, a plugin or hook json) is a file somebody starts by name, and an import of it would
// start it inside the importer. The guard below covers both sets.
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

const MANIFESTS = execFileSync("git", ["ls-files", "-z", "--", "*.json"], {
  cwd: repositoryRoot,
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
})
  .split("\0")
  .filter((file) => file !== "" && !file.includes("/fixtures/") && !file.startsWith("tests/"))
  .map((file) => readFileSync(resolve(repositoryRoot, file), "utf8"))
  .join("\n");
const EXPORTS_SOMETHING = /^export\s/m;
/** A call at the top level, with nothing around it: `await main();`, `void run();`, `main();`. */
const CALLS_AT_TOP_LEVEL = /^(?:await |void )?[A-Za-z_][\w.]*\(/m;
/** The scripts that are not tests, not type declarations, and not documentation experiments. */
const SCRIPT = /^(?!tests\/|docs\/|.*\/tests\/).*\.(?:mjs|js|ts)$/;

const withoutExtension = (path: string): string => path.replace(/\.(?:mjs|js|ts)$/, "");

/** The thin entries: every tracked file whose `<name>-core` sits next to it. */
const thinEntries = tracked.filter((file) => {
  const stem = withoutExtension(file);
  return !stem.endsWith("-core") && tracked.some((other) => withoutExtension(other) === `${stem}-core`);
});

/** Unconditional scripts: they export nothing, call at the top level, and a manifest names them (by their last two path segments). */
const unconditionalScripts = tracked.filter((file) => {
  if (!SCRIPT.test(file) || /\.d\.m?ts$/.test(file) || thinEntries.includes(file)) return false;
  const text = readFileSync(resolve(repositoryRoot, file), "utf8");
  return (
    !EXPORTS_SOMETHING.test(text) &&
    CALLS_AT_TOP_LEVEL.test(text) &&
    MANIFESTS.includes(file.split("/").slice(-2).join("/"))
  );
});
const runOnLoad = [...thinEntries, ...unconditionalScripts];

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

  it("include the two scripts that call their main unconditionally, and not a library", () => {
    expect(unconditionalScripts).toEqual(
      expect.arrayContaining(["scripts/dashboard.mjs", "plugins/work-intelligence/scripts/launch.mjs"]),
    );
    // A file that exports something is a library: importing it is its use.
    expect(unconditionalScripts).not.toContain("scripts/main-module.mjs");
    expect(
      unconditionalScripts.every(
        (file) => !EXPORTS_SOMETHING.test(readFileSync(resolve(repositoryRoot, file), "utf8")),
      ),
    ).toBe(true);
  });

  it("are imported by no file in the repository, thin or not", () => {
    const entries = new Set(runOnLoad.map((entry) => resolve(repositoryRoot, withoutExtension(entry))));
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

  it("would be caught: dashboard.mjs imported from another script is found by the same scan", () => {
    const entries = new Set(runOnLoad.map((entry) => resolve(repositoryRoot, withoutExtension(entry))));
    for (const [importer, text] of [
      ["scripts/plugin-link.mjs", `import "./dashboard.mjs";`],
      ["scripts/anything.mjs", `await import("../plugins/work-intelligence/scripts/launch.mjs");`],
    ] as const) {
      const targets = [...text.matchAll(SPECIFIER)].map((match) =>
        resolve(dirname(resolve(repositoryRoot, importer)), withoutExtension(match.groups?.specifier ?? "")),
      );
      expect(
        targets.some((target) => entries.has(target)),
        importer,
      ).toBe(true);
    }
  });

  it("would be caught: a file that imports a thin entry is found by the same scan", () => {
    const text = `import { runDoctorProcess } from "./doctor.js";\nconst lazy = () => import("../src/cli.js");`;
    const specifiers = [...text.matchAll(SPECIFIER)].map((match) => match.groups?.specifier);
    expect(specifiers).toEqual(["./doctor.js", "../src/cli.js"]);
  });
});
