import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { locateFolder, type Standing } from "../../packages/storage/src/checkout-location.js";
import { observeGitChangedFileChanges } from "../../packages/storage/src/git-change-observation.js";
import {
  confirmedScope,
  gitScope,
  observeHead,
  witnessGitSync,
  type ConfirmedScope,
} from "../../packages/storage/src/git-witness.js";
import { observed } from "../helpers/git-scope.js";
import { gitSpawn, isPinnedCall, isWitnessCall, subcommandOf } from "../helpers/git-spawn.js";

vi.mock("node:child_process", async (importOriginal) =>
  (await import("../helpers/git-spawn.js")).withGitSpawn(await importOriginal()),
);

/*
 * The witness and the pin where ω is a folder inside the checkout C (S = relative(real(C), real(ω)) is not ""), the case
 * the grant of a parent checkout makes (#706 A4). Nothing here grants anything: the `Standing` is built by hand from
 * what `locateFolder(C)` found, which is what `locate` will do once C can differ from ω.
 *
 *   stand = real(ω)   top = real(C)   witness: -C ω … rev-parse W1 W2 W3 W4      (l4 = S + "/")
 *   admit ⟺ real(l1) = D ∧ real(l2) = top ∧ real(resolve(stand, l3)) = G ∧ real(resolve(top, l4)) = stand
 *   pin   = BASE ++ -C stand ++ --git-dir=D ++ --work-tree=top                    ceiling = dirname(top)
 */

const directories: string[] = [];

