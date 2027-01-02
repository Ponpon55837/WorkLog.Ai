import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FinalizeSessionInput } from "../../packages/core/src/index.js";
import {
  captureBaselineFingerprint,
  type CapturedFingerprint,
} from "../../packages/storage/src/baseline-fingerprint.js";
import { sanitizeBaselineFingerprint } from "../../packages/storage/src/baseline-reattribution.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { fingerprintPlan, scopeOf } from "../helpers/git-scope.js";
import { gitSpawn } from "../helpers/git-spawn.js";
import { builtBeforeReads } from "../helpers/build-projections.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

vi.mock("node:child_process", async (importOriginal) =>
  (await import("../helpers/git-spawn.js")).withGitSpawn(await importOriginal()),
);

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  gitSpawn.reset();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=Fictional", "-c", "user.email=fictional@example.invalid", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

function write(root: string, path: string, content: string): void {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), content);
}

function setup() {
  const root = makeTemporaryDirectory("work-intelligence-baseline-");
  tempDirs.push(root);
  git(root, "init", "-q");
  git(root, "config", "commit.gpgsign", "false");
  for (const name of ["a", "b", "c"]) write(root, `src/${name}.ts`, `export const ${name} = 0;\n`);
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "initial");
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  stores.push(store);
  const project = store.addProject("Baseline project", root);
  store.updateProject(project.id, { status: "tracked" });
  let counter = 0;
  const request = (overrides: Partial<FinalizeSessionInput> = {}): FinalizeSessionInput => {
    counter += 1;
    return {
      projectRoot: root,
      idempotencyKey: `baseline-${counter}`,
      title: `Session ${counter}`,
      summary: `Baseline session ${counter} summary.`,
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "not_run" },
      ...overrides,
    };
  };
  const fingerprint = async (input: FinalizeSessionInput): Promise<CapturedFingerprint | undefined> => {
    const plan = store.prepareBaselineFingerprint(input);
    return plan ? captureBaselineFingerprint(plan) : undefined;
  };
  const finalize = async (input: FinalizeSessionInput, baselineFingerprint?: CapturedFingerprint) => {
    const result = store.finalizeSession(input, baselineFingerprint ? { baselineFingerprint } : {});
    if (result.outcome !== "finalized") throw new Error("Expected finalize");
    return result;
  };
  const start = async (baseline: string[], overrides: Partial<FinalizeSessionInput> = {}) => {
    const input = request({
      verification: { status: "in_progress" },
      baselineChangedFiles: baseline,
      ...overrides,
    });
    await finalize(input, await fingerprint(input));
    return input;
  };
  const complete = async (startInput: FinalizeSessionInput, overrides: Partial<FinalizeSessionInput> = {}) => {
    const input = {
      ...startInput,
      verification: { status: "passed" as const },
      ...overrides,
    };
    return finalize(input, await fingerprint(input));
  };
  const events = (sessionId: string) => store.getSessionDetail(sessionId)?.events ?? [];
  return { store, root, request, fingerprint, finalize, start, complete, events };
}

function dirtyBaseline(root: string): void {
  write(root, "src/a.ts", "export const a = 1;\n");
  write(root, "src/b.ts", "export const b = 1;\n");
}

