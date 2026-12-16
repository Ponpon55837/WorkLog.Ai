// A file that runs its work when it is loaded must never be imported: the import would run it inside the importer
// (RT5-L2/L3, RT6-L2, RT7-L4). The set is a formula over the file itself, not a list and not a guess about its text:
//   runs on load = a script that exports nothing and has no isMainModule / import.meta.main guard.
// Such a file has no "was I started?" question to answer, so whatever it contains runs whenever it is loaded. The
// invariant is that this set has no importer. The thin entries (a file with its library beside it as X-core) are the
// designed members of the set; dashboard.mjs, launch.mjs, wal-peer.mjs and the like are members too (RT8-L1: the earlier
// rule asked for a top-level call matched by a regex and a manifest that names the file, and missed those that are
// started by a workflow, by another script, or by a call that is not at the start of a line).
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

const EXPORTS_SOMETHING = /^export\s/m;
/** The guard that makes a file answer "was I started?": the only way a file that runs work may also be imported. */
const GUARDED = /isMainModule\(|import\.meta\.main/;
/** The scripts that are not tests, not type declarations, and not documentation experiments. */
const SCRIPT = /^(?!tests\/|docs\/|.*\/tests\/).*\.(?:mjs|js|ts)$/;

/** The file without its comments: a comment that names `import.meta.main` (bootstrap.mjs explains why it has none) is no guard. */
const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const withoutExtension = (path: string): string => path.replace(/\.(?:mjs|js|ts)$/, "");

/** The thin entries: every tracked file whose `<name>-core` sits next to it. */
const thinEntries = tracked.filter((file) => {
  const stem = withoutExtension(file);
  return !stem.endsWith("-core") && tracked.some((other) => withoutExtension(other) === `${stem}-core`);
});

/** Runs on load: a script that exports nothing and has no guard. `.vue` components are not scripts: they are imported by design. */
const runOnLoad = tracked.filter((file) => {
  if (!SCRIPT.test(file) || /\.d\.m?ts$/.test(file)) return false;
  const text = withoutComments(readFileSync(resolve(repositoryRoot, file), "utf8"));
  return !EXPORTS_SOMETHING.test(text) && !GUARDED.test(text);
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
      const code = withoutComments(readFileSync(resolve(repositoryRoot, entry), "utf8"));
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
    // A file that exports something is a library: importing it is its use. A guarded file answers "was I started?".
    expect(runOnLoad).not.toContain("scripts/main-module.mjs");
    expect(runOnLoad).not.toContain("packages/storage/bench/equivalence/run.mjs");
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

  it("are imported by no file: the entries the earlier rule did not see are scanned too", () => {
    const entries = new Set(runOnLoad.map((entry) => resolve(repositoryRoot, withoutExtension(entry))));
    for (const [importer, text] of [
      ["packages/storage/bench/other.mjs", `import "./lib/wal-peer.mjs";`],
      ["packages/storage/bench/other.mjs", `await import("./worker-cold-start.bench.mjs");`],
      ["scripts/other.mjs", `import "./service-runner.mjs";`],
      ["scripts/other.mjs", `const launch = () => import("./mcpb-launch.mjs");`],
    ] as const) {
      const targets = [...text.matchAll(SPECIFIER)].map((match) =>
        resolve(dirname(resolve(repositoryRoot, importer)), withoutExtension(match.groups?.specifier ?? "")),
      );
      expect(
        targets.some((target) => entries.has(target)),
        text,
      ).toBe(true);
    }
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
