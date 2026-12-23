// The product behind its real MCP handler: a store, a tracked project in a temporary folder and an in-memory client, like
// tests/mcp/write-receipt-bounds/harness.ts (read, not changed). Wide values enter the way they can in practice: a
// second store's export, edited, goes through the project data import. Reads the built product (`pnpm build` first);
// WI_PRODUCT_ROOT names another checkout. Every text is synthetic.
/* global structuredClone */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const PRODUCT_ROOT = resolve(process.env.WI_PRODUCT_ROOT ?? join(HERE, "../../.."));
const load = (path) => import(pathToFileURL(join(PRODUCT_ROOT, path)).href);
const resolveFromMcp = createRequire(join(PRODUCT_ROOT, "apps/mcp/package.json")).resolve;
const loadPackage = (name) => import(pathToFileURL(resolveFromMcp(name)).href);

export const storage = await load("packages/storage/dist/index.js");
export const { AGENT_ANSWER_CHARACTERS } = await load("packages/core/dist/index.js");
const { createWorkIntelligenceMcpServer } = await load("apps/mcp/dist/server.js");
export const { supervisedRestartStatus } = await load("apps/mcp/dist/supervision.js");
const { Client } = await loadPackage("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await loadPackage("@modelcontextprotocol/sdk/inMemory.js");

const scratch = mkdtempSync(join(tmpdir(), "wi-exit-context-budget-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
let folders = 0;
export function folder(name = "project") {
  const path = join(scratch, `${(folders += 1)}`, name);
  mkdirSync(join(path, "src"), { recursive: true });
  return path;
}

/** One character that JSON writes as six: the widest a UTF-16 unit gets. */
export const wide = (units) => "\u0001".repeat(units);
export const times = (count, make) => Array.from({ length: count }, (_, index) => make(index));
export const instant = (hour) => new Date(Date.UTC(2026, 0, 1) + hour * 3_600_000).toISOString();

const CALL_LIMIT_MS = 20_000;
/** A wait with a limit: it names the step it was stuck on. */
async function within(step, promise) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer after ${CALL_LIMIT_MS} ms: ${step}`)), CALL_LIMIT_MS);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

const REQUEST_TABLES = [
  "metadata_backfill_requests",
  "knowledge_candidate_requests",
  "report_synthesis_requests",
  "outstanding_cleanup_requests",
  "outstanding_cleanup_request_items",
  "agent_review_requests",
  "agent_review_request_items",
];

/**
 * The requests of the file that the import left out. An import carries no open request; an earlier version did, so a
 * database can still hold one as its file had it.
 */
function keepOpenRequests(db, tables) {
  for (const table of REQUEST_TABLES) {
    for (const row of tables[table]) {
      const columns = Object.keys(row);
      db.prepare(
        `INSERT OR IGNORE INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
      ).run(...Object.values(row));
    }
  }
}

const open = new Set();
export class World {
  /** `store`: one filled by an import; `status`: what the MCP server says of its own build. */
  constructor({ store, root, projectId, status } = {}) {
    this.store = store ?? new storage.WorkIntelligenceStore(":memory:");
    this.status = status;
    if (store) Object.assign(this, { root, projectId });
    else {
      this.root = root ?? folder();
      this.projectId = this.store.addProject("Fictional", this.root).id;
      this.store.updateProject(this.projectId, { status: "tracked" });
    }
    open.add(this);
  }

  finalize(key, fields = {}) {
    const result = this.store.finalizeSession({
      projectRoot: this.root,
      idempotencyKey: key,
      title: key,
      summary: "Fictional summary.",
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
      ...fields,
    });
    if (result.outcome !== "finalized") throw new Error(`finalize ${key}: ${JSON.stringify(result).slice(0, 300)}`);
    return result.session;
  }

  async connect() {
    const status = this.status;
    const server = createWorkIntelligenceMcpServer(
      this.store,
      "9.9.9",
      storage.LATEST_SCHEMA_VERSION,
      undefined,
      ...(status ? [() => status] : []),
    );
    this.client = new Client({ name: "exit-context-budget", version: "1.0.0" });
    const [mine, theirs] = InMemoryTransport.createLinkedPair();
    await within("connect", Promise.all([server.connect(theirs), this.client.connect(mine)]));
    this.dispatcherOf = new Map();
    for (const tool of (await within("tools/list", this.client.listTools())).tools)
      for (const name of tool.inputSchema.properties.operation.enum) this.dispatcherOf.set(name, tool.name);
  }

  /** The answer of one operation: its JSON (undefined when it is not JSON), its text and size = max(|text|, |structured|). */
  async call(operation, args) {
    if (!this.client) await this.connect();
    const name = this.dispatcherOf.get(operation);
    if (!name) throw new Error(`No dispatcher serves ${operation}.`);
    const answer = await within(operation, this.client.callTool({ name, arguments: { operation, arguments: args } }));
    const text = answer.content.map((item) => item.text).join("");
    const structured = answer.structuredContent ? JSON.stringify(answer.structuredContent).length : 0;
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { json, text, isError: answer.isError === true, size: Math.max(text.length, structured) };
  }

  /** This world's records in a new store, as a project data file edited by `edit` and imported there. */
  imported(edit, { status } = {}) {
    const bundle = structuredClone(this.store.exportProjectData({ type: "all" }));
    edit(bundle.tables);
    const store = new storage.WorkIntelligenceStore(":memory:");
    const result = store.importProjectData({ bundle });
    if (result.outcome !== "project_data_imported") {
      store.close();
      throw new Error(`import: ${JSON.stringify(result).slice(0, 400)}`);
    }
    keepOpenRequests(store.db, bundle.tables);
    const project = bundle.tables.projects[0];
    if (store.checkProjectRoot(project.root_path).projectStatus !== "tracked")
      store.updateProject(project.id, { status: "tracked" });
    return new World({ store, root: project.root_path, projectId: project.id, status });
  }

  async close() {
    open.delete(this);
    if (this.client) await within("close", this.client.close());
    this.store.close();
  }
}

/** Runs `use` with the world and closes every world opened meanwhile. */
export async function inWorld(use, options) {
  const world = new World(options);
  try {
    return await use(world);
  } finally {
    for (const each of [...open]) await each.close();
  }
}
