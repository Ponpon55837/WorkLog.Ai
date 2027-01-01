import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { apiRoutes } from "../../apps/server/src/routes/index.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { buildProjections } from "../helpers/build-projections.js";
import { withoutForkMark } from "../helpers/without-fork-mark.js";
import { clockAdvances } from "../helpers/waits.js";

const resources: Array<{ server: Server; store: WorkIntelligenceStore; root: string }> = [];

/** A served project with one rule that two others replaced. */
async function forked() {
  const root = mkdtempSync(join(tmpdir(), "wi-api-fork-"));
  const store = new WorkIntelligenceStore(":memory:");
  store.updateProject(store.addProject("Fork API fixture", root).id, { status: "tracked" });
  const record = (title: string, supersedesId?: string) => {
    const result = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: title,
        kind: "pattern",
        title,
        body: `${title}.`,
        ...(supersedesId ? { supersedesId } : {}),
      },
      "agent",
    );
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
  return { store, call, record, root, rule, ids, base: `/api/knowledge/${rule}/fork` };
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

describe("every REST answer that names a rule of an undecided fork", () => {
  /** What is not an answer about Knowledge as it is now, and why it carries no mark. */
  const UNMARKED: Record<string, string> = {
    "/api/graph/path .steps[].reason": "a sentence about the two nodes beside it, which are marked",
    "/api/insights/timeline .knowledgeEvents[].title": "what was recorded that day, linked to the item by its id",
    ...Object.fromEntries(
      ["before.title", "before.body", "after.title", "after.body"].map((part) => [
        `/api/knowledge/:knowledgeId/history .history.items[].${part}`,
        "a version as it was; the item beside it is marked",
      ]),
    ),
  };
  /** About the computer, its files and usage. */
  const ELSEWHERE = /^\/api\/(health|events|system|backups|usage|import|desktop|export)/;

  it("says so", async () => {
    const { store, call, root, rule } = await forked();
    const projectId = store.listProjects()[0]!.id;
    const finalized = await call("/api/work/finalize", {
      projectRoot: root,
      idempotencyKey: "pruning",
      title: "Rule work",
      summary: "Worked by the rule.",
      changedFiles: ["src/rule.ts"],
      verification: { status: "passed" },
    });
    const sessionId = (finalized.body as { session: { id: string } }).session.id;
    const saved = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: "swept",
        kind: "pattern",
        title: "Rule Marker",
        body: "Rule Marker.",
        supersedesId: rule,
        sessionId,
        appliesTo: ["src/rule.ts"],
      },
      "agent",
    );
    if (saved.outcome !== "knowledge_recorded") throw new Error(saved.outcome);
    const knowledgeId = saved.knowledge.id;
    const requested = store.requestKnowledgeCandidates(root);
    if (requested.outcome !== "knowledge_candidate_request") throw new Error(requested.outcome);
    store.submitKnowledgeCandidates({
      requestId: requested.request.id,
      candidates: [
        { sourceSessionId: sessionId, kind: "pattern", title: "rule marker", body: "Marked rule.", rationale: "Seen." },
      ],
    });
    buildProjections(store);
    // A Session after the rule was recorded puts it in doubt.
    await clockAdvances();
    const doubted = await call("/api/work/finalize", {
      projectRoot: root,
      idempotencyKey: "pruning again",
      title: "Rule work again",
      summary: "Worked by the rule.",
      changedFiles: ["src/rule.ts"],
      verification: { status: "passed" },
    });
    store.setKnowledgeConvention({ projectRoot: root, knowledgeId, confirmed: true });
    buildProjections(store);
    const params: Record<string, string> = { knowledgeId, sessionId, projectId };
    const query = new URLSearchParams({
      projectRoot: root,
      q: "Marker",
      from: `knowledge:${knowledgeId}`,
      to: `session:${sessionId}`,
    });
    const naming = [JSON.stringify(doubted.body).includes("Rule Marker") ? "finalize" : "no finalize"];
    const found = withoutForkMark(doubted.body, "Rule Marker").map((at) => `finalize ${at}`);
    for (const { method, pattern } of apiRoutes) {
      if (method !== "GET" || ELSEWHERE.test(pattern)) continue;
      const path = pattern.replace(/:(\w+)\*?/g, (_, name: string) => params[name] ?? "none");
      // A strict query refuses a parameter it does not know, so each is asked with and without them.
      for (const asked of [
        path,
        `${path}?${query}`,
        `${path}?projectRoot=${encodeURIComponent(root)}`,
        `${path}?projectId=${projectId}`,
      ]) {
        const { body } = await call(asked);
        if (JSON.stringify(body).includes("Rule Marker")) naming.push(pattern);
        found.push(...withoutForkMark(body, "Rule Marker").map((at) => `${pattern} ${at}`));
      }
    }
    expect([...new Set(found)].sort()).toEqual(Object.keys(UNMARKED).sort());
    expect(naming).toEqual(
      expect.arrayContaining(["finalize", "/api/attention", "/api/context", "/api/graph", "/api/knowledge/candidates"]),
    );
  });
});

describe("the fork routes' limits", () => {
  it("take every rule id and list length that storage takes", async () => {
    const { call, root, base } = await forked();
    const long = "k".repeat(300);
    const read = `/api/knowledge/${long}/fork?projectRoot=${encodeURIComponent(root)}`;
    expect(await call(read)).toMatchObject({ status: 200, body: { outcome: "not_found" } });
    const many = Array.from({ length: 1_001 }, (_, n) => `rule-${n}`);
    for (const ruleIds of [many, [long, "another"]]) {
      expect(await call(`${base}/keep`, { projectRoot: root, ruleIds })).toMatchObject({
        status: 409,
        body: { code: "knowledge_fork_changed" },
      });
    }
    expect((await call(`${base}/keep`, { projectRoot: root, ruleIds: [`${long}k`, "another"] })).status).toBe(400);
  });
});
