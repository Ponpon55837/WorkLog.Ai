// Opens a released version and this checkout side by side, as an Agent reaches them (MCP) and as the browser does (REST).
import console from "node:console";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { prepareBase, repositoryRoot } from "../../../../packages/storage/bench/equivalence/prepare-base.mjs";
import { projectionSettler } from "../../../../packages/storage/bench/lib/settle-projections.mjs";

/** The commits of the releases: the one #526 names, and the last of 1.7. */
export const RELEASES = {
  "1.7.0": "6493cf3bb97a2c4f472a0402128c1613f1e4d349",
  "1.7.36": "0c4533f3bdf522a2da1a3b12ace4909ac6e0f304",
};

/** Where the build of `version` is; the first use of a release installs and builds it (minutes). */
export const buildOf = (version) =>
  version === "now"
    ? repositoryRoot
    : prepareBase({ ref: RELEASES[version], full: true, log: (message) => console.error(`${version}: ${message}`) });

const workspaces = [];
/** A folder of its own, gone at the end of the run. */
export function workspace() {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "p4-compare-")));
  workspaces.push(folder);
  return folder;
}
export const removeWorkspaces = () =>
  workspaces.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true }));

/** One database opened by one build. */
export async function open(version, databasePath) {
  const root = buildOf(version);
  const load = (...path) => import(pathToFileURL(join(root, ...path)).href);
  const { WorkIntelligenceStore, LATEST_SCHEMA_VERSION } = await load("packages", "storage", "dist", "index.js");
  const { createWorkIntelligenceMcpServer } = await load("apps", "mcp", "dist", "server.js");
  const { createApiHandler } = await load("apps", "server", "dist", "server.js");
  const resolve = createRequire(join(root, "apps", "mcp", "package.json")).resolve;
  const sdk = (path) => import(pathToFileURL(resolve(`@modelcontextprotocol/sdk/${path}`)).href);
  const [{ Client }, { InMemoryTransport }] = [await sdk("client/index.js"), await sdk("inMemory.js")];

  const store = new WorkIntelligenceStore(databasePath);
  const server = createWorkIntelligenceMcpServer(store, "0.0.0-compare", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "p4-compare", version: "0.0.0" });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(far), client.connect(near)]);
  const settle = await projectionSettler(root);
  let web;

  return {
    version,
    root,
    store,
    /** What the background sweep does in the App; a release without projections has nothing to build. */
    settle: () => settle(store),
    /** One tool call: its answer, the characters the Agent receives, and the time. */
    async call(operation, input) {
      const started = performance.now();
      const { content, isError } = await client.callTool({
        name: "work_read",
        arguments: { operation, arguments: input },
      });
      const ms = performance.now() - started;
      const { text } = content[0];
      if (isError) throw new Error(`${version} ${operation}: ${text}`);
      return { value: JSON.parse(text), characters: text.length, ms };
    },
    /** The address of this build's REST API, with its web app where that is asked for. */
    async listen(options = {}) {
      web ??= createServer(createApiHandler(store, { webDirectory: join(root, "apps", "web", "dist"), ...options }));
      web.keepAliveTimeout = 0;
      if (!web.listening) await new Promise((ready) => web.listen(0, "127.0.0.1", ready));
      return `http://127.0.0.1:${web.address().port}`;
    },
    async close() {
      await client.close();
      if (web) await new Promise((closed) => (web.closeAllConnections(), web.close(closed)));
      store.close();
    },
  };
}

/** A tracked project whose folder is in `folder`. */
export function project(store, folder, name) {
  const root = join(folder, name);
  mkdirSync(root, { recursive: true });
  const { id } = store.addProject(name, root);
  store.updateProject(id, { status: "tracked" });
  return { id, root };
}

/** The value at share `q` of the sorted times (nearest rank). */
export function quantile(values, q) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
}

/** Runs the readings in turn, `rounds` times after `warm` unmeasured ones, and gives each one's median and p90 in ms. */
export async function interleaved(readings, { rounds = 60, warm = 10 } = {}) {
  const names = Object.keys(readings);
  const times = Object.fromEntries(names.map((name) => [name, []]));
  for (let round = -warm; round < rounds; round += 1) {
    // Whoever goes first changes each round.
    for (let index = 0; index < names.length; index += 1) {
      const name = names[(index + round + warm) % names.length];
      const ms = await readings[name]();
      if (round >= 0) times[name].push(ms);
    }
  }
  const show = (ms) => Math.round(ms * 100) / 100;
  return Object.fromEntries(
    names.map((name) => [
      name,
      { medianMs: show(quantile(times[name], 0.5)), p90Ms: show(quantile(times[name], 0.9)) },
    ]),
  );
}
