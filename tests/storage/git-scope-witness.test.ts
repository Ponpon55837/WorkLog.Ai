import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureBaselineFingerprint } from "../../packages/storage/src/baseline-fingerprint.js";
import { observeGitChangedFileChanges } from "../../packages/storage/src/git-change-observation.js";
import { witnessGit, witnessGitSync } from "../../packages/storage/src/git-witness.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { headOf, scopeOf } from "../helpers/git-scope.js";
import { gitSpawn } from "../helpers/git-spawn.js";

vi.mock("node:child_process", async (importOriginal) =>
  (await import("../helpers/git-spawn.js")).withGitSpawn(await importOriginal()),
);
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

/*
 * M-A (#706 A3 r4): every reader of a Git fact is witnessed, the ones that read files too. The poisoned `.git` of the
 * samples below (p1..p4 of advice-a3-r4 §3.1) is what `locate` takes for a checkout and Git does not, or accepts and
 * finds nothing in; a loose-file reader of HEAD stored a commit Git does not have. The four readers of the facts are
 * asked of each: the HEAD of a finalize, `observeHeadCommit`, the changed files and the baseline fingerprint.
 *
 * M-1 (#706 A3 r3): Git is asked in the folder `locate` found, and only the git dir `locate` named is believed. The
 * poisoned root is a project folder whose `.git` holds a config and a HEAD but is no repository: `locate` finds a main
 * checkout (one checkout, bare = false), Git finds that it is not one and discovers the repository around it.
 */

const directories: string[] = [];
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  gitSpawn.reset();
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
const MISSING_OID = "1234567890abcdef1234567890abcdef12345678";

type PoisonVariant =
  "config-and-head" | "empty" | "detached-oid" | "loose-ref" | "objects-missing-oid" | "objects-tree-oid";

