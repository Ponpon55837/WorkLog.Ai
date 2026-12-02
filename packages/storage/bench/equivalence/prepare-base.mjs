import { execFileSync } from "node:child_process";
import console from "node:console";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

export const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const BUILD_PACKAGES = ["core", "project-policy", "shared", "schema", "storage"];
const READY_MARKER = ".equivalence-base-ready";

export function readBaseRef() {
  return JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "base-ref.json"), "utf8"));
}

function run(command, args, cwd) {
  try {
    return execFileSync(command, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    throw new Error(
      `${command} ${args.join(" ")} failed in ${cwd}:\n${error.stdout ?? ""}${error.stderr ?? error.message}`,
      {
        cause: error,
      },
    );
  }
}

function commitPresent(ref) {
  try {
    execFileSync("git", ["cat-file", "-e", `${ref}^{commit}`], { cwd: repositoryRoot, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Builds the base ref into node_modules/.cache/wi-base/<sha>/ (or returns WI_EQUIVALENCE_BASE_ROOT) and returns its path. */
export function prepareBase({ ref = readBaseRef().ref, log = () => {} } = {}) {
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
  if (existsSync(marker) && readFileSync(marker, "utf8").trim() === ref) return root;
  if (!commitPresent(ref)) {
    log(`fetching ${ref}`);
    run("git", ["fetch", "--depth=1", "origin", ref], repositoryRoot);
  }
  if (!commitPresent(ref)) throw new Error(`Base commit ${ref} is not available.`);
  if (!existsSync(root)) {
    log(`creating worktree ${root}`);
    run("git", ["worktree", "add", "--detach", root, ref], repositoryRoot);
  }
  log("installing dependencies");
  run("pnpm", ["install", "--frozen-lockfile", "--filter", "@work-intelligence/storage..."], root);
  for (const name of BUILD_PACKAGES) {
    log(`building ${name}`);
    run("pnpm", ["build"], join(root, "packages", name));
  }
  writeFileSync(marker, `${ref}\n`);
  return root;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const refArgument = process.argv.find((argument) => argument.startsWith("--ref="))?.slice("--ref=".length);
  console.log(prepareBase({ ref: refArgument, log: (message) => console.error(message) }));
}
