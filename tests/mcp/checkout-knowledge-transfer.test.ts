// #706 A4: one project followed into linked worktrees. Two real stdio MCP servers, one per Agent, on one database.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findTrackedRoot, readTrackedRoots } from "../../apps/mcp/src/finalize-reminder-core.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { fingerprintConnection } from "../helpers/database-fingerprint.js";
import { git, sameFolder } from "../helpers/monorepo.js";
import { BarrierSandbox } from "../helpers/old-writer-barrier.js";
import { clockAdvances } from "../helpers/waits.js";

type Any = Record<string, any>;
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A main checkout with a project registered at its top, and two linked worktrees beside it. */
async function world({ follow = true } = {}) {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-worktrees-")));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const top = join(directory, "orchard");
  mkdirSync(top);
  git(top, "init", "-q", "-b", "main");
  writeFileSync(join(top, "a.txt"), "first\n");
  git(top, "add", ".");
  git(top, "commit", "-q", "-m", "first");
  const worktree = (name: string): string => {
    const folder = join(directory, name);
    git(top, "worktree", "add", "-q", "-b", name, folder);
    return folder;
  };
  const wtA = worktree("wt-a");
  const wtB = worktree("wt-b");
  writeFileSync(join(wtB, "b.txt"), "from B\n");
  git(wtB, "add", ".");
  git(wtB, "commit", "-q", "-m", "B");

  const sandbox = new BarrierSandbox();
  cleanups.push(() => rmSync(sandbox.root, { recursive: true, force: true }));
  const store = new WorkIntelligenceStore(sandbox.databasePath);
  cleanups.push(() => store.close());
  const db = (store as unknown as { db: DatabaseSync }).db;
  const add = async (name: string, root: string, followWorktrees: boolean): Promise<string> => {
    const { id } = store.addProject(name, root);
    store.updateProject(id, { status: "tracked" });
    if (followWorktrees) await store.setProjectFollowWorktrees(id, true);
    return id;
  };
  const project = await add("Orchard", top, follow);
  const count = (table: string): number =>
    Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);

  const agent = async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        "--import",
        sandbox.loaderUrl,
        fileURLToPath(new URL("../helpers/old-writer-barrier-mcp-entry.ts", import.meta.url)),
      ],
      env: sandbox.environment() as Record<string, string>,
      stderr: "ignore",
    });
    const client = new Client({ name: "worktree-transfer", version: "1.0.0" });
    await client.connect(transport);
    cleanups.push(() => client.close());
    const call = async (dispatcher: string, operation: string, args: Any): Promise<Any> => {
      const result = await client.callTool({ name: dispatcher, arguments: { operation, arguments: args } });
      const [content] = result.content as Array<{ text: string }>;
      expect(result.isError, content!.text).not.toBe(true);
      return JSON.parse(content!.text) as Any;
    };
    const finalize = (projectRoot: string, key: string, extra: Any = {}) =>
      call("work_write_idempotent", "work_finalize_session", {
        projectRoot,
        idempotencyKey: key,
        title: `Record ${key}`,
        summary: `Summary ${key}.`,
        workSummary: { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: [`Next ${key}`] },
        changedFiles: [],
        verification: { status: "passed" },
        ...extra,
      });
    const open = (projectRoot: string) =>
      call("work_read", "work_get_context", { projectRoot, task: "Orchard ladder" });
    const record = (projectRoot: string, key: string) =>
      call("work_write_idempotent", "work_record_knowledge", {
        projectRoot,
        idempotencyKey: key,
        kind: "gotcha",
        title: "Orchard ladder limit",
        body: "The orchard ladder holds one picker.",
      });
    return { call, finalize, open, record };
  };
  return { directory, top, wtA, wtB, worktree, store, db, add, project, count, agent, sandbox };
}

/** The policy gate's own answer for a folder. */
const gate = (store: WorkIntelligenceStore, folder: string): Any =>
  (store as unknown as { checkProjectRoot(root: string): Any }).checkProjectRoot(folder);

