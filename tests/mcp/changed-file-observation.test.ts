import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gitSpawn, subcommandOf, type GitSpawnAnswer } from "../helpers/git-spawn.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { clockAdvances } from "../helpers/waits.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

vi.mock("node:child_process", async (importOriginal) =>
  (await import("../helpers/git-spawn.js")).withGitSpawn(await importOriginal()),
);

const cleanups: Array<() => Promise<void> | void> = [];

/** The processes that read the changes (the base, the tracked and the untracked files) are answered by `answer`; the witness and HEAD run for real. */
const READS = new Set(["merge-base", "diff", "ls-files"]);
function stubReads(answer: GitSpawnAnswer = ""): () => string[][] {
  gitSpawn.answer = (call) => (READS.has(subcommandOf(call)) ? answer : undefined);
  return () => gitSpawn.calls.filter((call) => READS.has(subcommandOf(call))).map((call) => [...call.args]);
}

afterEach(async () => {
  gitSpawn.reset();
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=Fictional", "-c", "user.email=fictional@example.invalid", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

async function connect(options: { tracked?: boolean; repository?: boolean } = {}) {
  const { tracked = true, repository = true } = options;
  const root = makeTemporaryDirectory("work-intelligence-mcp-observe-");
  if (repository) {
    git(root, "init", "-q");
    git(root, "config", "commit.gpgsign", "false");
    writeFileSync(join(root, "kept.ts"), "export const kept = 1;\n");
    writeFileSync(join(root, "edited.ts"), "export const edited = 1;\n");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "initial");
  }
  const store = new WorkIntelligenceStore(":memory:");
  const project = store.addProject("Observed git project", root);
  if (tracked) store.updateProject(project.id, { status: "tracked" });
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(
    () => rmSync(root, { recursive: true, force: true }),
    () => store.close(),
    () => client.close(),
  );
  return { client, store, root };
}

function payload(root: string, key: string, changedFiles: string[], extra: Record<string, unknown> = {}) {
  return {
    projectRoot: root,
    idempotencyKey: key,
    title: `Title ${key}`,
    summary: `Summary ${key}.`,
    workSummary: { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles,
    verification: { status: "passed" as const },
    ...extra,
  };
}

type Receipt = {
  outcome: string;
  session: { id: string; startedAtSource?: string };
  counts?: { serverObservedChanges?: number; changeStatusMissing?: number };
  next?: string[];
};

async function finalize(client: Client, args: Record<string, unknown>): Promise<Receipt> {
  const result = await client.callTool({
    name: "work_write_idempotent",
    arguments: { operation: "work_finalize_session", arguments: args },
  });
  const [content] = result.content as Array<{ type: string; text: string }>;
  return JSON.parse(content?.text ?? "null") as Receipt;
}

describe("finalize with server-observed Git changes", () => {
  it("fills statuses the Agent omitted from a real tracked repository", async () => {
    const { client, store, root } = await connect();
    writeFileSync(join(root, "fresh.ts"), "export const fresh = 1;\n");
    writeFileSync(join(root, "edited.ts"), "export const edited = 2;\n");

    const receipt = await finalize(
      client,
      payload(root, "observe-1", ["fresh.ts", "edited.ts", "docs-only.md"], {
        changedFileChanges: [{ path: "docs-only.md", status: "modified" }],
      }),
    );

    expect(receipt.outcome).toBe("finalized");
    expect(receipt.counts?.serverObservedChanges).toBe(2);
    expect(receipt.counts?.changeStatusMissing).toBeUndefined();
    expect(receipt.next ?? []).not.toContain("change_status_missing");
    const stored = store.getSessionById(receipt.session.id)?.changedFileChanges ?? [];
    expect(stored[0]).toEqual({ path: "docs-only.md", status: "modified" });
    expect(stored.slice(1)).toEqual(
      expect.arrayContaining([
        { path: "fresh.ts", status: "added" },
        { path: "edited.ts", status: "modified" },
      ]),
    );
    expect(stored).toHaveLength(3);
  });

  it("follows up for paths Git does not report, with a suggested call", async () => {
    const { client, root } = await connect();
    writeFileSync(join(root, "fresh.ts"), "export const fresh = 1;\n");

    const receipt = await finalize(client, payload(root, "observe-2", ["fresh.ts", "kept.ts"]));

    expect(receipt.counts).toMatchObject({ serverObservedChanges: 1, changeStatusMissing: 1 });
    expect(receipt.next).toContain("change_status_missing");
    expect(JSON.stringify(receipt)).not.toContain("kept.ts");
    expect(receipt).not.toHaveProperty("suggestedCall");
  });

  it("still finalizes when git fails", async () => {
    const reads = stubReads(new Error("git is unavailable"));
    const { client, store, root } = await connect();

    const receipt = await finalize(client, payload(root, "observe-3", ["fresh.ts"]));

    expect(receipt.outcome).toBe("finalized");
    expect(reads().length).toBeGreaterThan(0);
    expect(receipt.counts?.serverObservedChanges).toBeUndefined();
    expect(receipt.counts).toMatchObject({ changeStatusMissing: 1 });
    expect(store.getSessionById(receipt.session.id)?.changedFileChanges).toEqual([]);
  });

  it("never runs git for an untracked project, a backfill, or a duplicate retry", async () => {
    const reads = stubReads();
    const untracked = await connect({ tracked: false });
    const skipped = await finalize(untracked.client, payload(untracked.root, "observe-4", ["fresh.ts"]));
    expect(skipped.outcome).toBe("skipped");
    expect(reads()).toHaveLength(0);

    const tracked = await connect();
    await finalize(
      tracked.client,
      payload(tracked.root, "observe-5", ["fresh.ts"], {
        startedAt: "2020-01-01T00:00:00.000Z",
        completedAt: "2020-01-01T01:00:00.000Z",
      }),
    );
    expect(reads()).toHaveLength(0);

    await finalize(tracked.client, payload(tracked.root, "observe-6", ["fresh.ts"]));
    const afterFirst = reads().length;
    expect(afterFirst).toBeGreaterThan(0);
    await finalize(tracked.client, payload(tracked.root, "observe-6", ["fresh.ts"]));
    expect(reads()).toHaveLength(afterFirst);
  });

  it("compares with the HEAD seen at the start of the segment", async () => {
    const reads = stubReads();
    const { client, root } = await connect();
    const head = git(root, "rev-parse", "HEAD");
    await client.callTool({
      name: "work_read",
      arguments: { operation: "work_get_project_status", arguments: { projectRoot: root } },
    });
    writeFileSync(join(root, "later.ts"), "export const later = 1;\n");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "work in the segment");

    await finalize(client, payload(root, "observe-7", ["later.ts"]));

    expect(reads()[0]).toContain("--is-ancestor");
    expect(reads()[0]).toContain(head);
  });

  it("keeps the observed start and HEAD through an in_progress finalize and ends the segment on completion", async () => {
    const { client, store, root } = await connect();
    await client.callTool({
      name: "work_read",
      arguments: { operation: "work_get_project_status", arguments: { projectRoot: root } },
    });
    const startRecord = await finalize(client, {
      ...payload(root, "observe-8", [], { verification: { status: "in_progress" as const } }),
    });
    expect(startRecord.outcome).toBe("finalized");
    writeFileSync(join(root, "later.ts"), "export const later = 1;\n");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "work in the segment");

    const completed = await finalize(client, payload(root, "observe-8", ["later.ts"]));

    expect(completed.session.id).toBe(startRecord.session.id);
    expect(store.getSessionById(completed.session.id)?.startedAt).toBe(
      store.getSessionById(startRecord.session.id)?.startedAt,
    );
    expect(completed.counts?.serverObservedChanges).toBe(1);
    expect(store.getSessionById(completed.session.id)?.changedFileChanges).toEqual([
      { path: "later.ts", status: "added" },
    ]);

    const next = await finalize(client, payload(root, "observe-9", ["later.ts"]));
    expect(next.session).not.toHaveProperty("startedAtSource");
  });

  it("takes the git base from the opening read, not from an earlier closeout write", async () => {
    const { client, store, root } = await connect();
    const first = await finalize(client, payload(root, "observe-closeout-a", ["kept.ts"]));
    await client.callTool({
      name: "work_write_idempotent",
      arguments: {
        operation: "work_record_knowledge",
        arguments: {
          projectRoot: root,
          sessionId: first.session.id,
          idempotencyKey: "observe-closeout-knowledge",
          kind: "gotcha",
          title: "Closeout knowledge",
          body: "Saved right after the previous work.",
        },
      },
    });
    writeFileSync(join(root, "between.ts"), "export const between = 1;\n");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "commit between the closeout write and the opening read");
    const laterHead = git(root, "rev-parse", "HEAD");
    await client.callTool({
      name: "work_read",
      arguments: { operation: "work_get_context", arguments: { projectRoot: root, task: "Next task" } },
    });

    const start = await finalize(
      client,
      payload(root, "observe-closeout-b", [], { verification: { status: "in_progress" as const } }),
    );

    const base = (store.getSessionDetail(start.session.id)?.events ?? []).find(
      (event) => event.details?.field === "segmentBase",
    );
    expect(base?.details?.headCommit).toBe(laterHead);
  });

  it("keeps the first process's observed start when a restarted process completes the start record", async () => {
    const { client, store, root } = await connect();
    await client.callTool({
      name: "work_read",
      arguments: { operation: "work_get_project_status", arguments: { projectRoot: root } },
    });
    const startRecord = await finalize(client, {
      ...payload(root, "observe-10", [], { verification: { status: "in_progress" as const } }),
    });
    const originalStart = store.getSessionById(startRecord.session.id)?.startedAt;
    expect(originalStart).toBeTruthy();
    await clockAdvances();

    const restarted = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
    const restartedClient = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([restarted.connect(serverTransport), restartedClient.connect(clientTransport)]);
    cleanups.push(() => restartedClient.close());
    await restartedClient.callTool({
      name: "work_read",
      arguments: { operation: "work_get_project_status", arguments: { projectRoot: root } },
    });
    const completed = await finalize(restartedClient, payload(root, "observe-10", []));

    expect(completed.session.id).toBe(startRecord.session.id);
    expect(completed.session).not.toHaveProperty("startedAtSource");
    expect(store.getSessionById(completed.session.id)?.startedAt).toBe(originalStart);
    const notes = (store.getSessionDetail(completed.session.id)?.events ?? []).filter(
      (event) => event.details?.field === "startedAt",
    );
    expect(notes).toHaveLength(1);
  });

  describe("two start records before either completes", () => {
    async function twoStartRecords() {
      vi.useFakeTimers({ toFake: ["Date"] });
      const reads = stubReads();
      const { client, store, root } = await connect();
      const readStatus = () =>
        client.callTool({
          name: "work_read",
          arguments: { operation: "work_get_project_status", arguments: { projectRoot: root } },
        });
      const startRecord = (key: string, extra: Record<string, unknown> = {}) =>
        finalize(client, payload(root, key, [], { verification: { status: "in_progress" as const }, ...extra }));
      const commit = (name: string) => {
        writeFileSync(join(root, name), `export const value = "${name}";\n`);
        git(root, "add", ".");
        git(root, "commit", "-q", "-m", name);
        return git(root, "rev-parse", "HEAD");
      };
      const complete = async (key: string, changedFiles: string[]) => {
        gitSpawn.calls.length = 0;
        const receipt = await finalize(client, payload(root, key, changedFiles));
        return { receipt, ancestorCheck: reads().find((args) => args.includes("--is-ancestor")) };
      };
      const segmentBaseNotes = (sessionId: string) =>
        (store.getSessionDetail(sessionId)?.events ?? []).filter((event) => event.details?.field === "segmentBase");
      return { store, root, readStatus, startRecord, commit, complete, segmentBaseNotes };
    }

    it("starts the second start record at the first call after the first one", async () => {
      const { store, readStatus, startRecord } = await twoStartRecords();
      vi.setSystemTime(new Date("2030-01-01T10:00:00.000Z"));
      await readStatus();
      vi.setSystemTime(new Date("2030-01-01T10:01:00.000Z"));
      const first = await startRecord("segment-a");
      expect(store.getSessionById(first.session.id)?.startedAt).toBe("2030-01-01T10:00:00.000Z");

      vi.setSystemTime(new Date("2030-01-01T10:30:00.000Z"));
      await readStatus();
      vi.setSystemTime(new Date("2030-01-01T10:40:00.000Z"));
      const second = await startRecord("segment-b");

      expect(store.getSessionById(second.session.id)?.startedAt).toBe("2030-01-01T10:30:00.000Z");
      expect(second.session).toMatchObject({ startedAtSource: "server_observed" });
    });

    it("claims no observed start when no call came after the first start record", async () => {
      const { store, readStatus, startRecord } = await twoStartRecords();
      vi.setSystemTime(new Date("2030-01-01T10:00:00.000Z"));
      await readStatus();
      vi.setSystemTime(new Date("2030-01-01T10:01:00.000Z"));
      await startRecord("segment-a");
      vi.setSystemTime(new Date("2030-01-01T10:40:00.000Z"));
      const second = await startRecord("segment-b");

      expect(second.session).not.toHaveProperty("startedAtSource");
      expect(store.getSessionById(second.session.id)?.startedAt).toBeUndefined();
    });

    it("completes each start record against the Git HEAD its own start record claimed", async () => {
      const { root, readStatus, startRecord, commit, complete } = await twoStartRecords();
      const headBeforeA = git(root, "rev-parse", "HEAD");
      await readStatus();
      await startRecord("segment-a");
      const headBeforeB = commit("work-a.ts");
      await readStatus();
      await startRecord("segment-b");
      commit("work-b.ts");

      const completedA = await complete("segment-a", ["work-a.ts"]);
      const completedB = await complete("segment-b", ["work-b.ts"]);

      expect(completedA.ancestorCheck).toContain(headBeforeA);
      expect(completedB.ancestorCheck).toContain(headBeforeB);
      expect(completedB.ancestorCheck).not.toContain(headBeforeA);
    });

    it("completes the first start record with its original start", async () => {
      const { store, readStatus, startRecord, complete } = await twoStartRecords();
      vi.setSystemTime(new Date("2030-01-01T10:00:00.000Z"));
      await readStatus();
      const first = await startRecord("segment-a");
      vi.setSystemTime(new Date("2030-01-01T10:30:00.000Z"));
      await readStatus();
      await startRecord("segment-b");

      const completed = await complete("segment-a", []);

      expect(completed.receipt.session.id).toBe(first.session.id);
      expect(store.getSessionById(first.session.id)?.startedAt).toBe("2030-01-01T10:00:00.000Z");
    });

    it("keeps the claimed HEAD and the segment when the same start record is sent again", async () => {
      const { root, readStatus, startRecord, commit, complete, segmentBaseNotes } = await twoStartRecords();
      const headBeforeA = git(root, "rev-parse", "HEAD");
      await readStatus();
      const first = await startRecord("segment-a");
      const headAfterWork = commit("work-a.ts");
      await readStatus();
      await startRecord("segment-a");

      expect(segmentBaseNotes(first.session.id)).toHaveLength(1);
      await startRecord("segment-b");
      const completedA = await complete("segment-a", ["work-a.ts"]);
      expect(completedA.ancestorCheck).toContain(headBeforeA);
      expect(completedA.ancestorCheck).not.toContain(headAfterWork);
    });

    it("keeps the claimed HEAD when a start record is rewritten with another summary", async () => {
      const { root, readStatus, startRecord, commit, complete, segmentBaseNotes } = await twoStartRecords();
      const headBeforeA = git(root, "rev-parse", "HEAD");
      await readStatus();
      const first = await startRecord("segment-a");
      commit("work-a.ts");
      await readStatus();
      await startRecord("segment-a", { summary: "Another summary." });

      expect(segmentBaseNotes(first.session.id)).toHaveLength(1);
      const completed = await complete("segment-a", ["work-a.ts"]);
      expect(completed.ancestorCheck).toContain(headBeforeA);
    });

    it("falls back to the observed segment for a start record stored without a claimed HEAD", async () => {
      const { store, readStatus, startRecord, commit, complete } = await twoStartRecords();
      await readStatus();
      const first = await startRecord("segment-a");
      (store as unknown as { db: { prepare(sql: string): { run(...args: unknown[]): unknown } } }).db
        .prepare(
          "DELETE FROM work_events WHERE session_id = ? AND json_extract(details_json, '$.field') = 'segmentBase'",
        )
        .run(first.session.id);
      const headAfterWork = commit("work-a.ts");
      await readStatus();

      const completed = await complete("segment-a", ["work-a.ts"]);

      expect(completed.ancestorCheck).toContain(headAfterWork);
    });

    it("removes the claimed HEAD note when the start record completes", async () => {
      const { readStatus, startRecord, complete, segmentBaseNotes } = await twoStartRecords();
      await readStatus();
      const first = await startRecord("segment-a");
      expect(segmentBaseNotes(first.session.id)).toHaveLength(1);

      await complete("segment-a", []);

      expect(segmentBaseNotes(first.session.id)).toHaveLength(0);
    });
  });
});
