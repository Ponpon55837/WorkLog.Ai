import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import type { FinalizeSessionInput } from "../../packages/core/src/index.js";
import { stampOf } from "../../packages/storage/src/observation-stamp.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { gitSpawn } from "../helpers/git-spawn.js";
import { git } from "../helpers/monorepo.js";

vi.mock("node:child_process", async (importOriginal) =>
  (await import("../helpers/git-spawn.js")).withGitSpawn(await importOriginal()),
);

/*
 *   Commit(s → p) ⟹ Decide(ω, F_txn) = Allowed(p)
 *
 * The three writing tools run Git between the gate and their write. What the user does to the project in that time is
 * asked again inside the write.
 */

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  gitSpawn.reset();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Answer = Record<string, unknown> & {
  outcome?: string;
  session?: { id: string };
  updated?: unknown[];
  skipped?: unknown[];
};

async function world() {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-recheck-")));
  cleanups.push(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const top = join(base, "orchard");
  const member = join(base, "picker");
  const other = join(base, "other");
  mkdirSync(top);
  mkdirSync(other);
  writeFileSync(join(top, "a.txt"), "a\n");
  git(top, "init", "-q", "-b", "main");
  git(top, "add", ".");
  git(top, "commit", "-q", "-m", "first");
  const open = () => {
    const store = new WorkIntelligenceStore(join(base, "w.sqlite"), { backup: { directory: join(base, "backups") } });
    cleanups.push(() => store.close());
    return store;
  };
  const store = open();
  /** The user's own process: what it commits is seen by the Agent's write. */
  const user = open();
  const db = (store as unknown as { db: DatabaseSync }).db;
  const add = (name: string, root: string) => {
    const { id } = store.addProject(name, root);
    store.updateProject(id, { status: "tracked" });
    return id;
  };
  const x = add("Orchard", top);
  const y = add("Other", other);
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "recheck", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  cleanups.push(() => client.close());
  const call = async (name: string, operation: string, args: object): Promise<Answer> => {
    const result = (await client.callTool({ name, arguments: { operation, arguments: args } })) as {
      content: Array<{ text: string }>;
    };
    return JSON.parse(result.content[0]!.text) as Answer;
  };
  const sessions = () => db.prepare("SELECT * FROM sessions ORDER BY id").all();
  /** The user commits `act` as soon as the first synchronous Git process of the next call has ended. */
  const duringGit = (act: () => void) => {
    const seen: { rows?: unknown[] } = {};
    gitSpawn.after = (made) => {
      if (!made.sync || seen.rows) return;
      act();
      seen.rows = sessions();
    };
    return seen;
  };
  return { base, top, member, other, store, user, db, x, y, call, sessions, duringGit };
}

type World = Awaited<ReturnType<typeof world>>;

const request = (projectRoot: string, key: string, more: Partial<FinalizeSessionInput> = {}): FinalizeSessionInput => ({
  projectRoot,
  idempotencyKey: key,
  title: key,
  summary: `Session ${key}`,
  workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
  changedFiles: ["a.txt"],
  verification: { status: "passed" },
  ...more,
});

const startRecord = (w: World, root = w.top): string => {
  const made = w.store.finalizeSession(request(root, "started", { verification: { status: "in_progress" } }));
  if (made.outcome !== "finalized") throw new Error("Expected a start record");
  return made.session.id;
};

const completion = (sessionId: string) => ({
  sessionId,
  changedFiles: ["late.ts"],
  verification: { status: "passed" as const },
  completedAtNow: true,
});

const CHANGES: Array<[string, (w: World) => void, status: string]> = [
  ["paused", (w) => void w.user.updateProject(w.x, { status: "paused" }), "paused"],
  ["ignored", (w) => void w.user.updateProject(w.x, { status: "ignored" }), "ignored"],
  [
    "moved",
    (w) => {
      mkdirSync(join(w.base, "moved"));
      w.user.updateProjectLocation(w.x, join(w.base, "moved"), true);
    },
    "tracked",
  ],
  ["deleted", (w) => void w.user.deleteProject(w.x, "Orchard"), "unregistered"],
];

/** The three entries; each prepares what it needs and returns the call that runs Git. */
const ENTRIES: Array<[string, (w: World) => () => Promise<Answer>]> = [
  [
    "work_finalize_session",
    (w) => () => w.call("work_write_idempotent", "work_finalize_session", request(w.top, "made")),
  ],
  [
    "work_update_session_metadata",
    (w) => {
      const id = startRecord(w);
      return () => w.call("work_write_overwrite", "work_update_session_metadata", completion(id));
    },
  ],
  [
    "work_apply_metadata_backfill",
    (w) => {
      const id = startRecord(w);
      return () => w.call("work_write_overwrite", "work_apply_metadata_backfill", { updates: [completion(id)] });
    },
  ],
];

describe.each(ENTRIES)("%s asks the project again inside its write", (name, prepare) => {
  const backfill = name === "work_apply_metadata_backfill";

  it("writes when nothing changes", async () => {
    const w = await world();
    const run = prepare(w);
    const seen = w.duringGit(() => undefined);
    const answer = await run();
    expect(seen.rows).toBeDefined();
    if (backfill) expect(answer.updated).toBe(1);
    else expect(answer.outcome).toMatch(/^(finalized|updated)$/);
    expect(w.sessions()).not.toEqual(seen.rows);
  });

  it.each(CHANGES)("writes nothing when the project is %s while Git runs", async (_change, act, status) => {
    const w = await world();
    const run = prepare(w);
    const seen = w.duringGit(() => act(w));
    const stored = vi.spyOn(w.store, "applyMetadataBackfill");
    const answer = await run();
    expect(seen.rows).toBeDefined();
    // A batch receipt names a skipped update by its place under the cause; the store's result has the status too.
    if (backfill) {
      expect(answer.updated).toBe(0);
      expect(answer.skipped).toEqual({ project_changed: [0] });
      expect(stored.mock.results[0]!.value.skipped).toMatchObject([
        { projectStatus: status, cause: "project_changed", reason: expect.stringContaining("settings changed") },
      ]);
    } else {
      expect(answer).toMatchObject({ outcome: "skipped", projectStatus: status, cause: "project_changed" });
    }
    expect(w.sessions()).toEqual(seen.rows);
  });
});

describe("what else the write asks", () => {
  it("does not answer a repeated call of a member folder once the follow ended", async () => {
    const w = await world();
    git(w.top, "worktree", "add", "-q", "-b", "picker", w.member);
    await w.store.setProjectFollowWorktrees(w.x, true);
    w.store.finalizeSession(request(w.member, "repeated"));
    const observed = w.store.observeFinalize(request(w.member, "repeated"));
    await w.user.setProjectFollowWorktrees(w.x, false);
    expect(w.store.finalizeSession(request(w.member, "repeated"), {}, observed)).toMatchObject({ outcome: "skipped" });
  });

  it("starts no Git process for a repeated call", async () => {
    const w = await world();
    w.store.finalizeSession(request(w.top, "repeated"));
    gitSpawn.reset();
    expect(w.store.finalizeSession(request(w.top, "repeated"))).toMatchObject({ duplicate: true });
    expect(gitSpawn.calls).toEqual([]);
  });

  it("stamps the folder of a project, so a value read before a move is not one read after it", () => {
    const grant = { checkoutRoot: null, followWorktrees: false };
    const project = { id: "p", rootPath: "/fictional/orchard", status: "tracked" as const };
    expect(stampOf(project, grant)).not.toBe(stampOf({ ...project, rootPath: "/fictional/moved" }, grant));
  });

  it("reads the HEAD of the folder the record was made in, not of the registered one", async () => {
    const w = await world();
    git(w.top, "worktree", "add", "-q", "-b", "picker", w.member);
    await w.store.setProjectFollowWorktrees(w.x, true);
    const id = startRecord(w, w.member);
    git(w.member, "commit", "-q", "--allow-empty", "-m", "in the worktree");
    await w.call("work_write_overwrite", "work_update_session_metadata", completion(id));
    expect(w.db.prepare("SELECT commit_sha FROM sessions WHERE id = ?").get(id)).toEqual({
      commit_sha: git(w.member, "rev-parse", "HEAD"),
    });
  });

  it("does not let one project rewrite, archive, confirm or read the history of another's Knowledge", async () => {
    const w = await world();
    const recorded = w.store.recordKnowledge(
      {
        projectRoot: w.other,
        idempotencyKey: "theirs",
        kind: "gotcha",
        title: "Orchard ladder limit",
        body: "The orchard ladder holds one picker.",
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge");
    const knowledgeId = recorded.knowledge.id;
    const stored = () => w.db.prepare("SELECT * FROM knowledge WHERE id = ?").get(knowledgeId);
    const before = stored();
    for (const change of [{ title: "Rewritten" }, { status: "archived" }, { confirm: true }]) {
      const answer = await w.call("work_write_overwrite", "work_update_knowledge", {
        projectRoot: w.top,
        knowledgeId,
        ...change,
      });
      expect(answer.outcome).toBe("not_found");
    }
    const history = await w.call("work_read", "work_get_knowledge_history", { projectRoot: w.top, knowledgeId });
    expect(history.outcome).toBe("not_found");
    expect(JSON.stringify(history)).not.toContain("ladder");
    expect(stored()).toEqual(before);
  });
});

/** The entries for a record started in a followed worktree; each completes that record and runs Git on the way. */
const MEMBER_ENTRIES: Array<[string, (w: World, id: string) => Promise<Answer>]> = [
  [
    "work_finalize_session",
    (w) => w.call("work_write_idempotent", "work_finalize_session", request(w.member, "started")),
  ],
  [
    "work_update_session_metadata",
    (w, id) => w.call("work_write_overwrite", "work_update_session_metadata", completion(id)),
  ],
  [
    "work_apply_metadata_backfill",
    (w, id) => w.call("work_write_overwrite", "work_apply_metadata_backfill", { updates: [completion(id)] }),
  ],
];

const TAKEN: Array<[string, (w: World) => void]> = [
  [
    "registered as a project of its own",
    (w) => {
      w.user.updateProject(w.user.addProject("Own", w.member).id, { status: "tracked" });
    },
  ],
  [
    "registered and ignored",
    (w) => {
      w.user.updateProject(w.user.addProject("Own", w.member).id, { status: "ignored" });
    },
  ],
];

describe.each(MEMBER_ENTRIES)(
  "%s of a followed worktree's record asks its folder again inside the write",
  (_name, run) => {
    it.each(TAKEN)("writes nothing when the worktree is %s while Git runs", async (_change, take) => {
      const w = await world();
      git(w.top, "worktree", "add", "-q", "-b", "picker", w.member);
      await w.store.setProjectFollowWorktrees(w.x, true);
      const id = startRecord(w, w.member);
      git(w.member, "commit", "-q", "--allow-empty", "-m", "late");
      const seen = w.duringGit(() => take(w));

      await run(w, id);

      expect(seen.rows).toBeDefined();
      expect(w.sessions()).toEqual(seen.rows);
    });
  },
);
