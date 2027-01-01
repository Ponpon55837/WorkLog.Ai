import { execFileSync } from "node:child_process";
import { rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FinalizeSessionInput } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { observedChanges, readFor } from "../helpers/git-scope.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/**
 * A request's paths are read off the disk by the observation, which holds no write lock; the write reuses what was
 * resolved. A link put in the way between the two shows which of them read the disk.
 */

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function temporaryDirectory(prefix: string): string {
  const directory = makeTemporaryDirectory(prefix);
  tempDirs.push(directory);
  return directory;
}

function setup() {
  const root = temporaryDirectory("work-intelligence-request-paths-");
  execFileSync("git", ["-C", root, "init", "-q"], {
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  });
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const project = store.addProject("Request paths", root);
  store.updateProject(project.id, { status: "tracked" });
  const outside = temporaryDirectory("work-intelligence-outside-");
  /** From here on `src` leads out of the project: whoever resolves a path under it now refuses it. */
  const linkOut = () => symlinkSync(outside, join(root, "src"), "junction");
  const request: FinalizeSessionInput = {
    projectRoot: root,
    idempotencyKey: "request-paths",
    title: "Session",
    summary: "Request paths summary.",
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: ["src/a.ts"],
    changedFilesProvenance: [{ path: "src/b.ts", sources: ["agent"] }],
    verification: { status: "not_run" },
  };
  return { store, root, request, linkOut };
}

describe("the paths of a request are resolved outside the write", () => {
  it("a finalize writes with what its observation resolved, observed changes included", () => {
    const { store, root, request, linkOut } = setup();
    const observation = store.observeFinalize(request);
    const observedChangedFileChanges = readFor(
      store,
      root,
      observedChanges({ base: "HEAD", changes: [{ path: "src/a.ts", previousPath: "old.ts", status: "renamed" }] }),
    );
    linkOut();

    const result = store.finalizeSession(request, { observedChangedFileChanges }, observation);

    expect(result).toMatchObject({
      outcome: "finalized",
      session: { changedFiles: ["src/a.ts", "src/b.ts", "old.ts"] },
    });
  });

  it("a metadata correction writes with what its observation resolved", () => {
    const { store, request, linkOut } = setup();
    const made = store.finalizeSession({ ...request, changedFiles: [], changedFilesProvenance: undefined });
    if (made.outcome !== "finalized") throw new Error("Expected finalize");
    const correction = {
      sessionId: made.session.id,
      changedFiles: ["src/a.ts"],
      changedFilesProvenance: [{ path: "src/b.ts", sources: ["agent" as const] }],
      changedFileChanges: [{ path: "src/c.ts", status: "modified" as const }],
    };
    const observation = store.observeSessionMetadata(correction);
    linkOut();

    const result = store.updateSessionMetadata(correction, observation);

    expect(result).toMatchObject({
      outcome: "updated",
      session: { changedFiles: ["src/a.ts", "src/c.ts", "src/b.ts"] },
    });
  });
});
