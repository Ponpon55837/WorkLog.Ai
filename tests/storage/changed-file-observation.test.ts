import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { FinalizeSessionInput } from "../../packages/core/src/index.js";
import type { GitObservedChanges } from "../../packages/storage/src/git-change-observation.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { observedChanges, observedHead, readFor, seenFor } from "../helpers/git-scope.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) {
    store.close();
  }
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function setup(tracked = true, repository = true) {
  const root = makeTemporaryDirectory("work-intelligence-observed-changes-");
  tempDirs.push(root);
  // Git is asked only in a checkout (#706 A3 r3): a project folder that is none has no plan.
  if (repository) {
    execFileSync("git", ["-C", root, "init", "-q"], {
      env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
    });
  }
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const project = store.addProject("Observed changes", root);
  if (tracked) store.updateProject(project.id, { status: "tracked" });
  let counter = 0;
  const request = (overrides: Partial<FinalizeSessionInput> = {}): FinalizeSessionInput => {
    counter += 1;
    return {
      projectRoot: root,
      idempotencyKey: `observed-changes-${counter}`,
      title: `Session ${counter}`,
      summary: `Observed changes ${counter} summary.`,
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: ["src/a.ts", "src/b.ts", "src/c.ts"],
      verification: { status: "not_run" },
      ...overrides,
    };
  };
  const finalize = (input: FinalizeSessionInput, observed?: Pick<GitObservedChanges, "base" | "changes">) => {
    const result = store.finalizeSession(
      input,
      observed ? { observedChangedFileChanges: readFor(store, root, observedChanges(observed)) } : {},
    );
    if (result.outcome !== "finalized") throw new Error("Expected finalize");
    return result;
  };
  /** A HEAD that was read for the project as its row is now. */
  const headSeen = (commit: string, checkout?: string) => seenFor(store, root, observedHead(commit, checkout));
  return { store, root, request, finalize, headSeen };
}

/** A start is the HEAD of a checkout: the folder is one (a repository with one checkout), as a real work folder is. */
function setupCheckout() {
  const made = setup();
  execFileSync("git", ["-C", made.root, "init", "-q"], {
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  });
  return made;
}

