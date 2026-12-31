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

describe("REST Session detail", () => {
  it("answers the status of each next step beside the list it keeps as strings", async () => {
    const root = mkdtempSync(join(tmpdir(), "next-step-status-fictional-"));
    const store = new WorkIntelligenceStore(":memory:");
    store.updateProject(store.addProject("Fictional", root).id, { status: "tracked" });
    const nextSteps = ["Run the fictional check.", "Link the fictional report."];
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "next-step-statuses",
      title: "Fictional work",
      summary: "Fictional session.",
      changedFiles: [],
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps },
    });
    if (saved.outcome !== "finalized") throw new Error("Could not finalize.");
    const server = createServer(createApiHandler(store));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    resources.push({ server, store, root });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");

    const response = await fetch(`http://127.0.0.1:${address.port}/api/sessions/${saved.session.id}`);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      session: { workSummary: { nextSteps } },
      nextStepStatuses: [{ status: "pending" }, { status: "pending" }],
    });
  });
});
