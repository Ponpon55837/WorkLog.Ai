import { execFileSync } from "node:child_process";
import console from "node:console";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../../../scripts/main-module.mjs";

export const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const BUILD_PACKAGES = ["core", "project-policy", "shared", "schema", "storage"];
const READY_MARKER = ".equivalence-base-ready";
const FULL_MARKER = ".equivalence-base-full-ready";

export function readBaseRef() {
  return JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "base-ref.json"), "utf8"));
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {string} cwd
 * @returns {string}
 */
function run(command, args, cwd) {
  try {
    return execFileSync(command, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    const failed = /** @type {Error & { stdout?: string, stderr?: string }} */ (error);
    throw new Error(
      `${command} ${args.join(" ")} failed in ${cwd}:\n${failed.stdout ?? ""}${failed.stderr ?? failed.message}`,
      {
        cause: error,
      },
    );
  }
}

/** @param {string} ref */
function commitPresent(ref) {
  try {
    execFileSync("git", ["cat-file", "-e", `${ref}^{commit}`], { cwd: repositoryRoot, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Builds the base ref into node_modules/.cache/wi-base/<sha>/ (or returns WI_EQUIVALENCE_BASE_ROOT) and returns its path. */
/**
 * `full` also installs and builds the whole workspace (server, web) for browser reproductions.
 * @param {{ ref?: string, log?: (message: string) => void, full?: boolean }} [options]
 * @returns {string}
 */
export function prepareBase({ ref = readBaseRef().ref, log = () => {}, full = false } = {}) {
  const override = process.env.WI_EQUIVALENCE_BASE_ROOT?.trim();
  if (override) {
    const root = resolve(override);
    if (!existsSync(join(root, "packages", "storage", "dist", "index.js")))
      throw new Error(
        "WI_EQUIVALENCE_BASE_ROOT does not hold a built checkout (packages/storage/dist/index.js is missing).",
      );
    return root;
  }
  const root = join(repositoryRoot, "node_modules", ".cache", "wi-base", ref);
  const marker = join(root, READY_MARKER);
  const fullMarker = join(root, FULL_MARKER);
  const storageReady = existsSync(marker) && readFileSync(marker, "utf8").trim() === ref;
  const fullReady = existsSync(fullMarker) && readFileSync(fullMarker, "utf8").trim() === ref;
  if (storageReady && (!full || fullReady)) return root;
  if (!commitPresent(ref)) {
    log(`fetching ${ref}`);
    run("git", ["fetch", "--depth=1", "origin", ref], repositoryRoot);
  }
  if (!commitPresent(ref)) throw new Error(`Base commit ${ref} is not available.`);
  if (!existsSync(root)) {
    log(`creating worktree ${root}`);
    run("git", ["worktree", "add", "--detach", root, ref], repositoryRoot);
  }
  if (!storageReady) {
    log("installing dependencies");
    run("pnpm", ["install", "--frozen-lockfile", "--filter", "@work-intelligence/storage..."], root);
    for (const name of BUILD_PACKAGES) {
      log(`building ${name}`);
      run("pnpm", ["build"], join(root, "packages", name));
    }
    writeFileSync(marker, `${ref}\n`);
  }
  if (full) {
    log("installing and building the whole workspace");
    run("pnpm", ["install", "--frozen-lockfile"], root);
    run("pnpm", ["build"], root);
    writeFileSync(fullMarker, `${ref}\n`);
  }
  return root;
}

if (isMainModule(import.meta)) {
  const refArgument = process.argv
    .slice(2)
    .find((argument) => argument.startsWith("--ref="))
    ?.slice("--ref=".length);
  console.log(prepareBase({ ref: refArgument, log: (message) => console.error(message) }));
}
