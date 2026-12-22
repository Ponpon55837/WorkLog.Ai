import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isCommitPrefix, isFullOid, isValidBranchName, isWorktreeName } from "../../packages/schema/src/git-facts.js";
import { locateFolder } from "../../packages/storage/src/checkout-location.js";
import { resolveCommit, storedGitOf, toCommitOid } from "../../packages/storage/src/git-facts.js";
import { importedGitFacts } from "../../packages/storage/src/project-data-stored-lists.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { held, headOf, namedCommit, observedHead, standingOf } from "../helpers/git-scope.js";
import { gitSpawn, subcommandOf } from "../helpers/git-spawn.js";

vi.mock("node:child_process", async (importOriginal) =>
  (await import("../helpers/git-spawn.js")).withGitSpawn(await importOriginal()),
);

const directories: string[] = [];
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  gitSpawn.reset();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/**
 * Git in `cwd` by `-C`, with no `GIT_*` variable of the caller's: run from a hook, `GIT_DIR` would send these commands
 * to the repository that runs the hook.
 */
const gitEnvironment = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-C", cwd, "-c", "user.name=Fictional", "-c", "user.email=fictional@example.invalid", ...args],
    { encoding: "utf8", env: gitEnvironment(), stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}

function repo(format: "sha1" | "sha256" = "sha1"): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-git-facts-")));
  directories.push(root);
  git(root, "init", "-q", "-b", "main", `--object-format=${format}`);
  git(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "first");
  return root;
}

/** `resolveCommit` for a value that must not start a process: no Git process of the product is started by it. */
function resolvedWithoutProcess(...args: Parameters<typeof resolveCommit>): ReturnType<typeof resolveCommit> {
  const before = gitSpawn.calls.length;
  const resolution = resolveCommit(...args);
  expect(gitSpawn.calls.length).toBe(before);
  return resolution;
}

/** Two blob contents whose object ids share the first `length` hex digits, found by counting (about 16^length tries). */
function collidingBlobs(algorithm: "sha1" | "sha256", length: number): [string, string] {
  const seen = new Map<string, string>();
  for (let index = 0; ; index += 1) {
    const content = `blob ${index}\n`;
    const header = `blob ${Buffer.byteLength(content)}\0${content}`;
    const prefix = createHash(algorithm).update(header).digest("hex").slice(0, length);
    const other = seen.get(prefix);
    if (other !== undefined) return [other, content];
    seen.set(prefix, content);
  }
}

function writeBlob(root: string, content: string): string {
  return execFileSync("git", ["-C", root, "hash-object", "-w", "--stdin"], {
    input: content,
    encoding: "utf8",
    env: gitEnvironment(),
  }).trim();
}