describe("server-observed changed file changes", () => {
  it("fills statuses only for paths the Agent gave none for, and notes it", () => {
    const { store, request, finalize } = setup();
    const observed: Pick<GitObservedChanges, "base" | "changes"> = {
      base: "c".repeat(40),
      changes: [
        { path: "src/a.ts", status: "added" },
        { path: "src/b.ts", status: "deleted" },
        { path: "src/outside.ts", status: "added" },
      ],
    };

    const result = finalize(request({ changedFileChanges: [{ path: "src/b.ts", status: "modified" }] }), observed);

    expect(result.session.changedFileChanges).toEqual([
      { path: "src/b.ts", status: "modified" },
      { path: "src/a.ts", status: "added" },
    ]);
    expect(result.changedFileChangesSource).toEqual({ serverObservedGit: 1 });
    expect(result.changedFileChangesFollowUp).toMatchObject({
      required: true,
      sessionId: result.session.id,
      missingPaths: ["src/c.ts"],
      missingCount: 1,
    });
    const note = store
      .getSessionDetail(result.session.id)
      ?.events.find((event) => event.details?.field === "changedFileChanges");
    expect(note).toMatchObject({
      type: "note",
      details: { field: "changedFileChanges", source: "server_observed_git", base: observed.base, paths: ["src/a.ts"] },
    });
    expect(note?.summary).toBe("變更狀態取自 MCP 伺服器觀察 Git（相對於 cccccccccccc）：1 個路徑（Agent 未回報）。");
  });

  it("adds a rename's previousPath to the changed files and never overrides a covering rename", () => {
    const { finalize, request } = setup();
    const result = finalize(request({ changedFiles: ["src/new.ts"] }), {
      base: "HEAD",
      changes: [{ path: "src/new.ts", status: "renamed", previousPath: "src/old.ts" }],
    });
    expect(result.session.changedFiles).toEqual(["src/new.ts", "src/old.ts"]);
    expect(result.session.changedFileChanges).toEqual([
      { path: "src/new.ts", status: "renamed", previousPath: "src/old.ts" },
    ]);
    expect(result.changedFileChangesFollowUp).toBeUndefined();

    const covered = finalize(
      request({
        changedFiles: ["src/x.ts"],
        changedFileChanges: [{ path: "src/y.ts", status: "renamed", previousPath: "src/x.ts" }],
      }),
      { base: "HEAD", changes: [{ path: "src/x.ts", status: "deleted" }] },
    );
    expect(covered.changedFileChangesSource).toBeUndefined();
    expect(covered.session.changedFileChanges).toEqual([
      { path: "src/y.ts", status: "renamed", previousPath: "src/x.ts" },
    ]);
  });

  it("ignores baseline paths and malformed observed paths", () => {
    const { finalize, request } = setup();
    const result = finalize(request({ baselineChangedFiles: ["src/a.ts"] }), {
      base: "HEAD",
      changes: [
        { path: "src/a.ts", status: "modified" },
        { path: "../escape.ts", status: "added" },
        { path: "src/b.ts", status: "added" },
      ],
    });
    expect(result.session.changedFiles).toEqual(["src/b.ts", "src/c.ts"]);
    expect(result.session.changedFileChanges).toEqual([]);

    const clean = finalize(request({ baselineChangedFiles: ["src/a.ts"] }), {
      base: "HEAD",
      changes: [{ path: "src/b.ts", status: "added" }],
    });
    expect(clean.session.changedFileChanges).toEqual([{ path: "src/b.ts", status: "added" }]);
  });

  it("lists at most 20 missing paths and the full count", () => {
    const { finalize, request } = setup();
    const changedFiles = Array.from({ length: 25 }, (_, index) => `src/file-${index}.ts`);
    const result = finalize(request({ changedFiles }));
    expect(result.changedFileChangesFollowUp?.missingPaths).toEqual(changedFiles.slice(0, 20));
    expect(result.changedFileChangesFollowUp?.missingCount).toBe(25);
    expect(result.changedFileChangesSource).toBeUndefined();
  });

  it("has no follow-up when every path has a status or no files changed", () => {
    const { finalize, request } = setup();
    expect(finalize(request({ changedFiles: [] })).changedFileChangesFollowUp).toBeUndefined();
    const all = finalize(
      request({
        changedFileChanges: ["a", "b", "c"].map((name) => ({ path: `src/${name}.ts`, status: "modified" as const })),
      }),
    );
    expect(all.changedFileChangesFollowUp).toBeUndefined();
  });
});

