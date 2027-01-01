import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { gitSpawn } from "../helpers/git-spawn.js";
import { git, sameFolder } from "../helpers/monorepo.js";
import { letPass } from "../helpers/waits.js";

vi.mock("node:child_process", async (importOriginal) =>
  (await import("../helpers/git-spawn.js")).withGitSpawn(await importOriginal()),
);

/*
 *   leave(s)  =>  s keeps no identity of a checkout that is not an Agent's own event
 *   answer(e) =   e without the identity
 *
 * The identity is asserted by its value, so a renamed key cannot hide it.
 */

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  gitSpawn.reset();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Answer = Record<string, unknown> & { outcome?: string; gitOmitted?: string };

type SessionColumns = {
  id: string;
  started_at: string | null;
  commit_sha: string | null;
  checkout: string | null;
  verification_json: string;
  changed_files_json: string;
  changed_file_changes_json: string | null;
};

const START = { verification: { status: "in_progress" } };
const PASSED = { status: "passed" as const };

/** Orchard at `top`, following its worktrees; `wt` is its linked worktree, inside the folder of `top` when `nested`. */
async function world({ nested = false }: { nested?: boolean } = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-lifetime-")));
  cleanups.push(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const top = join(base, "orchard");
  const wt = nested ? join(top, ".claude", "worktrees", "picker") : join(base, "picker");
  mkdirSync(top);
  git(top, "init", "-q", "-b", "main");
  writeFileSync(join(top, "a.txt"), "a\n");
  git(top, "add", ".");
  git(top, "commit", "-q", "-m", "first");
  git(top, "worktree", "add", "-q", "-b", "picker", wt);
  const open = (name: string) => {
    const store = new WorkIntelligenceStore(join(base, `${name}.sqlite`), {
      backup: { directory: join(base, `backups-${name}`) },
    });
    cleanups.push(() => store.close());
    return store;
  };
  const store = open("w");
  const add = (name: string, root: string) => {
    const { id } = store.addProject(name, root);
    store.updateProject(id, { status: "tracked" });
    return id;
  };
  const project = add("Orchard", top);
  await store.setProjectFollowWorktrees(project, true);

  const database = (of: WorkIntelligenceStore) => (of as unknown as { db: DatabaseSync }).db;
  /** One connection to `of`, as one Agent process has it. */
  const connect = async (of: WorkIntelligenceStore = store) => {
    const client = new Client({ name: "lifetime", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([
      createWorkIntelligenceMcpServer(of, "9.9.9", LATEST_SCHEMA_VERSION).connect(b),
      client.connect(a),
    ]);
    cleanups.push(() => client.close());
    const call = async (name: string, operation: string, args: object): Promise<Answer> => {
      const result = (await client.callTool({ name, arguments: { operation, arguments: args } })) as {
        content: Array<{ text: string }>;
      };
      return JSON.parse(result.content[0]!.text) as Answer;
    };
    return {
      call,
      read: (root: string) => call("work_read", "work_get_project_status", { projectRoot: root }),
      finalize: (root: string, key: string, more: object = {}) =>
        call("work_write_idempotent", "work_finalize_session", {
          projectRoot: root,
          idempotencyKey: key,
          title: key,
          summary: key,
          workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
          changedFiles: [],
          verification: PASSED,
          ...more,
        }),
      update: (sessionId: string, more: object = {}) =>
        call("work_write_overwrite", "work_update_session_metadata", {
          sessionId,
          verification: PASSED,
          completedAtNow: true,
          ...more,
        }),
    };
  };

  const row = (key: string, of = store) =>
    database(of)
      .prepare("SELECT * FROM sessions WHERE ifnull(first_idempotency_key, idempotency_key) = ?")
      .get(key) as unknown as SessionColumns;
  const details = (sessionId: string, of = store) =>
    (
      database(of)
        .prepare("SELECT details_json, origin FROM work_events WHERE session_id = ?")
        .all(sessionId) as Array<{ details_json: string | null; origin: string | null }>
    ).map((event) => ({
      origin: event.origin,
      details: JSON.parse(event.details_json ?? "{}") as Record<string, unknown>,
    }));
  const segmentOf = (sessionId: string) =>
    details(sessionId).find((event) => event.details.field === "segmentBase")?.details as
      { headCommit: string; observedAt: string; local: string } | undefined;
  /** The start record of `key` in the worktree, with the identity it holds. */
  const started = async (agent: Awaited<ReturnType<typeof connect>>, key = "s", more: object = {}) => {
    await agent.finalize(wt, key, { ...START, ...more });
    const { id } = row(key);
    return { id, local: segmentOf(id)!.local };
  };
  const stored = (of = store) => JSON.stringify(database(of).prepare("SELECT * FROM work_events").all());
  const exported = (of = store) => JSON.stringify(of.exportProjectData({ projectIds: [project] }));
  const commit = (folder: string, file: string) => {
    writeFileSync(join(folder, file), `${file}\n`);
    git(folder, "add", file);
    git(folder, "commit", "-q", "-m", file);
    return git(folder, "rev-parse", "HEAD");
  };
  return {
    base,
    top,
    wt,
    store,
    open,
    add,
    project,
    database,
    connect,
    row,
    details,
    segmentOf,
    started,
    stored,
    exported,
    commit,
  };
}

type World = Awaited<ReturnType<typeof world>>;

const statusOf = (columns: SessionColumns) => (JSON.parse(columns.verification_json) as { status: string }).status;

describe("the identity of a checkout lasts as long as the record is in progress", () => {
  it("is gone from the database and the export once the record is completed on the Web", async () => {
    const w = await world();
    const agent = await w.connect();
    const { id, local } = await w.started(agent);
    expect(w.exported()).toContain(local);

    w.store.updateSessionVerification(id, PASSED, "web");

    expect(w.stored()).not.toContain(local);
    expect(w.exported()).not.toContain(local);
  });

  it("stays while a new verification leaves the record in progress", async () => {
    const w = await world();
    const { id, local } = await w.started(await w.connect());

    w.store.updateSessionVerification(id, { status: "in_progress", summary: "halfway" }, "web");

    expect(w.segmentOf(id)!.local).toBe(local);
  });

  it("does not reset the start of the next record when the one completed on the Web is updated again", async () => {
    const w = await world();
    const agent = await w.connect();
    const { id } = await w.started(agent);
    w.store.updateSessionVerification(id, PASSED, "web");
    await agent.read(w.wt);
    await agent.update(id);

    await agent.finalize(w.wt, "next", START);

    expect(w.row("next").started_at).not.toBeNull();
  });

  it("is gone when an imported record is completed by its id", async () => {
    const w = await world();
    const { local } = await w.started(await w.connect());
    const other = w.open("second");
    other.importProjectData({ bundle: JSON.parse(w.exported()) });
    other.updateProject(w.project, { status: "tracked" });
    const { id } = w.row("s", other);
    expect(w.stored(other)).toContain(local);

    await (await w.connect(other)).update(id);

    expect(statusOf(w.row("s", other))).toBe("passed");
    expect(w.stored(other)).not.toContain(local);
    expect(w.exported(other)).not.toContain(local);
  });

  it("is removed from an unverified fingerprint too, and an Agent's own event of the same field stays", async () => {
    const w = await world();
    const agent = await w.connect();
    writeFileSync(join(w.wt, "a.txt"), "dirty\n");
    const own = { field: "baselineFingerprint", worktree: "the agent's own words" };
    const { id, local } = await w.started(agent, "s", {
      baselineChangedFiles: ["a.txt"],
      events: [{ type: "note", summary: "mine", details: own }],
    });
    // As an older version or an import leaves the server's rows.
    w.database(w.store).prepare("UPDATE work_events SET origin = 'unverified' WHERE origin = 'server'").run();
    expect(w.details(id).filter((event) => event.details.worktree === local)).toHaveLength(1);

    w.store.updateSessionVerification(id, PASSED, "web");

    expect(w.stored()).not.toContain(local);
    expect(w.details(id).filter((event) => event.details.field === "baselineFingerprint")).toEqual([
      { origin: null, details: own },
    ]);
  });

  it("is in no answer that shows the events of a record in progress", async () => {
    const w = await world();
    const agent = await w.connect();
    writeFileSync(join(w.wt, "a.txt"), "dirty\n");
    const { id, local } = await w.started(agent, "s", { baselineChangedFiles: ["a.txt"] });
    const fingerprint = w.details(id).find((event) => event.details.field === "baselineFingerprint")!.details as {
      worktree: string;
      paths: Array<{ worktree?: string }>;
    };
    expect(fingerprint.worktree).toBe(local);
    const fileHash = fingerprint.paths[0]!.worktree!;

    const answers = [
      await agent.call("work_read", "work_get_session", { sessionId: id }),
      await agent.call("work_read", "work_get_session", { sessionId: id, select: ["events"] }),
      w.store.getSessionDetail(id),
    ].map((answer) => JSON.stringify(answer));

    for (const answer of answers) {
      expect(answer).not.toContain(local);
      // The `worktree` of a fingerprinted path is the hash of a file, not the identity.
      expect(answer).toContain(fileHash);
    }
  });
});

/** The worktree removed and another added at the same path, from the main checkout as it is now. */
function rebuild(w: World): void {
  git(w.top, "worktree", "remove", "--force", w.wt);
  git(w.top, "worktree", "add", "-q", "-b", "second", w.wt, "main");
}

describe("a remembered HEAD counts only in the checkout it was read in", () => {
  it("starts a record in a worktree rebuilt at the same path from its own HEAD, seen now", async () => {
    const w = await world();
    const agent = await w.connect();
    git(w.wt, "commit", "-q", "--allow-empty", "-m", "old");
    await agent.read(w.wt);
    await letPass(10, "the other process reaches its wait");
    rebuild(w);
    const head = git(w.wt, "rev-parse", "HEAD");
    const rebuilt = new Date().toISOString();

    const { id } = await w.started(agent);

    expect(w.segmentOf(id)!.headCommit).toBe(head);
    expect(w.segmentOf(id)!.observedAt >= rebuilt).toBe(true);
    w.commit(w.wt, "new.ts");
    await agent.finalize(w.wt, "s", { changedFiles: ["new.ts"] });
    expect(JSON.parse(w.row("s").changed_file_changes_json!)).toHaveLength(1);
  });

  it("starts from the HEAD of the start call when the remembered read showed no commit", async () => {
    const w = await world();
    const agent = await w.connect();
    git(w.wt, "switch", "-q", "--orphan", "unborn");
    await agent.read(w.wt);
    const head = w.commit(w.wt, "seed.ts");

    const { id } = await w.started(agent);

    expect(w.segmentOf(id)!.headCommit).toBe(head);
    await agent.update(id);
    expect(w.row("s").commit_sha).toBe(head);
  });

  it("gives no status to a file committed elsewhere when a rebuilt worktree finalizes with no start", async () => {
    const w = await world();
    const agent = await w.connect();
    await agent.read(w.wt);
    w.commit(w.top, "elsewhere.ts");
    rebuild(w);

    await agent.finalize(w.wt, "s", { changedFiles: ["elsewhere.ts"] });

    expect(JSON.parse(w.row("s").changed_file_changes_json ?? "[]")).toEqual([]);
  });
});

describe("a record whose Git facts were corrected is still the record of the checkout it was started in", () => {
  /** Started in the worktree and corrected there: the record holds no checkout label any more. */
  const corrected = async (w: World) => {
    const agent = await w.connect();
    const { id } = await w.started(agent);
    const mine = w.commit(w.wt, "mine.ts");
    await agent.update(id, {
      verification: undefined,
      completedAtNow: undefined,
      git: { commitSha: mine, branch: "picker" },
    });
    expect(w.row("s")).toMatchObject({ commit_sha: mine, checkout: null });
    return { agent, id };
  };

  it("takes no HEAD of the main checkout once the worktree is removed", async () => {
    const w = await world();
    const { agent, id } = await corrected(w);
    git(w.top, "worktree", "remove", "--force", w.wt);
    w.commit(w.top, "someone.ts");

    const answer = await agent.update(id);

    expect(w.row("s")).toMatchObject({ commit_sha: null, checkout: null });
    expect(answer.gitOmitted).toBe("unreadable");
  });

  it("stores the commit sent with that completion", async () => {
    const w = await world();
    const { agent, id } = await corrected(w);
    const mine = w.row("s").commit_sha!;
    git(w.top, "worktree", "remove", "--force", w.wt);
    w.commit(w.top, "someone.ts");

    await agent.update(id, { git: { commitSha: mine, branch: "picker" } });

    expect(w.row("s")).toMatchObject({ commit_sha: mine, checkout: null });
  });

  it("takes the HEAD of the checkout it was started in", async () => {
    const w = await world();
    git(w.top, "worktree", "remove", "--force", w.wt);
    const agent = await w.connect();
    await agent.finalize(w.top, "s", START);
    const { id } = w.row("s");
    const first = w.commit(w.top, "first.ts");
    await agent.update(id, {
      verification: undefined,
      completedAtNow: undefined,
      git: { commitSha: first, branch: "main" },
    });
    expect(w.row("s").checkout).toBeNull();
    const last = w.commit(w.top, "last.ts");

    await agent.update(id);

    expect(w.row("s")).toMatchObject({ commit_sha: last, checkout: "main" });
  });
});

/** Starts in the worktree that leave no proof of the checkout they were made in. */
const UNPROVEN: Array<[string, (w: World, agent: Awaited<ReturnType<World["connect"]>>) => Promise<unknown>]> = [
  [
    "before the first commit",
    (w, agent) => {
      git(w.wt, "switch", "-q", "--orphan", "unborn");
      return agent.finalize(w.wt, "s", START);
    },
  ],
  [
    "while Git failed",
    async (w, agent) => {
      gitSpawn.answer = () => new Error("git failed");
      await agent.finalize(w.wt, "s", START);
      gitSpawn.reset();
    },
  ],
  [
    "with a completion time",
    (w, agent) => agent.finalize(w.wt, "s", { ...START, completedAt: new Date(Date.now() - 1000).toISOString() }),
  ],
];

describe.each(UNPROVEN)("a record started %s", (_name, start) => {
  /** Corrected in the worktree, then left without it: only the registered root is there. */
  const leave = async () => {
    const w = await world();
    const agent = await w.connect();
    await start(w, agent);
    const { id } = w.row("s");
    const mine = w.commit(w.wt, "mine.ts");
    await agent.update(id, {
      verification: undefined,
      completedAtNow: undefined,
      git: { commitSha: mine, branch: "mine" },
    });
    git(w.top, "worktree", "remove", "--force", w.wt);
    w.commit(w.top, "someone.ts");
    return { w, agent, id, mine };
  };

  it("keeps the commit sent with its completion", async () => {
    const { w, agent, id, mine } = await leave();

    await agent.update(id, { git: { commitSha: mine, branch: "mine" } });

    expect(w.row("s")).toMatchObject({ commit_sha: mine, checkout: null });
  });

  it("takes no HEAD of the registered root, whose start is told as unknown", async () => {
    const { w, agent, id } = await leave();
    await agent.read(w.top);

    const answer = await agent.update(id);
    await agent.finalize(w.top, "next", START);

    expect(w.row("s")).toMatchObject({ commit_sha: null, checkout: null });
    expect(answer.gitOmitted).toBe("unreadable");
    expect(w.row("next").started_at).toBeNull();
  });
});

it("takes no HEAD of the database's own clone for a record that was imported in progress", async () => {
  const w = await world();
  const { id } = await w.started(await w.connect());
  const other = w.open("second");
  other.importProjectData({ bundle: JSON.parse(w.exported()) });
  other.updateProject(w.project, { status: "tracked" });
  git(w.top, "worktree", "remove", "--force", w.wt);
  w.commit(w.top, "someone.ts");

  const answer = await (await w.connect(other)).update(id);

  expect(w.row("s", other)).toMatchObject({ commit_sha: null, checkout: null });
  expect(answer.gitOmitted).toBe("unreadable");
});

it("takes no HEAD of another clone the project was moved to", async () => {
  const w = await world();
  git(w.top, "worktree", "remove", "--force", w.wt);
  const agent = await w.connect();
  await agent.finalize(w.top, "s", START);
  const { id } = w.row("s");
  expect(w.row("s").checkout).toBe("main");
  const clone = join(w.base, "clone");
  git(w.base, "clone", "-q", w.top, clone);
  w.commit(clone, "someone.ts");
  w.store.updateProjectLocation(w.project, clone, true);

  const answer = await agent.update(id);

  expect(w.row("s")).toMatchObject({ commit_sha: null, checkout: null });
  expect(answer.gitOmitted).toBe("unreadable");
});

it("says why nothing of Git is recorded once the worktree of the record is removed", async () => {
  const w = await world();
  const agent = await w.connect();
  const { id } = await w.started(agent);
  git(w.top, "worktree", "remove", "--force", w.wt);

  expect((await agent.update(id)).gitOmitted).toBe("unreadable");
});

/** Ways the folder of a record stops being one Git may be read in. */
const REFUSALS: Array<[string, (w: World) => unknown]> = [
  ["following is turned off", (w) => w.store.setProjectFollowWorktrees(w.project, false)],
  ["the worktree is registered as a project of its own", (w) => w.add("Own", w.wt)],
];

describe.each([
  ["inside the registered root", true],
  ["outside the registered root", false],
])("a record of a worktree %s", (_where, nested) => {
  describe.each(REFUSALS)("after %s", (_name, refuse) => {
    it("keeps its own folder as the base of its paths", async () => {
      const w = await world({ nested });
      const agent = await w.connect();
      const { id } = await w.started(agent);
      writeFileSync(join(w.wt, "b.ts"), "b\n");
      await refuse(w);

      const answer = await agent.update(id, { changedFiles: [join(w.wt, "b.ts")] });

      expect(answer.outcome).toBe("updated");
      expect(JSON.parse(w.row("s").changed_files_json)).toEqual(["b.ts"]);
      expect(statusOf(w.row("s"))).toBe("passed");
    });

    it("resolves a commit prefix without starting Git in that folder", async () => {
      const w = await world({ nested });
      const agent = await w.connect();
      const { id } = await w.started(agent);
      const head = w.commit(w.wt, "late.ts");
      await refuse(w);
      gitSpawn.reset();

      await agent.update(id, { git: { commitSha: head.slice(0, 10), branch: "picker" } });

      expect(w.row("s").commit_sha).toBe(head);
      expect(statusOf(w.row("s"))).toBe("passed");
      // `-C <folder>` follows the five fixed arguments of every Git process of the product.
      const folders = gitSpawn.calls.map((made) => made.args[6]!);
      expect(folders.length).toBeGreaterThan(0);
      expect(folders.filter((folder) => sameFolder(folder, w.wt))).toEqual([]);
    });

    it("says why nothing of Git is recorded when no commit is sent", async () => {
      const w = await world({ nested });
      const agent = await w.connect();
      const { id } = await w.started(agent);
      await refuse(w);

      const answer = await agent.update(id);

      expect(answer.gitOmitted).toBeDefined();
      expect(w.row("s").commit_sha).toBeNull();
    });
  });

  it("resolves a commit prefix in the registered root once the worktree is removed", async () => {
    const w = await world({ nested });
    const agent = await w.connect();
    const { id } = await w.started(agent);
    const head = w.commit(w.wt, "late.ts");
    git(w.top, "worktree", "remove", "--force", w.wt);

    await agent.update(id, { git: { commitSha: head.slice(0, 10), branch: "picker" } });

    expect(w.row("s").commit_sha).toBe(head);
  });
});

describe("the start of the next record is not earlier than the completion of the one before", () => {
  const next = async (w: World, agent: Awaited<ReturnType<World["connect"]>>, more: object = {}) => {
    await agent.update(w.row("s").id, more);
    await agent.finalize(w.top, "next", START);
    return w.row("next").started_at;
  };

  it("when the registered folder has other worktrees, so its start left no proof", async () => {
    const w = await world();
    const agent = await w.connect();
    await agent.finalize(w.top, "s", START);
    expect(w.segmentOf(w.row("s").id)).toBeUndefined();
    await agent.read(w.top);

    expect(await next(w, agent)).toBeNull();
  });

  it.each([
    ["main checkout", true],
    ["folder that is no checkout", false],
  ])("when a completed record of the %s was continued", async (_name, checkout) => {
    const w = await world();
    git(w.top, "worktree", "remove", "--force", w.wt);
    if (!checkout) rmSync(join(w.top, ".git"), { recursive: true, force: true });
    const agent = await w.connect();
    await agent.finalize(w.top, "s");
    await agent.read(w.top);

    expect(await next(w, agent, { verification: undefined })).toBeNull();
  });
});

describe("the remembered start is reset only by a completion that was written", () => {
  it("keeps it after a completion that is refused", async () => {
    const w = await world();
    const agent = await w.connect();
    const { id } = await w.started(agent);
    await agent.read(w.wt);

    const answer = await agent.update(id, { git: { commitSha: "0123456789ab" } });
    expect(answer.outcome).not.toBe("updated");
    await agent.finalize(w.wt, "next", START);

    expect(w.row("next").started_at).not.toBeNull();
  });
});
