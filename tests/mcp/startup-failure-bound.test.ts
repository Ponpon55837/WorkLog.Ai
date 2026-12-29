import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { BOUNDED_MESSAGE_UNITS } from "@work-intelligence/core";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { McpStoreAccess } from "../../apps/mcp/src/store-access.js";
import {
  DatabaseInitializationError,
  LATEST_SCHEMA_VERSION,
  StoredTimesNeedReadingError,
  WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";

// The size of what the MCP process says about a failed start must not depend on what the database holds. The stored
// times an upgrade cannot keep reach the Agent as a count and a fixed pointer to the terminal command, and any other
// startup failure's message passes `boundedMessage`. Each answer is measured through a real client.

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Sizes {
  code: string | undefined;
  instructions: string;
  answer: string;
  answerBytes: number;
  error: string;
}

async function connect(access: McpStoreAccess): Promise<Client> {
  const server = createWorkIntelligenceMcpServer(access, "9.9.9", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "startup-failure-bound", version: "1.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  cleanups.push(() => client.close());
  return client;
}

async function answered(access: McpStoreAccess, projectRoot: string): Promise<Sizes> {
  const client = await connect(access);
  const answer = await client.callTool({
    name: "work_read",
    arguments: { operation: "work_get_project_status", arguments: { projectRoot } },
  });
  const text = JSON.stringify(answer);
  const [first] = answer.content as Array<{ text: string }>;
  const error = (JSON.parse(first!.text) as { error?: string }).error ?? "";
  return {
    code: access.startupFailure?.code,
    instructions: client.getInstructions() ?? "",
    answer: text,
    answerBytes: Buffer.byteLength(text),
    error,
  };
}

/** A schema 56 database on disk whose `rows` sessions each hold a completion time of `valueLength` unreadable units. */
async function upgradeStopped(rows: number, valueLength: number): Promise<Sizes> {
  const directory = mkdtempSync(join(tmpdir(), "startup-failure-bound-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, "workspace");
  mkdirSync(root);
  const path = join(directory, "wi.sqlite");
  const backup = { directory: join(directory, "backups") };
  const store = new WorkIntelligenceStore(path, { backup });
  const project = store.addProject("Upgrade list", root);
  store.updateProject(project.id, { status: "tracked" });
  for (let index = 0; index < rows; index += 1)
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `key-${index}`,
      title: `title ${index}`,
      summary: "summary",
      completedAt: "2026-01-01T00:00:00.000Z",
      changedFiles: [],
      verification: { status: "passed" },
    });
  const db = (store as unknown as { db: DatabaseSync }).db;
  undoMigrationsAfter(db, 56);
  const ids = db.prepare("SELECT id FROM sessions ORDER BY id").all() as Array<{ id: string }>;
  ids.forEach(({ id }, index) =>
    db.prepare("UPDATE sessions SET completed_at = ? WHERE id = ?").run(`${index}-${"z".repeat(valueLength)}`, id),
  );
  store.close();

  const access = new McpStoreAccess(path, () => new WorkIntelligenceStore(path, { backup }), { retryIntervalMs: 0 });
  cleanups.push(() => access.close());
  return answered(access, root);
}

describe("MCP startup failure size", () => {
  it("answers an upgrade stopped by stored times with a count and the terminal command, whatever the values are", async () => {
    // What no value can change: the summary of one value, and at most 16 more digits for the count (n ≤ 2^53).
    const one = new StoredTimesNeedReadingError([
      { kind: "unreadable", table: "sessions", column: "completed_at", value: "z", count: 1 },
    ]).summary;
    const ceiling = one.length + 16;

    const runs = [await upgradeStopped(2, 10), await upgradeStopped(2, 100_000), await upgradeStopped(200, 1_000)];
    for (const run of runs) {
      expect(run.code).toBe("DATABASE_UNREADABLE_TIMES");
      // Both exits name the command the owner runs, which lists every value, and none of them quotes a value.
      for (const text of [run.instructions, run.answer]) {
        expect(text).toContain("db:repair-instants");
        expect(text).not.toContain("zzzzzzzz");
      }
      expect(run.error.length).toBeLessThanOrEqual(ceiling);
      expect(run.error.length).toBeLessThan(BOUNDED_MESSAGE_UNITS);
    }
    // The three databases hold 20, 200,000 and 200,000 units of bad text; the answers differ only by the count's digits.
    const instructions = runs.map((run) => run.instructions.length);
    const bytes = runs.map((run) => run.answerBytes);
    expect(Math.max(...instructions) - Math.min(...instructions)).toBeLessThanOrEqual(16);
    expect(Math.max(...bytes) - Math.min(...bytes)).toBeLessThanOrEqual(16);
  }, 180_000);

  it("holds the message of any other startup failure to the message bound at both exits", async () => {
    const huge = `${"x".repeat(1_000_000)} db:repair-instants`;
    const access = new McpStoreAccess(
      join(tmpdir(), "none.sqlite"),
      () => {
        throw new DatabaseInitializationError("DATABASE_SCHEMA_VERSION_INVALID", huge);
      },
      { retryIntervalMs: 0 },
    );
    cleanups.push(() => access.close());
    const run = await answered(access, tmpdir());

    expect(run.code).toBe("DATABASE_SCHEMA_VERSION_INVALID");
    expect(run.error.length).toBeLessThanOrEqual(BOUNDED_MESSAGE_UNITS);
    expect(run.error.length).toBeGreaterThan(0);
    // `instructions` is the fixed server text, the version line and the same bounded message, nothing that follows the input.
    const bare = new McpStoreAccess(
      join(tmpdir(), "none.sqlite"),
      () => {
        throw new DatabaseInitializationError("DATABASE_SCHEMA_VERSION_INVALID", "short");
      },
      { retryIntervalMs: 0 },
    );
    cleanups.push(() => bare.close());
    const small = await answered(bare, tmpdir());
    expect(run.instructions.length - small.instructions.length).toBeLessThanOrEqual(BOUNDED_MESSAGE_UNITS);
    expect(run.answerBytes).toBeLessThanOrEqual(small.answerBytes + 4 * BOUNDED_MESSAGE_UNITS);
  });
});