function poison(child: string, variant: PoisonVariant, outer?: string) {
  mkdirSync(join(child, ".git"));
  if (variant === "empty") return;
  writeFileSync(join(child, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n\tbare = false\n");
  if (variant === "config-and-head") {
    writeFileSync(join(child, ".git", "HEAD"), "ref: refs/heads/main\n");
    return;
  }
  if (variant === "detached-oid") {
    writeFileSync(join(child, ".git", "HEAD"), `${MISSING_OID}\n`);
    return;
  }
  mkdirSync(join(child, ".git", "refs", "heads"), { recursive: true });
  writeFileSync(join(child, ".git", "HEAD"), "ref: refs/heads/main\n");
  if (variant === "objects-tree-oid") {
    // The objects of the outer repository, and a loose ref that names its tree: an object that exists and is no commit.
    cpSync(join(outer!, ".git", "objects"), join(child, ".git", "objects"), { recursive: true });
    writeFileSync(join(child, ".git", "refs", "heads", "main"), `${git(outer!, "rev-parse", "HEAD^{tree}")}\n`);
    return;
  }
  writeFileSync(join(child, ".git", "refs", "heads", "main"), `${MISSING_OID}\n`);
  if (variant === "objects-missing-oid") mkdirSync(join(child, ".git", "objects"));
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
      expect(store.observeHeadAt(child)?.commitSha).toBeUndefined();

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

describe("a loose HEAD in a `.git` Git does not accept is no fact (#706 A3 r4: M-A, ruling-a3-rt section 1)", () => {
  const readers = async (variant: PoisonVariant, parentName: string) => {
    const { outer, child } = outerRepository(parentName);
    writeFileSync(join(child, "x.txt"), "two, changed\n");
    poison(child, variant, outer);
    const { store, input } = open(child);
    const done = store.finalizeSession(input("poisoned"));
    const row = (store as unknown as { db: import("node:sqlite").DatabaseSync }).db
      .prepare("SELECT checkout, commit_sha, git_branch FROM sessions WHERE idempotency_key = 'poisoned'")
      .get();
    const plan = store.prepareChangedFileObservation(input("poisoned-changes"));
    const changes = plan === undefined ? undefined : await observeGitChangedFileChanges(plan);
    const fingerprintPlan = store.prepareBaselineFingerprint(
      input("poisoned-baseline", { baselineChangedFiles: ["x.txt"], verification: { status: "in_progress" } }),
    );
    const fingerprint = fingerprintPlan === undefined ? undefined : await captureBaselineFingerprint(fingerprintPlan);
    return { done, row, headCommit: store.observeHeadAt(child)?.commitSha, changes, fingerprint };
  };

  // Git does not accept the folder (no objects/): it works in the repository around it, so every reader says nothing.
  for (const variant of ["detached-oid", "loose-ref"] as const) {
    for (const parentName of ["plain", `a${delimiter}b`]) {
      it(`${variant}, no objects: nothing is stored whatever the parent is named (${parentName})`, async () => {
        const seen = await readers(variant, parentName);
        expect(seen.done).toMatchObject({ outcome: "finalized", gitOmitted: "unreadable" });
        expect(seen.row).toEqual({ checkout: null, commit_sha: null, git_branch: null });
        expect(seen.headCommit).toBeUndefined();
        expect(seen.changes).toBeUndefined();
        expect(seen.fingerprint).toBeUndefined();
      });
    }
  }

  // Git accepts the folder (it has objects/) and finds no commit there: a checkout, no commit and no branch.
  for (const variant of ["objects-missing-oid", "objects-tree-oid"] as const) {
    it(`${variant}: the checkout is Git's own, and no commit or branch is invented`, async () => {
      const seen = await readers(variant, "plain");
      expect(seen.row).toEqual({ checkout: "main", commit_sha: null, git_branch: null });
      expect(seen.done).not.toHaveProperty("gitOmitted");
      expect(seen.headCommit).toBeUndefined();
    });
  }

  it("the witness is four lines, each its own condition, and is total (a bare repository prints one line and fails)", () => {
    const { outer } = outerRepository("plain");
    const scope = scopeOf(outer);
    const { gitDir, top: realRoot, commonDir } = scope;
    const witness = (text: string) => {
      gitSpawn.answer = () => text;
      return witnessGitSync(scope, ["rest"]);
    };
    expect(witness(`${gitDir}\n${realRoot}\n${commonDir}\n\nrest\n`)?.rest).toEqual(["rest"]);
    expect(witness(`${gitDir}\n${realRoot}\n.git\n\n`)?.rest).toEqual([]);
    for (const [name, text] of [
      ["empty", ""],
      ["a bare repository: git dir only", `${gitDir}\n`],
      ["no common dir", `${gitDir}\n${realRoot}\n`],
      ["no prefix line", `${gitDir}\n${realRoot}\n${commonDir}\n`],
      ["another git dir", `${join(outer, "..")}\n${realRoot}\n${commonDir}\n\n`],
      ["another work tree (core.worktree)", `${gitDir}\n${join(outer, "child")}\n${commonDir}\n\n`],
      ["another common dir", `${gitDir}\n${realRoot}\n${join(outer, "child")}\n\n`],
      [
        "a prefix that says Git stands somewhere else (the prefix lies)",
        `${gitDir}\n${realRoot}\n${commonDir}\nsub/\n`,
      ],
      ["blank lines", `\n\n\n\n`],
    ] as const) {
      expect(witness(text), name).toBeUndefined();
    }
  });

  it("core.worktree pointing elsewhere: the work tree Git reports is not ω, so no file of that folder is observed", async () => {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-core-worktree-")));
    directories.push(base);
    const root = join(base, "project");
    const other = join(base, "other");
    mkdirSync(root);
    mkdirSync(other);
    git(root, "init", "-q", "-b", "main");
    git(root, "commit", "-q", "--allow-empty", "-m", "first");
    git(root, "config", "core.worktree", other);
    writeFileSync(join(other, "secret.txt"), "from another folder\n");
    const { store, input } = open(root);
    const plan = store.prepareChangedFileObservation(input("elsewhere", { changedFiles: ["secret.txt"] }));
    expect(plan).toBeDefined();
    expect(await observeGitChangedFileChanges(plan!)).toBeUndefined();
    expect(headOf(root)).toBeUndefined();
  });

  it("a branch and a tag with one name: the branch's own commit, and the branch name is `main`", () => {
    const root = join(realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-same-name-"))), "r");
    directories.push(join(root, ".."));
    mkdirSync(root);
    git(root, "init", "-q", "-b", "main");
    git(root, "config", "commit.gpgsign", "false");
    git(root, "commit", "-q", "--allow-empty", "-m", "one");
    git(root, "tag", "main");
    git(root, "commit", "-q", "--allow-empty", "-m", "two");
    expect(headOf(root)).toEqual({ checkout: "main", branch: "main", commitSha: git(root, "rev-parse", "HEAD") });
  });

  it("HEAD naming a ref outside refs/heads, or a branch called HEAD: a commit and no branch", () => {
    const root = join(realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-odd-head-"))), "r");
    directories.push(join(root, ".."));
    mkdirSync(root);
    git(root, "init", "-q", "-b", "main");
    git(root, "commit", "-q", "--allow-empty", "-m", "one");
    const head = git(root, "rev-parse", "HEAD");
    git(root, "update-ref", "refs/foo/bar", "HEAD");
    git(root, "symbolic-ref", "HEAD", "refs/foo/bar");
    expect(headOf(root)).toEqual({ checkout: "main", commitSha: head });
    git(root, "update-ref", "refs/heads/HEAD", "HEAD");
    git(root, "symbolic-ref", "HEAD", "refs/heads/HEAD");
    expect(headOf(root)).toEqual({ checkout: "main", commitSha: head });
  });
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
    expect(store.observeHeadAt(child)?.commitSha).toBeUndefined();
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
  // The whole observation, so a branch or a commit that should be absent must be.
  const reads = (root: string, expected: { checkout?: string; branch?: string; commitSha?: string }) =>
    expect(headOf(root)).toEqual({
      checkout: expected.checkout ?? "main",
      ...(expected.branch === undefined ? {} : { branch: expected.branch }),
      ...(expected.commitSha === undefined ? {} : { commitSha: expected.commitSha }),
    });

  it("main, linked, separate git dir, submodule, SHA-256, no commit, detached: each reads its own HEAD", () => {
    const main = fresh();
    const head = commit(main);
    reads(main, { branch: "main", commitSha: head });

    const beside = join(main, "..", "beside");
    git(main, "worktree", "add", "-q", "-b", "beside", beside);
    reads(realpathSync.native(beside), { checkout: "linked:beside", branch: "beside", commitSha: head });

    const separate = fresh(`--separate-git-dir=${join(main, "..", "sep.git")}`);
    reads(separate, {});
    const separateHead = commit(separate);
    reads(separate, { branch: "main", commitSha: separateHead });

    git(main, "-c", "protocol.file.allow=always", "submodule", "add", "-q", separate, "sub");
    reads(join(main, "sub"), { branch: "main", commitSha: separateHead });

    const wide = fresh("--object-format=sha256");
    const wideHead = commit(wide);
    expect(wideHead).toHaveLength(64);
    reads(wide, { branch: "main", commitSha: wideHead });

    reads(fresh(), {});
    git(main, "checkout", "-q", "--detach");
    reads(main, { commitSha: head });
  });
});

describe("a write transaction", () => {
  it("has no asynchronous Git process started inside it", async () => {
    const { outer } = outerRepository("write");
    const scope = scopeOf(outer);
    const db = new DatabaseSync(":memory:");
    gitSpawn.reset();

    // The witness answers a refusal as it answers a failed Git, so the processes are what is counted.
    await runImmediateTransaction(db, () => witnessGit(scope));
    db.close();

    expect(gitSpawn.calls).toHaveLength(0);
    expect(await witnessGit(scope)).toBeDefined();
    expect(gitSpawn.calls).toHaveLength(1);
  });
});
