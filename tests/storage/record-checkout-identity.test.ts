import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { observedHead, seenFor } from "../helpers/git-scope.js";
import { sameFolder } from "../helpers/monorepo.js";

/** How often the product stats or opens a file, the two calls every look at a checkout starts with. */
const disk = vi.hoisted(() => ({ touched: 0 }));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const counted = <T extends (...args: never[]) => unknown>(call: T): T =>
    ((...args: Parameters<T>) => {
      disk.touched += 1;
      return call(...args);
    }) as T;
  return {
    ...actual,
    openSync: counted(actual.openSync),
    statSync: counted(actual.statSync),
    lstatSync: counted(actual.lstatSync),
  };
});

/*
 *   Observe(s, c) ⟹ (c = r(p) ∨ Decide(c) = Allowed(p)) ∧ (¬linked(label(s)) ∨ local(s) = local(c))
 *
 * A record started in a linked worktree and completed later: the server reads HEAD there and tells the folder whose
 * observed start time the completion resets only while it is the worktree the record was started in.
 */

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const gitEnvironment = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=Fictional", "-c", "user.email=f@example.invalid", ...args], {
    encoding: "utf8",
    env: gitEnvironment(),
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

function world({ inFolder = false }: { inFolder?: boolean } = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-identity-")));
  cleanups.push(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const main = join(base, "main");
  const worktree = join(base, "x");
  mkdirSync(join(main, "app"), { recursive: true });
  git(main, "init", "-q", "-b", "main");
  git(main, "config", "commit.gpgsign", "false");
  writeFileSync(join(main, "app", "a.txt"), "a\n");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "first");
  git(main, "worktree", "add", "-q", "-b", "first-x", worktree);
  const store = new WorkIntelligenceStore(":memory:");
  cleanups.push(() => store.close());
  const db = (store as unknown as { db: DatabaseSync }).db;
  const add = (name: string, root: string): string => {
    const { id } = store.addProject(name, root);
    store.updateProject(id, { status: "tracked" });
    return id;
  };
  const root = inFolder ? join(worktree, "app") : main;
  const project = add("Orchard", root);

  /** The segment base a connection observed at `folder` before the start record, as the MCP server passes it. */
  const segment = (folder: string) => ({
    segmentBase: {
      head: seenFor(store, root, observedHead(git(folder, "rev-parse", "HEAD"), "linked:x"), inFolder ? root : folder),
      observedAt: "2026-12-21T00:00:00.000Z",
    },
  });
  /** A record started in the worktree; `context` is what the MCP server passes beside the request. */
  const start = async (sent?: Parameters<WorkIntelligenceStore["finalizeSession"]>[1]) => {
    if (inFolder) await store.setProjectCheckoutRoot(project, worktree);
    else db.prepare("UPDATE projects SET follow_worktrees = 1 WHERE id = ?").run(project);
    const context = sent ?? segment(worktree);
    const made = store.finalizeSession(
      {
        projectRoot: inFolder ? root : worktree,
        idempotencyKey: "identity",
        title: "Session",
        summary: "Identity summary.",
        changedFiles: [],
        verification: { status: "in_progress" },
      },
      context,
    );
    if (made.outcome !== "finalized") throw new Error("Expected a start record");
    return made.session.id;
  };
  const commit = (folder: string): string => {
    git(folder, "commit", "-q", "--allow-empty", "-m", "later");
    return git(folder, "rev-parse", "HEAD");
  };
  const stored = (id: string) =>
    db.prepare("SELECT commit_sha, checkout FROM sessions WHERE id = ?").get(id) as {
      commit_sha: string | null;
      checkout: string | null;
    };
  const complete = (id: string) =>
    store.updateSessionMetadata({ sessionId: id, verification: { status: "passed" }, completedAtNow: true });
  const rebuild = (at: string) => {
    git(main, "worktree", "remove", "--force", worktree);
    mkdirSync(join(at, ".."), { recursive: true });
    git(main, "worktree", "add", "-q", "-b", "second-x", at);
    return at;
  };
  return { base, main, worktree, root, project, store, db, add, start, commit, stored, complete, rebuild };
}

type World = ReturnType<typeof world>;

/** What happens between the start of a record and its completion; each gives the folder that now carries `linked:x`. */
const ELSEWHERE: Array<[string, (w: World) => string]> = [
  ["the worktree is removed and one of the same name added elsewhere", (w) => w.rebuild(join(w.base, "other", "x"))],
  ["the worktree is removed and added again at the same path", (w) => w.rebuild(w.worktree)],
  [
    "the worktree is moved",
    (w) => {
      const moved = join(w.base, "moved");
      git(w.main, "worktree", "move", w.worktree, moved);
      return moved;
    },
  ],
  [
    "the project stops following",
    (w) => {
      w.db.prepare("UPDATE projects SET follow_worktrees = 0 WHERE id = ?").run(w.project);
      return w.worktree;
    },
  ],
  [
    "the worktree is registered as a project of its own",
    (w) => {
      w.add("Own", w.worktree);
      return w.worktree;
    },
  ],
];

