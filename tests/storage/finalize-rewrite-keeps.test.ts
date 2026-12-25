import { describe, expect, it } from "vitest";
import type { ChangedFileChange, FinalizeSessionInput } from "../../packages/core/src/index.js";
import { observedChanges, readFor } from "../helpers/git-scope.js";
import { fixture } from "../helpers/repro-fixture.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

type Sent = Partial<FinalizeSessionInput>;
type Context = NonNullable<Parameters<WorkIntelligenceStore["finalizeSession"]>[1]>;

const START: Sent = {
  verification: { status: "in_progress" },
  agentModel: "fiction-model",
  externalSessionId: "fiction-external",
  changedFiles: ["src/a.ts", "src/b.ts", "src/new.ts"],
  changedFilesProvenance: [{ path: "src/a.ts", sources: ["git"], references: ["Fictional commit"] }],
  changedFileChanges: [
    { path: "src/a.ts", status: "added" },
    { path: "src/b.ts", status: "modified" },
    { path: "src/new.ts", status: "renamed", previousPath: "src/old.ts" },
  ],
};
const RENAMED = { path: "src/new.ts", status: "renamed", previousPath: "src/old.ts" };
const CLIENT = { agentClient: "fiction-client" };

/** Saves a start record, then completes it under the same key with only what `sent` adds. */
function rewrite(sent: Sent, context: Context = CLIENT, observed?: ChangedFileChange) {
  const { store, project } = fixture();
  const owner = project("demo");
  const save = (parts: Sent, with_: Context) => {
    const result = store.finalizeSession(
      {
        projectRoot: owner.root,
        idempotencyKey: "key",
        title: "Fictional work",
        summary: "Fictional summary.",
        changedFiles: [],
        verification: { status: "passed" },
        ...parts,
      },
      with_,
    );
    if (result.outcome !== "finalized") throw new Error(`Expected finalized, received ${result.outcome}.`);
    return result.session;
  };
  save(START, CLIENT);
  const seen = observed && readFor(store, owner.root, observedChanges({ base: "HEAD", changes: [observed] }));
  return save(
    { changedFiles: ["src/a.ts", "src/b.ts", "src/new.ts"], ...sent },
    seen ? { ...context, observedChangedFileChanges: seen } : context,
  );
}

