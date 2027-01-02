// `writeFor` asks for the project before it answers a repeated call: one whose project was paused after the decision is
// refused, not given the old answer, with the write lock and without it.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectPolicyGate } from "../../packages/project-policy/src/index.js";
import { forFolder, writeFor } from "../../packages/storage/src/observation-stamp.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const undo: Array<() => void> = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
});

function decidedThenPaused() {
  const parent = makeTemporaryDirectory("wi-write-for-");
  undo.push(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, "project");
  mkdirSync(root);
  const file = join(parent, "work.sqlite");
  const store = new WorkIntelligenceStore(file);
  undo.push(() => store.close());
  const { id } = store.addProject("Project", root);
  store.updateProject(id, { status: "tracked" });
  const decision = new ProjectPolicyGate(store).check(root);
  if (!decision.allowed) throw new Error(decision.reason);
  store.updateProject(id, { status: "paused" });
  return { store, file, scope: forFolder(decision) };
}

const refused = { outcome: "skipped", cause: "project_changed", projectStatus: "paused" };

describe("a repeated call whose project was paused after the decision", () => {
  it("is refused as changed, and the old answer is not read", () => {
    const { store, scope } = decidedThenPaused();
    const replay = vi.fn(() => ({ outcome: "old answer" }));
    const write = vi.fn(() => ({ outcome: "written" }));

    expect(writeFor(store.databaseHandle, scope, replay, write)).toMatchObject(refused);
    expect(replay).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it("is not answered from the key when another program holds the write lock", () => {
    const { store, file, scope } = decidedThenPaused();
    const other = new DatabaseSync(file);
    undo.push(() => other.close());
    other.exec("BEGIN IMMEDIATE");
    store.databaseHandle.exec("PRAGMA busy_timeout = 0");
    const replay = vi.fn(() => ({ outcome: "old answer" }));

    expect(() => writeFor(store.databaseHandle, scope, replay, () => ({ outcome: "written" }))).toThrow(/locked/);
    expect(replay).not.toHaveBeenCalled();
  });
});
