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