describe("completing a start record", () => {
  it("keeps the change states, sources, model and external id the completion does not send", () => {
    const session = rewrite({});
    expect(session.changedFileChanges).toEqual([
      { path: "src/a.ts", status: "added" },
      { path: "src/b.ts", status: "modified" },
      RENAMED,
    ]);
    expect(session.changedFiles).toContain("src/old.ts");
    expect(session.changedFilesProvenance[0]).toEqual({
      path: "src/a.ts",
      sources: ["git"],
      references: ["Fictional commit"],
    });
    expect(session.agentModel).toBe("fiction-model");
    expect(session.externalSessionId).toBe("fiction-external");
  });

  it("drops the state and source of a file the completion no longer lists", () => {
    const session = rewrite({ changedFiles: ["src/b.ts"] });
    expect(session.changedFiles).toEqual(["src/b.ts"]);
    expect(session.changedFileChanges).toEqual([{ path: "src/b.ts", status: "modified" }]);
    expect(session.changedFilesProvenance).toEqual([{ path: "src/b.ts", sources: ["agent"] }]);
  });

  it("stores what the completion sends, including an empty list", () => {
    const sent = rewrite({
      agentModel: "other-model",
      externalSessionId: "other-external",
      changedFileChanges: [{ path: "src/b.ts", status: "deleted" }],
      changedFilesProvenance: [{ path: "src/b.ts", sources: ["agent"] }],
    });
    expect(sent.changedFileChanges).toEqual([{ path: "src/b.ts", status: "deleted" }]);
    expect(sent.changedFilesProvenance[0]).toEqual({ path: "src/a.ts", sources: ["agent"] });
    expect(sent.agentModel).toBe("other-model");
    expect(sent.externalSessionId).toBe("other-external");

    const emptied = rewrite({ changedFileChanges: [], changedFilesProvenance: [] });
    expect(emptied.changedFileChanges).toEqual([]);
    expect(emptied.changedFilesProvenance[0]).toEqual({ path: "src/a.ts", sources: ["agent"] });
  });

  it("lets what the server observes now win over the stored state", () => {
    const session = rewrite({}, CLIENT, { path: "src/a.ts", status: "modified" });
    expect(session.changedFileChanges).toEqual([
      { path: "src/a.ts", status: "modified" },
      { path: "src/b.ts", status: "modified" },
      RENAMED,
    ]);
  });

  it("leaves only an added file where this completion settles the old path of a kept rename", () => {
    const session = rewrite({ changedFiles: ["src/a.ts", "src/b.ts", "src/new.ts", "src/old.ts"] }, CLIENT, {
      path: "src/old.ts",
      status: "added",
    });
    expect(session.changedFileChanges).toEqual([
      { path: "src/old.ts", status: "added" },
      { path: "src/a.ts", status: "added" },
      { path: "src/b.ts", status: "modified" },
      { path: "src/new.ts", status: "added" },
    ]);
  });

  it("drops the kept state of a path this completion settles as a rename's old path", () => {
    const moved = { path: "src/c.ts", status: "renamed", previousPath: "src/new.ts" } as const;
    const session = rewrite({ changedFiles: ["src/a.ts", "src/new.ts", "src/c.ts"] }, CLIENT, moved);
    expect(session.changedFileChanges).toEqual([moved, { path: "src/a.ts", status: "added" }]);
  });

  it("keeps no state for a file the completion declares as changed before the work", () => {
    const session = rewrite({ baselineChangedFiles: ["src/a.ts", "src/old.ts"] });
    expect(session.changedFiles).toEqual(["src/b.ts", "src/new.ts"]);
    expect(session.changedFileChanges).toEqual([
      { path: "src/b.ts", status: "modified" },
      { path: "src/new.ts", status: "added" },
    ]);
  });

  it("does not give another client the model the first one reported", () => {
    const session = rewrite({}, { agentClient: "other-client" });
    expect(session.agentClient).toBe("other-client");
    expect(session.agentModel).toBeUndefined();
  });

  it("keeps the client when the completion reports none", () => {
    const session = rewrite({}, {});
    expect(session.agentClient).toBe("fiction-client");
    expect(session.agentModel).toBe("fiction-model");
  });
});

/** Saves a Session with START's files, then replaces its list with what `sent` adds. */
function replace(sent: Sent) {
  const { store, project } = fixture();
  const owner = project("demo");
  const saved = store.finalizeSession({
    projectRoot: owner.root,
    idempotencyKey: "key",
    title: "Fictional work",
    summary: "Fictional summary.",
    verification: { status: "passed" },
    changedFiles: START.changedFiles!,
    changedFilesProvenance: START.changedFilesProvenance,
    changedFileChanges: START.changedFileChanges,
  });
  if (saved.outcome !== "finalized") throw new Error("Expected finalized.");
  const updated = store.updateSessionMetadata({
    sessionId: saved.session.id,
    changedFiles: ["src/a.ts"],
    ...sent,
  } as Parameters<typeof store.updateSessionMetadata>[0]);
  if (updated.outcome !== "updated") throw new Error(`Expected updated, received ${updated.outcome}.`);
  return updated.session;
}

describe("replacing the file list of a saved Session", () => {
  it("keeps the sources of the files still listed", () => {
    expect(replace({}).changedFilesProvenance).toEqual([
      { path: "src/a.ts", sources: ["git"], references: ["Fictional commit"] },
    ]);
  });

  it("stores the sources the call sends over the stored ones", () => {
    const session = replace({ changedFilesProvenance: [{ path: "src/a.ts", sources: ["handoff"] }] });
    expect(session.changedFilesProvenance).toEqual([{ path: "src/a.ts", sources: ["handoff"] }]);
  });

  it("lists the old path of a kept rename again", () => {
    const session = replace({ changedFiles: ["src/new.ts"] });
    expect(session.changedFiles).toEqual(["src/new.ts", "src/old.ts"]);
    expect(session.changedFileChanges).toEqual([RENAMED]);
  });
});
