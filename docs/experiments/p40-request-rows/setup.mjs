// The product copy the scripts run: the starting commit plus `product.patch`, built outside the repository. Made once per
// patch (about 15 seconds) and kept in the system's temporary folder; the checkout itself is never changed.
// The patch names no migration number: the next free one is filled in here, so the copy claims none.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const BASE_COMMIT = "08266c76c53cb6ac4bc4d51221c9b667dc0d1022";
/** The product as it is: this checkout's build (`pnpm build` first). */
export const TODAY = resolve(process.env.WI_PRODUCT_ROOT ?? join(HERE, "../../.."));
const PATCH = join(HERE, "product.patch");
const VERSION_PLACEHOLDER = "__EXPERIMENT_VERSION__";
const MIGRATIONS = "packages/storage/src/schema-migrations.ts";

const packagesOf = (root) =>
  ["packages", "apps"].flatMap((group) => readdirSync(join(root, group)).map((name) => join(group, name)));

function compile(root, project) {
  return new Promise((done, failed) => {
    const compiler = join(TODAY, "node_modules/typescript/bin/tsc");
    const child = spawn(process.execPath, [compiler, "-p", project], { cwd: root, stdio: "inherit" });
    child.on("error", failed);
    child.on("exit", (code) => (code === 0 ? done() : failed(new Error(`tsc -p ${project} ended with ${code}`))));
  });
}

async function build(target) {
  if (!existsSync(join(TODAY, "packages/storage/dist/index.js"))) throw new Error("Run `pnpm build` first.");
  const root = mkdtempSync(`${target}-building-`);
  const archive = execFileSync(
    "git",
    ["archive", BASE_COMMIT, "packages", "apps", "scripts", "plugins", "package.json", "tsconfig.base.json"],
    { cwd: resolve(HERE, "../../.."), maxBuffer: 1 << 30 },
  );
  execFileSync("tar", ["x"], { cwd: root, input: archive });
  execFileSync("git", ["apply", PATCH], { cwd: root });
  const source = readFileSync(join(root, MIGRATIONS), "utf8");
  const versions = [...source.matchAll(/^ {4}version: (\d+),$/gm)].map(([, version]) => Number(version));
  writeFileSync(join(root, MIGRATIONS), source.replace(VERSION_PLACEHOLDER, String(Math.max(...versions) + 1)));
  symlinkSync(join(TODAY, "node_modules"), join(root, "node_modules"));
  for (const name of packagesOf(root)) {
    for (const made of ["node_modules", "dist"]) {
      const from = join(TODAY, name, made);
      if (existsSync(from)) cpSync(from, join(root, name, made), { recursive: true, verbatimSymlinks: true });
    }
  }
  for (const name of ["packages/core", "packages/schema", "packages/storage"]) await compile(root, name);
  await Promise.all(["apps/mcp", "apps/server"].map((name) => compile(root, name)));
  try {
    renameSync(root, target);
  } catch (error) {
    // Another script made the same copy first.
    rmSync(root, { recursive: true, force: true });
    if (!existsSync(target)) throw error;
  }
}

/** The folder of the built copy with request rows; run-mutants.mjs names a changed one in P40_PRODUCT. */
export async function patchedProduct() {
  if (process.env.P40_PRODUCT) return process.env.P40_PRODUCT;
  const key = createHash("sha256").update(BASE_COMMIT).update(readFileSync(PATCH)).update(TODAY).digest("hex");
  const target = join(tmpdir(), `wi-p40-request-rows-${key.slice(0, 12)}`);
  if (!existsSync(target)) await build(target);
  return target;
}

/** A second copy whose built `file` has `from` replaced by `to`; `from` must be there exactly once. */
export function mutatedProduct(root, folder, { file, from, to }) {
  const target = join(folder, "product");
  mkdirSync(join(target, "apps"), { recursive: true });
  symlinkSync(join(TODAY, "node_modules"), join(target, "node_modules"));
  for (const part of ["package.json", "plugins", "scripts"]) symlinkSync(join(root, part), join(target, part));
  const sources = (path) => !/[\\/](src|bench|web|desktop)$/.test(path);
  for (const part of ["packages", "apps/mcp", "apps/server"])
    cpSync(join(root, part), join(target, part), { recursive: true, verbatimSymlinks: true, filter: sources });
  const path = join(target, file);
  const text = readFileSync(path, "utf8");
  if (text.split(from).length !== 2) throw new Error(`${file} does not hold once: ${from}`);
  writeFileSync(path, text.replace(from, () => to));
  return target;
}
