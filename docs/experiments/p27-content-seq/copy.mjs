// The copies of the product the experiment changes: the starting commit from Git plus patches of this folder, compiled
// in the system temp folder and reused while the patches stay the same. The checkout itself is only read; it must have
// been installed and built (`pnpm install`, `pnpm build`).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPOSITORY = join(HERE, "../../..");
export const START = "c4d4f67592f7651e9cb35985c856c95bd8d868d7";

/** `base` is the product as it is; every other one has the column, and at most one change on top (a `wrong-` one breaks it). */
export const VARIANTS = {
  base: [],
  column: ["column"],
  "pages-own": ["column", "pages-own"],
  "pages-shared": ["column", "pages-shared"],
  facts: ["column", "facts"],
  "wrong-pages-import": ["column", "pages-shared", "wrong-pages-import"],
};
const PACKAGES = ["shared", "project-policy", "schema", "core", "storage"];

/** The folder of one copy, made on first use. Two runners that make it at once each make their own; one is kept. */
export function copyOf(variant) {
  const patches = VARIANTS[variant].map((name) => readFileSync(join(HERE, `${name}.patch`)));
  const key = createHash("sha256").update([START, REPOSITORY, process.version, ...patches].join("\n"));
  const target = join(tmpdir(), "p27-content-seq", `${variant}-${key.digest("hex").slice(0, 16)}`);
  if (existsSync(target)) return target;
  mkdirSync(dirname(target), { recursive: true });
  const folder = mkdtempSync(`${target}-`);
  const run = (command, args, options) => execFileSync(command, args, { cwd: folder, maxBuffer: 1 << 30, ...options });
  const paths = ["packages", "plugins", "scripts", "tests/fixtures", "package.json", "tsconfig.base.json"];
  run("tar", ["-x"], { input: run("git", ["-C", REPOSITORY, "archive", START, ...paths]) });
  for (const patch of patches) run("git", ["apply", "-"], { input: patch });
  symlinkSync(join(REPOSITORY, "node_modules"), join(folder, "node_modules"));
  for (const name of PACKAGES) {
    const from = join(REPOSITORY, "packages", name);
    const options = { recursive: true, verbatimSymlinks: true };
    if (existsSync(join(from, "node_modules")))
      cpSync(join(from, "node_modules"), join(folder, "packages", name, "node_modules"), options);
    cpSync(join(from, "dist"), join(folder, "packages", name, "dist"), options);
  }
  const compiler = join(REPOSITORY, "node_modules/typescript/bin/tsc");
  if (patches.length > 0)
    for (const name of ["core", "storage"])
      run(process.execPath, [compiler, "-p", join("packages", name, "tsconfig.json"), "--noCheck"]);
  try {
    renameSync(folder, target);
  } catch {
    rmSync(folder, { recursive: true, force: true });
  }
  return target;
}

/** The copy this process works on: `P27_VARIANT`, or what the runner names. */
export const load = (variant, file = "index.js") =>
  import(pathToFileURL(join(copyOf(variant), "packages/storage/dist", file)).href);
