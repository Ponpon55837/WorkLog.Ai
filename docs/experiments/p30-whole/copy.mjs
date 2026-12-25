// The product with the whole of phase 3 in it: the starting commit from Git, `wired.patch` (the column, the shared page
// revision and the new fingerprint, from docs/experiments/p27-content-seq, carried to this start), compiled in the system
// temp folder, then the report rule put into the compiled files. The checkout is only read; it must have been built.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { applyEdits } from "./edits.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPOSITORY = join(HERE, "../../..");
export const START = "fa06c42e581a0d450e2b005762accfffce2521d6";

export function wiredFolder() {
  const parts = ["wired.patch", "feedback.mjs", "whole.mjs", "edits.mjs"].map((name) => readFileSync(join(HERE, name)));
  const key = createHash("sha256").update([START, REPOSITORY, process.version, ...parts].join("\n")).digest("hex");
  const target = join(tmpdir(), "p30-whole", key.slice(0, 16));
  if (existsSync(target)) return target;
  mkdirSync(dirname(target), { recursive: true });
  const folder = mkdtempSync(`${target}-`);
  const run = (command, args, options) => execFileSync(command, args, { cwd: folder, maxBuffer: 1 << 30, ...options });
  const paths = ["packages", "plugins", "scripts", "tests/fixtures", "package.json", "tsconfig.base.json"];
  run("tar", ["-x"], { input: run("git", ["-C", REPOSITORY, "archive", START, ...paths]) });
  run("git", ["apply", "-"], { input: parts[0] });
  symlinkSync(join(REPOSITORY, "node_modules"), join(folder, "node_modules"));
  for (const name of ["shared", "project-policy", "schema", "core", "storage"]) {
    const from = join(REPOSITORY, "packages", name);
    const options = { recursive: true, verbatimSymlinks: true };
    if (existsSync(join(from, "node_modules")))
      cpSync(join(from, "node_modules"), join(folder, "packages", name, "node_modules"), options);
    cpSync(join(from, "dist"), join(folder, "packages", name, "dist"), options);
  }
  const compiler = join(REPOSITORY, "node_modules/typescript/bin/tsc");
  for (const name of ["core", "storage"]) run(process.execPath, [compiler, "-p", join("packages", name, "tsconfig.json")]);
  const dist = join(folder, "packages/storage/dist");
  cpSync(join(HERE, "feedback.mjs"), join(dist, "p30-feedback.js"));
  cpSync(join(HERE, "whole.mjs"), join(dist, "p30-whole.js"));
  applyEdits(dist);
  try {
    renameSync(folder, target);
  } catch {
    rmSync(folder, { recursive: true, force: true });
  }
  return target;
}
export const wired = (file = "index.js") =>
  import(pathToFileURL(join(wiredFolder(), "packages/storage/dist", file)).href);
/** The product as it is at the start, from the checkout's own build. */
export const base = (file = "index.js") =>
  import(pathToFileURL(join(REPOSITORY, "packages/storage/dist", file)).href);
