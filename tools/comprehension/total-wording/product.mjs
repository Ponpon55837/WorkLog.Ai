import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { projectionSettler } from "../../../packages/storage/bench/lib/settle-projections.mjs";

export const repositoryRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const load = (path) => {
  const file = resolve(repositoryRoot, path);
  if (!existsSync(file)) throw new Error(`${path} is missing: build packages/* and apps/mcp first.`);
  return import(pathToFileURL(file).href);
};

const { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } = await load("packages/storage/dist/index.js");
const { createWorkIntelligenceMcpServer } = await load("apps/mcp/dist/server.js");
const sdk = "apps/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm";
const { Client } = await load(`${sdk}/client/index.js`);
const { InMemoryTransport } = await load(`${sdk}/inMemory.js`);

/** The search index and the other derived tables of a store, built at once instead of by the app's sweep. */
export const buildProjections = await projectionSettler(repositoryRoot);
export const openStore = (path) => new WorkIntelligenceStore(path);

/** The product's own MCP server on `store`: `read` runs one work_read operation, `contract` is what an Agent reads about it. */
export async function connectProduct(store) {
  const server = createWorkIntelligenceMcpServer(store, "1.8.0", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "comprehension-test", version: "1.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return {
    async read(operation, args) {
      const answer = await client.callTool({ name: "work_read", arguments: { operation, arguments: args } });
      return answer.content[0].text;
    },
    async contract(operation) {
      const page = await client.readResource({ uri: `work-intelligence://agent/tool-contracts/${operation}` });
      return page.contents[0].text;
    },
  };
}
