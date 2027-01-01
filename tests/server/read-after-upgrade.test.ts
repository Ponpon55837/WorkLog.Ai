import { createServer, type Server } from "node:http";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiRoutes } from "../../apps/server/src/routes/index.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { DEFAULT_BUSY_TIMEOUT_MS } from "../../packages/storage/src/database-open.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { holdLongWrite, leaveUpkeep, NO_LOCK_WAITED_MS, watchWriteLocks } from "../helpers/held-by-long-write.js";
import { upgradeUnderneath } from "../helpers/upgrade-underneath.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/** Routes whose answer needs no table, or tells the state of the file itself: they answer as before. */
const ANSWERS_ITSELF = ["/api/health", "/api/system/status", "/api/backups"];
/** An open stream, whose first answer comes before any read. */
const STREAM = "/api/events";
/**
 * Takes a pending request to work on, a write that a GET does and nothing can put off: under a lock it is refused after
 * the wait of its connection.
 */
const CLAIM = "/api/reports/synthesis-requests/:requestId/context";
/** What a route needs to get past its input check, where the ids in the path are not enough. */
const QUERIES = (root: string): Readonly<Record<string, Record<string, string>>> => ({
  "/api/search": { q: "alpha" },
  "/api/context": { projectRoot: root },
  "/api/knowledge-pages/search": { q: "alpha" },
  "/api/reports/summaries/:summaryId/presentation/export": { revision: "1" },
  "/api/knowledge/:knowledgeId/history": { projectRoot: root },
  "/api/knowledge/:knowledgeId/fork": { projectRoot: root },
  "/api/graph/path": { from: "session:a", to: "session:b" },
  "/api/insights/hotspots/sessions": { projectId: "none", path: "src/a.ts" },
  "/api/insights/activity": { from: "2026-01-01", to: "2026-01-31" },
  "/api/threads/:sessionId/segment": { after: "a", before: "b" },
  "/api/imports/handoffs/preview": { projectRoot: root },
});

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

async function fixture() {
  const directory = makeTemporaryDirectory("wi-read-after-upgrade-");
  const databasePath = join(directory, "work-intelligence.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  const root = join(directory, "root");
  mkdirSync(root);
  const project = store.addProject("Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  const made = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "one",
    title: "Alpha",
    summary: "Alpha summary.",
    changedFiles: ["src/a.ts"],
  });
  if (made.outcome !== "finalized") throw new Error(made.outcome);
  buildProjections(store);
  // No idle limit: a blocked thread would close a kept connection just as the next request is sent on it.
  const server: Server = createServer({ keepAliveTimeout: 0 }, createApiHandler(store));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const { port } = server.address() as { port: number };
  const queries = QUERIES(root);
  const get = async (pattern: string, id = "none") => {
    const path = pattern
      .replace(/:sessionId/gu, made.session.id)
      .replace(/:list/gu, "sessions")
      .replace(/:\w+/gu, id);
    const query = new URLSearchParams(queries[pattern]).toString();
    const answer = await fetch(`http://127.0.0.1:${port}${path}?${query}`);
    return { status: answer.status, body: await answer.text() };
  };
  return { databasePath, store, root, get };
}

const patterns = apiRoutes
  .filter(({ method, pattern }) => method === "GET" && pattern !== STREAM)
  .map(({ pattern }) => pattern);

describe("a REST read after another process upgraded the file", () => {
  it("asks for a restart on every route, never with an SQL error", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { databasePath, get } = await fixture();
    for (const pattern of patterns) expect([pattern, (await get(pattern)).status]).not.toEqual([pattern, 400]);
    upgradeUnderneath(databasePath, true);
    const others: string[] = [];
    for (const pattern of patterns) {
      const { status, body } = await get(pattern);
      expect(body).not.toMatch(/no such|SQLITE|Internal server error/u);
      if (status !== 503 || !body.includes('"server_restart_required"')) others.push(pattern);
    }
    expect(others.sort()).toEqual([...ANSWERS_ITSELF].sort());
    expect(logged).not.toHaveBeenCalled();
  });

  it("still answers a read that the upgrade did not break", async () => {
    const { databasePath, get } = await fixture();
    const before = await get("/api/sessions");
    upgradeUnderneath(databasePath, false);
    expect(await get("/api/sessions")).toEqual(before);
  });
});

describe("a REST read while another process writes for long", () => {
  it("waits for no lock on any route, the index rows and stalled requests it writes in passing included", async () => {
    const { databasePath, store, root, get } = await fixture();
    leaveUpkeep(store, root);
    const pending = store.requestReportSynthesis({ projectRoot: root, period: "week" });
    if (pending.outcome !== "report_synthesis_request") throw new Error(pending.outcome);
    const waits = watchWriteLocks(store.databaseHandle);
    const holder = holdLongWrite(databasePath);
    try {
      for (const pattern of patterns) {
        const started = performance.now();
        const { status } = await get(pattern);
        expect(status, pattern).not.toBe(503);
        expect(performance.now() - started, pattern).toBeLessThan(NO_LOCK_WAITED_MS);
      }
      expect(waits.length).toBeGreaterThan(0);
      expect(new Set(waits)).toEqual(new Set([0]));
      // One wait of its connection, counted, not timed: SQLite adds up the sleeps it asks for, not the time they take.
      waits.length = 0;
      expect((await get(CLAIM, pending.request.id)).status).toBe(503);
      expect(waits.filter((ms) => ms > 0)).toEqual([DEFAULT_BUSY_TIMEOUT_MS]);
    } finally {
      holder.release();
    }
  });
});
