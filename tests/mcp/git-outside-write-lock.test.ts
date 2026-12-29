// #706 A4: no tool call starts Git while a write transaction is open. Every Git process the product starts is probed
// by a second connection that tries to take the write lock without waiting.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { gitSpawn } from "../helpers/git-spawn.js";

vi.mock("node:child_process", async (importOriginal) =>
  (await import("../helpers/git-spawn.js")).withGitSpawn(await importOriginal()),
);

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  gitSpawn.reset();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const gitEnvironment = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=Fictional", "-c", "user.email=fictional@example.invalid", ...args], {
    encoding: "utf8",
    env: gitEnvironment(),
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

/** One finalize that sends a commit prefix: the two processes that resolve it, and the one that reads HEAD. */
const FINALIZE_PROCESSES = 3;

type Any = Record<string, any>;

async function world() {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-lock-")));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const root = join(directory, "orchard");
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "first");
  const head = git(root, "rev-parse", "HEAD");
  const path = join(directory, "work.sqlite");
  const store = new WorkIntelligenceStore(path);
  cleanups.push(() => store.close());
  const projectId = store.addProject("Orchard", root).id;
  store.updateProject(projectId, { status: "tracked" });
  const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "write-lock-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(() => client.close());

  const other = new DatabaseSync(path, { timeout: 0 });
  cleanups.push(() => other.close());
  const seen: string[] = [];
  /** Starts probing: what a test sends before this is its setup. */
  const probe = () => {
    seen.length = 0;
    gitSpawn.answer = () => {
      try {
        other.exec("BEGIN IMMEDIATE");
        other.exec("ROLLBACK");
        seen.push("free");
      } catch {
        seen.push("locked");
      }
      return undefined;
    };
  };

  const call = async (dispatcher: string, operation: string, args: Any): Promise<Any> => {
    const result = await client.callTool({ name: dispatcher, arguments: { operation, arguments: args } });
    const [content] = result.content as Array<{ text: string }>;
    expect(result.isError, content!.text).not.toBe(true);
    return JSON.parse(content!.text) as Any;
  };
  const finalize = (key: string, extra: Any = {}) =>
    call("work_write_idempotent", "work_finalize_session", {
      projectRoot: root,
      idempotencyKey: key,
      title: `Record ${key}`,
      summary: `Summary ${key}.`,
      workSummary: { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: [`Next ${key}`] },
      changedFiles: [],
      verification: { status: "passed" },
      ...extra,
    });
  const correct = (args: Any) => call("work_write_overwrite", "work_update_session_metadata", args);
  const sessionId = (key: string): string => {
    const db = (store as unknown as { db: DatabaseSync }).db;
    return (db.prepare("SELECT id FROM sessions WHERE idempotency_key = ?").get(key) as { id: string }).id;
  };
  const stored = (id: string): Any => store.getSessionById(id) as Any;
  return { root, head, store, call, finalize, correct, sessionId, stored, seen, probe };
}

const allFree = (seen: string[], processes: number) => expect(seen).toEqual(Array(processes).fill("free"));