describe("baseline paths re-edited during the work", () => {
  it("stores a rename from a re-edited baseline path as an added file", async () => {
    const { root, start, complete } = setup();
    dirtyBaseline(root);
    const startInput = await start(["src/a.ts"]);
    write(root, "src/a.ts", "export const a = 2;\n");

    const result = await complete(startInput, {
      changedFiles: ["src/a.ts", "src/new.ts"],
      changedFileChanges: [{ path: "src/new.ts", status: "renamed", previousPath: "src/a.ts" }],
      baselineReEditedFiles: ["src/a.ts"],
    });

    expect(result.session.changedFileChanges).toEqual([
      { path: "src/new.ts", status: "added" },
      { path: "src/a.ts", status: "modified" },
    ]);
  });

  it("keeps A with evidence, never B, and C as before", async () => {
    const { root, start, complete, events, store } = setup();
    dirtyBaseline(root);
    const startInput = await start(["src/a.ts", "src/b.ts"]);
    write(root, "src/a.ts", "export const a = 2;\n");
    write(root, "src/c.ts", "export const c = 1;\n");

    const result = await complete(startInput, {
      changedFiles: ["src/a.ts", "src/b.ts", "src/c.ts"],
      changedFileChanges: [{ path: "src/c.ts", status: "modified" }],
      baselineReEditedFiles: ["src/a.ts"],
    });

    expect(result.session.changedFiles).toEqual(["src/a.ts", "src/c.ts"]);
    expect(result.session.changedFilesProvenance).toEqual([
      { path: "src/a.ts", sources: ["agent"] },
      { path: "src/c.ts", sources: ["agent"] },
    ]);
    expect(result.session.changedFileChanges).toEqual([
      { path: "src/c.ts", status: "modified" },
      { path: "src/a.ts", status: "modified" },
    ]);
    expect(result.baselineChangedFiles).toEqual({ excluded: 1, reattributed: 1 });
    const baselineNotes = events(result.session.id).filter((event) => event.details?.field === "baselineChangedFiles");
    expect(baselineNotes).toHaveLength(1);
    expect(baselineNotes[0]).toMatchObject({
      type: "note",
      details: {
        field: "baselineChangedFiles",
        source: "server_observed_git",
        reattributed: [{ path: "src/a.ts", slots: "worktree" }],
        excludedCount: 1,
      },
    });

    const history = store.getFileHistory({ projectRoot: root, paths: ["src/a.ts", "src/b.ts", "src/c.ts"] });
    if (history.outcome !== "file_history") throw new Error("Expected file_history");
    const sessionsByPath = Object.fromEntries(history.files.map((file) => [file.path, file.totals.sessions]));
    expect(sessionsByPath).toEqual({ "src/a.ts": 1, "src/b.ts": 0, "src/c.ts": 1 });
  });

  it("matches the old result for a path-only caller", async () => {
    const { root, start, complete, events } = setup();
    dirtyBaseline(root);
    const startInput = await start(["src/a.ts", "src/b.ts"]);
    write(root, "src/a.ts", "export const a = 2;\n");
    write(root, "src/c.ts", "export const c = 1;\n");

    const result = await complete(startInput, { changedFiles: ["src/a.ts", "src/b.ts", "src/c.ts"] });

    expect(result.session.changedFiles).toEqual(["src/c.ts"]);
    expect(result.baselineChangedFiles).toEqual({ excluded: 2, reattributed: 0 });
    expect(
      events(result.session.id)
        // The start says once where the work began (`startSource`), as the server observed it.
        .filter((event) => event.details?.field !== "startedAt" && event.details?.field !== "startSource")
        .map((event) => event.type),
    ).toEqual(["finalized"]);
  });

  it("counts a staged-only change and keeps the status of a deleted file", async () => {
    const { root, start, complete } = setup();
    dirtyBaseline(root);
    const startInput = await start(["src/a.ts", "src/b.ts"]);
    git(root, "add", "src/a.ts");
    unlinkSync(join(root, "src/b.ts"));

    const result = await complete(startInput, {
      changedFiles: ["src/a.ts", "src/b.ts"],
      baselineReEditedFiles: ["src/a.ts", "src/b.ts"],
    });

    expect(result.session.changedFileChanges).toEqual([
      { path: "src/a.ts", status: "modified" },
      { path: "src/b.ts", status: "deleted" },
    ]);
    expect(result.baselineChangedFiles).toEqual({ excluded: 0, reattributed: 2 });
  });

  it("treats a dirty file reverted to HEAD as modified", async () => {
    const { root, start, complete, events } = setup();
    dirtyBaseline(root);
    const startInput = await start(["src/a.ts", "src/b.ts"]);
    git(root, "checkout", "--", "src/a.ts");

    const result = await complete(startInput, {
      changedFiles: ["src/a.ts"],
      baselineReEditedFiles: ["src/a.ts"],
    });

    expect(result.session.changedFileChanges).toEqual([{ path: "src/a.ts", status: "modified" }]);
    expect(
      events(result.session.id).find((event) => event.details?.field === "baselineChangedFiles")?.details,
    ).toMatchObject({
      reattributed: [{ path: "src/a.ts", slots: "worktree" }],
    });
  });

  it("derives added for an untracked baseline file created during the work and honors the agent's own status", async () => {
    const { root, start, complete } = setup();
    write(root, "src/new.ts", "export const fresh = 1;\n");
    write(root, "src/d.ts", "export const d = 1;\n");
    git(root, "add", "src/d.ts");
    const startInput = await start(["src/new.ts", "src/d.ts", "src/missing.ts"]);
    write(root, "src/new.ts", "export const fresh = 2;\n");
    write(root, "src/missing.ts", "export const missing = 1;\n");
    write(root, "src/d.ts", "export const d = 2;\n");

    const result = await complete(startInput, {
      baselineReEditedFiles: ["src/new.ts", "src/missing.ts", "src/d.ts"],
      changedFileChanges: [{ path: "src/d.ts", status: "added" }],
    });

    expect(result.session.changedFiles.sort()).toEqual(["src/d.ts", "src/missing.ts", "src/new.ts"]);
    expect(result.session.changedFileChanges).toEqual(
      expect.arrayContaining([
        { path: "src/d.ts", status: "added" },
        { path: "src/new.ts", status: "modified" },
        { path: "src/missing.ts", status: "added" },
      ]),
    );
  });

  it("keeps a rename onto a claimed path as modified and a rename away from a baseline path as added", async () => {
    const { root, start, complete } = setup();
    dirtyBaseline(root);
    const startInput = await start(["src/a.ts", "src/b.ts"]);
    write(root, "src/a.ts", "export const a = 3;\n");

    const result = await complete(startInput, {
      changedFiles: ["src/a.ts", "src/b2.ts"],
      baselineReEditedFiles: ["src/a.ts"],
      changedFileChanges: [
        { path: "src/a.ts", status: "renamed", previousPath: "src/x.ts" },
        { path: "src/b2.ts", status: "renamed", previousPath: "src/b.ts" },
      ],
    });

    expect(result.session.changedFileChanges).toEqual([
      { path: "src/a.ts", status: "modified" },
      { path: "src/b2.ts", status: "added" },
    ]);
    expect(result.session.changedFiles).toEqual(["src/a.ts", "src/b2.ts", "src/x.ts"]);
  });

  it("excludes paths that changed but were not claimed, and claimed paths that did not change", async () => {
    const { root, start, complete } = setup();
    dirtyBaseline(root);
    const startInput = await start(["src/a.ts", "src/b.ts"]);
    write(root, "src/a.ts", "export const a = 2;\n");

    const unclaimed = await complete(startInput, { changedFiles: ["src/a.ts", "src/b.ts"] });
    expect(unclaimed.session.changedFiles).toEqual([]);

    const unchangedStart = await start(["src/a.ts", "src/b.ts"]);
    const unchanged = await complete(unchangedStart, {
      changedFiles: ["src/b.ts"],
      baselineReEditedFiles: ["src/b.ts"],
    });
    expect(unchanged.session.changedFiles).toEqual([]);
    expect(unchanged.baselineChangedFiles).toEqual({ excluded: 2, reattributed: 0 });
  });

  it("ignores a claim outside the baseline", async () => {
    const { root, start, complete } = setup();
    dirtyBaseline(root);
    const startInput = await start(["src/b.ts"]);
    write(root, "src/a.ts", "export const a = 2;\n");

    const result = await complete(startInput, {
      changedFiles: ["src/a.ts"],
      baselineReEditedFiles: ["src/a.ts"],
    });

    expect(result.session.changedFiles).toEqual(["src/a.ts"]);
    expect(result.baselineChangedFiles).toEqual({ excluded: 1, reattributed: 0 });
  });

  it("excludes when there is no start record or no fingerprint to compare", async () => {
    const { root, request, finalize, fingerprint, start } = setup();
    dirtyBaseline(root);
    write(root, "src/a.ts", "export const a = 2;\n");

    const direct = request({
      changedFiles: ["src/a.ts"],
      baselineChangedFiles: ["src/a.ts"],
      baselineReEditedFiles: ["src/a.ts"],
    });
    expect(await fingerprint(direct)).toBeUndefined();
    expect((await finalize(direct)).session.changedFiles).toEqual([]);

    const noFingerprintStart = request({
      verification: { status: "in_progress" },
      baselineChangedFiles: ["src/a.ts"],
    });
    await finalize(noFingerprintStart);
    const input = {
      ...noFingerprintStart,
      verification: { status: "passed" as const },
      changedFiles: ["src/a.ts"],
      baselineReEditedFiles: ["src/a.ts"],
    };
    expect(await fingerprint(input)).toBeUndefined();
    expect((await finalize(input)).session.changedFiles).toEqual([]);

    const proper = await start(["src/a.ts"]);
    write(root, "src/a.ts", "export const a = 3;\n");
    const withoutCurrent = await finalize({
      ...proper,
      verification: { status: "passed" },
      changedFiles: ["src/a.ts"],
      baselineReEditedFiles: ["src/a.ts"],
    });
    expect(withoutCurrent.session.changedFiles).toEqual([]);
  });

  it("never fingerprints symlinks, folders, or backfills", async () => {
    const { root, fingerprint, request } = setup();
    write(root, "src/target.ts", "export const target = 1;\n");
    symlinkSync(join(root, "src/target.ts"), join(root, "src/link.ts"));
    const linkStart = request({
      verification: { status: "in_progress" },
      baselineChangedFiles: ["src/link.ts", "src"],
    });
    expect(await fingerprint(linkStart)).toBeUndefined();
    expect(
      await fingerprint(
        request({
          verification: { status: "in_progress" },
          baselineChangedFiles: ["src/a.ts"],
          completedAt: "2026-01-01T00:00:00.000Z",
        }),
      ),
    ).toBeUndefined();
  });

  it("detects an executable-bit change", async () => {
    const { root, start, complete } = setup();
    dirtyBaseline(root);
    const startInput = await start(["src/a.ts"]);
    chmodSync(join(root, "src/a.ts"), 0o755);

    const result = await complete(startInput, {
      changedFiles: ["src/a.ts"],
      baselineReEditedFiles: ["src/a.ts"],
    });

    expect(result.session.changedFiles).toEqual(process.platform === "win32" ? [] : ["src/a.ts"]);
  });

  it("does not attribute a path to a session of a different linked worktree", async () => {
    const { root, start, fingerprint, finalize } = setup();
    const linked = `${root}-linked`;
    tempDirs.push(linked);
    git(root, "worktree", "add", "-q", linked, "-b", "linked-branch");
    dirtyBaseline(root);
    const startInput = await start(["src/a.ts"]);
    write(linked, "src/a.ts", "export const a = 99;\n");
    const linkedCurrent = await captureBaselineFingerprint(fingerprintPlan(scopeOf(linked), ["src/a.ts"]));
    expect(linkedCurrent).toBeDefined();

    const completion = {
      ...startInput,
      verification: { status: "passed" as const },
      changedFiles: ["src/a.ts"],
      baselineReEditedFiles: ["src/a.ts"],
    };
    expect((await finalize(completion, linkedCurrent)).session.changedFiles).toEqual([]);
    expect(await fingerprint(completion)).toBeUndefined();
  });

  it("vetoes a path another overlapping session lists, and records it", async () => {
    const { root, request, start, complete, finalize, events } = setup();
    dirtyBaseline(root);
    const startInput = await start(["src/a.ts", "src/b.ts"]);
    await finalize(request({ changedFiles: ["src/a.ts"], verification: { status: "passed" } }));
    write(root, "src/a.ts", "export const a = 2;\n");
    write(root, "src/b.ts", "export const b = 2;\n");

    const result = await complete(startInput, {
      changedFiles: ["src/a.ts", "src/b.ts"],
      baselineReEditedFiles: ["src/a.ts", "src/b.ts"],
    });

    expect(result.session.changedFiles).toEqual(["src/b.ts"]);
    expect(result.baselineChangedFiles).toEqual({ excluded: 1, reattributed: 1 });
    expect(
      events(result.session.id).find((event) => event.details?.field === "baselineChangedFiles")?.details,
    ).toMatchObject({
      reattributed: [{ path: "src/b.ts", slots: "worktree" }],
      vetoed: [{ path: "src/a.ts", reason: "concurrent_session" }],
    });
  });

  it.each(['["src/a.ts"', '[7,"src/c.ts"]'])(
    "vetoes every path where nobody can read which files an overlapping session lists (%s)",
    async (list) => {
      const { root, store, request, start, complete, finalize, events } = setup();
      dirtyBaseline(root);
      const startInput = await start(["src/a.ts", "src/b.ts"]);
      const overlapping = request({ changedFiles: ["src/a.ts"], verification: { status: "passed" } });
      await finalize(overlapping);
      store.databaseHandle
        .prepare("UPDATE sessions SET changed_files_json = ? WHERE idempotency_key = ?")
        .run(list, overlapping.idempotencyKey);
      write(root, "src/a.ts", "export const a = 2;\n");
      write(root, "src/b.ts", "export const b = 2;\n");

      const claimed = ["src/a.ts", "src/b.ts"];
      const result = await complete(startInput, { changedFiles: claimed, baselineReEditedFiles: claimed });

      expect(result.session.changedFiles).toEqual([]);
      expect(
        events(result.session.id).find((event) => event.details?.field === "baselineChangedFiles")?.details,
      ).toMatchObject({ vetoed: claimed.map((path) => ({ path, reason: "concurrent_session" })) });
    },
  );

  // A start stored after its completion counts from the completion (`effectiveStart`), as everywhere else.
  it("vetoes a path a concurrent session lists even when its stored start is after its completion", async () => {
    const { root, store, request, start, complete, finalize } = setup();
    dirtyBaseline(root);
    const startInput = await start(["src/a.ts"]);
    const overlapping = request({ changedFiles: ["src/a.ts"], verification: { status: "passed" } });
    await finalize(overlapping);
    store.databaseHandle
      .prepare("UPDATE sessions SET started_at = '9000-01-01T00:00:00.000Z' WHERE idempotency_key = ?")
      .run(overlapping.idempotencyKey);
    write(root, "src/a.ts", "export const a = 2;\n");

    const result = await complete(startInput, { changedFiles: ["src/a.ts"], baselineReEditedFiles: ["src/a.ts"] });

    expect(result.session.changedFiles).toEqual([]);
  });

  it("does not veto a path a session of another checkout lists, but still vetoes one stored without a checkout", async () => {
    for (const [other, vetoed] of [
      ["linked:other", false],
      ["main", true],
      [null, true],
    ] as const) {
      const { root, store, request, start, complete, finalize } = setup();
      dirtyBaseline(root);
      const startInput = await start(["src/a.ts"]);
      const overlapping = request({ changedFiles: ["src/a.ts"], verification: { status: "passed" } });
      await finalize(overlapping);
      store.databaseHandle
        .prepare("UPDATE sessions SET checkout = ? WHERE idempotency_key = ?")
        .run(other, overlapping.idempotencyKey);
      write(root, "src/a.ts", "export const a = 2;\n");

      const result = await complete(startInput, { changedFiles: ["src/a.ts"], baselineReEditedFiles: ["src/a.ts"] });

      expect(result.session.changedFiles, String(other)).toEqual(vetoed ? [] : ["src/a.ts"]);
    }
  });

  it("does not veto when another session only has the path in its baseline or finished earlier", async () => {
    const { root, request, start, complete, finalize } = setup();
    dirtyBaseline(root);
    await finalize(
      request({
        changedFiles: ["src/a.ts"],
        completedAt: "2020-01-01T00:00:00.000Z",
        verification: { status: "passed" },
      }),
    );
    const startInput = await start(["src/a.ts"]);
    await finalize(
      request({ baselineChangedFiles: ["src/a.ts"], changedFiles: ["src/c.ts"], verification: { status: "passed" } }),
    );
    write(root, "src/a.ts", "export const a = 2;\n");

    const result = await complete(startInput, { changedFiles: ["src/a.ts"], baselineReEditedFiles: ["src/a.ts"] });

    expect(result.session.changedFiles).toEqual(["src/a.ts"]);
  });

  it("stores the start fingerprint once, keeps it across start rewrites, and removes it at completion", async () => {
    const { root, request, store, finalize, fingerprint, complete, events } = setup();
    dirtyBaseline(root);
    const first = request({ verification: { status: "in_progress" }, baselineChangedFiles: ["src/a.ts"] });
    const firstFingerprint = await fingerprint(first);
    const started = await finalize(first, firstFingerprint);
    const stored = () => events(started.session.id).filter((event) => event.details?.field === "baselineFingerprint");
    expect(stored()).toHaveLength(1);
    expect(stored()[0]?.summary).not.toMatch(/[0-9a-f]{40}/);

    write(root, "src/a.ts", "export const a = 5;\n");
    const rewritten = { ...first, summary: "A rewritten start summary." };
    await finalize(rewritten, await fingerprint(rewritten));
    expect(stored()).toHaveLength(1);
    expect(stored()[0]?.details).toMatchObject({ capturedAt: firstFingerprint?.capturedAt });
    expect(store.prepareBaselineFingerprint(rewritten)).toBeUndefined();

    const done = await complete(rewritten, {
      summary: "A completed summary.",
      changedFiles: ["src/a.ts"],
      baselineReEditedFiles: ["src/a.ts"],
    });
    expect(done.session.changedFiles).toEqual(["src/a.ts"]);
    expect(events(done.session.id).filter((event) => event.details?.field === "baselineFingerprint")).toHaveLength(0);
    const exported = JSON.stringify(store.exportProjectData(everyProject(store)).tables.work_events);
    expect(exported).not.toMatch(/\b[0-9a-f]{64}\b/);
    expect(exported).not.toContain("baselineFingerprint");
    expect(exported).not.toContain(root.replaceAll("\\", "\\\\"));
  });

  it("removes the fingerprint when the start record is completed through a metadata update", async () => {
    const { root, start, store, events } = setup();
    dirtyBaseline(root);
    await start(["src/a.ts"]);
    const session = store.listSessions({})[0]!;
    expect(events(session.id).some((event) => event.details?.field === "baselineFingerprint")).toBe(true);

    store.updateSessionMetadata({ sessionId: session.id, verification: { status: "passed" } });

    expect(events(session.id).some((event) => event.details?.field === "baselineFingerprint")).toBe(false);
  });

  it("returns the original receipt data for a same-key resend after completion", async () => {
    const { root, start, complete, finalize } = setup();
    dirtyBaseline(root);
    const startInput = await start(["src/a.ts"]);
    write(root, "src/a.ts", "export const a = 2;\n");
    const completion = {
      ...startInput,
      verification: { status: "passed" as const },
      changedFiles: ["src/a.ts"],
      baselineReEditedFiles: ["src/a.ts"],
    };
    const first = await complete(startInput, completion);

    const resend = await finalize(completion);

    expect(resend.duplicate).toBe(true);
    expect(resend.baselineChangedFiles).toEqual({ excluded: 0, reattributed: 1 });
    expect(resend.baselineChangedFiles).toEqual(first.baselineChangedFiles);
    expect(resend.session).toEqual(first.session);
  });
});

