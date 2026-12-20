import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { locateFolder } from "../../packages/storage/src/checkout-location.js";
import { resolveCommit } from "../../packages/storage/src/git-facts.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const directories: string[] = [];
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const gitEnvironment = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-C", cwd, "-c", "user.name=Fictional", "-c", "user.email=fictional@example.invalid", ...args],
    { encoding: "utf8", env: gitEnvironment(), stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}

function tempDirectory(prefix: string): string {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  directories.push(directory);
  return directory;
}

function repo(format: "sha1" | "sha256" = "sha1"): string {
  const root = tempDirectory("work-intelligence-checkout-");
  git(root, "init", "-q", "-b", "main", `--object-format=${format}`);
  git(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "first");
  return root;
}

function addWorktree(root: string, name: string): string {
  const path = join(tempDirectory("work-intelligence-checkout-wt-"), name);
  git(root, "worktree", "add", "-q", "-b", name, path);
  return realpathSync(path);
}

function setup(root: string) {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  store.updateProject(store.addProject("facts", root).id, { status: "tracked" });
  const db = (store as unknown as { db: DatabaseSync }).db;
  const finalize = (key: string, extra: Record<string, unknown> = {}, projectRoot = root) =>
    store.finalizeSession({
      projectRoot,
      idempotencyKey: key,
      title: key,
      summary: `${key} summary.`,
      changedFiles: [],
      verification: { status: "passed" },
      ...extra,
    });
  const row = (key: string) =>
    db.prepare("SELECT id, checkout, commit_sha, git_branch FROM sessions WHERE idempotency_key = ?").get(key) as {
      id: string;
      checkout: string | null;
      commit_sha: string | null;
      git_branch: string | null;
    };
  const events = (sessionId: string, field: string) =>
    db
      .prepare(
        "SELECT details_json FROM work_events WHERE session_id = ? AND json_extract(details_json, '$.field') = ?",
      )
      .all(sessionId, field) as Array<{ details_json: string }>;
  return { store, db, finalize, row, events };
}

describe("the checkout a request names (kind of a folder)", () => {
  it("tells main, linked and none from files alone", () => {
    const root = repo();
    const worktree = addWorktree(root, "feature-a");
    const plain = tempDirectory("work-intelligence-plain-");
    expect(locateFolder(root)).toMatchObject({ kind: "main", label: "main", multi: true });
    expect(locateFolder(worktree)).toMatchObject({ kind: "linked", label: "linked:feature-a", multi: true });
    expect(locateFolder(plain).kind).toBeUndefined();
    expect(locateFolder(join(plain, "missing")).kind).toBeUndefined();
  });

  it("a repository with one checkout is not multiple, and a removed worktree leaves it so again", () => {
    const root = repo();
    expect(locateFolder(root).multi).toBe(false);
    const worktree = addWorktree(root, "gone");
    expect(locateFolder(root).multi).toBe(true);
    git(root, "worktree", "remove", "--force", worktree);
    expect(locateFolder(root).multi).toBe(false);
  });
});