afterEach(() => {
  gitSpawn.reset();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const cleanEnvironment = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-C", cwd, "-c", "user.name=Fictional", "-c", "user.email=fictional@example.invalid", ...args],
    { encoding: "utf8", env: cleanEnvironment(), stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}

/** A repository with `DevTools`, `Assistant` and `DevToolsX` folders, one committed file each, all three then changed. */
function monorepo(): { top: string; sub: string } {
  const top = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-subtree-")));
  directories.push(top);
  git(top, "init", "-q", "-b", "main");
  git(top, "config", "commit.gpgsign", "false");
  for (const folder of ["DevTools", "Assistant", "DevToolsX"]) {
    mkdirSync(join(top, folder));
    writeFileSync(join(top, folder, "a.txt"), `${folder}\n`);
  }
  git(top, "add", ".");
  git(top, "commit", "-q", "-m", "first");
  for (const folder of ["DevTools", "Assistant", "DevToolsX"])
    writeFileSync(join(top, folder, "a.txt"), `${folder} 2\n`);
  return { top, sub: join(top, "DevTools") };
}

/** Where a request that names `sub` stands when the checkout is `top`: what `locate` will build once a grant names `top`. */
function standingIn(top: string, sub: string): Standing {
  return { root: sub, realRoot: realpathSync.native(sub), subtree: "DevTools", checkout: locateFolder(top) };
}

function scopeIn(top: string, sub: string): ConfirmedScope {
  const scope = confirmedScope(standingIn(top, sub));
  if (!scope) throw new Error("not confirmed");
  return scope;
}

const BASE = ["--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"];

describe("ω inside the checkout: the witness says where Git stands, and the pin stands there", () => {
  it("the scope stands in ω and works in C", () => {
    const { top, sub } = monorepo();
    const scope = scopeIn(top, sub);
    expect(scope).toMatchObject({ start: sub, stand: sub, top, ceiling: join(top, "..") });
  });

  it("HEAD: the witness is started in ω and prints the prefix, and the one pinned process stands in ω with C as the work tree", () => {
    const { top, sub } = monorepo();
    const head = git(top, "rev-parse", "HEAD");
    gitSpawn.reset();
    expect(observeHead(scopeIn(top, sub))).toEqual({ checkout: "main", commitSha: head, branch: "main" });
    expect(gitSpawn.calls.map(subcommandOf)).toEqual(["witness", "rev-parse"]);
    const [witness, pinned] = gitSpawn.calls;
    expect(isWitnessCall(witness!)).toBe(true);
    expect(witness!.args.slice(0, 12)).toEqual([
      ...BASE,
      "-C",
      sub,
      "rev-parse",
      "--absolute-git-dir",
      "--show-toplevel",
      "--git-common-dir",
      "--show-prefix",
    ]);
    expect(isPinnedCall(pinned!)).toBe(true);
    expect(pinned!.args.slice(0, 9)).toEqual([
      ...BASE,
      "-C",
      sub,
      `--git-dir=${join(top, ".git")}`,
      `--work-tree=${top}`,
    ]);
  });

  it("the paths are relative to ω, and a change beside ω is not read: pathspecs and `--relative` stand in ω", async () => {
    const { top, sub } = monorepo();
    writeFileSync(join(sub, "fresh.txt"), "new\n");
    writeFileSync(join(top, "Assistant", "fresh.txt"), "new\n");
    const seen = await observeGitChangedFileChanges({
      scope: scopeIn(top, sub),
      paths: ["a.txt", "fresh.txt", "../Assistant/a.txt"],
    });
    expect(seen?.changes).toEqual([
      { path: "a.txt", status: "modified" },
      { path: "fresh.txt", status: "added" },
    ]);
  });

  it("a rename inside ω is a rename, reported by the paths in ω", async () => {
    const { top, sub } = monorepo();
    writeFileSync(join(sub, "a.txt"), "DevTools\n"); // the committed text, so Git sees a pure rename
    git(top, "mv", "DevTools/a.txt", "DevTools/b.txt");
    const seen = await observeGitChangedFileChanges({ scope: scopeIn(top, sub), paths: ["a.txt", "b.txt"] });
    expect(seen?.changes).toEqual([{ path: "b.txt", status: "renamed", previousPath: "a.txt" }]);
  });

  it("the base is an ancestor of HEAD in C: the read after it is pinned the same way", async () => {
    const { top, sub } = monorepo();
    const base = git(top, "rev-parse", "HEAD");
    gitSpawn.reset();
    const seen = await observeGitChangedFileChanges({
      scope: scopeIn(top, sub),
      paths: ["a.txt"],
      baseCommit: observed(base),
    });
    expect(seen).toMatchObject({ base, changes: [{ path: "a.txt", status: "modified" }] });
    for (const call of gitSpawn.calls.filter((entry) => !isWitnessCall(entry)))
      expect(call.args.slice(5, 9)).toEqual(["-C", sub, `--git-dir=${join(top, ".git")}`, `--work-tree=${top}`]);
  });

  it("Git may not look above the checkout: the ceiling is C's parent, so a folder directly in C is still found", () => {
    const { top, sub } = monorepo();
    gitSpawn.reset();
    expect(witnessGitSync(scopeIn(top, sub))).toBeDefined();
    const [witness] = gitSpawn.calls;
    expect(witness!.env.GIT_CEILING_DIRECTORIES).toBe(join(top, ".."));
  });

  it("the prefix is a line of its own: a witness that says Git stands in another folder is dropped, whatever else it printed", () => {
    const { top, sub } = monorepo();
    const scope = scopeIn(top, sub);
    const dir = join(top, ".git");
    const answer = (prefix: string, common = "../.git") => `${dir}\n${top}\n${common}\n${prefix}\n`;
    gitSpawn.answer = () => answer("DevTools/");
    expect(witnessGitSync(scope)).toBeDefined();
    for (const [name, text] of [
      ["a sibling folder", answer("Assistant/")],
      ["the checkout itself", answer("")],
      ["a folder below", answer("DevTools/x/")],
      ["no prefix line", `${dir}\n${top}\n../.git\n`],
      ["a common dir that is relative to the work tree, not to where Git stood", answer("DevTools/", ".git")],
    ] as const) {
      gitSpawn.answer = () => text;
      expect(witnessGitSync(scope), name).toBeUndefined();
    }
  });

  it("a folder that is not inside the checkout has no scope", () => {
    const { top } = monorepo();
    const outside = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-subtree-out-")));
    directories.push(outside);
    expect(gitScope({ ...standingIn(top, outside), subtree: undefined })).toBeUndefined();
  });
});
