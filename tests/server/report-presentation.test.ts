import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { seedLargeReportPresentation, seedReportPresentation } from "../helpers/report-presentation-fixture.js";

const resources: Array<{ root: string; store: WorkIntelligenceStore; server: Server }> = [];
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "wi-presentation-api-"));
  const store = new WorkIntelligenceStore(":memory:");
  const seeded = seedReportPresentation(store, root);
  const server = createServer(createApiHandler(store));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  resources.push({ root, store, server });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture address");
  return {
    store,
    ...seeded,
    url: `http://127.0.0.1:${address.port}/api/reports/summaries/${seeded.summary.id}/presentation`,
  };
}
afterEach(async () => {
  vi.restoreAllMocks();
  for (const { root, store, server } of resources.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
describe("report presentation REST boundary", () => {
  it("serves, updates and exports a report citing more than 200 sources", async () => {
    const root = mkdtempSync(join(tmpdir(), "wi-presentation-api-large-"));
    const store = new WorkIntelligenceStore(":memory:");
    const { summary, last } = seedLargeReportPresentation(store, root, 201);
    const server = createServer(createApiHandler(store));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    resources.push({ root, store, server });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture address");
    const url = `http://127.0.0.1:${address.port}/api/reports/summaries/${summary.id}/presentation`;
    expect((await fetch(url)).status).toBe(200);
    const patched = await fetch(url, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision: 0, state: { pinned: ["highlights"], hidden: [], overrides: [] } }),
    });
    expect(patched.status).toBe(200);
    const exported = await fetch(url + "/export?revision=1&locale=en-US");
    expect(exported.status).toBe(200);
    expect(await exported.json()).toMatchObject({ summaryId: summary.id, revision: 1 });
    store.setSessionVoid({ sessionId: last, voided: true, reason: "Fictional" });
    const after = await fetch(url);
    expect(after.status).toBe(200);
    expect(await after.json()).toMatchObject({ sources: [{ sessionId: last, reason: "voided" }] });
    expect((await fetch(url + "/export?revision=1")).status).toBe(200);
  });
  it("serves older revisions by cursor, refuses a bad cursor with 200 and an unknown field with 400", async () => {
    const { url, store, summary } = await fixture();
    const insert = store.databaseHandle.prepare(
      `INSERT INTO report_presentations (id, summary_id, revision, state_json, actor, created_at)
       VALUES (?, ?, ?, '{"pinned":[],"hidden":[],"overrides":[]}', 'web', ?)`,
    );
    for (let revision = 1; revision <= 25; revision += 1)
      insert.run(`rp-${revision}`, summary.id, revision, new Date(Date.UTC(2026, 8, 10, 0, 0, revision)).toISOString());
    const first = (await (await fetch(url)).json()) as {
      history: { items: unknown[]; completeness: { state: string; nextCursor?: string } };
    };
    expect(first.history.items).toHaveLength(20);
    expect(first.history.completeness.state).toBe("partial");
    const older = await fetch(`${url}/history?cursor=${first.history.completeness.nextCursor}`);
    expect(older.status).toBe(200);
    expect(await older.json()).toMatchObject({
      outcome: "report_presentation_history",
      items: [{ revision: 5 }, { revision: 4 }, { revision: 3 }, { revision: 2 }, { revision: 1 }],
      completeness: { state: "complete" },
    });
    expect(await (await fetch(`${url}/history?cursor=bad`)).json()).toMatchObject({ outcome: "invalid_cursor" });
    expect((await fetch(`${url}/history?extra=1`)).status).toBe(400);
  });
  it("enforces strict JSON, Origins and CAS, and answers 200 with the reason of a voided source", async () => {
    const { url, store, sourceId } = await fixture();
    const body = { expectedRevision: 0, state: { pinned: [], hidden: ["risks"], overrides: [] } };
    expect((await fetch(url + "?extra=bad")).status).toBe(400);
    expect(
      (await fetch(url, { method: "PATCH", headers: { "content-type": "text/plain" }, body: JSON.stringify(body) }))
        .status,
    ).toBe(415);
    expect(
      (
        await fetch(url, {
          method: "PATCH",
          headers: { "content-type": "application/json", origin: "https://untrusted.example" },
          body: JSON.stringify(body),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(url, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(url, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      ).status,
    ).toBe(409);
    store.setSessionVoid({ sessionId: sourceId, voided: true, reason: "Fixture" });
    const voided = await fetch(url);
    expect(voided.status).toBe(200);
    expect(await voided.json()).toMatchObject({ revision: 1, sources: [{ sessionId: sourceId, reason: "voided" }] });
  });
  it("validates export snapshots, counts a voided source and masks unexpected errors", async () => {
    const { url, store, sourceId, summary } = await fixture();
    expect((await fetch(url + "/export")).status).toBe(400);
    expect((await fetch(url + "/export?revision=-1")).status).toBe(400);
    expect((await fetch(url + "/export?revision=0&extra=bad")).status).toBe(400);
    expect((await fetch(url + "/export?revision=0&locale=invalid")).status).toBe(400);
    const result = await fetch(url + "/export?revision=0&locale=en-US");
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({
      outcome: "report_presentation_export",
      summaryId: summary.id,
      revision: 0,
    });
    store.updateReportPresentation({
      summaryId: summary.id,
      expectedRevision: 0,
      state: { pinned: [], hidden: ["risks"], overrides: [] },
    });
    expect((await fetch(url + "/export?revision=0")).status).toBe(409);
    store.setSessionVoid({ sessionId: sourceId, voided: true, reason: "Fictional" });
    const voided = await fetch(url + "/export?revision=1&locale=en-US");
    expect(voided.status).toBe(200);
    expect(await voided.json()).toMatchObject({ content: expect.stringContaining("cannot be checked: voided 1") });
    store.deleteReportSummary(summary.id);
    expect((await fetch(url + "/export?revision=1")).status).toBe(404);
    vi.spyOn(store, "exportReportPresentation").mockImplementation(() => {
      throw new Error("Private fixture");
    });
    const failure = await fetch(url + "/export?revision=1");
    expect(failure.status).toBe(500);
    expect(await failure.json()).toEqual({ error: "Internal server error.", code: "internal_error" });
  });
  it.each([
    ["report_summaries", "highlights_json", '[{"title":1,"detail":"D","sourceSessionIds":[]}]', "id", "highlights"],
    ["report_summaries", "source_session_ids_json", "{", "id", "sources"],
    ["report_presentations", "state_json", '{"pinned":["no such section"]}', "summary_id", "state"],
  ])("shows a report whose %s.%s nobody can read, and names it", async (table, column, json, key, named) => {
    const { store, summary, url } = await fixture();
    const state = { pinned: ["risks" as const], hidden: [], overrides: [] };
    store.updateReportPresentation({ summaryId: summary.id, expectedRevision: 0, state });
    const { databaseHandle: db } = store;
    db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${key} = ?`).run(json, summary.id);
    const shown = await fetch(url);
    expect(shown.status).toBe(200);
    const answer = (await shown.json()) as { unreadable?: string[] };
    const listed = await (await fetch(url.replace(/summaries\/.*/, "summaries?currentOnly=false"))).json();
    const [report] = (listed as { summaries: Array<{ unreadable?: string[] }> }).summaries;
    expect([...(answer.unreadable ?? []), ...(report?.unreadable ?? [])]).toContain(named);
    for (const locale of ["zh-TW", "en-US"]) {
      const exported = await fetch(`${url}/export?revision=1&locale=${locale}`);
      expect(exported.status).toBe(200);
      const { content } = (await exported.json()) as { content: string };
      expect(content).toMatch(locale === "en-US" ? /cannot be read/ : /損壞，讀不出來/);
      expect(content).not.toMatch(/根據 0 筆|0 work records/);
    }
    expect((await fetch(url.replace(summary.id, "no-such-report"))).status).toBe(404);
  });
  it("masks unexpected internal errors", async () => {
    const { url, store } = await fixture();
    vi.spyOn(store, "getReportPresentation").mockImplementation(() => {
      throw new Error("Private fixture path");
    });
    const result = await fetch(url);
    expect(result.status).toBe(500);
    expect(await result.json()).toEqual({ error: "Internal server error.", code: "internal_error" });
  });
});