describe("resolveCommit on real repositories", () => {
  it("resolves a prefix to the complete id, in two processes", () => {
    const root = repo();
    const head = git(root, "rev-parse", "HEAD");
    expect(namedCommit(resolveCommit(standingOf(root), head.slice(0, 7)))).toEqual({ ok: true, commitSha: head });
    // The witness (which lists the objects), then one process pinned to it that asks the type.
    expect(gitSpawn.calls.map(subcommandOf)).toEqual(["witness", "cat-file"]);
    expect(gitSpawn.calls.flatMap((call) => call.args).some((argument) => argument.includes("^{commit}"))).toBe(false);
  });

  it("resolves an upper-case prefix and stores lower case", () => {
    const root = repo();
    const head = git(root, "rev-parse", "HEAD");
    expect(namedCommit(resolveCommit(standingOf(root), head.slice(0, 9).toUpperCase()))).toEqual({
      ok: true,
      commitSha: head,
    });
  });

  it("accepts a complete id as a claim with no process, in lower case", () => {
    const root = repo();
    const claim = "ab".repeat(20);
    expect(namedCommit(resolvedWithoutProcess(standingOf(root), claim.toUpperCase()))).toEqual({
      ok: true,
      commitSha: claim,
    });
    expect(namedCommit(resolvedWithoutProcess(undefined, claim))).toEqual({ ok: true, commitSha: claim });
  });

  it("does not take a branch named like hex for a commit", () => {
    const root = repo();
    git(root, "branch", "1234567");
    const result = resolveCommit(standingOf(root), "1234567");
    expect(result).toMatchObject({ ok: false, rejection: { code: "commit_not_found" } });
  });

  it("rejects the prefix of an annotated tag's own id: it names a tag object, not a commit", () => {
    const root = repo();
    git(root, "tag", "-a", "v1", "-m", "release");
    const tag = git(root, "rev-parse", "v1");
    expect(git(root, "cat-file", "-t", tag)).toBe("tag");
    const result = resolveCommit(standingOf(root), tag.slice(0, 10));
    expect(result).toMatchObject({ ok: false, rejection: { code: "commit_not_found" } });
    expect(result.ok === false && result.rejection.reason).toContain("not a commit");
  });

  it("rejects a prefix that names a blob or a tree", () => {
    const root = repo();
    const tree = git(root, "rev-parse", "HEAD^{tree}");
    const blob = git(root, "rev-parse", "HEAD:a.txt");
    for (const id of [tree, blob]) {
      expect(resolveCommit(standingOf(root), id.slice(0, 8))).toMatchObject({
        ok: false,
        rejection: { code: "commit_not_found" },
      });
    }
  });

  it("rejects a prefix nothing starts with", () => {
    const root = repo();
    const head = git(root, "rev-parse", "HEAD");
    const missing = head.startsWith("0000000") ? "fffffff" : "0000000";
    expect(resolveCommit(standingOf(root), missing)).toMatchObject({
      ok: false,
      rejection: { code: "commit_not_found" },
    });
  });

  it("rejects a prefix two objects start with", () => {
    const root = repo();
    const [first, second] = collidingBlobs("sha1", 7);
    const ids = [writeBlob(root, first), writeBlob(root, second)];
    expect(ids[0]!.slice(0, 7)).toBe(ids[1]!.slice(0, 7));
    expect(resolveCommit(standingOf(root), ids[0]!.slice(0, 7))).toMatchObject({
      ok: false,
      rejection: { code: "commit_ambiguous" },
    });
  });

  it("asks no repository above a folder that is not a checkout", () => {
    const root = repo();
    const head = git(root, "rev-parse", "HEAD");
    const inner = join(root, "packages", "inner");
    mkdirSync(inner, { recursive: true });
    expect(locateFolder(inner).kind).toBeUndefined();
    expect(resolvedWithoutProcess(standingOf(inner), head.slice(0, 8))).toMatchObject({
      ok: false,
      rejection: { code: "commit_unresolvable" },
    });
  });

  it("is unresolvable when git fails", () => {
    const root = repo();
    const head = git(root, "rev-parse", "HEAD");
    gitSpawn.answer = () => ({ fail: true, stdout: "" });
    expect(resolveCommit(standingOf(root), "abcdef1")).toMatchObject({
      ok: false,
      rejection: { code: "commit_unresolvable" },
    });
    // The process after the witness fails: the prefix names an object, and its type cannot be asked.
    gitSpawn.reset();
    gitSpawn.answer = (call) => (subcommandOf(call) === "cat-file" ? { fail: true } : undefined);
    expect(resolveCommit(standingOf(root), head.slice(0, 8))).toMatchObject({
      ok: false,
      rejection: { code: "commit_unresolvable" },
    });
  });

  it("never starts git for a value that is not hex (a leading dash is no option)", () => {
    expect(resolvedWithoutProcess(standingOf(repo()), "--output=x")).toMatchObject({ ok: false });
    expect(resolvedWithoutProcess(standingOf(repo()), "-abcdef1")).toMatchObject({ ok: false });
  });

  it("handles a SHA-256 repository: a 40-digit prefix is a prefix, a 64-digit id a claim", () => {
    const root = repo("sha256");
    const head = git(root, "rev-parse", "HEAD");
    expect(head).toHaveLength(64);
    expect(namedCommit(resolveCommit(standingOf(root), head.slice(0, 40)))).toEqual({ ok: true, commitSha: head });
    expect(namedCommit(resolvedWithoutProcess(standingOf(root), head.toUpperCase()))).toEqual({
      ok: true,
      commitSha: head,
    });
    const [first, second] = collidingBlobs("sha256", 7);
    const ids = [writeBlob(root, first), writeBlob(root, second)];
    expect(resolveCommit(standingOf(root), ids[0]!.slice(0, 7))).toMatchObject({
      ok: false,
      rejection: { code: "commit_ambiguous" },
    });
  });
});

