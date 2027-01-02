import { copyFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { McpStoreAccess } from "../../apps/mcp/src/store-access.js";
import { backupDatabase } from "../../packages/storage/src/backup.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { DEFAULT_BUSY_TIMEOUT_MS } from "../../packages/storage/src/database-open.js";
import { LongWriteInProgressError } from "../../packages/storage/src/sqlite-errors.js";
import { buildProjections } from "../helpers/build-projections.js";
import { ANSWERS_WITHIN_MS, holdLongWrite } from "../helpers/held-by-long-write.js";
import { LongWriteWorld } from "../helpers/long-write.js";
import { createOldSchemaDatabase } from "../helpers/migration-interruption.js";
import { inspectDatabase, StdioJsonRpcClient } from "../helpers/old-writer-barrier.js";
import { asRead } from "../helpers/submit-as-read.js";
import { letPass } from "../helpers/waits.js";

const WORKER = join(import.meta.dirname, "../helpers/migration-interruption-worker.ts");
const worlds: LongWriteWorld[] = [];

function world(): LongWriteWorld {
  const created = new LongWriteWorld();
  worlds.push(created);
  return created;
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const each of worlds.splice(0)) await each.dispose();
});

async function connect(access: McpStoreAccess) {
  const server = createWorkIntelligenceMcpServer(access, "9.9.9", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "long-write-wait", version: "1.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const call = async (name: string, operation: string, args: Record<string, unknown>) =>
    JSON.stringify(await client.callTool({ name, arguments: { operation, arguments: args } }));
  return { client, call };
}

describe("an MCP process and another process's long write", () => {
  it("answers initialize at once and lets the first call wait it out and upgrade", async () => {
    const shared = world();
    const { sandbox, databasePath } = shared;
    createOldSchemaDatabase(databasePath, sandbox.projectRoot);
    const holder = await shared.worker({ type: "hold", announced: true });
    const entry = sandbox.spawnEntry("apps/mcp/src/index.ts");
    const client = new StdioJsonRpcClient(entry);
    // `initialize` fails after 20 s; the upgrade this process will do is waited for up to 10 minutes elsewhere.
    await client.initialize();

    const settled = vi.fn();
    const first = client.request("tools/call", {
      name: "work_read",
      arguments: { operation: "work_get_project_status", arguments: { projectRoot: sandbox.projectRoot } },
    });
    void first.then(settled);
    await new Promise((wake) => setTimeout(wake, DEFAULT_BUSY_TIMEOUT_MS + 1000));
    expect(settled).not.toHaveBeenCalled();
    expect(inspectDatabase(databasePath).highestMigration).toBeLessThan(LATEST_SCHEMA_VERSION);
    holder.go();

    expect(JSON.stringify(await first)).toContain("tracked");
    expect(inspectDatabase(databasePath).highestMigration).toBe(LATEST_SCHEMA_VERSION);
  }, 60_000);

  /** A backup of a database with one tracked project, copied into place by hand: in rollback mode until opened. */
  function copiedBackup({ sandbox, databasePath, backupDirectory }: LongWriteWorld): void {
    const source = join(sandbox.root, "source.sqlite");
    const store = new WorkIntelligenceStore(source);
    store.updateProject(store.addProject("apiary", sandbox.projectRoot).id, { status: "tracked" });
    const { created } = backupDatabase(store.databaseHandle, source, { directory: backupDirectory });
    store.close();
    copyFileSync(join(backupDirectory, created.fileName), databasePath);
  }

  it.each<[string, string, (made: LongWriteWorld) => void]>([
    [
      "an upgrade",
      "pause-upgrade",
      ({ databasePath, sandbox }) => createOldSchemaDatabase(databasePath, sandbox.projectRoot),
    ],
    ["the first open of a backup copied into place", "pause-switch", copiedBackup],
  ])(
    "saves when it waited past 5 s for %s in another process and meets a short write next",
    async (_, role, make) => {
      const made = world();
      const { sandbox, databasePath, backupDirectory } = made;
      make(made);
      const signal = join(sandbox.root, "go-on");
      const other = sandbox.spawnIpc(WORKER, [role, databasePath, backupDirectory, "", signal]);
      await other.waitFor("mid");

      const access = new McpStoreAccess(databasePath, (opening) => {
        const store = new WorkIntelligenceStore(databasePath, { ...opening, backup: { directory: backupDirectory } });
        const short = new DatabaseSync(databasePath);
        short.exec("BEGIN IMMEDIATE");
        setTimeout(() => short.close(), 500);
        return store;
      });
      const { client, call } = await connect(access);
      const answer = call("work_write_idempotent", "work_record_knowledge", {
        projectRoot: sandbox.projectRoot,
        idempotencyKey: "after the wait",
        kind: "gotcha",
        title: "After the wait",
        body: "Synthetic.",
      });
      await letPass(DEFAULT_BUSY_TIMEOUT_MS + 1_000, "the call outlasts what it waits for a lock nobody announced");
      writeFileSync(signal, "continue");
      expect(await answer).toContain("knowledge_recorded");
      await other.waitFor("done");
      await client.close();
      access.close();
    },
    60_000,
  );

  it("leaves an old file as it is at the start, and upgrades it at the first call", async () => {
    const { sandbox, databasePath } = world();
    createOldSchemaDatabase(databasePath, sandbox.projectRoot);
    const client = new StdioJsonRpcClient(sandbox.spawnEntry("apps/mcp/src/index.ts"));
    await client.initialize();
    expect(inspectDatabase(databasePath).highestMigration).toBeLessThan(LATEST_SCHEMA_VERSION);
    await client.request("tools/call", {
      name: "work_read",
      arguments: { operation: "work_get_project_status", arguments: { projectRoot: sandbox.projectRoot } },
    });
    expect(inspectDatabase(databasePath).highestMigration).toBe(LATEST_SCHEMA_VERSION);
  }, 60_000);

  it("answers reads while two writes wait, each with 45 seconds of its own, and saves both when it is over", async () => {
    const shared = world();
    const store = shared.open();
    const { root } = shared.project(store, "apiary");
    const { client, call } = await connect(new McpStoreAccess(shared.databasePath, () => store));
    const entered: Array<[deadline: number, at: number]> = [];
    const enter = store.enterWrite.bind(store);
    vi.spyOn(store, "enterWrite").mockImplementation((write, deadline) => {
      entered.push([deadline!, performance.now()]);
      return enter(write, deadline);
    });
    const holder = holdLongWrite(shared.databasePath);
    const save = (key: string) => {
      return call("work_write_idempotent", "work_record_knowledge", {
        projectRoot: root,
        idempotencyKey: key,
        kind: "gotcha",
        title: key,
        body: "Synthetic.",
      });
    };
    const settled = vi.fn();
    try {
      const saves = [save("one")];
      await letPass(600, "the first save is waiting before the second is sent");
      saves.push(save("two"));
      const both = Promise.all(saves).finally(settled);
      const started = performance.now();
      expect(await call("work_read", "work_get_project_status", { projectRoot: root })).toContain("tracked");
      expect(performance.now() - started).toBeLessThan(ANSWERS_WITHIN_MS);
      expect(settled).not.toHaveBeenCalled();
      expect(entered).toHaveLength(2);
      for (const [deadline, at] of entered) {
        expect(deadline - at).toBeGreaterThan(44_000);
        expect(deadline - at).toBeLessThanOrEqual(45_000);
      }
      expect(entered[1]![0] - entered[0]![0]).toBeGreaterThan(500);
      holder.release();
      for (const answer of await both) expect(answer).toContain("knowledge_recorded");
    } finally {
      holder.release();
    }
    await client.close();
  }, 20_000);

  it("answers verdicts sent again once its wait is over, and refuses new ones with what is running", async () => {
    const shared = world();
    const store = shared.open();
    const { root } = shared.project(store, "apiary");
    buildProjections(store);
    const itemIds = ["gates", "sheds"].map((key) => {
      const recorded = store.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: key,
          kind: "gotcha",
          title: key,
          body: `Synthetic ${key}.`,
          appliesTo: [`src/${key}/**`],
        },
        "agent",
      );
      if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
      return recorded.knowledge.id;
    });
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "touch",
      title: "Synthetic",
      summary: "Synthetic.",
      changedFiles: ["src/gates/a.ts", "src/sheds/a.ts"],
    });
    const { client, call } = await connect(new McpStoreAccess(shared.databasePath, () => store));
    const requested = store.requestAgentReview({ projectRoot: root, idempotencyKey: "review" });
    if (requested.outcome !== "agent_review_request") throw new Error(requested.outcome);
    const submit = (index: number) =>
      call("work_write_overwrite", "work_submit_agent_review_verdicts", {
        ...asRead(store, {
          requestId: requested.request.id,
          idempotencyKey: `verdict-${index}`,
          verdicts: [{ itemKind: "knowledge", itemId: itemIds[index]!, verdict: "confirm", reason: "Seen." }],
        }),
      });
    expect(await submit(0)).toContain("agent_review_verdicts_submitted");
    const enter = store.enterWrite.bind(store);
    vi.spyOn(store, "enterWrite").mockImplementation((write) => enter(write, performance.now() + 500));
    const holder = holdLongWrite(shared.databasePath);
    try {
      expect(await submit(0)).toMatch(/duplicate\W+true/);
      expect(await submit(1)).toContain(new LongWriteInProgressError().message);
    } finally {
      holder.release();
    }
    expect(await submit(1)).toContain("agent_review_verdicts_submitted");
    await client.close();
  }, 20_000);

  it("starts at once on a file another connection has for itself, and opens it at the first call after", async () => {
    const { databasePath } = world();
    new WorkIntelligenceStore(databasePath).close();
    const holder = new DatabaseSync(databasePath);
    holder.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE");
    const started = performance.now();
    const access = new McpStoreAccess(databasePath, (opening) => new WorkIntelligenceStore(databasePath, opening));
    const { client, call } = await connect(access);
    expect(performance.now() - started).toBeLessThan(ANSWERS_WITHIN_MS);
    holder.close();
    expect(await call("work_read", "work_list_sessions", { projectRoot: tmpdir() })).not.toContain("DATABASE_BUSY");
    await client.close();
    access.close();
  }, 20_000);
});
