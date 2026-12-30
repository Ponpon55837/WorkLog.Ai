// #632: GET /api/sessions/:sessionId/adjacent takes the Sessions list's filters.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { createApiHandler } from "../../apps/server/src/server.js";

const resources: Array<{ server: Server; store: WorkIntelligenceStore; root: string }> = [];

afterEach(async () => {
  for (const { server, store, root } of resources.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

async function startApi() {
  const root = mkdtempSync(join(tmpdir(), "adjacent-fictional-"));
  const store = new WorkIntelligenceStore(":memory:");
  const project = store.addProject("Fictional", root);
  store.updateProject(project.id, { status: "tracked" });
  const ids = [1, 2, 3].map((day) => {
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `adjacent-${day}`,
      title: `Review ${day}`,
      summary: "Fictional session.",
      completedAt: `2026-01-0${day}T00:00:00.000Z`,
      changedFiles: [],
      verification: { status: "passed" },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    });
    if (saved.outcome !== "finalized") throw new Error("Could not finalize.");
    return saved.session.id;
  });
  const server = createServer(createApiHandler(store));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  resources.push({ server, store, root });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");
  const get = async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`);
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  return { get, ids, projectId: project.id, store, root };
}

describe("REST adjacent Sessions", () => {
  it("answers neighbors and position under the list's filters", async () => {
    const { get, ids, projectId } = await startApi();
    const [oldest, middle, newest] = ids;
    expect(await get(`/api/sessions/${middle}/adjacent?projectId=${projectId}&page=9`)).toEqual({
      status: 200,
      body: { outcome: "adjacent", previousId: newest, nextId: oldest, position: 2, total: 3 },
    });
    const dated = await get(`/api/sessions/${middle}/adjacent?from=2026-01-02&to=2026-01-03&timeZone=UTC&q=review`);
    expect(dated.body).toMatchObject({ previousId: newest, nextId: null, position: 2, total: 2 });
    expect((await get(`/api/sessions/${oldest}/adjacent?from=2026-01-02&timeZone=UTC`)).body).toEqual({
      outcome: "not_found",
    });
  });

  it("refuses the filters the list refuses", async () => {
    const { get, ids } = await startApi();
    expect((await get(`/api/sessions/${ids[0]}/adjacent?voided=maybe`)).status).toBe(400);
    expect((await get(`/api/sessions/${ids[0]}/adjacent?from=2026-01-03&to=2026-01-02`)).status).toBe(400);
  });
});

describe("REST list filters", () => {
  it("filters Sessions and their neighbors by verification and refuses an unknown value", async () => {
    const { get, ids } = await startApi();
    const passed = await get("/api/sessions?verification=passed");
    expect(passed.body).toMatchObject({ pageInfo: { total: 3 } });
    expect((await get("/api/sessions?verification=failed")).body).toMatchObject({ items: [], pageInfo: { total: 0 } });
    expect((await get("/api/sessions?verification=failed&limit=5")).body).toMatchObject({ items: [] });
    expect((await get(`/api/sessions/${ids[1]}/adjacent?verification=failed`)).body).toEqual({ outcome: "not_found" });
    expect((await get(`/api/sessions/${ids[1]}/adjacent?verification=passed`)).body).toMatchObject({ total: 3 });
    for (const path of [
      "/api/sessions?verification=success",
      "/api/sessions?verification=Passed&limit=5",
      `/api/sessions/${ids[1]}/adjacent?verification=passed,failed`,
    ])
      expect((await get(path)).status, path).toBe(400);
  });

  it("filters Sessions and their neighbors by an open next step and refuses any value but only", async () => {
    const { get, ids, store, root } = await startApi();
    for (const day of [4, 5]) {
      const saved = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `open-${day}`,
        title: `Open ${day}`,
        summary: "Fictional session.",
        completedAt: `2026-01-0${day}T00:00:00.000Z`,
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["Prune the hedge"] },
      });
      if (saved.outcome !== "finalized") throw new Error("Could not finalize.");
      ids.push(saved.session.id);
    }
    const [, , , older, newer] = ids;
    const listed = async (query: string) =>
      ((await get(`/api/sessions?${query}`)).body.items as Array<{ id: string }>).map((item) => item.id);
    expect((await get("/api/sessions?openItems=only")).body).toMatchObject({ pageInfo: { total: 2 } });
    for (const query of ["openItems=only", "openItems=only&limit=5"])
      expect(await listed(query)).toEqual([newer, older]);
    expect(await listed("openItems=")).toHaveLength(5);
    expect((await get(`/api/sessions/${older}/adjacent?openItems=only`)).body).toEqual({
      ...{ outcome: "adjacent", previousId: newer, nextId: null },
      ...{ position: 2, total: 2 },
    });
    expect((await get(`/api/sessions/${ids[0]}/adjacent?openItems=only`)).body).toEqual({ outcome: "not_found" });
    for (const path of [
      "/api/sessions?openItems=true",
      "/api/sessions?openItems=Only&limit=5",
      `/api/sessions/${older}/adjacent?openItems=exclude`,
    ])
      expect((await get(path)).status, path).toBe(400);
  });

  it("filters Knowledge by the two flags and refuses any value but true", async () => {
    const { get } = await startApi();
    for (const flag of ["possiblyStale", "unreported"]) {
      expect((await get(`/api/knowledge?${flag}=true`)).body).toMatchObject({ outcome: "knowledge", items: [] });
      for (const value of ["yes", "false", "1"])
        expect((await get(`/api/knowledge?${flag}=${value}`)).status, `${flag}=${value}`).toBe(400);
    }
  });
});