describe("write entry points", () => {
  function setup() {
    const root = repo();
    const store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    store.updateProject(store.addProject("facts", root).id, { status: "tracked" });
    const finalize = (key: string, gitInput?: { branch?: string; commitSha?: string }) =>
      store.finalizeSession({
        projectRoot: root,
        idempotencyKey: key,
        title: key,
        summary: `${key} summary.`,
        changedFiles: [],
        verification: { status: "passed" },
        ...(gitInput ? { git: gitInput } : {}),
      });
    const stored = (id: string) =>
      (store as unknown as { db: DatabaseSync }).db
        .prepare("SELECT commit_sha, git_branch FROM sessions WHERE id = ?")
        .get(id);
    return { root, store, finalize, stored };
  }

  it("finalize stores the resolved id of a prefix, and rejects an unknown or ambiguous one with its code", () => {
    const { root, finalize, stored } = setup();
    const head = git(root, "rev-parse", "HEAD");
    const done = finalize("by-prefix", { branch: "main", commitSha: head.slice(0, 8).toUpperCase() });
    if (done.outcome !== "finalized") throw new Error("expected finalized");
    expect(stored(done.session.id)).toEqual({ commit_sha: head, git_branch: "main" });
    expect(finalize("unknown", { commitSha: head.startsWith("0000000") ? "fffffff" : "0000000" })).toMatchObject({
      outcome: "rejected",
      code: "commit_not_found",
      field: "git.commitSha",
    });
    const [first, second] = collidingBlobs("sha1", 7);
    const ids = [writeBlob(root, first), writeBlob(root, second)];
    expect(finalize("tie", { commitSha: ids[0]!.slice(0, 7) })).toMatchObject({
      outcome: "rejected",
      code: "commit_ambiguous",
    });
  });

  it("a prefix sent to a folder that is not a checkout is rejected as unresolvable; a complete id is stored", () => {
    const store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    const plain = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-git-plain-")));
    directories.push(plain);
    store.updateProject(store.addProject("plain", plain).id, { status: "tracked" });
    const send = (commitSha: string) =>
      store.finalizeSession({
        projectRoot: plain,
        idempotencyKey: `plain-${commitSha.length}`,
        title: "plain",
        summary: "plain summary.",
        changedFiles: [],
        verification: { status: "passed" },
        git: { commitSha },
      });
    expect(send("abcdef1")).toMatchObject({ outcome: "rejected", code: "commit_unresolvable" });
    expect(send("A".repeat(40))).toMatchObject({
      outcome: "finalized",
      session: { commitSha: "a".repeat(40) },
    });
  });

  it("finalize drops an observed branch Git would not take, and the write still succeeds", () => {
    const { root, finalize, stored } = setup();
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/.invalid\n");
    const done = finalize("observed");
    if (done.outcome !== "finalized") throw new Error("expected finalized");
    expect(stored(done.session.id)).toMatchObject({ git_branch: null });
  });

  it("updateSessionMetadata resolves a prefix and rejects what it cannot", () => {
    const { root, store, finalize, stored } = setup();
    const head = git(root, "rev-parse", "HEAD");
    const done = finalize("meta");
    if (done.outcome !== "finalized") throw new Error("expected finalized");
    const missing = head.startsWith("0000000") ? "fffffff" : "0000000";
    expect(store.updateSessionMetadata({ sessionId: done.session.id, git: { commitSha: missing } })).toMatchObject({
      outcome: "rejected",
      code: "commit_not_found",
    });
    expect(
      store.updateSessionMetadata({ sessionId: done.session.id, git: { commitSha: head.slice(0, 7) } }),
    ).toMatchObject({
      outcome: "updated",
    });
    expect(stored(done.session.id)).toMatchObject({ commit_sha: head });
  });
  it("a call repeated after the repository changed answers as it did, and does not ask the repository", () => {
    const { root, finalize, stored } = setup();
    const head = git(root, "rev-parse", "HEAD");
    const sent = { branch: "main", commitSha: head.slice(0, 8) };
    const first = finalize("replayed", sent);
    if (first.outcome !== "finalized") throw new Error("expected finalized");
    renameSync(join(root, ".git"), join(root, ".git-away"));
    const again = finalize("replayed", sent);
    expect(again).toMatchObject({ outcome: "finalized", duplicate: true, session: { id: first.session.id } });
    expect(stored(first.session.id)).toEqual({ commit_sha: head, git_branch: "main" });
    // A call that writes still asks, and is refused: the folder is no longer a checkout.
    expect(finalize("another", sent)).toMatchObject({ outcome: "rejected", code: "commit_unresolvable" });
  });

  it("a start record repeated unchanged is told before the repository is asked", () => {
    const { root, store, finalize } = setup();
    const head = git(root, "rev-parse", "HEAD");
    const sent = { commitSha: head.slice(0, 8) };
    const start = (summary: string) =>
      store.finalizeSession({
        projectRoot: root,
        idempotencyKey: "start-key",
        title: "start",
        summary,
        changedFiles: [],
        verification: { status: "in_progress" },
        git: sent,
      });
    const opened = start("start summary.");
    if (opened.outcome !== "finalized") throw new Error("expected finalized");
    renameSync(join(root, ".git"), join(root, ".git-away"));
    expect(start("start summary.")).toMatchObject({ outcome: "finalized", duplicate: true });
    // Completing the start record writes, so it asks.
    expect(finalize("start-key", sent)).toMatchObject({ outcome: "rejected", code: "commit_unresolvable" });
  });

  it("updateSessionMetadata repeating the prefix of the commit the record holds does not ask the repository", () => {
    const { root, store, finalize, stored } = setup();
    const head = git(root, "rev-parse", "HEAD");
    const done = finalize("meta-replay", { commitSha: head });
    if (done.outcome !== "finalized") throw new Error("expected finalized");
    renameSync(join(root, ".git"), join(root, ".git-away"));
    expect(
      store.updateSessionMetadata({ sessionId: done.session.id, git: { commitSha: head.slice(0, 7).toUpperCase() } }),
    ).toMatchObject({ outcome: "updated" });
    expect(stored(done.session.id)).toMatchObject({ commit_sha: head });
    const other = "0".repeat(7) === head.slice(0, 7) ? "f".repeat(7) : "0".repeat(7);
    expect(store.updateSessionMetadata({ sessionId: done.session.id, git: { commitSha: other } })).toMatchObject({
      outcome: "rejected",
      code: "commit_unresolvable",
    });
  });

  /*
   * outcome = replay ?? idempotency_conflict ?? reject(request) ?? reject(git) ?? write, decided in the transaction: what
   * the repository said before it is carried in, and said last.
   */
  it("a key another project holds is a conflict, whatever the repository says", () => {
    const { root, store, finalize } = setup();
    const head = git(root, "rev-parse", "HEAD");
    expect(finalize("shared", { commitSha: head.slice(0, 8) })).toMatchObject({ outcome: "finalized" });
    const plain = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-git-plain-")));
    directories.push(plain);
    // A second project in the same database, whose folder is not a checkout, so the prefix cannot be asked.
    store.updateProject(store.addProject("plain", plain).id, { status: "tracked" });
    const sent = {
      projectRoot: plain,
      idempotencyKey: "shared",
      title: "shared",
      summary: "shared summary.",
      changedFiles: [],
      verification: { status: "passed" as const },
      git: { commitSha: head.slice(0, 8) },
    };
    expect(store.finalizeSession(sent)).toMatchObject({ outcome: "idempotency_conflict" });
    // Not a refusal of the repository: the same request with a key nobody holds is refused as unresolvable.
    expect(store.finalizeSession({ ...sent, idempotencyKey: "unheld" })).toMatchObject({
      outcome: "rejected",
      code: "commit_unresolvable",
    });
  });

  it("a same-key call that commits after the question was asked is answered as a repeat, though git then fails", () => {
    const { root, store, finalize, stored } = setup();
    const head = git(root, "rev-parse", "HEAD");
    const sent = { branch: "main", commitSha: head.slice(0, 8) };
    const sessions = (store as unknown as { sessions: { storedCallOf: (...args: unknown[]) => unknown } }).sessions;
    const original = sessions.storedCallOf.bind(sessions);
    let raced: ReturnType<typeof finalize> | undefined;
    let asked = false;
    sessions.storedCallOf = (...args: unknown[]) => {
      const seen = original(...args);
      if (!asked) {
        asked = true;
        // The other call (another process) commits after this one found no record and before its transaction opens;
        // this call's repository is then gone.
        raced = finalize("raced", sent);
        renameSync(join(root, ".git"), join(root, ".git-away"));
      }
      return seen;
    };
    const answered = finalize("raced", sent);
    if (raced?.outcome !== "finalized") throw new Error("the competing call did not finalize");
    expect(answered).toMatchObject({ outcome: "finalized", duplicate: true, session: { id: raced.session.id } });
    expect(stored(raced.session.id)).toEqual({ commit_sha: head, git_branch: "main" });
  });

  it("a request the store refuses for its own contradiction is told so before the repository's refusal", () => {
    const { root, store } = setup();
    const head = git(root, "rev-parse", "HEAD");
    renameSync(join(root, ".git"), join(root, ".git-away"));
    expect(
      store.finalizeSession({
        projectRoot: root,
        idempotencyKey: "contradiction",
        title: "contradiction",
        summary: "contradiction summary.",
        changedFiles: [],
        verification: { status: "passed" },
        startedAt: "2030-01-02T00:00:00.000Z",
        completedAt: "2030-01-01T00:00:00.000Z",
        git: { commitSha: head.slice(0, 8) },
      }),
    ).toMatchObject({ outcome: "rejected", code: "started_after_completed" });
  });

  it("updateSessionMetadata: the commit another writer stored after the row was read is a repeat, not a refusal", () => {
    const { root, store, finalize, stored } = setup();
    const head = git(root, "rev-parse", "HEAD");
    const done = finalize("meta-race", { commitSha: "a".repeat(40) });
    if (done.outcome !== "finalized") throw new Error("expected finalized");
    const seam = store as unknown as { checkProjectById: (projectId: string) => unknown };
    const original = seam.checkProjectById.bind(store);
    let raced = false;
    seam.checkProjectById = (projectId: string) => {
      const decision = original(projectId);
      if (!raced) {
        raced = true;
        // Another writer stores the commit, then the repository goes away: the prefix cannot be asked any more.
        expect(store.updateSessionMetadata({ sessionId: done.session.id, git: { commitSha: head } })).toMatchObject({
          outcome: "updated",
        });
        renameSync(join(root, ".git"), join(root, ".git-away"));
      }
      return decision;
    };
    expect(
      store.updateSessionMetadata({ sessionId: done.session.id, git: { commitSha: head.slice(0, 8) } }),
    ).toMatchObject({ outcome: "updated" });
    expect(stored(done.session.id)).toMatchObject({ commit_sha: head });
  });
});

