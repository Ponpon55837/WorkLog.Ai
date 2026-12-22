import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";

/*
 * One Git repository that holds several projects (#706 A4): `DevTools` (with an empty `.git` folder, which Git does not
 * take for a repository), `Assistant` and `DevDocs` (no `.git`), and `DevToolsX`, whose name starts like the first. Each
 * has one committed file. The repository's own folder has a name nothing else has, so an answer that carries its path
 * is found by the name alone.
 */
export const PARENT_FOLDER = "mono-parent-7f3a";
export const SUBPROJECTS = ["DevTools", "Assistant", "DevDocs"] as const;
export type Subproject = (typeof SUBPROJECTS)[number];

/** A test's own Git: no inherited `GIT_*`, a fictional author, no signature. */
export function git(cwd: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  const identity = [
    "-c",
    "user.name=Fictional",
    "-c",
    "user.email=fictional@example.invalid",
    "-c",
    "commit.gpgsign=false",
  ];
  return execFileSync("git", ["-C", cwd, ...identity, ...args], {
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export interface Monorepo {
  /** The folder to delete: it holds the repository, and a test puts what must be outside the repository here. */
  readonly directory: string;
  /** The repository, as the disk writes it. */
  readonly top: string;
  readonly head: string;
  /** The root a project is registered with (and the form the product stores). */
  root(folder: string): string;
}

export function createMonorepo(): Monorepo {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-monorepo-")));
  const top = join(directory, PARENT_FOLDER);
  mkdirSync(top);
  git(top, "init", "-q", "-b", "main");
  for (const folder of [...SUBPROJECTS, "DevToolsX"]) {
    mkdirSync(join(top, folder));
    writeFileSync(join(top, folder, "a.txt"), `${folder} first\n`.repeat(20));
  }
  git(top, "add", ".");
  git(top, "commit", "-q", "-m", "first");
  mkdirSync(join(top, "DevTools", ".git"));
  return {
    directory,
    top,
    head: git(top, "rev-parse", "HEAD"),
    root: (folder) => canonicalizeProjectRoot(join(top, folder)),
  };
}

/**
 * Whether two paths name one folder: the folder the file system reports is compared, not the text (`realpathSync.native`,
 * the identity `checkout-location.ts` compares by). On Windows a registered root is lower-cased while a resolved path
 * keeps the disk's casing, and a case-sensitive directory holds `A` and `a` as two folders, so no case is folded here.
 * A path that does not exist throws.
 */
export const sameFolder = (actual: string, expected: string): boolean =>
  realpathSync.native(actual) === realpathSync.native(expected);
