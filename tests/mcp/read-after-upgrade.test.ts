import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { holdLongWrite, leaveUpkeep, NO_LOCK_WAITED_MS, watchWriteLocks } from "../helpers/held-by-long-write.js";
import { upgradeUnderneath } from "../helpers/upgrade-underneath.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const CONTRACT_URI = "work-intelligence://agent/tool-contracts";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** An old MCP process on a file: every read operation, with arguments that reach the database. */
async function fixture() {
  const directory = makeTemporaryDirectory("wi-mcp-read-after-upgrade-");
  const databasePath = join(directory, "work-intelligence.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  const root = join(directory, "root");
  mkdirSync(root);
  const project = store.addProject("Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  const made = store.finalizeSession({ projectRoot: root, idempotencyKey: "one", title: "Alpha", summary: "Alpha." });
  if (made.outcome !== "finalized") throw new Error(made.outcome);
  buildProjections(store);
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "old-process", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(
    () => rmSync(directory, { recursive: true, force: true }),
    () => store.close(),
    () => client.close(),
  );
  const session = `session:${made.session.id}`;
  const own: Readonly<Record<string, Record<string, unknown>>> = {
    work_recall: { q: "Alpha" },
    work_search: { q: "Alpha" },
    work_search_knowledge: { q: "Alpha" },
    work_get_file_history: { paths: ["src/a.ts"] },
    work_get_knowledge_history: { knowledgeId: "none" },
    work_get_knowledge_page_context: { slug: "alpha", query: "Alpha" },
    work_get_graph_path: { from: `file:${project.id}:src/a.ts`, to: session },
    work_get_session: { sessionId: made.session.id },
  };
  const call = async (operation: string) => {
    const scope = operation === "work_get_session" ? {} : { projectRoot: root };
    const args = { operation, arguments: { ...own[operation], ...scope } };
    const result = await client.callTool({ name: "work_read", arguments: args });
    return { isError: result.isError === true, text: (result.content as Array<{ text: string }>)[0]!.text };
  };
  const index = (await client.readResource({ uri: CONTRACT_URI })).contents[0] as { text: string };
  const section = index.text.split("## work_read\n")[1]!.split("\n## ")[0]!;
  return { databasePath, store, root, call, reads: [...section.matchAll(/^- (work_\w+)/gmu)].map(([, name]) => name!) };
}

describe("an MCP read after another process upgraded the file", () => {
  it("asks for a restart in every read operation, never with an SQL error", async () => {
    const { databasePath, call, reads } = await fixture();
    expect(reads.length).toBeGreaterThanOrEqual(21);
    for (const name of reads) expect([name, (await call(name)).isError]).toEqual([name, false]);
    upgradeUnderneath(databasePath, true);
    for (const name of reads) {
      const { isError, text } = await call(name);
      expect(isError, name).toBe(true);
      expect(JSON.parse(text), name).toMatchObject({
        code: "MCP_RESTART_REQUIRED",
        server: { restartRequired: true },
      });
    }
  });

  it("still answers a read that the upgrade did not break", async () => {
    const { databasePath, call } = await fixture();
    upgradeUnderneath(databasePath, false);
    expect((await call("work_list_sessions")).isError).toBe(false);
  });

  it("keeps the error of a read while the file is not newer, and says busy when it is", async () => {
    const { databasePath, store, call } = await fixture();
    const older = new DatabaseSync(databasePath);
    older.exec("DELETE FROM schema_migrations WHERE version = (SELECT MAX(version) FROM schema_migrations)");
    const failing = vi.spyOn(store, "recall");
    failing.mockImplementationOnce(() => {
      throw new Error("no such column: synthetic");
    });
    expect((await call("work_recall")).text).toContain("no such column: synthetic");
    older.close();
    upgradeUnderneath(databasePath, false);
    failing.mockImplementationOnce(() => {
      throw Object.assign(new Error("database is locked"), { errcode: 5 });
    });
    expect((await call("work_recall")).text).toContain("DATABASE_BUSY");
  });
});

describe("an MCP read while another process writes for long", () => {
  it("waits for no lock in any read operation, its audit and the upkeep it does in passing included", async () => {
    const { databasePath, store, root, call, reads } = await fixture();
    leaveUpkeep(store, root);
    const waits = watchWriteLocks(store.databaseHandle);
    const holder = holdLongWrite(databasePath);
    try {
      for (const name of reads) {
        const started = performance.now();
        expect([name, (await call(name)).isError]).toEqual([name, false]);
        expect(performance.now() - started, name).toBeLessThan(NO_LOCK_WAITED_MS);
      }
    } finally {
      holder.release();
    }
    expect(waits.length).toBeGreaterThan(0);
    expect(new Set(waits)).toEqual(new Set([0]));
  });
});