describe("predicates", () => {
  it("commit prefixes are 7 to 64 hex digits", () => {
    for (const ok of ["abcdef1", "ABCDEF1", "a".repeat(40), "a".repeat(64)]) expect(isCommitPrefix(ok)).toBe(true);
    for (const bad of ["", "abcdef", "abc", "g".repeat(7), "a".repeat(65), " abcdef1", "abcdef1\n"]) {
      expect(isCommitPrefix(bad)).toBe(false);
    }
    expect(isFullOid("a".repeat(40))).toBe(true);
    expect(isFullOid("a".repeat(64))).toBe(true);
    expect(isFullOid("a".repeat(41))).toBe(false);
  });

  const BRANCHES: Array<[string, boolean]> = [
    ["main", true],
    ["feature/x", true],
    ["@", true],
    ["1234567", true],
    ["a.b", true],
    ["HEAD", false],
    ["", false],
    ["-x", false],
    ["/a", false],
    ["a/", false],
    ["a//b", false],
    ["a..b", false],
    ["a@{b", false],
    ["a b", false],
    ["a~b", false],
    ["a^b", false],
    ["a:b", false],
    ["a?b", false],
    ["a*b", false],
    ["a[b", false],
    ["a\\b", false],
    ["a.lock", false],
    ["x/.hidden", false],
    [".invalid", false],
    ["a.", false],
    ["a\u0007b", false],
  ];
  it("branch names match git check-ref-format --branch", () => {
    const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-git-ref-")));
    directories.push(scratch);
    git(scratch, "init", "-q");
    for (const [name, expected] of BRANCHES) {
      expect(isValidBranchName(name), name).toBe(expected);
      let real = true;
      try {
        git(scratch, "check-ref-format", "--branch", name);
      } catch {
        real = false;
      }
      if (name !== "") expect(real, `git: ${name}`).toBe(expected);
    }
    expect(isValidBranchName("a".repeat(301))).toBe(false);
  });

  it("worktree names are one path segment", () => {
    for (const ok of ["wt", "my worktree", "日本語"]) expect(isWorktreeName(ok)).toBe(true);
    for (const bad of ["", ".", "..", "a/b", "a\\b", "a\u0000b", "x".repeat(256)])
      expect(isWorktreeName(bad)).toBe(false);
  });

  it("a read of HEAD gives a lower-case complete id and a branch Git takes, and a branch only with its commit", () => {
    const root = repo();
    git(root, "branch", "feature/Upper");
    git(root, "checkout", "-q", "feature/Upper");
    expect(headOf(root)).toEqual({
      checkout: "main",
      branch: "feature/Upper",
      commitSha: git(root, "rev-parse", "HEAD"),
    });
  });
});

