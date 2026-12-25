import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const undo: Array<() => void> = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2030-03-01T02:00:00.000Z") });
});
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
  vi.useRealTimers();
});

describe("importing a Session's redaction count", () => {
  it("counts the masked values of the text an update takes from the file", () => {
    const directory = mkdtempSync(join(tmpdir(), "wi-import-redaction-"));
    undo.push(() => rmSync(directory, { recursive: true, force: true }));
    const root = join(directory, "orchard");
    mkdirSync(root);
    const [here, there] = [new WorkIntelligenceStore(":memory:"), new WorkIntelligenceStore(":memory:")];
    undo.push(
      () => here.close(),
      () => there.close(),
    );
    here.updateProject(here.addProject("Orchard", root).id, { status: "tracked" });
    const result = here.finalizeSession({
      projectRoot: root,
      idempotencyKey: "redaction-count",
      title: "Fictional Session",
      summary: "Fictional work.",
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected a Session");
    const sessionId = result.session.id;
    const bundle = here.exportProjectData({ type: "all" });
    there.importProjectData({ bundle });
    there.updateProject(bundle.tables.projects[0]!.id as string, { status: "tracked" });
    vi.setSystemTime(Date.now() + 60_000);
    there.updateSessionWorkSummary({
      sessionId,
      idempotencyKey: "fictional-secret",
      mode: "replace",
      workSummary: {
        outcomes: [`token ghp_${"a1B2".repeat(9)}`],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: [],
      },
    });

    here.importProjectData({ bundle: there.exportProjectData({ type: "all" }), strategy: "newer-wins" });

    const read = (store: WorkIntelligenceStore) => {
      const session = store.getSessionById(sessionId)!;
      return { workSummary: session.workSummary, redactionCount: session.redactionCount };
    };
    expect(read(there).redactionCount).toBe(1);
    expect(read(here)).toEqual(read(there));
  });
});