describe("Git runs outside the write lock", () => {
  it("work_finalize_session, with a commit prefix", async () => {
    const { head, finalize, sessionId, stored, seen, probe } = await world();
    probe();
    expect(await finalize("prefix", { git: { commitSha: head.slice(0, 8) } })).toMatchObject({ outcome: "finalized" });
    allFree(seen, FINALIZE_PROCESSES);
    expect(stored(sessionId("prefix")).commitSha).toBe(head);
  });

  it("work_update_session_metadata, with a commit prefix", async () => {
    const { head, finalize, correct, sessionId, stored, seen, probe } = await world();
    await finalize("plain", { completedAt: "2026-01-01T00:00:00.000Z" });
    const id = sessionId("plain");
    probe();
    expect(await correct({ sessionId: id, git: { commitSha: head.slice(0, 8) } })).toMatchObject({
      outcome: "updated",
    });
    allFree(seen, 2);
    expect(stored(id).commitSha).toBe(head);
  });

  it("work_update_session_metadata, completing a start record", async () => {
    const { head, finalize, correct, sessionId, stored, seen, probe } = await world();
    await finalize("started", { verification: { status: "in_progress" } });
    const id = sessionId("started");
    probe();
    expect(await correct({ sessionId: id, verification: { status: "passed" }, completedAtNow: true })).toMatchObject({
      outcome: "updated",
    });
    allFree(seen, 1);
    expect(stored(id).commitSha).toBe(head);
  });

  it("work_apply_metadata_backfill, three records each with a commit prefix", async () => {
    const { head, call, finalize, sessionId, stored, seen, probe } = await world();
    const ids: string[] = [];
    for (const key of ["one", "two", "three"]) {
      await finalize(key, { completedAt: "2026-01-01T00:00:00.000Z" });
      ids.push(sessionId(key));
    }
    probe();
    const applied = await call("work_write_overwrite", "work_apply_metadata_backfill", {
      updates: ids.map((id) => ({ sessionId: id, git: { commitSha: head.slice(0, 8) } })),
    });
    expect(applied).toMatchObject({ outcome: "backfill_applied", updated: 3 });
    expect(applied.failures).toBeUndefined();
    allFree(seen, 6);
    expect(ids.map((id) => stored(id).commitSha)).toEqual([head, head, head]);
  });

  it("work_apply_metadata_backfill, one record whose paths are refused: it alone fails", async () => {
    const { head, call, finalize, sessionId, stored, seen, probe } = await world();
    await finalize("good", { completedAt: "2026-01-01T00:00:00.000Z" });
    await finalize("bad", { completedAt: "2026-01-01T00:00:00.000Z" });
    const [good, bad] = [sessionId("good"), sessionId("bad")];
    probe();
    const applied = await call("work_write_overwrite", "work_apply_metadata_backfill", {
      updates: [
        { sessionId: bad, changedFiles: ["../outside.txt"] },
        { sessionId: good, git: { commitSha: head.slice(0, 8) } },
      ],
    });
    expect(applied).toMatchObject({ outcome: "backfill_applied", updated: 1, failures: { invalid_path: [0] } });
    allFree(seen, 2);
    expect(stored(good).commitSha).toBe(head);
  });

  it("an import of a handoff asks Git nothing and reads its files before the outer lock", async () => {
    const { root, store, call, seen, probe } = await world();
    mkdirSync(join(root, ".openspec", "handoffs"), { recursive: true });
    writeFileSync(
      join(root, ".openspec", "handoffs", "2026-01-02-ladder.md"),
      "# Ladder\n\nDate: 2026-01-02\n\n## Summary\n\nFixed the orchard ladder.\n\nStatus: completed\n",
    );
    probe();
    const inside: boolean[] = [];
    const { db } = store as unknown as { db: DatabaseSync };
    for (const name of ["observeHandoffImport", "observeFinalize"] as const) {
      const observe = store[name].bind(store) as (...values: unknown[]) => unknown;
      vi.spyOn(store as Any, name).mockImplementation((...values: unknown[]) => {
        inside.push(db.isTransaction);
        return observe(...values);
      });
    }
    const imported = await call("work_write_idempotent", "work_import_handoffs", {
      projectRoot: root,
      sourcePaths: [".openspec/handoffs/2026-01-02-ladder.md"],
    });
    expect(imported).toMatchObject({ outcome: "imported", imported: 1 });
    expect(imported.failures).toBeUndefined();
    expect(imported.sessionIds).toHaveLength(1);
    expect(inside).toEqual([false, false]);
    allFree(seen, 0);
  });

  it("a cancelled backfill request asks Git nothing", async () => {
    const { root, head, store, call, finalize, sessionId, seen, probe } = await world();
    await finalize("cancelled", { completedAt: "2026-01-01T00:00:00.000Z", verification: { status: "not_run" } });
    const request = store.requestMetadataBackfill({ projectRoot: root } as never) as Any;
    store.cancelMetadataBackfillRequest(request.request.id);
    probe();
    const applied = await call("work_write_overwrite", "work_apply_metadata_backfill", {
      requestId: request.request.id,
      updates: [{ sessionId: sessionId("cancelled"), git: { commitSha: head.slice(0, 8) } }],
    });
    expect(applied).toMatchObject({ outcome: "metadata_backfill_request_not_ready" });
    allFree(seen, 0);
  });
});