describe("prepareChangedFileObservation", () => {
  it("plans only the paths without a supplied status, minus the baseline", () => {
    const { store, request, headSeen } = setup();
    const plan = store.prepareChangedFileObservation(
      request({
        changedFileChanges: [{ path: "src/a.ts", status: "added" }],
        baselineChangedFiles: ["src/c.ts"],
        changedFilesProvenance: [{ path: "src/d.ts", sources: ["git"] }],
      }),
      { base: headSeen("d".repeat(40)) },
    );
    expect(plan).toMatchObject({ paths: ["src/b.ts", "src/d.ts"], baseCommit: "d".repeat(40) });
    expect(store.prepareChangedFileObservation(request(), { base: headSeen("not-a-sha") })?.baseCommit).toBeUndefined();
  });

  it("takes the remembered start only while the project's row says what it said when that start was read (#706 A4)", () => {
    const { store, root, request, headSeen } = setup();
    const base = headSeen("d".repeat(40));
    const planned = (remembered: typeof base) =>
      store.prepareChangedFileObservation(request(), { base: remembered })?.baseCommit;
    expect(planned(base)).toBe("d".repeat(40));
    expect(planned({ ...base, stamp: undefined })).toBeUndefined();
    const { id } = store.getProjectByRootPath(root)!;
    (store as unknown as { db: DatabaseSync }).db
      .prepare("UPDATE projects SET follow_worktrees = 1 - follow_worktrees WHERE id = ?")
      .run(id);
    expect(planned(base)).toBeUndefined();
    expect(planned(headSeen("d".repeat(40)))).toBe("d".repeat(40));
  });

  it("plans nothing for backfills, untracked projects, no paths, covered paths, or invalid paths", () => {
    const { store, request } = setup();
    expect(store.prepareChangedFileObservation(request({ completedAt: "2020-01-01T00:00:00.000Z" }))).toBeUndefined();
    expect(store.prepareChangedFileObservation(request({ changedFiles: [] }))).toBeUndefined();
    expect(
      store.prepareChangedFileObservation(
        request({ changedFiles: ["src/a.ts"], changedFileChanges: [{ path: "src/a.ts", status: "modified" }] }),
      ),
    ).toBeUndefined();
    expect(store.prepareChangedFileObservation(request({ changedFiles: ["../outside.ts"] }))).toBeUndefined();

    const untracked = setup(false);
    expect(untracked.store.prepareChangedFileObservation(untracked.request())).toBeUndefined();
  });

  it("plans nothing in a folder that is not a checkout, or one whose census could not be read (ruling-706-monorepo, M-2)", () => {
    const plain = setup(true, false);
    expect(plain.store.prepareChangedFileObservation(plain.request())).toBeUndefined();
    const unreadable = setup();
    rmSync(join(unreadable.root, ".git", "config"));
    expect(unreadable.store.prepareChangedFileObservation(unreadable.request())).toBeUndefined();
  });

  it("plans nothing for a duplicate retry, which adds no second note", () => {
    const { store, request, finalize } = setup();
    const input = request();
    const observed: Pick<GitObservedChanges, "base" | "changes"> = {
      base: "HEAD",
      changes: [{ path: "src/a.ts", status: "added" }],
    };
    const first = finalize(input, observed);
    expect(store.prepareChangedFileObservation(input)).toBeUndefined();

    const retry = finalize(input, observed);
    expect(retry.duplicate).toBe(true);
    expect(retry.changedFileChangesFollowUp?.missingCount).toBe(2);
    const notes = store
      .getSessionDetail(first.session.id)
      ?.events.filter((event) => event.details?.field === "changedFileChanges");
    expect(notes).toHaveLength(1);
  });
});

