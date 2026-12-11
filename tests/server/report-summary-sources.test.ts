import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { createApiHandler } from "../../apps/server/src/server.js";

const resources: Array<{ root: string; store: WorkIntelligenceStore; server: Server }> = [];

afterEach(async () => {
  for (const { root, store, server } of resources.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

describe("report summary save REST boundary", () => {
  it("passes an incomplete-sources refusal through with 200 and saves the corrected payload", async () => {
    const root = mkdtempSync(join(tmpdir(), "wi-summary-sources-api-"));
    const store = new WorkIntelligenceStore(":memory:");
    const server = createServer(createApiHandler(store));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    resources.push({ root, store, server });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture address");
    const url = `http://127.0.0.1:${address.port}/api/reports/summaries`;

    const project = store.addProject("Fictional REST citation project", root);
    store.updateProject(project.id, { status: "tracked" });
    const ids = ["a", "b"].map((key) => {
      const saved = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `rest-source-${key}`,
        title: `Fictional ${key}`,
        summary: "Verified fictional delivery.",
        completedAt: "2026-09-10T12:00:00.000Z",
        changedFiles: [],
        verification: { status: "passed" },
      });
      if (saved.outcome !== "finalized") throw new Error("Missing source");
      return saved.session.id;
    });
    const requested = store.createReportSynthesisRequest({ period: "week", date: "2026-09-10", projectId: project.id });
    if (requested.outcome !== "report_synthesis_request") throw new Error("Missing request");
    const body = {
      requestId: requested.request.id,
      title: "Fictional weekly report",
      executiveSummary: "Original executive summary.",
      highlights: [{ title: "Outcome", detail: "Detail.", sourceSessionIds: [ids[1]] }],
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds: [ids[0]],
      generatedByAgent: "fixture",
      promptVersion: "fixture-v1",
    };
    const post = (payload: unknown) =>
      fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });

    const refused = await post(body);
    expect(refused.status).toBe(200);
    expect(await refused.json()).toMatchObject({
      outcome: "report_summary_sources_incomplete",
      incompleteBlocks: [{ section: "highlights", blockIndex: 0, missingSessionIds: [ids[1]] }],
    });
    const saved = await post({ ...body, sourceSessionIds: ids });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ outcome: "report_summary_saved", duplicate: false });
  });
});

describe("report synthesis state REST boundary", () => {
  it("reads the viewer's group by the zone it names and refuses an unknown zone", async () => {
    const root = mkdtempSync(join(tmpdir(), "wi-synthesis-state-api-"));
    const store = new WorkIntelligenceStore(":memory:");
    const server = createServer(createApiHandler(store));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    resources.push({ root, store, server });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture address");
    const project = store.addProject("Fictional REST state project", root);
    store.updateProject(project.id, { status: "tracked" });
    const created = store.createReportSynthesisRequest({
      period: "day",
      date: "2026-09-10",
      timeZone: "Europe/Paris",
      projectId: project.id,
    });
    if (created.outcome !== "report_synthesis_request") throw new Error("Missing request");
    const read = (zone: string) =>
      fetch(
        `http://127.0.0.1:${address.port}/api/reports/synthesis-state?period=day&date=2026-09-10&projectId=${project.id}&timeZone=${encodeURIComponent(zone)}`,
      );
    const berlin = await read("Europe/Berlin");
    expect(berlin.status).toBe(200);
    expect(await berlin.json()).toMatchObject({
      outcome: "report_synthesis_state",
      calendarKey: created.request.calendarKey,
      request: { id: created.request.id, timeZone: "Europe/Paris" },
      otherSummaries: [],
    });
    expect((await read("Not/AZone")).status).toBe(400);
  });
});

type ContextPage = {
  outcome: string;
  report?: unknown;
  sessions: Array<{ id: string }>;
  completeness: { state: string; nextCursor?: string };
};

describe("report synthesis context REST boundary", () => {
  it("pages the saved sources by cursor and limit, the report block on the first page only", async () => {
    const root = mkdtempSync(join(tmpdir(), "wi-synthesis-context-api-"));
    const store = new WorkIntelligenceStore(":memory:");
    const server = createServer(createApiHandler(store));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    resources.push({ root, store, server });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture address");
    const project = store.addProject("Fictional REST context project", root);
    store.updateProject(project.id, { status: "tracked" });
    for (const key of ["a", "b", "c"]) {
      const saved = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `rest-context-${key}`,
        title: `Fictional ${key}`,
        summary: "Verified fictional delivery.",
        completedAt: "2026-09-10T12:00:00.000Z",
        changedFiles: [],
        verification: { status: "passed" },
      });
      if (saved.outcome !== "finalized") throw new Error("Missing source");
    }
    const requested = store.createReportSynthesisRequest({ period: "week", date: "2026-09-10", projectId: project.id });
    if (requested.outcome !== "report_synthesis_request") throw new Error("Missing request");
    const base = `http://127.0.0.1:${address.port}/api/reports/synthesis-requests/${requested.request.id}/context`;
    const read = async (query: string) => {
      const response = await fetch(`${base}?${query}`);
      return { status: response.status, body: (await response.json()) as ContextPage };
    };

    const first = await read("limit=2");
    expect(first.body).toMatchObject({ outcome: "report_context", report: { outcome: "report" } });
    expect(first.body.sessions).toHaveLength(2);
    expect(first.body.completeness).toMatchObject({ state: "partial", nextCursor: expect.any(String) });
    const next = await read(`limit=2&cursor=${encodeURIComponent(first.body.completeness.nextCursor!)}`);
    expect(next.body).not.toHaveProperty("report");
    expect([...first.body.sessions, ...next.body.sessions].map((session) => session.id)).toEqual(
      requested.request.sourceSessionIds,
    );
    expect(next.body.completeness).toEqual({ state: "complete" });
  });
});
