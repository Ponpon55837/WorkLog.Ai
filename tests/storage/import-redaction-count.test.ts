import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { everyProject } from "../helpers/every-project.js";
import { countTablesByTime } from "../helpers/row-versions.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const undo: Array<() => void> = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2030-03-01T02:00:00.000Z") });
});
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
  vi.useRealTimers();
});

describe("importing a Session's redaction count", () => {
  const secret = (letter: string) => `token ghp_${`${letter}1B2`.repeat(9)}`;

  it.each([
    { name: "only the file's copy has masked values", here: [], there: ["a"], count: 1 },
    { name: "this computer masked more before the text was replaced", here: ["a", "c"], there: ["d"], count: 2 },
  ])("is the larger of both sides when $name", ({ here: localSecrets, there: fileSecrets, count }) => {
    const directory = makeTemporaryDirectory("wi-import-redaction-");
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
    const bundle = here.exportProjectData(everyProject(here));
    there.importProjectData({ bundle });
    there.updateProject(bundle.tables.projects[0]!.id as string, { status: "tracked" });
    const write = (store: WorkIntelligenceStore, letters: string[]) => {
      vi.setSystemTime(Date.now() + 60_000);
      store.updateSessionWorkSummary(
        {
          sessionId,
          idempotencyKey: "fictional-secrets",
          mode: "replace",
          workSummary: {
            outcomes: ["Fictional outcome.", ...letters.map(secret)],
            scope: [],
            decisions: [],
            verification: [],
            nextSteps: [],
          },
        },
        "web",
      );
    };
    write(here, localSecrets);
    write(there, fileSecrets);
    countTablesByTime(["sessions"], [here, there]);

    here.importProjectData({ bundle: there.exportProjectData(everyProject(there)), strategy: "newer-wins" });

    const session = here.getSessionById(sessionId)!;
    expect(session.workSummary).toEqual(there.getSessionById(sessionId)!.workSummary);
    expect(session.redactionCount).toBe(count);
  });
});