describe("import disposition", () => {
  it("keeps a complete id (lower case) and a hex prefix, and turns anything else into NULL, never refusing the row", () => {
    const row = (commit_sha: unknown, git_branch: unknown) => ({ id: "s", commit_sha, git_branch }) as never;
    expect(importedGitFacts("sessions", row("A".repeat(40), "main"))).toMatchObject({
      commit_sha: "a".repeat(40),
      git_branch: "main",
    });
    expect(importedGitFacts("sessions", row("abcdef1", "main"))).toMatchObject({ commit_sha: "abcdef1" });
    // Hexadecimal digits have one lower-case spelling, so a prefix is stored in it as a complete id is.
    expect(importedGitFacts("sessions", row("FeEd5Ee", "main"))).toMatchObject({ commit_sha: "feed5ee" });
    expect(importedGitFacts("sessions", row("ABCDEF1234", "main"))).toMatchObject({ commit_sha: "abcdef1234" });
    expect(importedGitFacts("sessions", row("Not-A-Sha", ".bad"))).toMatchObject({
      commit_sha: null,
      git_branch: null,
    });
    expect(importedGitFacts("sessions", row(null, null))).toMatchObject({ commit_sha: null, git_branch: null });
    const same = row("a".repeat(40), "main");
    expect(importedGitFacts("sessions", same)).toBe(same);
    const other = { id: "p", commit_sha: "x" } as never;
    expect(importedGitFacts("projects" as never, other)).toBe(other);
  });
});

