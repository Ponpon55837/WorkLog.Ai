import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureBaselineFingerprint } from "../../packages/storage/src/baseline-fingerprint.js";
import { observeGitChangedFileChanges } from "../../packages/storage/src/git-change-observation.js";
import { resolveCommit } from "../../packages/storage/src/git-facts.js";
import { pinnedGitSync, witnessGitSync, type GitScope } from "../../packages/storage/src/git-witness.js";
import {
  fingerprintPlan,
  headOf,
  namedCommit,
  observed as observedOid,
  scopeOf,
  standingOf,
} from "../helpers/git-scope.js";
import { gitSpawn, isPinnedCall, isWitnessCall, subcommandOf, type GitSpawnCall } from "../helpers/git-spawn.js";

vi.mock("node:child_process", async (importOriginal) =>
  (await import("../helpers/git-spawn.js")).withGitSpawn(await importOriginal()),
);

/*
 * The argv of every Git process of an observation (#706 A3 r5): the witness, or the pin of the witness and a subcommand.
 *
 *   ∀ process a of an observation:  a = BASE ++ -C ω ++ rev-parse --absolute-git-dir --show-toplevel --git-common-dir --show-prefix …   (the witness)
 *                                   ∨ a[0..9) = BASE ++ -C stand ++ --git-dir=D ++ --work-tree=T ∧ a[9] ∈ Subcommand               (pinned)
 *   with D and T asked of Git here, by a process the product does not start, never taken from the product.
 *   Each read: the witness is the first process, and no pinned process starts before it has finished.
 *
 * A mutant of `pin` (no `--git-dir`, no `--work-tree`, `${T}/.git` for the git dir), a witness that runs beside the
 * pinned processes, and a pinned process that is not told the work tree each fail here.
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

const base = () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-pinned-")));
  directories.push(root);
  return root;
};

function repository(parent: string, name: string, content = "same\n"): string {
  const root = join(parent, name);
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, "f"), content);
  writeFileSync(join(root, "g"), "g\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "first");
  writeFileSync(join(root, "g"), "g changed\n");
  return root;
}

const SUBCOMMANDS = ["rev-parse", "merge-base", "diff", "ls-files", "cat-file"];
const BASE = ["--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"];

/** The git dir and the work tree of a checkout, asked of Git by a process the product does not start. */
const truth = (root: string) => ({
  D: realpathSync.native(git(root, "rev-parse", "--absolute-git-dir")),
  T: realpathSync.native(git(root, "rev-parse", "--show-toplevel")),
});

const shapes: Array<{ name: string; make: () => string }> = [
  { name: "an ordinary checkout", make: () => repository(base(), "r") },
  {
    name: "a linked worktree (its git dir is not <root>/.git)",
    make: () => {
      const parent = base();
      const main = repository(parent, "main");
      git(main, "stash", "-q");
      const linked = join(parent, "linked");
      git(main, "worktree", "add", "-q", "-b", "other", linked);
      writeFileSync(join(linked, "g"), "g changed\n");
      return linked;
    },
  },
];

/** Every process of `calls` is the witness or pinned, the witness is the first and the only one, and no GIT_ variable leaks. */
function expectArguments(calls: readonly GitSpawnCall[], scope: GitScope, root: string): void {
  const { D, T } = truth(root);
  expect(calls.length).toBeGreaterThan(0);
  expect(isWitnessCall(calls[0]!)).toBe(true);
  expect(calls.filter(isWitnessCall)).toHaveLength(1);
  for (const call of calls) {
    expect(call.args[0]).toBe("--literal-pathspecs");
    if (isWitnessCall(call)) {
      expect(call.args.slice(0, 9)).toEqual([...BASE, "-C", scope.start, "rev-parse", "--absolute-git-dir"]);
      expect(call.args.slice(9, 12)).toEqual(["--show-toplevel", "--git-common-dir", "--show-prefix"]);
    } else {
      expect(isPinnedCall(call)).toBe(true);
      expect(call.args.slice(0, 9)).toEqual([...BASE, "-C", T, `--git-dir=${D}`, `--work-tree=${T}`]);
      expect(SUBCOMMANDS).toContain(call.args[9]);
    }
    const gitKeys = Object.keys(call.env).filter((key) => key.toUpperCase().startsWith("GIT_"));
    expect(gitKeys.sort()).toEqual(["GIT_CEILING_DIRECTORIES", "GIT_OPTIONAL_LOCKS", "GIT_TERMINAL_PROMPT"]);
  }
}

