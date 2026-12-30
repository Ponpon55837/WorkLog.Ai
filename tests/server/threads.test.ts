import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { createApiHandler } from "../../apps/server/src/server.js";

const resources: Array<{ server: Server; store: WorkIntelligenceStore; directory: string }> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const { server, store, directory } of resources.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

/** An API over one tracked project with the thread first ← second. */
async function startApi() {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-threads-")));
  const root = join(directory, "project");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  const project = store.addProject("Threads", root);
  store.updateProject(project.id, { status: "tracked" });
  const ids = ["first", "second"].map((key, index) => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: `${key} summary.`,
      completedAt: new Date(Date.UTC(2026, 0, 1 + index)).toISOString(),
      workSummary: { outcomes: ["Outcome"], scope: ["src"], decisions: [], verification: [], nextSteps: [] },
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Could not finalize.");
    return result.session.id;
  });
  const [first, second] = ids as [string, string];
  store.linkSessions({ sessionId: second, relatedSessionId: first, relation: "continues", linked: true }, "agent");
  const server = createServer(createApiHandler(store));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  resources.push({ server, store, directory });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");
  const get = async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`);
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  return { store, get, first, second, projectId: project.id };
}

describe("REST threads", () => {
  it("lists a thread and reads it by any member", async () => {
    const { get, first, second, projectId } = await startApi();
    expect(await get(`/api/threads?projectId=${projectId}&q=second&limit=5`)).toMatchObject({
      status: 200,
      body: {
        outcome: "threads_page",
        items: [{ startSessionId: first, latestSessionId: second, sessionCount: 2 }],
        completeness: { state: "complete" },
      },
    });
    expect(await get(`/api/threads/${first}`)).toMatchObject({
      status: 200,
      body: { outcome: "thread", thread: { rows: [{ sessionId: first }, { sessionId: second }] } },
    });
    expect(await get(`/api/threads/${second}/owed`)).toMatchObject({
      status: 200,
      body: { outcome: "thread_owed_page", total: 0, items: [] },
    });
    expect(await get(`/api/threads/${second}/segment?after=${first}&before=${second}`)).toMatchObject({
      status: 200,
      body: { outcome: "thread_segment_page", items: [] },
    });
  });

  it("refuses a bad query and answers a refused cursor as a result", async () => {
    const { get, first } = await startApi();
    for (const path of [
      "/api/threads?limit=0",
      `/api/threads/${first}/owed?limit=101`,
      `/api/threads/${first}/segment`,
    ]) {
      expect((await get(path)).status, path).toBe(400);
    }
    expect(await get("/api/threads?cursor=abc")).toMatchObject({ status: 200, body: { outcome: "invalid_cursor" } });
  });

  it("finds nothing of a project that is not tracked", async () => {
    const { store, get, first, second, projectId } = await startApi();
    store.updateProject(projectId, { status: "paused" });
    expect((await get("/api/threads")).body).toMatchObject({ items: [] });
    for (const path of [
      `/api/threads/${first}`,
      `/api/threads/${first}/owed`,
      `/api/threads/${first}/segment?after=${first}&before=${second}`,
    ]) {
      expect((await get(path)).status, path).toBe(404);
    }
  });

  it("masks an internal error", async () => {
    const { store, get } = await startApi();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(store, "listThreads").mockImplementation(() => {
      throw new Error("secret detail");
    });
    const answer = await get("/api/threads");
    expect(answer.status).toBe(500);
    expect(JSON.stringify(answer.body)).not.toContain("secret detail");
  });
});
