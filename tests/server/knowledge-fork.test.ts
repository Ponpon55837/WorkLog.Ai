import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { createApiHandler } from "../../apps/server/src/server.js";

const resources: Array<{ server: Server; store: WorkIntelligenceStore; root: string }> = [];

/** A served project with one rule that two others replaced. */
async function forked() {
  const root = mkdtempSync(join(tmpdir(), "wi-api-fork-"));
  const store = new WorkIntelligenceStore(":memory:");
  store.updateProject(store.addProject("Fork API fixture", root).id, { status: "tracked" });
  const record = (title: string, supersedesId?: string) => {
    const result = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: title,
      kind: "pattern",
      title,
      body: `${title}.`,
      ...(supersedesId ? { supersedesId } : {}),
    });
    if (result.outcome !== "knowledge_recorded") throw new Error(result.outcome);
    return result.knowledge.id;
  };
  const rule = record("Old rule");
  const ids = [record("Rule A", rule), record("Rule B", rule)].sort();
  const server = createServer(createApiHandler(store));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  resources.push({ server, store, root });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");
  const call = async (path: string, body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      ...(body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  return { call, record, root, rule, ids, base: `/api/knowledge/${rule}/fork` };
}

afterEach(async () => {
  for (const { server, store, root } of resources.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

describe("/api/knowledge/:knowledgeId/fork", () => {
  it("shows the fork, keeps every rule once and stops the reminder", async () => {
    const { call, root, rule, ids, base } = await forked();
    const read = `${base}?projectRoot=${encodeURIComponent(root)}`;
    expect(await call(read)).toMatchObject({
      status: 200,
      body: { outcome: "knowledge_fork", open: true, ruleIds: ids, replaced: { id: rule, status: "archived" } },
    });
    expect(await call("/api/attention?kind=knowledge")).toMatchObject({
      body: { items: [{ reason: "forked", sourceId: rule, count: 2, target: { knowledgeIds: ids } }] },
    });
    const kept = { outcome: "knowledge_fork_kept", knowledgeId: rule, ruleIds: ids };
    expect(await call(`${base}/keep`, { projectRoot: root, ruleIds: ids })).toEqual({
      status: 200,
      body: { ...kept, duplicate: false },
    });
    expect(await call(`${base}/keep`, { projectRoot: root, ruleIds: ids })).toMatchObject({
      body: { duplicate: true },
    });
    expect(await call(read)).toMatchObject({ body: { open: false } });
    expect(await call("/api/attention?kind=knowledge")).toMatchObject({ body: { items: [] } });
  });

  it("answers 409 with the rules of this moment for a list read before one changed", async () => {
    const { call, record, root, ids, base } = await forked();
    const newer = record("Rule A, second version", ids[0]);
    expect(await call(`${base}/keep`, { projectRoot: root, ruleIds: ids })).toMatchObject({
      status: 409,
      body: {
        code: "knowledge_fork_changed",
        details: { reason: "fork_changed", ruleIds: [newer, ids[1]].sort() },
      },
    });
  });

  it("refuses a list of one, a field it does not know and a missing projectRoot", async () => {
    const { call, root, ids, base } = await forked();
    for (const body of [
      { projectRoot: root, ruleIds: ids.slice(1) },
      { projectRoot: root, ruleIds: ids, force: true },
      { ruleIds: ids },
    ]) {
      expect((await call(`${base}/keep`, body)).status).toBe(400);
    }
    expect((await call(base)).status).toBe(400);
  });
});
