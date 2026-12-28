// A client of a tree's built MCP server over stdio. It names itself as the subjects' client does, which a repeated
// finalize is compared with.
import process from "node:process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export async function connect(tree, configDir, database) {
  const sdk = (path) =>
    import(pathToFileURL(join(tree, "apps/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm", path)));
  const { Client } = await sdk("client/index.js");
  const { StdioClientTransport } = await sdk("client/stdio.js");
  const client = new Client({ name: "claude-code", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(tree, "apps/mcp/dist/index.js")],
      env: { ...process.env, WORK_INTELLIGENCE_DB: database, WORK_INTELLIGENCE_CONFIG_DIR: configDir },
    }),
  );
  const call = async (name, operation, args) =>
    (await client.callTool({ name, arguments: { operation, arguments: args } })).content[0].text;
  return {
    finalize: (args) => call("work_write_idempotent", "work_finalize_session", args),
    call,
    read: (operation, args) => call("work_read", operation, args),
    close: () => client.close(),
  };
}