const head = (folder: string) => git(folder, "rev-parse", "HEAD");

describe("one project, followed into two linked worktrees", () => {
  it(
    "what one Agent writes in its worktree the other reads in another, and each record holds its own HEAD",
    { timeout: 120_000 },
    async () => {
      const { top, wtA, wtB, project, db, agent } = await world();
      const a = await agent();
      const b = await agent();
      const first = await a.finalize(wtA, "from-a");
      expect(first).toMatchObject({
        outcome: "finalized",
        position: "linked",
        session: { projectId: project, checkout: "linked" },
      });
      expect(await a.record(wtA, "limit")).toMatchObject({ outcome: "knowledge_recorded" });

      const read = JSON.stringify(await b.open(wtB));
      expect(read).toContain('"tracked":true');
      expect(read).toContain("Orchard ladder limit");
      expect(read).toContain("Next from-a");

      const second = await b.finalize(wtB, "from-b");
      expect(second).toMatchObject({
        outcome: "finalized",
        position: "linked",
        session: { projectId: project, checkout: "linked" },
      });
      const main = await b.finalize(top, "from-main");
      // The registered folder has worktrees beside it, so a request that names it says nothing about where the work was.
      expect(main).toMatchObject({ outcome: "finalized", position: "main", gitOmitted: "multiple_worktrees" });
      // Only a record a worktree gave to the project says which project took it.
      expect(main.session.projectId).toBeUndefined();

      const rows = db
        .prepare("SELECT idempotency_key AS k, project_id AS p, commit_sha AS c, checkout FROM sessions ORDER BY k")
        .all() as Array<{ k: string; p: string; c: string; checkout: string }>;
      expect(head(wtB)).not.toBe(head(wtA));
      expect(rows.map((row) => [row.k, row.p, row.c, row.checkout?.split(":")[0] ?? null])).toEqual([
        ["from-a", project, head(wtA), "linked"],
        ["from-b", project, head(wtB), "linked"],
        ["from-main", project, null, null],
      ]);
    },
  );

  it("a worktree the project does not follow is told why, never as empty or saved", { timeout: 120_000 }, async () => {
    const { wtA, store, project, count, agent } = await world({ follow: false });
    const a = await agent();
    for (const answer of [await a.open(wtA), await a.finalize(wtA, "k"), await a.record(wtA, "limit")]) {
      expect(JSON.stringify(answer)).toContain('"cause":"worktree_not_followed"');
      expect(answer.outcome === "skipped" || answer.tracked === false, JSON.stringify(answer)).toBe(true);
    }
    expect(count("sessions") + count("knowledge")).toBe(0);
    // The user turns it on, and the same calls work.
    await store.setProjectFollowWorktrees(project, true);
    expect(await a.finalize(wtA, "k")).toMatchObject({ outcome: "finalized" });
  });

  it(
    "two followed projects of one repository take neither, and an ignored one is no member",
    { timeout: 120_000 },
    async () => {
      const { wtA, worktree, add, store, project, count, agent } = await world();
      const second = await add("Orchard twin", worktree("wt-c"), true);
      const a = await agent();
      expect(await a.finalize(wtA, "k")).toMatchObject({ outcome: "skipped", cause: "ambiguous_checkout" });
      expect(count("sessions")).toBe(0);
      await store.setProjectFollowWorktrees(second, false);
      expect(await a.finalize(wtA, "k")).toMatchObject({ outcome: "finalized", session: { projectId: project } });
      await store.setProjectFollowWorktrees(project, false);
      store.updateProject(project, { status: "ignored" });
      store.updateProject(second, { status: "ignored" });
      const ignored = await a.finalize(wtA, "k2");
      expect(ignored).toMatchObject({ outcome: "skipped", projectStatus: "unregistered" });
      expect(ignored.cause).toBeUndefined();
    },
  );

  it("a setting turned off while a write runs leaves nothing written", async () => {
    const { wtA, store, db, project, count } = await world();
    const policy = (store as unknown as { policyGate: { check(folder: string): Any } }).policyGate;
    const check = policy.check.bind(policy);
    // The user's click lands between the decision and the write.
    vi.spyOn(policy, "check").mockImplementation((folder: string) => {
      const decision = check(folder);
      if (decision.member) db.prepare("UPDATE projects SET follow_worktrees = 0 WHERE id = ?").run(project);
      return decision;
    });
    const session = {
      projectRoot: wtA,
      idempotencyKey: "raced",
      title: "Raced",
      summary: "Done.",
      workSummary: { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: ["Next."] },
      changedFiles: [],
      verification: { status: "passed" as const },
    };
    const writes: Array<[string, () => unknown]> = [
      ["finalize", () => store.finalizeSession(session)],
      [
        "knowledge",
        () =>
          store.recordKnowledge(
            {
              projectRoot: wtA,
              idempotencyKey: "raced",
              kind: "gotcha",
              title: "Raced",
              body: "Raced.",
            },
            "agent",
          ),
      ],
      ["cleanup", () => store.requestOutstandingCleanup({ projectRoot: wtA })],
      ["agent review", () => store.requestAgentReview({ projectRoot: wtA })],
      ["candidates", () => store.requestKnowledgeCandidates(wtA)],
      ["page", () => store.requestKnowledgePageUpdate({ projectRoot: wtA, slug: "architecture" })],
      ["report", () => store.requestReportSynthesis({ projectRoot: wtA, preset: "this_week" } as never)],
      ["backfill", () => store.requestMetadataBackfill({ projectRoot: wtA } as never)],
    ];
    const tables = [
      "sessions",
      "knowledge",
      "knowledge_pages",
      "report_synthesis_requests",
      "metadata_backfill_requests",
      "knowledge_candidate_requests",
      "outstanding_cleanup_requests",
      "agent_review_requests",
    ];
    for (const [name, write] of writes) {
      await store.setProjectFollowWorktrees(project, true);
      const before = tables.map(count);
      expect(await write(), name).toMatchObject({
        outcome: "skipped",
        reason: expect.stringContaining("settings changed"),
        cause: "project_changed",
      });
      expect(tables.map(count), name).toEqual(before);
    }
  });

  it("a setting turned off before a decision is reviewed leaves it as it was", async () => {
    const { top, wtA, store, db, project } = await world();
    store.finalizeSession({
      projectRoot: top,
      idempotencyKey: "decided",
      title: "Decided",
      summary: "Done.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [{ text: "Keep one ladder.", origin: "agent_autonomous" }],
        verification: [],
        nextSteps: [],
      },
      changedFiles: [],
      verification: { status: "passed" },
    });
    const decision = db.prepare("SELECT id FROM session_decisions").get() as { id: string };
    const status = () => db.prepare("SELECT review_status AS status FROM session_decisions").get();
    const policy = (store as unknown as { policyGate: { check(folder: string): Any } }).policyGate;
    const check = policy.check.bind(policy);
    vi.spyOn(policy, "check").mockImplementation((folder: string) => {
      const answer = check(folder);
      if (answer.member) db.prepare("UPDATE projects SET follow_worktrees = 0 WHERE id = ?").run(project);
      return answer;
    });
    expect(
      store.reviewSessionDecision({ decisionId: decision.id, projectRoot: wtA, reviewStatus: "confirmed" }),
    ).toMatchObject({ outcome: "skipped", reason: expect.stringContaining("settings changed") });
    expect(status()).toEqual({ status: "pending" });
  });

  it("a project with a Git source never follows, whatever its row says", async () => {
    const { top, wtA, worktree, db, add, project, store } = await world({ follow: false });
    const other = await add("Sub", worktree("wt-c"), true);
    // The service and the triggers keep the two settings apart; the row is forced to hold both.
    db.prepare("UPDATE projects SET git_checkout_root = ? WHERE id = ?").run(top, other);
    db.prepare("UPDATE projects SET follow_worktrees = 1 WHERE id = ?").run(other);
    expect(project).not.toBe(other);
    expect(gate(store, wtA)).toMatchObject({ allowed: false, cause: "worktree_not_followed" });
  });

  // Git reads such a folder as a checkout of the repository, and the repository names no such checkout.
  it.each(["the main checkout", "a worktree"])("a folder whose .git points into %s is no member", async (of) => {
    const { directory, top, wtA, store } = await world();
    const stranger = join(directory, "stranger");
    mkdirSync(stranger);
    if (of === "a worktree") writeFileSync(join(stranger, ".git"), readFileSync(join(wtA, ".git")));
    else symlinkSync(join(top, ".git"), join(stranger, ".git"), "junction");
    expect(head(stranger)).toBe(head(top));
    expect(gate(store, wtA)).toMatchObject({ allowed: true });
    expect(gate(store, stranger)).toMatchObject({ allowed: false, projectStatus: "unregistered" });
  });

  it("a repository with more worktrees than are looked at is not followed", async () => {
    const { top, wtA, store } = await world();
    expect(gate(store, wtA)).toMatchObject({ allowed: true, member: expect.any(Array) });
    for (let index = 0; index <= 256; index += 1) mkdirSync(join(top, ".git", "worktrees", `filler-${index}`));
    expect(gate(store, wtA)).toMatchObject({ allowed: false });
    expect(gate(store, top)).toMatchObject({ allowed: true });
  });

  it("completing a record later reads the worktree it was made in, not the registered folder", async () => {
    const { top, wtA, wtB, store, db } = await world();
    const agentStart = store.finalizeSession({
      projectRoot: wtB,
      idempotencyKey: "later",
      title: "Later",
      summary: "Start.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "in_progress" },
    });
    expect(agentStart.outcome, JSON.stringify(agentStart)).toBe("finalized");
    const id = (agentStart as { session: { id: string } }).session.id;
    expect(sameFolder(store.sessionFolder(id)!, wtB)).toBe(true);
    const made = head(wtB);
    // Only the registered folder is left: nothing but the record itself says where the work was.
    for (const folder of [wtA, wtB]) execFileSync("git", ["-C", top, "worktree", "remove", "--force", folder]);
    expect(head(top)).not.toBe(made);
    expect(store.sessionFolder(id)).toBeUndefined();
    const updated = store.updateSessionMetadata({
      sessionId: id,
      completedAtNow: true,
      verification: { status: "passed" },
    });
    expect(updated, JSON.stringify(updated)).toMatchObject({ outcome: "updated" });
    const row = db.prepare("SELECT commit_sha, checkout FROM sessions WHERE id = ?").get(id) as Any;
    expect(row.commit_sha).not.toBe(head(top));
    expect(row.checkout).not.toBe("main");
  });

  it(
    "completing a record by id ends the segment of the folder it was made in, and no other",
    { timeout: 120_000 },
    async () => {
      const { wtA, wtB, db, agent } = await world();
      const a = await agent();
      const begun = await a.finalize(wtA, "begun", { verification: { status: "in_progress" } });
      // Reads after the start record: each folder now holds the start of a segment of its own.
      await a.open(wtA);
      await a.open(wtB);
      const opened = new Date().toISOString();
      const updated = await a.call("work_write_overwrite", "work_update_session_metadata", {
        sessionId: begun.session.id,
        completedAtNow: true,
        verification: { status: "passed" },
      });
      expect(updated).toMatchObject({ outcome: "updated" });
      await clockAdvances();
      await a.finalize(wtA, "next-a");
      await a.finalize(wtB, "next-b");
      const started = (key: string) =>
        (
          db.prepare("SELECT started_at AS at FROM sessions WHERE idempotency_key = ?").get(key) as {
            at: string | null;
          }
        ).at;
      // The other folder's segment still begins at its read; this folder's began again.
      expect(started("next-b")! <= opened).toBe(true);
      expect(started("next-a") === null || started("next-a")! > opened).toBe(true);
    },
  );

  it("the reminder hook counts a followed worktree as a tracked folder", async () => {
    const { wtA, sandbox, store, project } = await world();
    vi.stubEnv("WORK_INTELLIGENCE_DB", sandbox.databasePath);
    expect(findTrackedRoot(wtA, await readTrackedRoots(wtA))).not.toBeNull();
    await store.setProjectFollowWorktrees(project, false);
    expect(findTrackedRoot(wtA, await readTrackedRoots(wtA))).toBeNull();
  });
});

