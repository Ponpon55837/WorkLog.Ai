// #747: what a person sends from an old screen, through the routes the web uses. Synthetic data only.
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { knowledgeContentOf, type KnowledgeContent, type KnowledgeRecord } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { createApiHandler } from "../../apps/server/src/server.js";

let store: WorkIntelligenceStore;
let server: Server;
let root: string;
let base: string;
let rule: KnowledgeRecord;

async function send(method: string, path: string, body?: object, headers: Record<string, string> = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(body ? { body: JSON.stringify({ projectRoot: root, ...body }) } : {}),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** The record as the list of the web answers it, and the content a tab showing it sends back. */
async function read(): Promise<{ item: KnowledgeRecord; basedOn: KnowledgeContent }> {
  const { body } = await send("GET", "/api/knowledge");
  const item = (body.items as KnowledgeRecord[]).find(({ id }) => id === rule.id)!;
  return { item, basedOn: knowledgeContentOf(item) };
}

const patch = (body: object, headers?: Record<string, string>) =>
  send("PATCH", `/api/knowledge/${rule.id}`, body, headers);

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "work-intelligence-stale-write-api-"));
  store = new WorkIntelligenceStore(":memory:");
  store.updateProject(store.addProject("Fictional orchard", root).id, { status: "tracked" });
  const recorded = store.recordKnowledge(
    {
      projectRoot: root,
      idempotencyKey: "rule",
      kind: "pattern",
      title: "Gate",
      body: "v1\r\n  token=fictional-secret-value-123456 \n",
      tags: ["b", "a"],
      references: ["docs/gate.md"],
      appliesTo: ["src\\gate\\**"],
    },
    "agent",
  );
  if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
  rule = recorded.knowledge;
  server = createServer(createApiHandler(store));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("two tabs on one Knowledge record", () => {
  it("a form saved for its new title does not put the old body back", async () => {
    const { basedOn } = await read();
    expect((await patch({ body: "v2" })).body).toMatchObject({ outcome: "knowledge_updated" });
    const { status: _status, ...form } = basedOn;
    const answer = await patch({ ...form, title: "Gate, renamed", basedOn, operationId: randomUUID() });
    expect(answer).toMatchObject({
      status: 200,
      body: { outcome: "version_conflict", knowledge: { title: "Gate", body: "v2" } },
    });
    expect((await read()).item).toMatchObject({ title: "Gate", body: "v2" });
    const again = await patch({ ...form, title: "Gate, renamed", basedOn: (await read()).basedOn });
    expect(again.body).toMatchObject({ outcome: "knowledge_updated" });
  });

  it("a confirmation that lands after a new version confirms nothing", async () => {
    const { basedOn } = await read();
    await patch({ body: "v2" });
    const answer = await patch({ confirm: true, seenContradictions: [], basedOn, operationId: randomUUID() });
    expect(answer.body).toMatchObject({ outcome: "version_conflict", knowledge: { body: "v2" } });
    expect((await read()).item.lastConfirmedAt).toBeUndefined();
  });

  it("what the web read is what the write finds, also for text stored masked or with other line ends", async () => {
    const { basedOn } = await read();
    const answer = await patch({ confirm: true, seenContradictions: [], basedOn, operationId: randomUUID() });
    expect(answer.body).toMatchObject({ outcome: "knowledge_updated" });
  });

  it("a mark as a convention from an old screen is refused the same way", async () => {
    const { basedOn } = await read();
    await patch({ body: "v2" });
    const answer = await send("PUT", `/api/knowledge/${rule.id}/convention`, { confirmed: true, basedOn });
    expect(answer).toMatchObject({ status: 200, body: { outcome: "version_conflict", knowledge: { body: "v2" } } });
    expect((await read()).item.conventionConfirmedAt).toBeUndefined();
  });

  it("says why in the language of the page", async () => {
    const { basedOn } = await read();
    await patch({ body: "v2" });
    const { body } = await patch({ confirm: true, basedOn }, { "x-work-intelligence-locale": "en-US" });
    expect(body.reason).toMatch(/^This Knowledge was updated after it was read\. Nothing was written\./);
  });

  it("takes no key that is not a UUID, and no half of what was read", async () => {
    expect((await patch({ confirm: true, operationId: "confirm the gate" })).status).toBe(400);
    expect((await patch({ confirm: true, basedOn: { body: "v1" } })).status).toBe(400);
  });
});

describe("two tabs on one project's repository URL", () => {
  const name = (expected: string | null, url: string) =>
    send("PATCH", `/api/projects/${rule.projectId}`, {
      projectRoot: undefined,
      repositoryUrl: url,
      expectedRepositoryUrl: expected,
    });

  it("answers the URL stored since, and saves once that one was seen", async () => {
    await name(null, "https://example.invalid/theirs");
    const refused = await name(null, "https://example.invalid/mine");
    expect(refused).toMatchObject({
      status: 409,
      body: { code: "project_repository_url_changed", details: { repositoryUrl: "https://example.invalid/theirs" } },
    });
    const saved = await name("https://example.invalid/theirs", "https://example.invalid/mine");
    expect(saved).toMatchObject({ status: 200, body: { repositoryUrl: "https://example.invalid/mine" } });
  });
});

describe("two tabs on one decision", () => {
  function decided(): string {
    const finalized = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "decided",
      title: "Fictional session",
      summary: "Fictional summary.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [{ text: "Fictional choice", origin: "agent_autonomous" }],
        verification: [],
        nextSteps: [],
      },
    });
    if (finalized.outcome !== "finalized") throw new Error("Expected a Session.");
    return store.getSessionDetail(finalized.session.id)!.decisions![0]!.id;
  }
  const reviewing = (id: string) => (body: object) => send("PATCH", `/api/session-decisions/${id}/review`, body);

  it("answers the review found, and writes none over it", async () => {
    const review = reviewing(decided());
    await review({ reviewStatus: "rejected", expectedStatus: "pending" });
    expect(await review({ reviewStatus: "confirmed", expectedStatus: "pending" })).toMatchObject({
      status: 200,
      body: { outcome: "version_conflict", decision: { reviewStatus: "rejected" } },
    });
  });

  const knowledge = { idempotencyKey: "made", kind: "decision", title: "Rows", body: "Plant in rows." };

  it("takes the Knowledge to record with the review, and answers both", async () => {
    const review = reviewing(decided());
    expect(await review({ reviewStatus: "promoted", knowledge, expectedStatus: "pending" })).toMatchObject({
      status: 200,
      body: { outcome: "session_decision_reviewed", recorded: { knowledge: { title: "Rows" } } },
    });
  });

  it.each([
    ["both an id and a record", { knowledgeId: "k-1", knowledge, expectedStatus: "pending" }, "knowledgeId"],
    ["neither", { expectedStatus: "pending" }, "knowledgeId"],
    ["a record without the review shown", { knowledge }, "expectedStatus"],
    [
      "a record that names its Session",
      { knowledge: { ...knowledge, sessionId: "s-1" }, expectedStatus: "pending" },
      "knowledge",
    ],
  ])("refuses a promotion with %s", async (_with, body, field) => {
    const answer = await reviewing(decided())({ reviewStatus: "promoted", ...body });
    expect(answer).toMatchObject({
      status: 400,
      body: { details: { fieldErrors: { [field]: [expect.any(String)] } } },
    });
    expect(store.searchKnowledge({ projectRoot: root })).toMatchObject({ items: [{ id: rule.id }] });
  });
});
