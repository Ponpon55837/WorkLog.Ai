// One database file served the two ways a page is reached: the MCP server over an in-memory transport and the REST
// server over a socket, each with its own open store, as the running product has them.
/* global fetch, URL */
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Machine, onDisk, product, SLUG, tick } from "./world.mjs";

const { Client } = createRequire(import.meta.url)(
  createRequire(new URL("../../../apps/mcp/package.json", import.meta.url)).resolve(
    "@modelcontextprotocol/sdk/client/index.js",
  ),
);
const { InMemoryTransport } = createRequire(
  new URL("../../../apps/mcp/package.json", import.meta.url),
)("@modelcontextprotocol/sdk/inMemory.js");

const OPERATIONS = [
  "work_request_knowledge_page_update",
  "work_get_knowledge_page_context",
  "work_save_knowledge_page",
  "work_mark_knowledge_page_checked",
];

export async function serve(root) {
  const made = await product(root);
  const load = (path) => import(pathToFileURL(join(root, path)).href);
  const { createWorkIntelligenceMcpServer } = await load("apps/mcp/dist/server.js");
  const { TOOL_CONTRACT_RESOURCE_URI } = await load("apps/mcp/dist/agent-resources.js");
  const { createApiHandler } = await load("apps/server/dist/server.js");
  const path = onDisk();
  const agentSide = new Machine(made, path);
  const webSide = new Machine(made, path);
  const mcp = createWorkIntelligenceMcpServer(agentSide.store, "9.9.9", made.storage.LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "experiment", version: "1.0.0" });
  const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
  await Promise.all([mcp.connect(serverEnd), client.connect(clientEnd)]);
  const http = createServer(createApiHandler(webSide.store));
  await new Promise((done) => http.listen(0, "127.0.0.1", done));
  const { port } = http.address();

  // Each operation's contract names the tool that runs it; the two products publish the request under different ones.
  const dispatchers = {};
  for (const name of OPERATIONS) {
    const { contents } = await client.readResource({ uri: `${TOOL_CONTRACT_RESOURCE_URI}/${name}` });
    dispatchers[name] = contents[0].text.match(/^Dispatcher: (work_\S+)/m)[1];
  }
  const agent = async (name, args) => {
    const result = await client.callTool({
      name: dispatchers[name],
      arguments: { operation: name, arguments: args },
    });
    const text = result.content[0].text;
    try {
      return JSON.parse(text);
    } catch {
      return { outcome: "error", text };
    }
  };
  const web = async (method, url, body = undefined) => {
    const response = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { "content-type": "application/json", connection: "close" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, ...(await response.json()) };
  };
  const close = async () => {
    await client.close();
    await new Promise((done) => http.close(done));
    agentSide.close();
    webSide.close();
  };
  return { made, dispatchers, agentSide, webSide, agent, web, close, page: () => new Page(agentSide, { agent, web }) };
}

let keys = 0;

/** One page of a project of its own, worked on through the two entries. */
class Page {
  constructor(machine, { agent, web }) {
    this.rows = machine.rows;
    this.db = machine.db;
    this.agent = agent;
    this.web = web;
    this.world = Object.assign(Object.create(Machine.prototype), { store: machine.store, db: machine.db });
    this.world.start();
    this.projectRoot = this.world.root;
    this.source = this.world.source;
    tick();
  }

  async request(entry) {
    const before = new Set(this.stored().map((row) => row.id));
    const body = { projectRoot: this.projectRoot, slug: SLUG };
    const result =
      entry === "mcp"
        ? await this.agent("work_request_knowledge_page_update", body)
        : await this.web("POST", "/api/knowledge-pages/update-requests", body);
    if (result.outcome !== "knowledge_page_update_requested") throw new Error(JSON.stringify(result));
    const made = this.stored().find((row) => !before.has(row.id));
    tick();
    return made.id;
  }

  sections(content = `Text ${(keys += 1)}`) {
    return [{ heading: "Rules", content, sourceSessionIds: [this.source] }];
  }

  read(extra = {}) {
    return this.agent("work_get_knowledge_page_context", { projectRoot: this.projectRoot, slug: SLUG, ...extra });
  }

  save(reviewToken, extra = { sections: this.sections() }) {
    return this.agent("work_save_knowledge_page", {
      projectRoot: this.projectRoot,
      slug: SLUG,
      idempotencyKey: `key-${(keys += 1)}`,
      ...(reviewToken ? { reviewToken } : {}),
      ...extra,
    });
  }

  check(reviewToken) {
    return this.agent("work_mark_knowledge_page_checked", { projectRoot: this.projectRoot, slug: SLUG, reviewToken });
  }

  /** The page as the Web list shows it. */
  async shown() {
    const root = encodeURIComponent(this.projectRoot);
    const { items } = await this.web("GET", `/api/knowledge-pages?projectRoot=${root}`);
    if (items.length !== 1) throw new Error(`The list shows ${items.length} pages.`);
    return items[0];
  }

  webSave(shown, seen = shown.updateRequests?.map(({ id }) => id) ?? []) {
    return this.web("PATCH", `/api/knowledge-pages/${shown.id}`, {
      baseVersion: shown.version,
      sections: this.sections(),
      ...(this.rows && seen !== null ? { seenRequestIds: seen } : {}),
    });
  }

  webAnswer(shown, answer) {
    return this.web("POST", `/api/knowledge-pages/${shown.id}/request-answers`, {
      answer,
      requestIds: (shown.updateRequests ?? []).map(({ id }) => id),
    });
  }

  stored() {
    const id = this.db.prepare("SELECT id FROM knowledge_pages WHERE project_id = ?").get(this.world.projectId)?.id;
    return this.world.stored.call(Object.assign(this.world, { rows: this.rows })).filter((row) => row.page_id === id);
  }

  pending() {
    return this.stored()
      .filter((row) => row.answered_by === null)
      .map((row) => row.id)
      .sort();
  }
}