describe("captureBaselineFingerprint", () => {
  it("fingerprints nothing for too many paths and survives git failures", async () => {
    const { root } = setup();
    const many = Array.from({ length: 201 }, (_, index) => `src/file-${index}.ts`);
    expect(await captureBaselineFingerprint(fingerprintPlan(scopeOf(root), many))).toBeUndefined();
    gitSpawn.answer = () => new Error("git is unavailable");
    const failing = await captureBaselineFingerprint(fingerprintPlan(scopeOf(root), ["src/a.ts"]));
    expect(failing).toBeUndefined();
  });

  it("stores a hash of the worktree identity, never raw paths", async () => {
    const { root } = setup();
    const captured = await captureBaselineFingerprint(fingerprintPlan(scopeOf(root), ["src/a.ts", "src/gone.ts"]));
    expect(captured?.worktree).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(captured)).not.toContain(root);
    expect(captured?.paths.find((entry) => entry.path === "src/gone.ts")).toMatchObject({
      index: "absent",
      worktree: "absent",
    });
    expect(captured?.paths.find((entry) => entry.path === "src/a.ts")?.index).toMatch(/^100644 [0-9a-f]{40}/);
  });
});

describe("sanitizeBaselineFingerprint", () => {
  const paths = [{ path: "src/a.ts", index: "absent", worktree: "absent" }];

  it("reads capturedAt as an instant, so the compared and stored time is the canonical one", () => {
    expect(
      sanitizeBaselineFingerprint({ capturedAt: "2026-01-02T03:04:05+08:00", worktree: "w", paths })?.capturedAt,
    ).toBe("2026-01-01T19:04:05.000Z");
  });

  it("keeps no fingerprint whose capturedAt is not an instant of the domain", () => {
    for (const capturedAt of ["2026-01-02 03:04:05", "2026-02-30T00:00:00Z", "0000-01-01T00:00:00+01:00"])
      expect(sanitizeBaselineFingerprint({ capturedAt, worktree: "w", paths })).toBeUndefined();
  });
});
