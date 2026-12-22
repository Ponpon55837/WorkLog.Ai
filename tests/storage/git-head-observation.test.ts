import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { observeGitChangedFileChanges } from "../../packages/storage/src/git-change-observation.js";
import { headOf } from "../helpers/git-scope.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) {
    store.close();
  }
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=Fictional", "-c", "user.email=fictional@example.invalid", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

function tempDir(): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-git-head-")));
  tempDirs.push(root);
  return root;
}

function createRepo(): string {
  const root = tempDir();
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "initial");
  return root;
}

function trackedStore(root: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const project = store.addProject("Git head", root);
  store.updateProject(project.id, { status: "tracked" });
  return store;
}

describe("HEAD observation", () => {
  it("reads a branch whose ref is a loose file (through Git: the files are not read)", () => {
    const root = createRepo();
    expect(trackedStore(root).observeHeadAt(root)?.commitSha).toBe(git(root, "rev-parse", "HEAD"));
  });

  it("resolves a packed ref", () => {
    const root = createRepo();
    const head = git(root, "rev-parse", "HEAD");
    git(root, "pack-refs", "--all", "--prune");
    expect(trackedStore(root).observeHeadAt(root)?.commitSha).toBe(head);
    expect(headOf(root)).toMatchObject({ checkout: "main", branch: "main", commitSha: head });
  });

  it("resolves a linked worktree, whose .git is a file", () => {
    const root = createRepo();
    const worktree = join(tempDir(), "linked");
    git(root, "worktree", "add", "-q", "-b", "feature/linked", worktree);
    writeFileSync(join(worktree, "b.txt"), "b\n");
    git(worktree, "add", ".");
    git(worktree, "commit", "-q", "-m", "linked");
    const head = git(worktree, "rev-parse", "HEAD");
    expect(head).not.toBe(git(root, "rev-parse", "HEAD"));
    expect(trackedStore(worktree).observeHeadAt(worktree)?.commitSha).toBe(head);
    expect(headOf(worktree)).toMatchObject({ checkout: "linked:linked", branch: "feature/linked", commitSha: head });
  });

  it("reports a detached HEAD without a branch and an unborn branch without a commit", () => {
    const root = createRepo();
    const head = git(root, "rev-parse", "HEAD");
    git(root, "checkout", "-q", "--detach");
    git(root, "pack-refs", "--all", "--prune");
    expect(headOf(root)).toMatchObject({ checkout: "main", commitSha: head });
    expect(headOf(root)).not.toHaveProperty("branch");

    const unborn = tempDir();
    git(unborn, "init", "-q", "-b", "main");
    // A repository with no commit is observed (a checkout) and has no commit and no branch: the branch name of an
    // unborn HEAD is printed by no witnessed process (`symbolic-ref` has no witness lines), so it is not stored (#706 A3 r4).
    expect(headOf(unborn)).toEqual({ checkout: "main" });
    expect(trackedStore(unborn).observeHeadAt(unborn)?.commitSha).toBeUndefined();
  });

  it("never reads a parent repository for a plain folder", () => {
    const root = createRepo();
    const nested = join(root, "nested");
    mkdirSync(nested);
    expect(trackedStore(nested).observeHeadAt(nested)?.commitSha).toBeUndefined();
  });

  it("reports paths relative to the project when the user granted the repository around it", async () => {
    const root = createRepo();
    const nested = join(root, "nested");
    mkdirSync(nested);
    writeFileSync(join(nested, "a.txt"), "nested\n");
    writeFileSync(join(root, "beside.txt"), "beside\n");
    const store = trackedStore(nested);
    const plan = () =>
      store.prepareChangedFileObservation({
        projectRoot: nested,
        idempotencyKey: "granted",
        title: "Granted",
        summary: "Granted.",
        changedFiles: ["a.txt", "beside.txt"],
      });
    expect(plan()).toBeUndefined();
    await store.setProjectCheckoutRoot(store.getProjectByRootPath(nested)!.id, root);
    expect(store.observeHeadAt(nested)?.commitSha).toBe(git(root, "rev-parse", "HEAD"));
    // The repository's own a.txt is unchanged, and beside.txt is not in the project.
    expect((await observeGitChangedFileChanges(plan()!))?.changes).toEqual([{ path: "a.txt", status: "added" }]);
  });
});