/** The number of processes the product had started when the first witness finished (it must be one: the witness comes first). */
function watchWitnessEnd(): { startedAtEnd: () => number | undefined } {
  let started: number | undefined;
  gitSpawn.after = (call) => {
    if (isWitnessCall(call) && started === undefined) started = gitSpawn.calls.length;
  };
  return { startedAtEnd: () => started };
}

for (const shape of shapes) {
  describe(`the argv of every process: ${shape.name}`, () => {
    it("HEAD: the witness, then one process pinned to it", () => {
      const root = shape.make();
      gitSpawn.reset();
      const scope = scopeOf(root);
      const observed = headOf(root);
      expect(observed?.commitSha).toMatch(/^[0-9a-f]{40}$/);
      expect(gitSpawn.calls.map(subcommandOf)).toEqual(["witness", "rev-parse"]);
      expectArguments(gitSpawn.calls, scope, root);
    });

    it("changed files: the witness first and alone, then the reads (three, four with a base)", async () => {
      const root = shape.make();
      const scope = scopeOf(root);
      const head = git(root, "rev-parse", "HEAD");
      gitSpawn.reset();
      const watch = watchWitnessEnd();
      const observed = await observeGitChangedFileChanges({ scope, paths: ["g", "f"] });
      expect(observed?.changes).toEqual([{ path: "g", status: "modified" }]);
      expect(gitSpawn.calls.map(subcommandOf).sort()).toEqual(["diff", "ls-files", "witness"]);
      expect(watch.startedAtEnd()).toBe(1);
      expectArguments(gitSpawn.calls, scope, root);

      gitSpawn.reset();
      const withBase = watchWitnessEnd();
      await observeGitChangedFileChanges({ scope, paths: ["g"], baseCommit: observedOid(head) });
      expect(gitSpawn.calls.map(subcommandOf)).toEqual(["witness", "merge-base", "diff", "ls-files"]);
      expect(withBase.startedAtEnd()).toBe(1);
      expectArguments(gitSpawn.calls, scope, root);
    });

    it("fingerprint: the witness first and alone, then one process pinned to it", async () => {
      const root = shape.make();
      const scope = scopeOf(root);
      gitSpawn.reset();
      const watch = watchWitnessEnd();
      const captured = await captureBaselineFingerprint(fingerprintPlan(scope, ["f", "g"]));
      expect(captured?.paths.map((entry) => entry.path)).toEqual(["f", "g"]);
      expect(gitSpawn.calls.map(subcommandOf)).toEqual(["witness", "ls-files"]);
      expect(watch.startedAtEnd()).toBe(1);
      expectArguments(gitSpawn.calls, scope, root);
    });

    it("a prefix: the witness (which lists the objects), then one process pinned to it; a complete id starts none", () => {
      const root = shape.make();
      const head = git(root, "rev-parse", "HEAD");
      const location = standingOf(root);
      gitSpawn.reset();
      expect(namedCommit(resolveCommit(location, head.slice(0, 9)))).toEqual({ ok: true, commitSha: head });
      expect(gitSpawn.calls.map(subcommandOf)).toEqual(["witness", "cat-file"]);
      expectArguments(gitSpawn.calls, scopeOf(root), root);
      gitSpawn.reset();
      expect(namedCommit(resolveCommit(location, head))).toEqual({ ok: true, commitSha: head });
      expect(gitSpawn.calls).toHaveLength(0);
    });

    it("a witness that does not report the repository locate named starts nothing else, for every read", async () => {
      const root = shape.make();
      const other = repository(base(), "other");
      const lie = `${realpathSync.native(join(other, ".git"))}\n${realpathSync.native(other)}\n${realpathSync.native(join(other, ".git"))}\n\n`;
      const scope = scopeOf(root);
      const location = standingOf(root);
      const head = git(root, "rev-parse", "HEAD");
      gitSpawn.reset();
      gitSpawn.answer = () => lie;
      expect(headOf(root)).toBeUndefined();
      expect(
        await observeGitChangedFileChanges({ scope, paths: ["g"], baseCommit: observedOid(head) }),
      ).toBeUndefined();
      expect(await captureBaselineFingerprint(fingerprintPlan(scope, ["f"]))).toBeUndefined();
      expect(resolveCommit(location, head.slice(0, 9))).toMatchObject({
        ok: false,
        rejection: { code: "commit_unresolvable" },
      });
      // Four reads, one process each: the witness. Not one process was told the other repository's git dir.
      expect(gitSpawn.calls.map(subcommandOf)).toEqual(["witness", "witness", "witness", "witness"]);
    });
  });
}

