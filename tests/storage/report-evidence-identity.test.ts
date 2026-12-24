// #636: a report's attachment names its own evidence row, by an id that the row keeps through upgrade, export and import.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ReportEvidence } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { copySample } from "../helpers/sample-copy.js";

// Storage tests run with TZ=UTC.
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function open(path: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(path);
  stores.push(store);
  return store;
}

function attachments(store: WorkIntelligenceStore, day: string, projectId?: string): ReportEvidence[] {
  const report = store.getReport({
    language: "zh-TW",
    period: "day",
    date: day,
    includeAllEvidence: true,
    ...(projectId ? { projectId } : {}),
  });
  if (report.outcome !== "report") throw new Error(report.outcome);
  return report.evidence.filter((item) => item.kind === "attached");
}

function twoAttachments() {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-evidence-identity-"));
  tempDirs.push(root);
  const store = open(join(root, "source.sqlite"));
  const project = store.addProject("Boundary", root);
  store.updateProject(project.id, { status: "tracked" });
  const finalized = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "boundary",
    title: "Boundary check",
    summary: "Fixed the boundary.",
    verification: { status: "passed" },
    completedAt: "2030-01-10T12:00:00.000Z",
  });
  if (finalized.outcome !== "finalized") throw new Error(finalized.outcome);
  // The same kind and the same file name: the report labels both "Evidence · test".
  const ids = ["before", "after"].map((folder) => {
    const attached = store.attachEvidence({
      sessionId: finalized.session.id,
      kind: "test",
      reference: `artifacts/${folder}/boundary.txt`,
      summary: "Boundary check.",
    });
    if (attached.outcome !== "evidence_attached") throw new Error(attached.outcome);
    return attached.evidence.id;
  });
  return { store, projectId: project.id, sessionId: finalized.session.id, ids };
}

describe("a report attachment's identity", () => {
  it("is the evidence row's own id, so two attachments with the same kind and label are two ids", () => {
    const { store, sessionId, ids } = twoAttachments();
    const listed = attachments(store, "2030-01-10");
    expect(listed.map((item) => item.label)).toEqual(["Evidence · test", "Evidence · test"]);
    expect(listed.map((item) => item.evidenceId).sort()).toEqual([...ids].sort());
    const detail = store.getSessionDetail(sessionId);
    expect(detail?.evidence.map((item) => item.id).sort()).toEqual([...ids].sort());
    // Only an attachment has one: the other evidence of a report opens its Session.
    const report = store.getReport({ language: "zh-TW", period: "day", date: "2030-01-10", includeAllEvidence: true });
    if (report.outcome !== "report") throw new Error(report.outcome);
    for (const item of report.evidence.filter((entry) => entry.kind !== "attached"))
      expect(item).not.toHaveProperty("evidenceId");
  });

  it("is kept by export and import, and a voided attachment leaves the report but keeps its id in the Session", () => {
    const { store, projectId, sessionId, ids } = twoAttachments();
    const bundle = store.exportProjectData({ type: "project", projectId });
    const directory = mkdtempSync(join(tmpdir(), "work-intelligence-evidence-identity-import-"));
    tempDirs.push(directory);
    const target = open(join(directory, "target.sqlite"));
    target.importProjectData({ bundle, remap: [] });
    // An imported project arrives paused; the person tracks it again.
    target.updateProject(projectId, { status: "tracked" });
    expect(
      attachments(target, "2030-01-10")
        .map((item) => item.evidenceId)
        .sort(),
    ).toEqual([...ids].sort());

    target.setEvidenceVoid({ evidenceId: ids[1]!, voided: true, reason: "Wrong build." });
    expect(attachments(target, "2030-01-10").map((item) => item.evidenceId)).toEqual([ids[0]]);
    expect(target.getSessionDetail(sessionId)?.evidence.find((item) => item.id === ids[1])).toMatchObject({
      voided: { reason: "Wrong build." },
    });
  });

  it("is kept by the upgrade of a database written before 1.8", () => {
    const sample = copySample(resolve(import.meta.dirname, "../fixtures/upgrade/schema-31.sqlite"));
    const store = open(sample.databasePath);
    const sessionId = "412cfa63-1bff-4966-a522-b3b286d49c12";
    const detail = store.getSessionDetail(sessionId);
    expect(detail?.evidence.map((item) => item.id)).toEqual(["423ccf81-b1f5-415e-91aa-ae90b6d11813"]);
    const day = detail!.session.completedAt.slice(0, 10);
    expect(attachments(store, day).map((item) => item.evidenceId)).toContain("423ccf81-b1f5-415e-91aa-ae90b6d11813");
  });
});