describe("a record made in one worktree and sent again from another, whose link was not saved", () => {
  it.each([
    { joined: "nothing", duplicate: false, relation: "related" },
    { joined: "the other Session, as its continuation,", duplicate: true, relation: "continued_by" },
  ])(
    "stays the first one's, names what it lacks or how it is linked otherwise, with $joined joined to it meanwhile",
    { timeout: 120_000 },
    async ({ duplicate, relation }) => {
      const { directory, top, wtA, wtB, store, db, add, count, agent } = await world();
      const elsewhere = join(directory, "elsewhere");
      mkdirSync(elsewhere);
      const other = await add("Elsewhere", elsewhere, false);
      const source = (projectRoot: string, idempotencyKey: string): string => {
        const input = { projectRoot, idempotencyKey, title: idempotencyKey, summary: idempotencyKey, changedFiles: [] };
        const result = store.finalizeSession(input);
        if (result.outcome !== "finalized") throw new Error(result.outcome);
        return result.session.id;
      };
      const asked = { parentSessionId: source(top, "before"), relatedSessionIds: [source(elsewhere, "beside")] };
      const [beside] = asked.relatedSessionIds;
      const links = () => db.prepare("SELECT * FROM session_links ORDER BY id").all();
      const record = () => db.prepare("SELECT * FROM sessions WHERE idempotency_key = 'k'").get();
      const [a, b] = await Promise.all([agent(), agent()]);
      const sentAgain = async (folder: string): Promise<Any> => {
        const stored = fingerprintConnection(db);
        const answer = await b.finalize(folder, "k", asked);
        expect(fingerprintConnection(db)).toEqual(stored);
        return answer;
      };

      store.updateProject(other, { status: "paused" });
      const first = await a.finalize(wtA, "k", asked);
      const sessionId = first.session.id as string;
      expect(first).toMatchObject({
        duplicate: false,
        position: "linked",
        unresolved: { items: [{ list: "relatedSessionIds", code: "related_not_tracked", index: 0 }] },
      });
      store.updateProject(other, { status: "tracked" });
      expect(record()).toMatchObject({ checkout: "linked:wt-a", commit_sha: head(wtA) });
      expect(head(wtB)).not.toBe(head(wtA));
      const sessions = count("sessions");

      const lacks = { id: beside, list: "relatedSessionIds", code: "not_saved", tool: "work_link_sessions" };
      for (const [folder, position] of [
        [wtB, "linked"],
        [top, "main"],
      ] as const) {
        const answer = await sentAgain(folder);
        expect(answer).toMatchObject({
          duplicate: true,
          position,
          session: { id: sessionId, checkout: "linked", elsewhere: true },
        });
        expect(answer.unresolved).toEqual({ items: [lacks] });
      }

      if (duplicate) {
        store.linkSessions(
          { sessionId: beside!, relatedSessionId: sessionId, relation: "continues", linked: true },
          "web",
        );
      }
      const joined = links();
      const saved = await b.call("work_write_overwrite", lacks.tool, { sessionId, relatedSessionId: lacks.id });
      expect(saved).toMatchObject({ outcome: "session_link_updated", duplicate, relation });
      if (duplicate) expect(links()).toEqual(joined);
      else expect(links()).toHaveLength(joined.length + 1);

      const standing = { id: beside, list: "relatedSessionIds", code: "linked_otherwise", relation };
      expect((await sentAgain(wtB)).unresolved).toEqual(duplicate ? { items: [standing] } : undefined);
      expect(record()).toMatchObject({ id: sessionId, checkout: "linked:wt-a", commit_sha: head(wtA) });
      expect(count("sessions")).toBe(sessions);
    },
  );
});