describe("a `.git` that is swapped after the witness (deterministic: no timing)", () => {
  /** w/.git is a link to A/.git; after the witness has passed and before the first pinned process starts it becomes a link to B/.git. */
  function linked() {
    const parent = base();
    const a = repository(parent, "A", "same\n");
    const b = repository(parent, "B", "other\n");
    const w = join(parent, "w");
    mkdirSync(w);
    writeFileSync(join(w, "f"), "same\n");
    symlinkSync(join(a, ".git"), join(w, ".git"), "dir");
    let swapped = 0;
    // The witness has passed; the first process pinned to it is about to start: the link now names the other repository.
    gitSpawn.answer = (call) => {
      if (isPinnedCall(call) && swapped === 0) {
        swapped += 1;
        // Not a rename over the link: Windows refuses to replace an existing directory link (EPERM). Remove it, link again.
        unlinkSync(join(w, ".git"));
        symlinkSync(join(b, ".git"), join(w, ".git"), "dir");
      }
      return undefined;
    };
    return { w, a, b, swapped: () => swapped };
  }

  it("changed files: the diff is A's, the repository the witness named, never B's", async () => {
    const { w, a, b, swapped } = linked();
    const scope = scopeOf(w);
    expect(scope.gitDir).toBe(realpathSync.native(join(a, ".git")));
    const observed = await observeGitChangedFileChanges({ scope, paths: ["f"] });
    expect(swapped()).toBe(1);
    expect(readlinkSync(join(w, ".git"))).toBe(join(b, ".git"));
    // A has f = "same", B has "other": a diff against B would report f modified.
    expect(observed).toEqual({ base: "HEAD", changes: [] });
  });

  it("fingerprint: the index slot is A's blob, never B's", async () => {
    const { w, a, swapped } = linked();
    const scope = scopeOf(w);
    const expected = git(a, "rev-parse", "HEAD:f");
    const captured = await captureBaselineFingerprint(fingerprintPlan(scope, ["f"]));
    expect(swapped()).toBe(1);
    expect(captured?.paths).toEqual([{ path: "f", index: `100644 ${expected}`, worktree: expect.any(String) }]);
  });
});

describe("the subcommand of a pinned process", () => {
  it("is the first word: a global option there would be read after the pin and win over it", () => {
    const root = repository(base(), "r");
    const scope = scopeOf(root);
    const witnessed = witnessGitSync(scope)?.repository;
    expect(witnessed).toBeDefined();
    gitSpawn.reset();
    for (const first of ["--git-dir=/elsewhere", "-C", "-c", "--work-tree=/elsewhere", "status", ""]) {
      expect(() => pinnedGitSync(witnessed!, [first, "rev-parse", "HEAD"] as never), first).toThrow(/subcommand/);
    }
    expect(gitSpawn.calls).toHaveLength(0);
    expect(pinnedGitSync(witnessed!, ["rev-parse", "HEAD"]).ok).toBe(true);
  });
});