describe("what a finalize stores of Git, and where it was observed", () => {
  it("one checkout: HEAD and branch are observed, the record is stored as made in main", () => {
    const root = repo();
    const { finalize, row } = setup(root);
    const result = finalize("single");
    expect(result).toMatchObject({ outcome: "finalized", position: "main" });
    expect(result).not.toHaveProperty("gitOmitted");
    expect(row("single")).toMatchObject({
      checkout: "main",
      commit_sha: git(root, "rev-parse", "HEAD"),
      git_branch: "main",
    });
  });

  it("a registered root with other worktrees: HEAD is not taken, the record says why", () => {
    const root = repo();
    addWorktree(root, "feature-a");
    const { finalize, row } = setup(root);
    expect(finalize("multi")).toMatchObject({
      outcome: "finalized",
      position: "main",
      gitOmitted: "multiple_worktrees",
    });
    expect(row("multi")).toMatchObject({ checkout: null, commit_sha: null, git_branch: null });
  });

  it("a claim sent with it is stored as a claim: no checkout, no gitOmitted", () => {
    const root = repo();
    addWorktree(root, "feature-a");
    const { finalize, row } = setup(root);
    const head = git(root, "rev-parse", "HEAD");
    const result = finalize("claim", { git: { commitSha: head, branch: "x" } });
    expect(result).not.toHaveProperty("gitOmitted");
    expect(row("claim")).toMatchObject({ checkout: null, commit_sha: head, git_branch: "x" });
  });

  it("a linked worktree named directly is recorded as that checkout", () => {
    const root = repo();
    const worktree = addWorktree(root, "feature-a");
    git(worktree, "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "second");
    const { store, finalize, row } = setup(worktree);
    store.updateProject(store.addProject("other", root).id, { status: "tracked" });
    expect(finalize("linked")).toMatchObject({ position: "linked" });
    expect(row("linked")).toMatchObject({
      checkout: "linked:feature-a",
      commit_sha: git(worktree, "rev-parse", "HEAD"),
      git_branch: "feature-a",
    });
  });

  it("a folder that is no checkout stores nothing and says position none", () => {
    const plain = tempDirectory("work-intelligence-plain-");
    const { finalize, row } = setup(plain);
    const result = finalize("plain");
    expect(result).toMatchObject({ position: "none" });
    expect(result).not.toHaveProperty("gitOmitted");
    expect(row("plain")).toMatchObject({ checkout: null, commit_sha: null });
  });

  it("a backfill does not read HEAD and says so", () => {
    const root = repo();
    const { finalize, row } = setup(root);
    const result = finalize("past", { completedAt: "2026-01-01T00:00:00.000Z", startedAt: "2026-01-01T00:00:00.000Z" });
    expect(result).toMatchObject({ gitOmitted: "backfill" });
    expect(row("past")).toMatchObject({ checkout: null, commit_sha: null });
  });

  it("a replay is told its position and never gitOmitted", () => {
    const root = repo();
    addWorktree(root, "feature-a");
    const { finalize } = setup(root);
    finalize("again");
    const replay = finalize("again");
    expect(replay).toMatchObject({ duplicate: true, position: "main" });
    expect(replay).not.toHaveProperty("gitOmitted");
    expect(replay).not.toHaveProperty("elsewhere");
  });

  it("elsewhere compares the whole label: another worktree is elsewhere, the same one is not", () => {
    const root = repo();
    const { finalize, db, row } = setup(root);
    finalize("held");
    const set = (label: string) =>
      db.prepare("UPDATE sessions SET checkout = ? WHERE idempotency_key = 'held'").run(label);
    expect(finalize("held")).not.toHaveProperty("elsewhere");
    set("linked:a");
    expect(finalize("held")).toMatchObject({ elsewhere: true });
    set("main");
    expect(finalize("held")).not.toHaveProperty("elsewhere");
    db.prepare("UPDATE sessions SET checkout = NULL WHERE idempotency_key = 'held'").run();
    expect(finalize("held")).not.toHaveProperty("elsewhere");
    expect(row("held").checkout).toBeNull();
  });
});

describe("a start record completed in place", () => {
  it("keeps where the work began though the completion cannot say which checkout it is in", () => {
    const root = repo();
    const { finalize, row, events } = setup(root);
    const start = git(root, "rev-parse", "HEAD");
    finalize("work", { verification: { status: "in_progress" }, completedAt: undefined });
    const begun = row("work");
    expect(begun).toMatchObject({ checkout: "main", commit_sha: start });
    expect(events(begun.id, "startSource")).toHaveLength(1);
    addWorktree(root, "feature-a");
    git(root, "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "later");
    const done = finalize("work", { verification: { status: "passed" } });
    expect(done).toMatchObject({ gitOmitted: "multiple_worktrees" });
    expect(row("work")).toMatchObject({ checkout: null, commit_sha: null, git_branch: null });
    const kept = events(begun.id, "startSource");
    expect(kept).toHaveLength(1);
    expect(JSON.parse(kept[0]!.details_json)).toMatchObject({ ref: "main", headCommit: start, branch: "main" });
  });

  it("a claim over the start's observed commit makes the record a claim (checkout NULL)", () => {
    const root = repo();
    const { finalize, row } = setup(root);
    finalize("claimed", { verification: { status: "in_progress" } });
    expect(row("claimed").checkout).toBe("main");
    addWorktree(root, "feature-a");
    const other = git(root, "rev-parse", "HEAD");
    finalize("claimed", { verification: { status: "passed" }, git: { commitSha: other } });
    expect(row("claimed")).toMatchObject({ checkout: null, commit_sha: other });
  });

  it("completed with no worktree in the way, the completion's own HEAD is observed again", () => {
    const root = repo();
    const { finalize, row } = setup(root);
    finalize("plain-done", { verification: { status: "in_progress" } });
    git(root, "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "later");
    finalize("plain-done", { verification: { status: "passed" } });
    expect(row("plain-done")).toMatchObject({ checkout: "main", commit_sha: git(root, "rev-parse", "HEAD") });
  });
});

describe("updateSessionMetadata correcting Git afterwards", () => {
  it("a different commit makes the new value a claim and keeps what was observed in an event", () => {
    const root = repo();
    const { store, finalize, row, events } = setup(root);
    const observed = git(root, "rev-parse", "HEAD");
    finalize("fix");
    const { id } = row("fix");
    git(root, "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "second");
    const next = git(root, "rev-parse", "HEAD");
    expect(store.updateSessionMetadata({ sessionId: id, git: { commitSha: next } })).toMatchObject({
      outcome: "updated",
    });
    expect(row("fix")).toMatchObject({ checkout: null, commit_sha: next });
    const [event] = events(id, "git");
    expect(JSON.parse(event!.details_json)).toMatchObject({ observed: { checkout: "main", commitSha: observed } });
  });

  it("the same commit sent again, in any spelling, changes nothing and adds no event", () => {
    const root = repo();
    const { store, finalize, row, events } = setup(root);
    const head = git(root, "rev-parse", "HEAD");
    finalize("same");
    const { id } = row("same");
    store.updateSessionMetadata({ sessionId: id, git: { commitSha: head.toUpperCase() } });
    store.updateSessionMetadata({ sessionId: id, git: { commitSha: head.slice(0, 9), branch: "main" } });
    expect(row("same")).toMatchObject({ checkout: "main", commit_sha: head });
    expect(events(id, "git")).toHaveLength(0);
  });

  it("another branch is a claim too", () => {
    const root = repo();
    const { store, finalize, row } = setup(root);
    finalize("branch");
    store.updateSessionMetadata({ sessionId: row("branch").id, git: { branch: "other" } });
    expect(row("branch")).toMatchObject({ checkout: null, git_branch: "other" });
  });
});

describe("a SHA-256 repository reached through a worktree", () => {
  it("a 40-digit value is a prefix there, found through the common directory", () => {
    const root = repo("sha256");
    const worktree = addWorktree(root, "feature-a");
    const head = git(worktree, "rev-parse", "HEAD");
    expect(head).toHaveLength(64);
    expect(locateFolder(worktree).objectIdLength).toBe(64);
    expect(resolveCommit(worktree, head.slice(0, 40))).toEqual({ ok: true, commitSha: head });
    expect(resolveCommit(worktree, head)).toEqual({ ok: true, commitSha: head });
  });
});
