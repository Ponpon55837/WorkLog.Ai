// Bundles packages/agent-setup from the base commit, optionally with prototype.patch and one deliberately broken rule.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MUTANTS } from "./mutants.mjs";

export const BASE = "2f5c64f963bdede52e8a00074f71c10a40d1add1";
const here = dirname(fileURLToPath(import.meta.url));
const repository = resolve(here, "../../..");

export async function build(variant) {
  const root = mkdtempSync(join(tmpdir(), `setup-units-build-${variant}-`));
  // Taken here: the model replaces the functions of node:fs later.
  const remove = rmSync;
  process.on("exit", () => remove(root, { recursive: true, force: true }));
  const archive = execFileSync(
    "git",
    ["-C", repository, "archive", BASE, "packages/agent-setup/src", "plugins/work-intelligence/scripts"],
    { maxBuffer: 1 << 28 },
  );
  execFileSync("tar", ["-x", "-C", root], { input: archive });
  symlinkSync(join(repository, "packages/agent-setup/node_modules"), join(root, "packages/agent-setup/node_modules"));
  if (variant !== "baseline") {
    execFileSync("git", ["apply", join(here, "prototype.patch")], {
      cwd: root,
      env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(root) },
    });
  }
  if (variant !== "baseline" && variant !== "prototype") {
    const mutant = MUTANTS[variant];
    if (!mutant) throw new Error(`unknown variant ${variant}`);
    for (const [file, from, to] of mutant.edits) {
      const path = join(root, "packages/agent-setup/src", file);
      const text = readFileSync(path, "utf8");
      if (text.split(from).length !== 2)
        throw new Error(`${variant}: the text to break is not there exactly once in ${file}: ${from}`);
      writeFileSync(
        path,
        text.replace(from, () => to),
      );
    }
  }
  const require = createRequire(join(repository, "package.json"));
  const { build: bundle } = require("esbuild");
  const outfile = join(root, "out", "agent-setup.mjs");
  mkdirSync(dirname(outfile));
  await bundle({
    entryPoints: [join(root, "packages/agent-setup/src/index.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile,
    logLevel: "error",
  });
  return pathToFileURL(outfile).href;
}
