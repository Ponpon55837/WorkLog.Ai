import { copyFileSync, existsSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const ENTRY = fileURLToPath(new URL("../../apps/mcp/src/index.ts", import.meta.url));
const TSX = pathToFileURL(
  createRequire(new URL("../../apps/server/package.json", import.meta.url)).resolve("tsx/esm"),
).href;

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function connect(directory: string, environment: Record<string, string>): Promise<Client> {
  const client = new Client({ name: "late-open", version: "1.0.0" });
  cleanups.push(() => client.close());
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["--import", TSX, ENTRY],
      env: {
        ...(process.env as Record<string, string>),
        WORK_INTELLIGENCE_CONFIG_DIR: directory,
        ...environment,
      },
      stderr: "ignore",
    }),
  );
  return client;
}

function temporary(): string {
  const directory = makeTemporaryDirectory("wi-late-open-");
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

const callProjectStatus = (client: Client, projectRoot: string) =>
  client.callTool({
    name: "work_read",
    arguments: { operation: "work_get_project_status", arguments: { projectRoot } },
  });

describe("the MCP process opens the database at the first tool call that needs it", () => {
  it("connects and lists its tools without touching the database", async () => {
    const directory = temporary();
    const database = join(directory, "data", "work-intelligence.sqlite");
    const client = await connect(directory, { WORK_INTELLIGENCE_DB: database });
    await client.ping();
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    await client.listPrompts();
    await client.listResources();
    expect(existsSync(join(directory, "data"))).toBe(false);

    const answer = await callProjectStatus(client, directory);
    expect(answer.isError ?? false).toBe(false);
    expect(existsSync(database)).toBe(true);
  }, 60_000);

  it("writes the backup of the upgrade that call runs where the environment says", async () => {
    const directory = temporary();
    const database = join(directory, "work-intelligence.sqlite");
    const backups = join(directory, "chosen-backups");
    copyFileSync(fileURLToPath(new URL("../fixtures/upgrade/schema-42.sqlite", import.meta.url)), database);
    const client = await connect(directory, {
      WORK_INTELLIGENCE_DB: database,
      WORK_INTELLIGENCE_BACKUP_DIR: backups,
    });

    const answer = await callProjectStatus(client, directory);

    expect(answer.isError ?? false).toBe(false);
    expect(readdirSync(backups).filter((name) => name.includes("pre-migration-v43"))).toHaveLength(1);
  }, 60_000);
});