describe("start record segment base", () => {
  const claimed = { commit: "A".repeat(40), observedAt: "2030-01-01T10:00:00.000Z" };
  const claim = (headSeen: ReturnType<typeof setup>["headSeen"]) => ({
    head: headSeen(claimed.commit),
    observedAt: claimed.observedAt,
  });
  const startRecord = (request: ReturnType<typeof setup>["request"], overrides: Partial<FinalizeSessionInput> = {}) =>
    request({ changedFiles: [], verification: { status: "in_progress" }, ...overrides });

  function segmentBaseEvents(store: WorkIntelligenceStore, sessionId: string) {
    return (store.getSessionDetail(sessionId)?.events ?? []).filter((event) => event.details?.field === "segmentBase");
  }

  it("stores the claimed head commit once, on the first write of the key", () => {
    const { store, request, headSeen } = setupCheckout();
    const input = startRecord(request);
    const first = store.finalizeSession(input, { segmentBase: claim(headSeen) });
    if (first.outcome !== "finalized") throw new Error("Expected finalize");

    store.finalizeSession(input, {
      segmentBase: { head: headSeen("b".repeat(40)), observedAt: "2030-01-01T11:00:00.000Z" },
    });
    store.finalizeSession(
      { ...input, summary: "A rewritten start summary." },
      { segmentBase: { head: headSeen("c".repeat(40)), observedAt: "2030-01-01T12:00:00.000Z" } },
    );

    const [note] = segmentBaseEvents(store, first.session.id);
    expect(segmentBaseEvents(store, first.session.id)).toHaveLength(1);
    expect(note?.details).toMatchObject({ source: "server_observed_git", headCommit: claimed.commit });
    expect(note?.occurredAt).toBe(claimed.observedAt);
  });

  it("keeps the checkout and the commit of one observation: a start observed in another checkout is no base here (#706 A3 r5 L-1)", () => {
    const { store, request, headSeen } = setupCheckout();
    const elsewhere = { head: headSeen("e".repeat(40), "linked:other"), observedAt: claimed.observedAt };
    const wrong = store.finalizeSession(startRecord(request), { segmentBase: elsewhere });
    const right = store.finalizeSession(startRecord(request), {
      segmentBase: { head: headSeen("e".repeat(40), "main"), observedAt: claimed.observedAt },
    });
    if (wrong.outcome !== "finalized" || right.outcome !== "finalized") throw new Error("Expected finalize");

    // The label of the request (`main`) is not the label the commit was seen in (`linked:other`): no base at all.
    expect(segmentBaseEvents(store, wrong.session.id)).toHaveLength(0);
    // Same checkout: `ref` is the label of the observation, with its commit.
    expect(segmentBaseEvents(store, right.session.id)[0]?.details).toMatchObject({
      headCommit: "e".repeat(40),
      ref: "main",
    });
  });

  it("ignores a claim that is not a commit, and a claim on a completion", () => {
    const { store, request, headSeen } = setupCheckout();
    const invalid = store.finalizeSession(startRecord(request), {
      segmentBase: { head: headSeen("not-a-sha"), observedAt: claimed.observedAt },
    });
    const completed = store.finalizeSession(request(), { segmentBase: claim(headSeen) });
    if (invalid.outcome !== "finalized" || completed.outcome !== "finalized") throw new Error("Expected finalize");

    expect(segmentBaseEvents(store, invalid.session.id)).toHaveLength(0);
    expect(segmentBaseEvents(store, completed.session.id)).toHaveLength(0);
  });

  it("plans the completion against the claimed head commit, falling back to the supplied one", () => {
    const { store, request, headSeen } = setupCheckout();
    const input = startRecord(request);
    store.finalizeSession(input, { segmentBase: claim(headSeen) });
    const legacy = startRecord(request);
    store.finalizeSession(legacy);
    const completion = (key: string) => request({ idempotencyKey: key, changedFiles: ["src/a.ts"] });

    expect(
      store.prepareChangedFileObservation(completion(input.idempotencyKey), { base: headSeen("d".repeat(40)) })
        ?.baseCommit,
    ).toBe("a".repeat(40));
    expect(
      store.prepareChangedFileObservation(completion(legacy.idempotencyKey), { base: headSeen("d".repeat(40)) })
        ?.baseCommit,
    ).toBe("d".repeat(40));
    expect(
      store.prepareChangedFileObservation(completion("never-started"), { base: headSeen("d".repeat(40)) })?.baseCommit,
    ).toBe("d".repeat(40));
  });

  it("removes the claim when the start record completes, by finalize or by a metadata update", () => {
    const { store, request, headSeen } = setupCheckout();
    const byFinalize = startRecord(request);
    const first = store.finalizeSession(byFinalize, { segmentBase: claim(headSeen) });
    const second = store.finalizeSession(startRecord(request), { segmentBase: claim(headSeen) });
    if (first.outcome !== "finalized" || second.outcome !== "finalized") throw new Error("Expected finalize");

    store.finalizeSession({ ...byFinalize, verification: { status: "passed" } });
    store.updateSessionMetadata({ sessionId: second.session.id, verification: { status: "passed" } });

    expect(segmentBaseEvents(store, first.session.id)).toHaveLength(0);
    expect(segmentBaseEvents(store, second.session.id)).toHaveLength(0);
  });
});

describe("observeHeadAt", () => {
  it("reads nothing for an untracked project", () => {
    const { store, root } = setup(false);
    expect(store.observeHeadAt(root)?.commitSha).toBeUndefined();
  });

  it("returns undefined for a tracked project that is not a repository", () => {
    const { store, root } = setup(true, false);
    expect(store.observeHeadAt(root)?.commitSha).toBeUndefined();
  });
});

