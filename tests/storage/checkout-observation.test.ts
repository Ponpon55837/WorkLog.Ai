import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { locateFolder, worktreeNames } from "../../packages/storage/src/checkout-location.js";
import { namedCommit, standingOf } from "../helpers/git-scope.js";
import { isWorktreeName } from "../../packages/schema/src/git-facts.js";
import { resolveCommit } from "../../packages/storage/src/git-facts.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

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
  const directory = makeTemporaryDirectory(prefix);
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
  // A branch name has its own limit (a file of refs/heads): a long worktree name gets a short branch.
  git(
    root,
    "worktree",
    "add",
    "-q",
    "-b",
    /^[A-Za-z0-9._-]{1,40}$/.test(name) ? name : `b${name.length}${Math.random().toString(36).slice(2, 8)}`,
    path,
  );
  return realpathSync.native(path);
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
    expect(locateFolder(root)).toMatchObject({ kind: "main", label: "main", census: "multi" });
    expect(locateFolder(worktree)).toMatchObject({ kind: "linked", label: "linked:feature-a" });
    expect(locateFolder(plain).kind).toBeUndefined();
    expect(locateFolder(join(plain, "missing")).kind).toBeUndefined();
  });

  it("a repository with one checkout is not multiple, and a removed worktree leaves it so again", () => {
    const root = repo();
    expect(locateFolder(root).census).toBe("sole");
    const worktree = addWorktree(root, "gone");
    expect(locateFolder(root).census).toBe("multi");
    git(root, "worktree", "remove", "--force", worktree);
    expect(locateFolder(root).census).toBe("sole");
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

  it("a replay is told its position now and the gitOmitted of the first call", () => {
    const root = repo();
    addWorktree(root, "feature-a");
    const { finalize } = setup(root);
    const first = finalize("again");
    const replay = finalize("again");
    expect(replay).toMatchObject({ duplicate: true, position: "main" });
    expect(first).toHaveProperty("gitOmitted");
    expect(replay).toMatchObject({ gitOmitted: (first as { gitOmitted?: unknown }).gitOmitted });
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

describe("elsewhere in a folder that is no checkout (L-3)", () => {
  it("a record stored as made in a checkout is elsewhere when the request names a folder that is none", () => {
    const plain = tempDirectory("work-intelligence-plain-");
    const { finalize, db } = setup(plain);
    finalize("held");
    expect(finalize("held")).not.toHaveProperty("elsewhere");
    db.prepare("UPDATE sessions SET checkout = 'main' WHERE idempotency_key = 'held'").run();
    expect(finalize("held")).toMatchObject({ duplicate: true, position: "none", elsewhere: true });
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
    expect(JSON.parse(event!.details_json)).toMatchObject({ previous: { checkout: "main", commitSha: observed } });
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
    expect(namedCommit(resolveCommit(standingOf(worktree), head.slice(0, 40)))).toEqual({ ok: true, commitSha: head });
    expect(namedCommit(resolveCommit(standingOf(worktree), head))).toEqual({ ok: true, commitSha: head });
  });
});

describe("the boundaries of what a folder is (advice-a §7)", () => {
  it("a submodule or a repository with its own git dir is a main checkout (1)", () => {
    const outer = repo();
    const inner = repo();
    git(outer, "-c", "protocol.file.allow=always", "submodule", "add", "-q", inner, "sub");
    expect(locateFolder(join(outer, "sub")).kind).toBe("main");
    const separate = tempDirectory("work-intelligence-sep-");
    const gitDir = join(tempDirectory("work-intelligence-sepgit-"), "g");
    git(separate, "init", "-q", "-b", "main", `--separate-git-dir=${gitDir}`);
    expect(locateFolder(separate)).toMatchObject({ kind: "main", label: "main" });
  });

  it("a copied pointer file, or one of a worktree that was removed by hand, is no checkout (2)", () => {
    const root = repo();
    const worktree = addWorktree(root, "feature-a");
    const copy = tempDirectory("work-intelligence-copy-");
    writeFileSync(join(copy, ".git"), `gitdir: ${join(root, ".git", "worktrees", "feature-a")}\n`);
    expect(locateFolder(copy).kind).toBeUndefined();
    rmSync(join(root, ".git", "worktrees", "feature-a"), { recursive: true });
    expect(locateFolder(worktree).kind).toBeUndefined();
  });

  it("the container of a bare repository is no checkout, its worktrees are (3)", () => {
    const source = repo();
    const bare = join(tempDirectory("work-intelligence-bare-"), "repo.git");
    execFileSync("git", ["clone", "-q", "--bare", source, bare], { env: gitEnvironment() });
    expect(locateFolder(bare).kind).toBeUndefined();
    const path = join(tempDirectory("work-intelligence-bare-wt-"), "w");
    git(bare, "worktree", "add", "-q", path, "main");
    expect(locateFolder(realpathSync.native(path))).toMatchObject({ kind: "linked", label: "linked:w" });
  });

  it("a worktree directory removed without prune still makes the repository multiple (5)", () => {
    const root = repo();
    const worktree = addWorktree(root, "feature-a");
    rmSync(worktree, { recursive: true, force: true });
    expect(locateFolder(root).census).toBe("multi");
    const { finalize } = setup(root);
    expect(finalize("residue")).toMatchObject({ gitOmitted: "multiple_worktrees" });
  });

  it("a repository with no commit stores a checkout and no commit (6); a detached HEAD, a commit and no branch (7)", () => {
    const unborn = tempDirectory("work-intelligence-unborn-");
    git(unborn, "init", "-q", "-b", "main");
    const first = setup(unborn);
    first.finalize("unborn");
    expect(first.row("unborn")).toMatchObject({ checkout: "main", commit_sha: null });
    const root = repo();
    const head = git(root, "rev-parse", "HEAD");
    git(root, "checkout", "-q", "--detach");
    const second = setup(root);
    second.finalize("detached");
    expect(second.row("detached")).toMatchObject({ checkout: "main", commit_sha: head, git_branch: null });
  });

  it("worktree names of 64 and 65 characters, a space (git writes it as a dash) and non-ASCII are worktrees, whole in the label (14)", () => {
    const root = repo();
    for (const length of [64, 65]) {
      expect(locateFolder(addWorktree(root, "n".repeat(length))).label).toBe(`linked:${"n".repeat(length)}`);
    }
    expect(locateFolder(addWorktree(root, "has space")).label).toBe("linked:has-space");
    expect(locateFolder(addWorktree(root, "名稱")).label).toBe("linked:名稱");
  });

  it("the 255-character boundary is the predicate's and the column's on every platform", () => {
    expect(isWorktreeName("n".repeat(255))).toBe(true);
    expect(isWorktreeName("n".repeat(256))).toBe(false);
    const { db, finalize, row } = setup(repo());
    finalize("limit");
    const set = (name: string) =>
      db.prepare("UPDATE sessions SET checkout = ? WHERE idempotency_key = 'limit'").run(`linked:${name}`);
    set("n".repeat(255));
    expect(row("limit").checkout).toBe(`linked:${"n".repeat(255)}`);
    expect(() => set("n".repeat(256))).toThrow(/CHECK/);
  });

  it("the longest name this platform can create as a worktree is a worktree, whole in the label (14)", () => {
    const root = repo();
    const created = (length: number): string | undefined => {
      try {
        return addWorktree(root, "n".repeat(length));
      } catch {
        return undefined;
      }
    };
    // The creatable lengths end somewhere (a path limit of the platform): find the end by bisection, not by a constant.
    let low = 65;
    let high = 255;
    expect(created(low)).toBeDefined();
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (created(middle) === undefined) high = middle - 1;
      else low = middle;
    }
    expect(low).toBeGreaterThanOrEqual(65);
    // Git on a platform with no such limit makes the whole 255 (Windows may stop earlier: judged by CI).
    if (process.platform !== "win32") expect(low).toBe(255);
    expect(locateFolder(addWorktree(root, "m".repeat(low))).label).toBe(`linked:${"m".repeat(low)}`);
  });

  it("more than 256 worktrees, or a pointer file over 64 KiB, fails closed without throwing (19)", () => {
    const root = repo();
    const many = join(root, ".git", "worktrees");
    execFileSync("mkdir", ["-p", ...Array.from({ length: 260 }, (_, index) => join(many, `x${index}`))]);
    expect(locateFolder(root)).toMatchObject({ kind: "main", census: "multi" });
    const big = tempDirectory("work-intelligence-big-");
    writeFileSync(join(big, ".git"), `gitdir: ${"a".repeat(70_000)}\n`);
    expect(locateFolder(big).kind).toBeUndefined();
  });
});

describe("a start record completed in place: the four cells and the two with git (advice-a §7 item 11)", () => {
  /** start: observed or not (a second worktree beside it); done: observed or not (the worktree is gone or still there). */
  for (const [startObserved, doneObserved] of [
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ] as const) {
    it(`start ${startObserved ? "observed" : "unconfirmed"}, completion ${doneObserved ? "observed" : "unconfirmed"}`, () => {
      const root = repo();
      const first = git(root, "rev-parse", "HEAD");
      const worktree = startObserved ? undefined : addWorktree(root, "side");
      const { finalize, row, events } = setup(root);
      finalize("cell", { verification: { status: "in_progress" } });
      const begun = row("cell");
      expect(begun.checkout).toBe(startObserved ? "main" : null);
      expect(events(begun.id, "startSource")).toHaveLength(startObserved ? 1 : 0);
      if (startObserved && !doneObserved) addWorktree(root, "late");
      if (!startObserved && doneObserved) git(root, "worktree", "remove", "--force", worktree!);
      git(root, "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "moved");
      const moved = git(root, "rev-parse", "HEAD");
      finalize("cell", { verification: { status: "passed" } });
      expect(row("cell")).toMatchObject(
        doneObserved ? { checkout: "main", commit_sha: moved } : { checkout: null, commit_sha: null },
      );
      const kept = events(begun.id, "startSource");
      expect(kept).toHaveLength(startObserved ? 1 : 0);
      if (startObserved) expect(JSON.parse(kept[0]!.details_json)).toMatchObject({ headCommit: first });
    });
  }

  it("the completion sends git: its claim is stored whichever way the start went", () => {
    for (const startObserved of [true, false]) {
      const root = repo();
      if (!startObserved) addWorktree(root, "side");
      const { finalize, row } = setup(root);
      finalize("sent", { verification: { status: "in_progress" } });
      addWorktree(root, "late");
      const claimed = git(root, "rev-parse", "HEAD");
      finalize("sent", { verification: { status: "passed" }, git: { commitSha: claimed } });
      expect(row("sent")).toMatchObject({ checkout: null, commit_sha: claimed });
    }
  });
});

describe("a replay and a metadata write that touches no Git (advice-a §7 items 12, 13)", () => {
  it("a replay writes nothing: the row is the record's own, whatever the checkout now shows", () => {
    const root = repo();
    const { finalize, row, db } = setup(root);
    finalize("replay");
    const before = JSON.stringify(row("replay"));
    const revision = db.prepare("SELECT change_seq FROM sessions WHERE idempotency_key = 'replay'").get();
    git(root, "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "moved");
    addWorktree(root, "side");
    finalize("replay", { git: { commitSha: git(root, "rev-parse", "HEAD") } });
    expect(JSON.stringify(row("replay"))).toBe(before);
    expect(db.prepare("SELECT change_seq FROM sessions WHERE idempotency_key = 'replay'").get()).toEqual(revision);
  });

  it("a metadata write that sends no git leaves checkout alone", () => {
    const root = repo();
    const { store, finalize, row } = setup(root);
    finalize("untouched");
    store.updateSessionMetadata({ sessionId: row("untouched").id, changedFiles: ["a.txt"] });
    expect(row("untouched").checkout).toBe("main");
  });
});

describe("whether a main checkout is the only one is a fact read from files, and a read that failed is not 'none' (#706 M-2)", () => {
  const commonDirOf = (root: string) => git(root, "rev-parse", "--path-format=absolute", "--git-common-dir");

  it("a --separate-git-dir checkout and a submodule count their worktrees, not the name of their git dir (E3, E4)", () => {
    const separate = tempDirectory("work-intelligence-sep-");
    const gitDir = join(tempDirectory("work-intelligence-sepgit-"), "g");
    git(separate, "init", "-q", "-b", "main", `--separate-git-dir=${gitDir}`);
    writeFileSync(join(separate, "a.txt"), "a\n");
    git(separate, "add", ".");
    git(separate, "commit", "-q", "-m", "first");
    expect(locateFolder(separate)).toMatchObject({ kind: "main", census: "sole" });
    const linked = addWorktree(separate, "beside");
    expect(locateFolder(separate)).toMatchObject({ kind: "main", census: "multi" });
    expect(locateFolder(linked)).toMatchObject({ kind: "linked", label: "linked:beside" });

    const outer = repo();
    const inner = repo();
    git(outer, "-c", "protocol.file.allow=always", "submodule", "add", "-q", inner, "sub");
    const sub = join(outer, "sub");
    expect(locateFolder(sub)).toMatchObject({ kind: "main", census: "sole" });
    git(sub, "worktree", "add", "-q", "-b", "b1", join(tempDirectory("work-intelligence-subwt-"), "w"));
    expect(locateFolder(sub)).toMatchObject({ kind: "main", census: "multi" });
  });

  it("a config that cannot be read, or says nothing of core.bare, leaves the census unknown, and the finalize stores no HEAD (E1)", () => {
    for (const damage of ["directory", "no-bare"] as const) {
      const root = repo();
      const config = join(commonDirOf(root), "config");
      if (damage === "directory") {
        rmSync(config);
        mkdirSync(config);
      } else {
        writeFileSync(config, readFileSync(config, "utf8").replace(/^\s*bare\s*=.*$/m, ""));
      }
      expect(locateFolder(root)).toMatchObject({ kind: "main", census: "unknown" });
      const { finalize, row } = setup(root);
      expect(finalize(`damaged-${damage}`)).toMatchObject({ gitOmitted: "unreadable" });
      expect(row(`damaged-${damage}`)).toMatchObject({ checkout: null, commit_sha: null, git_branch: null });
    }
  });

  it("a worktrees entry that is not a folder is a read that failed (unknown), not an absent one (sole) (E1b)", () => {
    const root = repo();
    writeFileSync(join(commonDirOf(root), "worktrees"), "not a folder\n");
    expect(locateFolder(root)).toMatchObject({ kind: "main", census: "unknown" });
    expect(worktreeNames(commonDirOf(root), 1)).toMatchObject({ names: [], failed: true });
  });

  it("the walk stops at the entry after the limit, whatever the folder holds (O(limit), L-4)", () => {
    const root = repo();
    const many = join(commonDirOf(root), "worktrees");
    for (let index = 0; index < 600; index += 1) mkdirSync(join(many, `x${index}`), { recursive: true });
    expect(worktreeNames(commonDirOf(root), 1)).toMatchObject({ failed: false, more: true });
    expect(worktreeNames(commonDirOf(root), 1).names).toHaveLength(1);
    expect(worktreeNames(commonDirOf(root), 600)).toMatchObject({ failed: false, more: false });
    expect(worktreeNames(join(root, "no-such-folder"), 1)).toEqual({ names: [], more: false, failed: false });
  });
});

describe("the files Git itself reads to find a git dir (#706 L-1, L-2)", () => {
  it("a .git that is a link to the git dir, or to a pointer file, names that repository, and its HEAD is read (E10)", () => {
    const root = repo();
    const holder = tempDirectory("work-intelligence-link-");
    symlinkSync(join(root, ".git"), join(holder, ".git"), "dir");
    expect(locateFolder(holder)).toMatchObject({ kind: "main", label: "main" });
    expect(realpathSync.native(git(holder, "rev-parse", "--absolute-git-dir"))).toBe(
      realpathSync.native(join(root, ".git")),
    );
    const { finalize, row } = setup(holder);
    finalize("link");
    expect(row("link")).toMatchObject({ checkout: "main", commit_sha: git(root, "rev-parse", "HEAD") });
  });

  it("a relative gitdir is taken from the real folder, so a folder registered through a link names the same repository (E9)", () => {
    const outer = tempDirectory("work-intelligence-relroot-");
    const folder = join(outer, "folder");
    mkdirSync(folder);
    git(folder, "init", "-q", "-b", "main", `--separate-git-dir=${join(outer, "g")}`);
    // Git for Windows marks a `.git` file hidden, and Node cannot truncate a hidden file: remove it, then write.
    rmSync(join(folder, ".git"));
    writeFileSync(join(folder, ".git"), "gitdir: ../g\n");
    const alias = join(tempDirectory("work-intelligence-alias-"), "alias");
    symlinkSync(folder, alias, "dir");
    expect(realpathSync.native(git(alias, "rev-parse", "--absolute-git-dir"))).toBe(
      realpathSync.native(join(outer, "g")),
    );
    expect(locateFolder(folder)).toMatchObject({ kind: "main", gitDir: join(outer, "g") });
    expect(locateFolder(alias)).toMatchObject({ kind: "main", gitDir: join(outer, "g"), realRoot: folder });
  });

  it("a pointer file is read as Git reads it: `gitdir: ` and the path, CRLF dropped, no other spelling (E5, E6, E8)", () => {
    const root = repo();
    const target = join(root, ".git");
    const at = (text: string) => {
      const folder = tempDirectory("work-intelligence-pointer-");
      writeFileSync(join(folder, ".git"), text);
      return locateFolder(folder).kind;
    };
    expect(at(`gitdir: ${target}\n`)).toBe("main");
    expect(at(`gitdir: ${target}\r\n`)).toBe("main");
    expect(at(`gitdir:${target}\n`)).toBeUndefined();
    expect(at(`gitdir:  ${target}\n`)).toBeUndefined();
    expect(at(`gitdir: ${target} \n`)).toBeUndefined();
    expect(at(`# comment\ngitdir: ${target}\n`)).toBeUndefined();
    expect(at(`GITDIR: ${target}\n`)).toBeUndefined();
  });
});
