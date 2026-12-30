import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { Client } from "../../../apps/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import { StdioClientTransport } from "../../../apps/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";

const MCP_ENTRY = fileURLToPath(new URL("../../../apps/mcp/dist/index.js", import.meta.url));

/** Calls one operation of a dispatcher and gives its parsed answer; an error answer fails the test. */
export type AgentCall = (
  dispatcher: string,
  operation: string,
  args: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

/** Runs `task` as an Agent does: through the built MCP process, over stdio, on `database`. */
export async function withAgent<T>(database: string, task: (call: AgentCall) => Promise<T>): Promise<T> {
  const client = new Client({ name: "work-intelligence-e2e", version: "1.0.0" });
  const env = { ...(process.env as Record<string, string>), WORK_INTELLIGENCE_DB: database };
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [MCP_ENTRY], env, stderr: "ignore" }),
  );
  try {
    return await task(async (dispatcher, operation, args) => {
      const result = (await client.callTool({ name: dispatcher, arguments: { operation, arguments: args } })) as {
        isError?: boolean;
        content: Array<{ text: string }>;
      };
      expect(result.isError ?? false, result.content[0]?.text).toBe(false);
      return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
    });
  } finally {
    await client.close();
  }
}
