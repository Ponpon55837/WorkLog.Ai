// node docs/experiments/w2-path-case/run-repro.mjs
// The table of #592 on the product as built, through the MCP server, and the same reads by the design.
import console from "node:console";
import { createRequire } from "node:module";
import process from "node:process";
import { pathToFileURL, URL } from "node:url";
import { DESIGN, readerWith } from "./prototype.mjs";
import { openWorld } from "./world.mjs";

const mcp = new URL("../../../apps/mcp/", import.meta.url);
const sdk = createRequire(new URL("package.json", mcp));
const { Client } = await import(pathToFileURL(sdk.resolve("@modelcontextprotocol/sdk/client/index.js")).href);
const { InMemoryTransport } = await import(pathToFileURL(sdk.resolve("@modelcontextprotocol/sdk/inMemory.js")).href);
const { createWorkIntelligenceMcpServer } = await import(new URL("dist/server.js", mcp).href);

const world = openWorld();
const project = world.addProject("alpha");
world.finalize(project, { files: ["src/Rules.ts"], status: "failed", pending: 1, day: 1 });
world.finalize(project, { files: ["src/rules.ts"], day: 2 });
world.finalize(project, { files: ["src/Unique.ts"], day: 3 });
world.settle();

const server = createWorkIntelligenceMcpServer(world.store, "0.0.0-test", 0);
const client = new Client({ name: "synthetic", version: "0.0.0" });
const [here, there] = InMemoryTransport.createLinkedPair();
await Promise.all([server.connect(there), client.connect(here)]);
const design = world.reader(await readerWith(DESIGN));

const brief = (result) =>
  result.outcome !== "file_history"
    ? JSON.stringify(result)
    : result.files
        .map((file) => {
          const spelled = (file.spellings ?? []).map((row) => `${row.path}=${row.sessions}`).join(", ");
          return `${file.totals.sessions} Sessions ${JSON.stringify(file.totals.verification)}, ${file.totals.pendingItems} open, attention ${file.attention.length}, spellings [${spelled}]`;
        })
        .join(" | ");
for (const [paths, extra] of [
  [["src/Rules.ts"], {}],
  [["src/rules.ts"], { limit: 1 }],
  [["SRC/RULES.TS"], {}],
  [["SRC/UNIQUE.TS"], {}],
  [["src/Rules.ts", "src/rules.ts"], {}],
  [["src/Rules.ts"], { match: "exact" }],
  [["src/rules.ts"], { match: "exact", limit: 1 }],
  [["src/Rules.ts", "src/rules.ts"], { match: "exact" }],
  [["SRC/RULES.TS"], { match: "exact" }],
  [["SRC/UNIQUE.TS"], { match: "exact" }],
  [["src/Unique.ts"], { match: "exact" }],
  [["src/never.ts"], { match: "exact" }],
]) {
  const query = { projectRoot: project.root, paths, ...extra };
  const answer = await client.callTool({
    name: "work_read",
    arguments: { operation: "work_get_file_history", arguments: query },
  });
  const [{ text }] = answer.content;
  const today = answer.isError ? text.slice(0, 300) : brief(JSON.parse(text));
  const next = brief(design.get(query));
  console.log(`${JSON.stringify(paths)} ${JSON.stringify(extra)}\n  today:  ${today}\n  design: ${next === today ? "the same" : next}`);
}
await client.close();
world.close();
process.exit(0);
