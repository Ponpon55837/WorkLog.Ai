// The product as this design leaves it: the start commit from Git, one or both patches of this folder, compiled in the
// system temp folder. The checkout is only read; it must have been built. A wrong version is the same compiled copy with
// one sentence of it put back or broken.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPOSITORY = join(HERE, "../../..");
export const START = "6132d54dc06164c3b3de9e9937503ad32c00eedb";
/** What each build of the product carries. */
export const BUILDS = {
  start: [],
  version: ["session-version.patch"],
  advance: ["session-version.patch", "session-version-advance.patch"],
};
const PACKAGES = ["shared", "project-policy", "schema", "core", "storage"];

function placed(target, make) {
  if (existsSync(target)) return target;
  mkdirSync(dirname(target), { recursive: true });
  const folder = mkdtempSync(`${target}-`);
  make(folder);
  try {
    renameSync(folder, target);
  } catch {
    rmSync(folder, { recursive: true, force: true });
  }
  return target;
}

function built(name) {
  const patches = BUILDS[name].map((file) => readFileSync(join(HERE, file)));
  const key = createHash("sha256").update([START, REPOSITORY, process.version, ...patches].join("\n")).digest("hex");
  return placed(join(tmpdir(), "p3-session-version", key.slice(0, 16)), (folder) => {
    const run = (command, args, options) => execFileSync(command, args, { cwd: folder, maxBuffer: 1 << 30, ...options });
    const paths = ["packages", "plugins", "scripts", "tests", "package.json", "tsconfig.base.json"];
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
    for (const name of ["core", "storage"]) run(process.execPath, [compiler, "-p", join("packages", name, "tsconfig.json")]);
  });
}

/** `edits` are `[file, from, to]`; each text must be in the compiled file exactly once. */
export async function product(name, edits = []) {
  const whole = built(name);
  const key = createHash("sha256").update(JSON.stringify(edits)).digest("hex").slice(0, 16);
  const folder = edits.length
    ? placed(`${whole}-${key}`, (copy) => {
        cpSync(whole, copy, { recursive: true, verbatimSymlinks: true });
        for (const [file, from, to] of edits) {
          const path = join(copy, "packages/storage/dist", file);
          const text = readFileSync(path, "utf8");
          if (text.split(from).length !== 2) throw new Error(`Expected once in ${file}: ${from}`);
          writeFileSync(path, text.replace(from, () => to));
        }
      })
    : whole;
  return import(pathToFileURL(join(folder, "packages/storage/dist/index.js")).href);
}
