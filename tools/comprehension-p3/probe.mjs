// Calls the built MCP server of a tree over stdio: `probe.mjs <tree> <scenarioDir> <operation> <json>...`.
import console from "node:console";
import process from "node:process";
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [tree, dir, ...pairs] = process.argv.slice(2);
const sdk = (path) =>
  import(pathToFileURL(join(tree, "apps/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm", path)));
const { Client } = await sdk("client/index.js");
const { StdioClientTransport } = await sdk("client/stdio.js");
const scratch = mkdtempSync(join(tmpdir(), "probe-"));
cpSync(join(dir, "seed.sqlite"), join(scratch, "db.sqlite"));
const client = new Client({ name: "probe", version: "1" });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [join(tree, "apps/mcp/dist/index.js")],
    env: { ...process.env, WORK_INTELLIGENCE_DB: join(scratch, "db.sqlite"), WORK_INTELLIGENCE_CONFIG_DIR: scratch },
  }),
);
for (let i = 0; i < pairs.length; i += 2) {
  const args = JSON.parse(pairs[i + 1].replaceAll("ROOT", join(dir, "cedar-shop")));
  const result = await client.callTool({
    name: /finalize|agent_review|record_knowledge|save_knowledge/.test(pairs[i])
      ? "work_write_idempotent"
      : "work_read",
    arguments: { operation: pairs[i], arguments: args },
  });
  console.log(
    "==",
    pairs[i],
    result.content[0].text.length,
    result.content[0].text.slice(0, Number(process.env.SHOW ?? 1200)),
  );
}
await client.close();
