// A list's total is one number for both readers (#659): what REST answers and what an Agent is given.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/index.js";
import { at, copyRows, fixture, seedKnowledge } from "../helpers/repro-fixture.js";

type Value = Record<string, unknown>;

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function world() {
  const f = fixture();
  const http = createServer(createApiHandler(f.store));
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => http.close(resolve)));
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  const client = new Client({ name: "true-totals-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createWorkIntelligenceMcpServer(f.store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(() => client.close());
  const agent = async (tool: string, operation: string, input: Value): Promise<Value> => {
    const result = await client.callTool({ name: tool, arguments: { operation, arguments: input } });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    expect(result.isError, text).not.toBe(true);
    return JSON.parse(text) as Value;
  };
  const rest = async (path: string, body?: Value): Promise<Value> => {
    const response = await fetch(`${base}${path}`, {
      ...(body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    expect(response.ok, path).toBe(true);
    return (await response.json()) as Value;
  };
  return { ...f, agent, rest };
}

describe("the totals REST and an Agent are given", () => {
  it("say the same gaps left out of a backfill request, from its creation to its end", async () => {
    const { store, db, project, finalize, agent, rest } = await world();
    const owner = project("orchard");
    const id = finalize(owner, "seed", { completedAt: at(1), files: ["src/a.ts"] });
    db.prepare("UPDATE sessions SET verification_json = NULL WHERE id = ?").run(id);
    const add = copyRows(db, "sessions", db.prepare("SELECT * FROM sessions").get() as Value);
    for (let index = 1; index < 503; index += 1) add({ id: `gap-${index}`, idempotency_key: `gap-${index}` });

    const input = { projectId: owner.id };
    const created = await rest("/api/backfill/metadata-requests", input);
    expect(created).toMatchObject({ duplicate: false, notCollected: 3 });
    expect(await agent("work_write_additive", "work_request_metadata_backfill", input)).toMatchObject({
      duplicate: true,
      notCollected: 3,
    });

    const { id: requestId, sourceSessionIds } = created.request as { id: string; sourceSessionIds: string[] };
    const [first, second, ...others] = sourceSessionIds;
    for (const sessionId of others) {
      db.prepare(`UPDATE sessions SET verification_json = '{"status":"passed"}' WHERE id = ?`).run(sessionId);
    }
    const update = (sessionId: string) => ({
      requestId,
      updates: [{ sessionId, changedFiles: ["src/a.ts"], verification: { status: "passed" } }],
    });
    const open = await agent("work_write_overwrite", "work_apply_metadata_backfill", update(first!));
    expect(open).toMatchObject({ request: { status: "processing" }, remaining: 1 });
    expect(open).not.toHaveProperty("notCollected");
    const done = await agent("work_write_overwrite", "work_apply_metadata_backfill", update(second!));
    expect(done).toMatchObject({ request: { status: "completed" }, remaining: 0, notCollected: 3 });
    expect(await rest("/api/backfill/metadata", update(second!))).toMatchObject({ notCollected: 3 });

    const context = await agent("work_write_idempotent", "work_get_metadata_backfill_context", { requestId });
    expect(context).toMatchObject({ request: { status: "completed" }, items: [], notCollected: 3 });
    expect(await rest(`/api/backfill/metadata-requests/${requestId}/context`)).toMatchObject({ notCollected: 3 });
    expect(store.previewMetadataBackfill()).toMatchObject({ totals: { needsBackfill: 3 } });
  });

  it("say the same number of notes, and the versions of a report go on by cursor", async () => {
    const { store, project, agent, rest } = await world();
    const { id: projectId, root } = project("orchard");
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "work",
      title: "Work",
      summary: "Synthetic work.",
      completedAt: at(1),
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "passed" },
      events: Array.from({ length: 20 }, (_, index) => ({ type: "note" as const, summary: `Note ${index}` })),
    });
    expect(saved.outcome).toBe("finalized");
    const range = { period: "month", date: "2026-01-10", projectId };
    const page = await rest(`/api/reports?${new URLSearchParams(range)}`);
    const file = await rest(`/api/reports/export?${new URLSearchParams({ ...range, format: "json" })}`);
    const read = await agent("work_read", "work_get_report", range);
    const counts = ({ notes }: Value) => {
      const { total, items } = notes as { total: number; items: unknown[] };
      return [total, items.length];
    };
    expect([page, read, file.report as Value].map(counts)).toEqual([
      [20, 8],
      [20, 8],
      [20, 20],
    ]);

    const day = { period: "day", date: "2026-01-02", projectId };
    for (let index = 0; index < 3; index += 1) {
      const created = store.createReportSynthesisRequest({ ...day, period: "day", timeZone: "UTC" });
      if (created.outcome !== "report_synthesis_request") throw new Error(created.outcome);
      store.saveReportSummary({
        requestId: created.request.id,
        title: `Version ${index}`,
        executiveSummary: "A fictional day.",
        highlights: [],
        risks: [],
        decisions: [],
        nextSteps: [],
        sourceSessionIds: [],
        generatedByAgent: "claude",
        promptVersion: "report-synthesis-v2",
      });
    }
    const versions = (cursor = {}) =>
      rest(`/api/reports/summaries?${new URLSearchParams({ ...day, currentOnly: "false", limit: "2", ...cursor })}`);
    const first = await versions();
    expect(first).toMatchObject({ total: 3, summaries: [{}, {}] });
    const { nextCursor } = first.completeness as { nextCursor: string };
    const next = await versions({ cursor: nextCursor });
    expect(next.summaries).toHaveLength(1);
    expect(next).toMatchObject({ completeness: { state: "complete" } });
    expect(next).not.toHaveProperty("total");
  });

  it("say the same number of links and of changes, on the first page alone", async () => {
    const f = await world();
    const { owner } = seedKnowledge(f, 1, false);
    const hub = f.finalize(owner, "hub", { completedAt: at(20), files: [] });
    const addSession = copyRows(
      f.db,
      "sessions",
      f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(hub) as Value,
    );
    const link = { id: "", session_id: "", related_session_id: hub, relation: "continues", source: "agent" };
    const addLink = copyRows(f.db, "session_links", { ...link, created_at: at(21) });
    for (let index = 0; index < 53; index += 1) {
      addSession({ id: `s-${index}`, idempotency_key: `s-${index}` });
      addLink({ id: `l-${index}`, session_id: `s-${index}` });
    }
    const shown = (page: unknown) => {
      const { total, items } = page as { total?: number; items: unknown[] };
      return [total, items.length];
    };
    const detail = await f.rest(`/api/sessions/${hub}`);
    const read = await f.agent("work_read", "work_get_session", { sessionId: hub, select: ["links"] });
    expect([detail.links, read.links].map(shown)).toEqual([
      [53, 50],
      [53, 50],
    ]);
    const { nextCursor } = (read.links as { completeness: { nextCursor: string } }).completeness;
    const next = await f.agent("work_read", "work_get_session", { sessionId: hub, linksCursor: nextCursor });
    const continued = await f.rest(`/api/sessions/${hub}/links?${new URLSearchParams({ cursor: nextCursor })}`);
    expect([next, continued].map(shown)).toEqual([
      [undefined, 3],
      [undefined, 3],
    ]);

    const change = { id: "", knowledge_id: "rk-0", project_id: owner.id, action: "updated", after_json: "{}" };
    const add = copyRows(f.db, "knowledge_audit", { ...change, changed_fields_json: "[]", occurred_at: at(1) });
    const page = `/api/knowledge/rk-0/history?${new URLSearchParams({ projectRoot: owner.root, limit: "5" })}`;
    const { total: before } = (await f.rest(page)).history as { total: number };
    const report = { knowledge_id: "rk-0", project_id: owner.id, session_id: null, kind: "manual_confirm" };
    const confirm = copyRows(f.db, "knowledge_feedback", { ...report, id: "", occurred_at: "", reversed_at: null });
    for (let index = 0; index < 7; index += 1)
      confirm({ id: `f-${index}`, occurred_at: at(index), reversed_at: index === 0 ? at(9) : null });
    for (let index = 0; index < 8; index += 1) add({ id: `a-${index}` });
    const history = await f.rest(page);
    const input = { knowledgeId: "rk-0", limit: 5 };
    const changes = await f.agent("work_read", "work_get_knowledge_history", { ...input, view: "changes" });
    const full = await f.agent("work_read", "work_get_knowledge_history", { ...input, view: "full" });
    expect([history.history, changes.changes, full.history].map(shown)).toEqual([
      [before + 8, 5],
      [before + 8, 5],
      [before + 8, 5],
    ]);
    expect([history.feedback, full.feedback].map(shown)).toEqual([
      [7, 5],
      [7, 5],
    ]);
  });
});
