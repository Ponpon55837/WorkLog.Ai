import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { captureBaselineFingerprint } from "../../packages/storage/src/baseline-fingerprint.js";
import { observeGitChangedFileChanges, readGitHeadWithGit } from "../../packages/storage/src/git-change-observation.js";
import { scopeOf } from "../helpers/git-scope.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

/*
 * M-1 (#706 A3 r3): Git is asked in the folder `locate` found, and only the git dir `locate` named is believed. The
 * poisoned root is a project folder whose `.git` holds a config and a HEAD but is no repository: `locate` finds a main
 * checkout (one checkout, bare = false), Git finds that it is not one and discovers the repository around it.
 */

const directories: string[] = [];
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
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

/** An outer repository whose parent folder is named `parentName`, with one commit that holds `child/x.txt`. */
function outerRepository(parentName: string) {
  const parent = join(realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-scope-"))), parentName);
  directories.push(join(parent, ".."));
  const outer = join(parent, "outer");
  mkdirSync(join(outer, "child"), { recursive: true });
  git(outer, "init", "-q", "-b", "main");
  git(outer, "config", "commit.gpgsign", "false");
  writeFileSync(join(outer, "child", "x.txt"), "one\n");
  git(outer, "add", ".");
  git(outer, "commit", "-q", "-m", "first");
  return { outer, child: join(outer, "child"), head: git(outer, "rev-parse", "HEAD") };
}

/** A `.git` that `locate` takes for a checkout (a readable config, bare = false, a HEAD) and Git does not. */
function poison(child: string, variant: "config-and-head" | "empty") {
  mkdirSync(join(child, ".git"));
  if (variant === "empty") return;
  writeFileSync(join(child, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n\tbare = false\n");
  writeFileSync(join(child, ".git", "HEAD"), "ref: refs/heads/main\n");
}

function open(child: string) {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  store.updateProject(store.addProject("poisoned", child).id, { status: "tracked" });
  const input = (key: string, extra: Record<string, unknown> = {}) => ({
    projectRoot: child,
    idempotencyKey: key,
    title: key,
    summary: `${key} summary.`,
    changedFiles: ["x.txt"],
    verification: { status: "passed" as const },
    ...extra,
  });
  return { store, input };
}

describe("a folder whose .git is not a repository, inside one that is (RT-1: S1, S9, C1)", () => {
  // A parent folder named with the path separator defeats GIT_CEILING_DIRECTORIES, so only the witness stands.
  for (const [parentName, label] of [
    [`a${delimiter}b`, "a parent whose name holds the list separator (the ceiling does not work)"],
    ["plain", "an ordinary parent"],
  ] as const) {
    it(`stores no value from the outer repository: ${label}`, async () => {
      const { outer, child, head } = outerRepository(parentName);
      writeFileSync(join(child, "x.txt"), "two, changed\n");
      poison(child, "config-and-head");
      const { store, input } = open(child);

      // HEAD: nothing observed, and the receipt says it could not be read.
      const done = store.finalizeSession(input("poisoned-head"));
      expect(done).toMatchObject({ outcome: "finalized", gitOmitted: "unreadable" });
      const row = (store as unknown as { db: import("node:sqlite").DatabaseSync }).db
        .prepare("SELECT checkout, commit_sha, git_branch FROM sessions WHERE idempotency_key = 'poisoned-head'")
        .get();
      expect(row).toMatchObject({ checkout: null, commit_sha: null, git_branch: null });
      expect(store.observeHeadCommit(child)).toBeUndefined();

      // A commit prefix: the outer repository does not answer for it.
      expect(store.finalizeSession(input("poisoned-prefix", { git: { commitSha: head.slice(0, 8) } }))).toMatchObject({
        outcome: "rejected",
        code: "commit_unresolvable",
      });

      // Changed files: a plan is made (locate confirms the checkout), and the batch is dropped whole.
      const plan = store.prepareChangedFileObservation(input("poisoned-changes"));
      expect(plan).toBeDefined();
      expect(await observeGitChangedFileChanges(plan!)).toBeUndefined();

      // The baseline fingerprint likewise.
      const fingerprintPlan = store.prepareBaselineFingerprint(
        input("poisoned-baseline", { baselineChangedFiles: ["x.txt"], verification: { status: "in_progress" } }),
      );
      expect(fingerprintPlan).toBeDefined();
      expect(await captureBaselineFingerprint(fingerprintPlan!)).toBeUndefined();
      expect(git(outer, "rev-parse", "HEAD")).toBe(head);
    });
  }

  it("an empty .git folder is a checkout whose census cannot be read: nothing is asked of Git at all", () => {
    const { child, head } = outerRepository("plain");
    poison(child, "empty");
    const { store, input } = open(child);
    expect(store.prepareChangedFileObservation(input("empty-changes"))).toBeUndefined();
    expect(store.finalizeSession(input("empty-prefix", { git: { commitSha: head.slice(0, 8) } }))).toMatchObject({
      outcome: "rejected",
      code: "commit_unresolvable",
    });
  });

  it.skipIf(process.platform === "win32")(
    "Git does not run in the repository above ω at all: its clean filter is not started (the ceiling)",
    async () => {
      const { outer, child } = outerRepository("plain");
      const marker = join(outer, "..", "filter-ran");
      writeFileSync(join(outer, ".gitattributes"), "x.txt filter=mark\n");
      git(outer, "config", "filter.mark.clean", `touch ${marker}; cat`);
      git(outer, "config", "filter.mark.smudge", "cat");
      git(outer, "add", ".gitattributes");
      git(outer, "commit", "-q", "-m", "attributes");
      writeFileSync(join(child, "x.txt"), "a longer content so that the size changes and the file is read\n");
      poison(child, "config-and-head");
      // Setting up the outer repository may have started the filter itself; only what the observation does counts.
      rmSync(marker, { force: true });
      const { store, input } = open(child);
      const plan = store.prepareChangedFileObservation(input("filter"));
      expect(plan).toBeDefined();
      expect(await observeGitChangedFileChanges(plan!)).toBeUndefined();
      expect(existsSync(marker)).toBe(false);
    },
  );
});

describe("the two behaviour changes of ruling-706-monorepo and ruling-a3-rt §1 (user choice A, 12-21)", () => {
  it("a monorepo subfolder with no .git of its own no longer reads the repository above it", async () => {
    const { child, head } = outerRepository("plain");
    writeFileSync(join(child, "x.txt"), "changed\n");
    const { store, input } = open(child);
    expect(store.prepareChangedFileObservation(input("sub-changes"))).toBeUndefined();
    expect(
      store.prepareBaselineFingerprint(
        input("sub-baseline", { baselineChangedFiles: ["x.txt"], verification: { status: "in_progress" } }),
      ),
    ).toBeUndefined();
    const done = store.finalizeSession(input("sub-head"));
    expect(done).toMatchObject({ outcome: "finalized", position: "none" });
    expect(done).not.toHaveProperty("gitOmitted");
    expect(store.observeHeadCommit(child)).toBeUndefined();
    expect(head).toHaveLength(40);
  });

  it("a main checkout with another worktree beside it no longer supplies change status (it is unconfirmed)", () => {
    const { outer, head } = outerRepository("plain");
    git(outer, "worktree", "add", "-q", "-b", "beside", join(outer, "..", "beside"));
    writeFileSync(join(outer, "child", "x.txt"), "changed\n");
    const { store, input } = open(outer);
    expect(
      store.prepareChangedFileObservation(input("main-changes", { changedFiles: ["child/x.txt"] })),
    ).toBeUndefined();
    expect(store.finalizeSession(input("main-head"))).toMatchObject({ gitOmitted: "multiple_worktrees" });
    expect(head).toHaveLength(40);
  });
});

describe("the witness does not refuse a repository Git reads as itself (the shapes of advice-a3-r3 §2.6)", () => {
  const fresh = (...initArguments: string[]) => {
    const root = join(realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-witness-"))), "r");
    directories.push(join(root, ".."));
    mkdirSync(root);
    git(root, "init", "-q", "-b", "main", ...initArguments);
    git(root, "config", "commit.gpgsign", "false");
    return root;
  };
  const commit = (root: string) => {
    writeFileSync(join(root, "a.txt"), "a\n");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "first");
    return git(root, "rev-parse", "HEAD");
  };
  const reads = (root: string, expected: { branch?: string; commitSha?: string }) =>
    expect(readGitHeadWithGit(scopeOf(root))).toEqual({ branch: expected.branch, commitSha: expected.commitSha });

  it("main, linked, separate git dir, submodule, SHA-256, no commit, detached: each reads its own HEAD", () => {
    const main = fresh();
    const head = commit(main);
    reads(main, { branch: "main", commitSha: head });

    const beside = join(main, "..", "beside");
    git(main, "worktree", "add", "-q", "-b", "beside", beside);
    reads(realpathSync.native(beside), { branch: "beside", commitSha: head });

    const separate = fresh(`--separate-git-dir=${join(main, "..", "sep.git")}`);
    reads(separate, { branch: "main" });
    const separateHead = commit(separate);
    reads(separate, { branch: "main", commitSha: separateHead });

    git(main, "-c", "protocol.file.allow=always", "submodule", "add", "-q", separate, "sub");
    reads(join(main, "sub"), { branch: "main", commitSha: separateHead });

    const wide = fresh("--object-format=sha256");
    const wideHead = commit(wide);
    expect(wideHead).toHaveLength(64);
    reads(wide, { branch: "main", commitSha: wideHead });

    reads(fresh(), { branch: "main" });
    git(main, "checkout", "-q", "--detach");
    reads(main, { commitSha: head });
  });
});