describe("updating changed file changes", () => {
  it("lets a merge correct an observed status without leaving two entries", () => {
    const { store, finalize, request } = setupCheckout();
    const created = finalize(request({ changedFiles: ["src/a.ts", "src/b.ts"] }), {
      base: "HEAD",
      changes: [
        { path: "src/a.ts", status: "added" },
        { path: "src/b.ts", status: "modified" },
      ],
    });

    const updated = store.updateSessionMetadata({
      sessionId: created.session.id,
      changedFilesMode: "merge",
      changedFileChanges: [{ path: "src/a.ts", status: "modified" }],
    });

    expect(updated.outcome).toBe("updated");
    if (updated.outcome !== "updated") return;
    expect(updated.session.changedFileChanges).toEqual([
      { path: "src/a.ts", status: "modified" },
      { path: "src/b.ts", status: "modified" },
    ]);
    expect(updated.changedFileChangesFollowUp).toBeUndefined();
  });

  it("reports the remaining missing paths only when the update touched changed files", () => {
    const { store, finalize, request } = setupCheckout();
    const created = finalize(request());

    const touched = store.updateSessionMetadata({
      sessionId: created.session.id,
      changedFilesMode: "merge",
      changedFileChanges: [{ path: "src/a.ts", status: "added" }],
    });
    expect(touched.outcome === "updated" && touched.changedFileChangesFollowUp).toMatchObject({
      missingPaths: ["src/b.ts", "src/c.ts"],
      missingCount: 2,
    });

    const timeOnly = store.updateSessionMetadata({ sessionId: created.session.id, changedFilesMode: "merge" });
    expect(timeOnly.outcome === "updated" && timeOnly.changedFileChangesFollowUp).toBeFalsy();
  });

  it("confirms that a Session changed no file only where the list was sent whole, or was confirmed before", () => {
    const { store, request, finalize } = setup();
    const confirmed = (id: string) =>
      store.databaseHandle.prepare("SELECT changed_files_confirmed AS flag FROM sessions WHERE id = ?").get(id)!.flag;
    const { id } = finalize(request({ changedFiles: undefined })).session;
    expect(confirmed(id)).toBe(0);
    store.updateSessionMetadata({ sessionId: id, changedFiles: [], changedFilesMode: "merge" });
    store.updateSessionMetadata({ sessionId: id, changedFilesProvenance: [] });
    expect(confirmed(id)).toBe(0);
    store.updateSessionMetadata({ sessionId: id, changedFiles: [] });
    expect(confirmed(id)).toBe(1);
    store.updateSessionMetadata({ sessionId: id, changedFiles: [], changedFilesMode: "merge" });
    expect(confirmed(id)).toBe(1);
  });

  it("drops stored changes for paths a replace no longer lists", () => {
    const { store, finalize, request } = setupCheckout();
    const created = finalize(
      request({
        changedFileChanges: [
          { path: "src/a.ts", status: "added" },
          { path: "src/b.ts", status: "deleted" },
        ],
      }),
    );

    const replaced = store.updateSessionMetadata({
      sessionId: created.session.id,
      changedFiles: ["src/a.ts", "src/c.ts"],
      changedFilesMode: "replace",
    });

    expect(replaced.outcome === "updated" && replaced.session.changedFileChanges).toEqual([
      { path: "src/a.ts", status: "added" },
    ]);
  });

  it("lets an incoming rename settle the stored entry for its old path", () => {
    const { store, finalize, request } = setupCheckout();
    const created = finalize(
      request({
        changedFiles: ["src/old.ts", "src/other.ts"],
        changedFileChanges: [
          { path: "src/old.ts", status: "deleted" },
          { path: "src/other.ts", status: "modified" },
        ],
      }),
    );

    const updated = store.updateSessionMetadata({
      sessionId: created.session.id,
      changedFilesMode: "merge",
      changedFileChanges: [{ path: "src/new.ts", status: "renamed", previousPath: "src/old.ts" }],
    });

    expect(updated.outcome === "updated" && updated.session.changedFileChanges).toEqual([
      { path: "src/other.ts", status: "modified" },
      { path: "src/new.ts", status: "renamed", previousPath: "src/old.ts" },
    ]);
  });
});