describe("an imported commit prefix", () => {
  it("is found by the commit filter in either spelling", () => {
    const source = new WorkIntelligenceStore(":memory:");
    const target = new WorkIntelligenceStore(":memory:");
    stores.push(source, target);
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-git-import-")));
    directories.push(root);
    const project = source.addProject("imported", root);
    source.updateProject(project.id, { status: "tracked" });
    const made = source.finalizeSession({
      projectRoot: root,
      idempotencyKey: "mixed",
      title: "mixed",
      summary: "mixed summary.",
      changedFiles: [],
      verification: { status: "passed" },
      git: { commitSha: "d".repeat(40) },
    });
    if (made.outcome !== "finalized") throw new Error("expected finalized");
    const bundle = source.exportProjectData({ type: "project", projectId: project.id });
    bundle.tables.sessions![0]!.commit_sha = "FeEd5Ee";
    const destination = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-git-import-to-")));
    directories.push(destination);
    target.importProjectData({ bundle, remap: [{ from: root, to: destination }], strategy: "newer-wins" } as never);
    const targetProject = target.listProjects()[0]!;
    target.updateProject(targetProject.id, { status: "tracked" });
    const found = (commitSha: string) => {
      const listed = target.listSessionsForAgent({ projectId: targetProject.id, commitSha });
      return listed.outcome === "sessions" ? listed.items.length : listed.outcome;
    };
    expect(found("feed5ee")).toBe(1);
    expect(found("FEED5EE")).toBe(1);
  });
});

describe("storedGitOf: the three columns of the three shapes of a Session's Git facts", () => {
  const commit = "ab".repeat(20);

  it("an observation stores the checkout it was read in, with its commit and branch", () => {
    expect(storedGitOf({ observed: held(observedHead(commit, "linked:wt", "feature")) })).toEqual({
      commitSha: commit,
      branch: "feature",
      checkout: "linked:wt",
    });
    // A repository with no commit yet: the checkout alone.
    expect(storedGitOf({ observed: held(observedHead(undefined)) })).toEqual({
      commitSha: null,
      branch: null,
      checkout: "main",
    });
  });

  it("a claim never has a checkout, whatever it holds", () => {
    expect(storedGitOf({ claimed: { commitSha: toCommitOid(commit)!, branch: "feature" } })).toEqual({
      commitSha: commit,
      branch: "feature",
      checkout: null,
    });
    expect(storedGitOf({ claimed: { branch: "feature" } })).toEqual({
      commitSha: null,
      branch: "feature",
      checkout: null,
    });
  });

  it("nothing stored is three NULL columns", () => {
    expect(storedGitOf({})).toEqual({ commitSha: null, branch: null, checkout: null });
    expect(storedGitOf({ omitted: "unreadable" })).toEqual({ commitSha: null, branch: null, checkout: null });
  });
});
