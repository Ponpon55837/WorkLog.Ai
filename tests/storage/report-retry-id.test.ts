import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const undo: Array<() => void> = [];

afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
});

describe("the retry of a report request", () => {
  it("has an id that is a function of the retried request", () => {
    const parent = makeTemporaryDirectory("wi-report-retry-");
    undo.push(() => rmSync(parent, { recursive: true, force: true }));
    const root = join(parent, "p");
    mkdirSync(root);
    const store = new WorkIntelligenceStore(":memory:");
    undo.push(() => store.close());
    const projectId = store.addProject("Fictional project", root).id;
    store.updateProject(projectId, { status: "tracked" });
    const created = store.createReportSynthesisRequest({
      period: "day",
      date: "2026-01-02",
      timeZone: "UTC",
      projectId,
    });
    if (created.outcome !== "report_synthesis_request") throw new Error(created.outcome);
    const requestId = created.request.id;
    store.cancelReportSynthesisRequest(requestId);
    const retried = store.retryReportSynthesisRequest(requestId);
    if (retried.outcome !== "report_synthesis_request_retried") throw new Error(retried.outcome);
    expect(retried.duplicate).toBe(false);
    expect(retried.request.id).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect(retried.request.id.replaceAll("-", "")).toBe(
      createHash("sha256").update(`report-retry:${requestId}`).digest("hex").slice(0, 32),
    );
  });
});
