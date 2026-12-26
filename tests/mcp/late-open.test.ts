import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";

const ENTRY = fileURLToPath(new URL("../../apps/mcp/src/index.ts", import.meta.url));
const TSX = pathToFileURL(
  createRequire(new URL("../../apps/server/package.json", import.meta.url)).resolve("tsx/esm"),
).href;

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("the MCP process opens the database at the first tool call that needs it", () => {
  it("connects and lists its tools without touching the database", async () => {
    const directory = mkdtempSync(join(tmpdir(), "wi-late-open-"));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const database = join(directory, "data", "work-intelligence.sqlite");
    const client = new Client({ name: "late-open", version: "1.0.0" });
    cleanups.push(() => client.close());
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["--import", TSX, ENTRY],
        env: {
          ...(process.env as Record<string, string>),
          WORK_INTELLIGENCE_CONFIG_DIR: directory,
          WORK_INTELLIGENCE_DB: database,
        },
        stderr: "ignore",
      }),
    );
    await client.ping();
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    await client.listPrompts();
    await client.listResources();
    expect(existsSync(join(directory, "data"))).toBe(false);

    const answer = await client.callTool({
      name: "work_read",
      arguments: { operation: "work_get_project_status", arguments: { projectRoot: directory } },
    });
    expect(answer.isError ?? false).toBe(false);
    expect(existsSync(database)).toBe(true);
  }, 60_000);
});