describe("the checkout of a record is proven before it is observed", () => {
  it("observes the worktree the record was started in", async () => {
    const w = world();
    const id = await w.start();
    expect(w.stored(id).checkout).toBe("linked:x");
    const head = w.commit(w.worktree);
    expect(w.store.sessionFolder(id)).toBe(w.worktree);
    expect(w.complete(id)).toMatchObject({ outcome: "updated" });
    expect(w.stored(id)).toEqual({ commit_sha: head, checkout: "linked:x" });
    // The identity is gone with the completion, so nothing of the record is observed any more.
    expect(w.store.sessionFolder(id)).toBeUndefined();
  });

  it("takes the HEAD observed at a start record that is the first call as its own segment start", async () => {
    const w = world();
    const id = await w.start({});
    const head = w.commit(w.worktree);
    expect(w.store.sessionFolder(id)).toBe(w.worktree);
    expect(w.complete(id)).toMatchObject({ outcome: "updated" });
    expect(w.stored(id)).toEqual({ commit_sha: head, checkout: "linked:x" });
    expect(w.store.sessionFolder(id)).toBeUndefined();
  });

  it("reads nothing of a record started where there was no commit to observe", async () => {
    const w = world();
    git(w.main, "worktree", "remove", "--force", w.worktree);
    git(w.main, "worktree", "add", "-q", "--orphan", "-b", "unborn", w.worktree);
    const id = await w.start({});
    w.commit(w.worktree);
    expect(w.store.sessionFolder(id)).toBeUndefined();
    expect(w.complete(id)).toMatchObject({ outcome: "updated" });
    expect(w.stored(id)).toEqual({ commit_sha: null, checkout: null });
  });

  it.each(ELSEWHERE)("reads nothing of it once %s", async (_name, change) => {
    const w = world();
    const id = await w.start();
    w.commit(change(w));
    expect(w.store.sessionFolder(id)).toBeUndefined();
    const result = w.complete(id);
    expect(result).toMatchObject({ outcome: "updated" });
    // Completed with no HEAD: the record says nothing of a checkout, as when Git cannot be read.
    expect(w.stored(id)).toEqual({ commit_sha: null, checkout: null });
  });

  it("observes a project that is a folder of a linked worktree, until the worktree is made again", async () => {
    const w = world({ inFolder: true });
    const id = await w.start();
    expect(w.stored(id).checkout).toBe("linked:x");
    expect(sameFolder(w.store.sessionFolder(id)!, w.root)).toBe(true);
    w.rebuild(w.worktree);
    expect(w.store.sessionFolder(id)).toBeUndefined();
  });
});

describe("the start of a record is claimed only where the request names the checkout", () => {
  it("claims nothing once the main checkout has a second worktree, though it was the only one when read", () => {
    const w = world();
    git(w.main, "worktree", "remove", "--force", w.worktree);
    const head = seenFor(w.store, w.main, observedHead(git(w.main, "rev-parse", "HEAD"), "main"));
    git(w.main, "worktree", "add", "-q", "-b", "later-x", w.worktree);

    const made = w.store.finalizeSession(
      {
        projectRoot: w.main,
        idempotencyKey: "main",
        title: "Session",
        summary: "Main summary.",
        changedFiles: [],
        verification: { status: "in_progress" },
      },
      { segmentBase: { head, observedAt: "2026-12-21T00:00:00.000Z" } },
    );
    if (made.outcome !== "finalized") throw new Error("Expected a start record");

    const events = w.store.getSessionDetail(made.session.id)!.events;
    expect(events.filter((event) => event.details?.field === "segmentBase")).toEqual([]);
  });
});

describe("the folder of a record whose project is not recording", () => {
  it.each(["paused", "ignored"] as const)(
    "is told without touching the disk when the project is %s",
    async (status) => {
      const w = world();
      const id = await w.start();
      w.store.updateProject(w.project, { status });
      disk.touched = 0;

      expect(w.store.sessionFolder(id)).toBeUndefined();
      expect(disk.touched).toBe(0);
    },
  );

  it("is told from the disk while the project is recording", async () => {
    const w = world();
    const id = await w.start();
    disk.touched = 0;

    expect(w.store.sessionFolder(id)).toBe(w.worktree);
    expect(disk.touched).toBeGreaterThan(0);
  });
});

describe("the identity of a record's checkout is stored only while it is in progress", () => {
  /** The details of the segment base note, as each way of reading a Session's events answers them. */
  function shown(store: WorkIntelligenceStore, sessionId: string) {
    const whole = store.getSessionDetailForAgent({ sessionId });
    const part = store.getSessionDetailForAgent({ sessionId, select: ["events"] });
    if (!("events" in whole) || !("events" in part)) throw new Error("Expected events");
    return [store.getSessionDetail(sessionId)!.events, whole.events!, part.events!].map((events) =>
      events.flatMap(({ details }) => (details?.field === "segmentBase" ? [details] : [])),
    );
  }

  it("is in no answer that shows the events, and in no stored event or export once completed", async () => {
    const w = world();
    const id = await w.start();
    const events = () =>
      JSON.stringify(w.db.prepare("SELECT details_json FROM work_events WHERE session_id = ?").all(id));

    expect(events()).toMatch(/\b[0-9a-f]{64}\b/);
    for (const answered of shown(w.store, id)) {
      expect(answered).toHaveLength(1);
      expect(answered[0]).not.toHaveProperty("local");
      expect(answered[0]).toHaveProperty("observedAt");
    }

    w.complete(id);
    expect(events()).not.toMatch(/\b[0-9a-f]{64}\b/);
    const exported = w.store.exportProjectData({ type: "project", projectId: w.project });
    expect(JSON.stringify(exported.tables.work_events)).not.toMatch(/\b[0-9a-f]{64}\b/);
  });
});
