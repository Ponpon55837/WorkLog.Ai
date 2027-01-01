import { execFileSync } from "node:child_process";
import { realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  completionFacts,
  nextGitFacts,
  toCommitOid,
  type SentGit,
  type StoredGit,
} from "../../packages/storage/src/git-facts.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { headOf, held as heldAs, standingOf } from "../helpers/git-scope.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * G = (commit, branch, checkout) is replaced as a whole (#706 A3 round 3, M-4; ruling-a3-rt.md section 2):
 *   next(G, sent) = G when nothing is sent or every sent value equals the stored one, else (sent.commit, sent.branch, NULL)
 *   done(w, sent, now) is one function for the finalize that completes a start record and the metadata update that does.
 */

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

function repo(): string {
  const root = tempDirectory("work-intelligence-g-");
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "first");
  return root;
}

function commit(root: string): string {
  git(root, "commit", "-q", "--allow-empty", "-m", "next");
  return git(root, "rev-parse", "HEAD");
}

function addWorktree(root: string, name: string): string {
  const path = join(tempDirectory("work-intelligence-g-wt-"), name);
  git(root, "worktree", "add", "-q", "-b", name, path);
  return realpathSync.native(path);
}

function setup(root: string) {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  store.updateProject(store.addProject("facts", root).id, { status: "tracked" });
  const db = (store as unknown as { db: DatabaseSync }).db;
  const finalize = (key: string, extra: Record<string, unknown> = {}) =>
    store.finalizeSession({
      projectRoot: root,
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
  const events = (sessionId: string) =>
    db
      .prepare(
        "SELECT details_json FROM work_events WHERE session_id = ? AND json_extract(details_json, '$.field') = 'git'",
      )
      .all(sessionId)
      .map((event) => JSON.parse((event as { details_json: string }).details_json) as Record<string, unknown>);
  return { store, db, finalize, row, events };
}

const X = "a".repeat(40);
const Y = "b".repeat(40);
const held = (commitSha: string | null, branch: string | null, checkout: string | null): StoredGit => ({
  commitSha,
  branch,
  checkout,
});
const sent = (commitSha?: string, branch?: string): SentGit => ({
  ...(commitSha === undefined ? {} : { commitSha: toCommitOid(commitSha)! }),
  ...(branch === undefined ? {} : { branch }),
});

describe("nextGitFacts: the whole of G is replaced, never merged column by column", () => {
  it("keeps G when nothing is sent, or when every value sent equals the stored one", () => {
    const g = held(X, "main", "main");
    expect(nextGitFacts(g, undefined)).toBe(g);
    expect(nextGitFacts(g, {})).toBe(g);
    expect(nextGitFacts(g, sent(X))).toBe(g);
    expect(nextGitFacts(g, sent(undefined, "main"))).toBe(g);
    expect(nextGitFacts(g, sent(X, "main"))).toBe(g);
  });

  it("replaces all three columns with what was sent when any value differs", () => {
    const g = held(X, "main", "main");
    expect(nextGitFacts(g, sent(Y))).toEqual(held(Y, null, null));
    expect(nextGitFacts(g, sent(undefined, "other"))).toEqual(held(null, "other", null));
    expect(nextGitFacts(g, sent(X, "other"))).toEqual(held(X, "other", null));
    expect(nextGitFacts(g, sent(Y, "main"))).toEqual(held(Y, "main", null));
  });

  it("treats a claim like an observation: a claim over a claim is replaced as a whole too", () => {
    expect(nextGitFacts(held(X, null, null), sent(undefined, "topic"))).toEqual(held(null, "topic", null));
    expect(nextGitFacts(held(null, "topic", null), sent(X))).toEqual(held(X, null, null));
  });
});

describe("updateSessionMetadata correcting Git (M-4)", () => {
  it("a commit alone leaves no branch beside it; a branch alone leaves no commit", () => {
    const root = repo();
    const { store, finalize, row } = setup(root);
    finalize("c");
    finalize("b");
    const next = commit(root);
    store.updateSessionMetadata({ sessionId: row("c").id, git: { commitSha: next } });
    expect(row("c")).toMatchObject({ checkout: null, commit_sha: next, git_branch: null });
    store.updateSessionMetadata({ sessionId: row("b").id, git: { branch: "topic" } });
    expect(row("b")).toMatchObject({ checkout: null, commit_sha: null, git_branch: "topic" });
  });

  it("one value equal and one different: the pair is the one sent, and an event keeps what it replaced", () => {
    const root = repo();
    const { store, finalize, row, events } = setup(root);
    const head = git(root, "rev-parse", "HEAD");
    finalize("mix");
    const { id } = row("mix");
    store.updateSessionMetadata({ sessionId: id, git: { commitSha: head, branch: "topic" } });
    expect(row("mix")).toMatchObject({ checkout: null, commit_sha: head, git_branch: "topic" });
    const [event] = events(id);
    expect(event).toMatchObject({
      previous: { checkout: "main", commitSha: head, branch: "main" },
      claimed: { commitSha: head, branch: "topic" },
    });
    expect(event).not.toHaveProperty("observed");
  });

  it("a claim over a claim is replaced whole, and says its previous value had no checkout", () => {
    const root = repo();
    addWorktree(root, "side");
    const { store, finalize, row, events } = setup(root);
    const head = git(root, "rev-parse", "HEAD");
    finalize("cc", { git: { commitSha: head } });
    const { id } = row("cc");
    expect(row("cc")).toMatchObject({ checkout: null, commit_sha: head, git_branch: null });
    store.updateSessionMetadata({ sessionId: id, git: { branch: "topic" } });
    expect(row("cc")).toMatchObject({ checkout: null, commit_sha: null, git_branch: "topic" });
    expect(events(id)).toEqual([
      expect.objectContaining({ previous: { checkout: null, commitSha: head, branch: null } }),
    ]);
  });

  it("the same values in any spelling change nothing, add no event", () => {
    const root = repo();
    const { store, finalize, row, events } = setup(root);
    const head = git(root, "rev-parse", "HEAD");
    finalize("same");
    const { id } = row("same");
    store.updateSessionMetadata({ sessionId: id, git: { commitSha: head.toUpperCase(), branch: "main" } });
    store.updateSessionMetadata({ sessionId: id, git: { commitSha: head.slice(0, 9) } });
    expect(row("same")).toMatchObject({ checkout: "main", commit_sha: head, git_branch: "main" });
    expect(events(id)).toHaveLength(0);
  });

  it("a call that sends no git leaves the three columns as they are", () => {
    const root = repo();
    const { store, finalize, row, events } = setup(root);
    finalize("none");
    const before = row("none");
    store.updateSessionMetadata({ sessionId: before.id, changedFiles: ["a.txt"] });
    expect(row("none")).toEqual(before);
    expect(events(before.id)).toHaveLength(0);
  });
});

/*
 * The same table, run once through a finalize that completes the start record and once through a metadata update. One
 * function decides both, but only a finalize names the folder it stands in: a metadata update names a record, so all it
 * has is what the start proved, and a start that was not confirmed proves nothing (#706).
 */
describe("completing a start record: the same cells on both paths", () => {
  type Path = "finalize" | "metadata";
  for (const path of ["finalize", "metadata"] as const satisfies readonly Path[]) {
    const complete = (ctx: ReturnType<typeof setup>, key: string, git?: { commitSha?: string; branch?: string }) => {
      if (path === "finalize") {
        return ctx.finalize(key, { verification: { status: "passed" }, ...(git ? { git } : {}) }) as {
          gitOmitted?: string;
        };
      }
      return ctx.store.updateSessionMetadata({
        sessionId: ctx.row(key).id,
        verification: { status: "passed", summary: "Checked." },
        completedAtNow: true,
        ...(git ? { git } : {}),
      }) as { gitOmitted?: string };
    };
    for (const [startObserved, doneObserved] of [
      [true, true],
      [true, false],
      [false, true],
      [false, false],
    ] as const) {
      it(`${path}: start ${startObserved ? "observed" : "unconfirmed"}, completion ${doneObserved ? "observed" : "unconfirmed"}`, () => {
        const root = repo();
        const worktree = startObserved ? undefined : addWorktree(root, "side");
        const ctx = setup(root);
        ctx.finalize("cell", { verification: { status: "in_progress" } });
        if (startObserved && !doneObserved) addWorktree(root, "late");
        if (!startObserved && doneObserved) git(root, "worktree", "remove", "--force", worktree!);
        const moved = commit(root);
        const result = complete(ctx, "cell");
        const stored = doneObserved && (startObserved || path === "finalize");
        expect(ctx.row("cell")).toMatchObject(
          stored
            ? { checkout: "main", commit_sha: moved, git_branch: "main" }
            : { checkout: null, commit_sha: null, git_branch: null },
        );
        expect(result.gitOmitted).toBe(stored ? undefined : doneObserved ? "unreadable" : "multiple_worktrees");
        // The completion is not a correction: it writes no git event of its own.
        expect(ctx.events(ctx.row("cell").id)).toHaveLength(0);
      });
    }

    it(`${path}: the completion sends git, and its claim is stored whichever way the start went`, () => {
      for (const startObserved of [true, false]) {
        const root = repo();
        if (!startObserved) addWorktree(root, "side");
        const ctx = setup(root);
        ctx.finalize("sent", { verification: { status: "in_progress" } });
        addWorktree(root, "late");
        const claimed = git(root, "rev-parse", "HEAD");
        const result = complete(ctx, "sent", { commitSha: claimed });
        expect(ctx.row("sent")).toMatchObject({ checkout: null, commit_sha: claimed, git_branch: null });
        expect(result.gitOmitted).toBeUndefined();
      }
    });
  }

  it("metadata: a completion that is not now observes nothing, and says backfill", () => {
    const root = repo();
    const ctx = setup(root);
    ctx.finalize("past", { verification: { status: "in_progress" } });
    expect(ctx.row("past").checkout).toBe("main");
    const result = ctx.store.updateSessionMetadata({
      sessionId: ctx.row("past").id,
      verification: { status: "passed", summary: "Checked." },
    });
    expect(ctx.row("past")).toMatchObject({ checkout: null, commit_sha: null, git_branch: null });
    expect(result).toMatchObject({ outcome: "updated", gitOmitted: "backfill" });
  });

  it("metadata: a verification that does not complete the record leaves Git and the receipt alone", () => {
    const root = repo();
    const ctx = setup(root);
    ctx.finalize("again", { verification: { status: "in_progress" } });
    const before = ctx.row("again");
    const result = ctx.store.updateSessionMetadata({
      sessionId: before.id,
      verification: { status: "in_progress", summary: "Still going." },
      completedAtNow: true,
    });
    expect(ctx.row("again")).toEqual(before);
    expect(result).not.toHaveProperty("gitOmitted");
  });
});

describe("completionFacts: what is asked of Git", () => {
  it("asks only for a Confirmed location and a completion that is now", () => {
    const root = repo();
    const location = standingOf(root);
    let asked = 0;
    const observe = () => {
      asked += 1;
      return heldAs(headOf(root));
    };
    expect(completionFacts(location, undefined, false, observe)).toEqual({ omitted: "backfill" });
    expect(asked).toBe(0);
    expect(completionFacts(location, undefined, true, observe)).toEqual({
      observed: { checkout: "main", branch: "main", commitSha: git(root, "rev-parse", "HEAD") },
    });
    expect(asked).toBe(1);
    expect(completionFacts(standingOf(tempDirectory("work-intelligence-g-plain-")), undefined, true, observe)).toEqual(
      {},
    );
    expect(asked).toBe(1);
  });
});
