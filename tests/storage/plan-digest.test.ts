import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectDataExport, ProjectDataImportInput } from "../../packages/core/src/index.js";
import { listDatabaseBackups } from "../../packages/storage/src/backup.js";
import { computePlanDigest, type PlanDigestEntry } from "../../packages/storage/src/plan-digest.js";
import { ProjectDataTransferError } from "../../packages/storage/src/project-data-transfer.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { everyProject } from "../helpers/every-project.js";
import { countedUp } from "../helpers/row-versions.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function createDirectory(): string {
  const directory = makeTemporaryDirectory("wi-plan-digest-");
  tempDirs.push(directory);
  return directory;
}

function track(store: WorkIntelligenceStore): WorkIntelligenceStore {
  stores.push(store);
  return store;
}

/** The file after `changes` more edits of its Session, the last of which wrote `summary`. */
function edited(bundle: ProjectDataExport, summary: string, changes: number): ProjectDataExport {
  const copy = structuredClone(bundle);
  const session = copy.tables.sessions[0]!;
  session.summary = summary;
  session.updated_at = new Date(Date.parse(String(session.updated_at)) + changes * 60_000).toISOString();
  session.vv = countedUp(session, changes);
  session.content_updated_at = session.updated_at;
  return copy;
}

function fixture(): { projectOnly: ProjectDataExport; v1: ProjectDataExport; root: string } {
  const source = track(new WorkIntelligenceStore(":memory:"));
  const root = createDirectory();
  const project = source.addProject("Digest project", root);
  source.updateProject(project.id, { status: "tracked" });
  const projectOnly = source.exportProjectData(everyProject(source));
  source.finalizeSession({ projectRoot: root, idempotencyKey: "digest-session", title: "Digest", summary: "v1" });
  return { projectOnly, v1: source.exportProjectData(everyProject(source)), root };
}

function targetWith(bundle: ProjectDataExport, databasePath = ":memory:"): WorkIntelligenceStore {
  const store = track(new WorkIntelligenceStore(databasePath));
  store.importProjectData({ bundle });
  return store;
}

function digestOf(store: WorkIntelligenceStore, input: ProjectDataImportInput): string {
  return store.previewProjectDataImport(input).planDigest;
}

describe("computePlanDigest", () => {
  const entries: PlanDigestEntry[] = [
    { table: "sessions", id: "a", action: "add" },
    { table: "sessions", id: "b", action: "skip", localVersion: "x" },
  ];

  it("is stable for the same plan whatever the entry order", () => {
    const digest = computePlanDigest({ source: "s", entries });
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(computePlanDigest({ source: "s", entries: [...entries].reverse() })).toBe(digest);
  });

  it("differs when an action, an id, a local version, the source or the extra facts differ", () => {
    const digest = computePlanDigest({ source: "s", entries });
    const variants = [
      computePlanDigest({ source: "s", entries: [{ ...entries[0]!, action: "update" }, entries[1]!] }),
      computePlanDigest({
        source: "s",
        entries: [
          { table: "sessions", id: "a", action: "skip", localVersion: "x" },
          { table: "sessions", id: "b", action: "add" },
        ],
      }),
      computePlanDigest({ source: "s", entries: [entries[0]!, { ...entries[1]!, localVersion: "y" }] }),
      computePlanDigest({ source: "t", entries }),
      computePlanDigest({ source: "s", entries, extra: { renumbered: 1 } }),
    ];
    expect(new Set([digest, ...variants]).size).toBe(variants.length + 1);
  });
});

describe("import plan digest", () => {
  it("is the same for the same source, choices and local data", () => {
    const { projectOnly, v1 } = fixture();
    const target = targetWith(projectOnly);
    const first = digestOf(target, { bundle: v1, strategy: "newer-wins" });
    expect(digestOf(target, { bundle: structuredClone(v1), strategy: "newer-wins" })).toBe(first);
  });

  it("changes when the action changes because another import wrote the same row", () => {
    const { projectOnly, v1 } = fixture();
    const v2 = edited(v1, "v2", 1);
    const target = targetWith(projectOnly);
    const before = target.previewProjectDataImport({ bundle: v2, strategy: "newer-wins" });
    expect(before.additions.sessions).toBe(1);
    target.importProjectData({ bundle: v1 });
    const after = target.previewProjectDataImport({ bundle: v2, strategy: "newer-wins" });
    expect(after.updates.sessions).toBe(1);
    expect(after.planDigest).not.toBe(before.planDigest);
  });

  it("changes when the action stays an update but the local row changed meanwhile", () => {
    const { v1 } = fixture();
    const target = targetWith(v1);
    const v3 = edited(v1, "v3", 2);
    const before = target.previewProjectDataImport({ bundle: v3, strategy: "newer-wins" });
    expect(before.updates.sessions).toBe(1);
    target.importProjectData({ bundle: edited(v1, "v2", 1), strategy: "newer-wins" });
    const after = target.previewProjectDataImport({ bundle: v3, strategy: "newer-wins" });
    expect(after.updates.sessions).toBe(1);
    expect(after.planDigest).not.toBe(before.planDigest);
  });

  it("changes with the strategy and with a path remap", () => {
    const { projectOnly, v1 } = fixture();
    const target = targetWith(projectOnly);
    const newerWins = digestOf(target, { bundle: v1, strategy: "newer-wins" });
    const merge = digestOf(target, { bundle: v1, strategy: "merge" });
    const remapped = digestOf(target, {
      bundle: v1,
      strategy: "newer-wins",
      remap: [{ from: "/elsewhere/old", to: "/elsewhere/new" }],
    });
    expect(new Set([newerWins, merge, remapped]).size).toBe(3);
  });

  it("ignores the expected digest itself and a change in an unrelated project", () => {
    const { projectOnly, v1 } = fixture();
    const target = targetWith(projectOnly);
    const before = digestOf(target, { bundle: v1, strategy: "newer-wins" });
    expect(digestOf(target, { bundle: v1, strategy: "newer-wins", expectedPlanDigest: "f".repeat(64) })).toBe(before);

    const otherRoot = createDirectory();
    const other = target.addProject("Unrelated", otherRoot);
    target.updateProject(other.id, { status: "tracked" });
    target.finalizeSession({ projectRoot: otherRoot, idempotencyKey: "other", title: "Other", summary: "Other" });
    expect(digestOf(target, { bundle: v1, strategy: "newer-wins" })).toBe(before);
  });

  it("refuses a stale digest before any snapshot or write, and accepts the current one", () => {
    const { projectOnly, v1 } = fixture();
    const directory = createDirectory();
    mkdirSync(join(directory, "backups"));
    const databasePath = join(directory, "target.sqlite");
    const target = track(
      new WorkIntelligenceStore(databasePath, { backup: { directory: join(directory, "backups") } }),
    );
    target.importProjectData({ bundle: projectOnly });
    const v2 = edited(v1, "v2", 1);
    const stale = target.previewProjectDataImport({ bundle: v2, strategy: "newer-wins" }).planDigest;
    target.importProjectData({ bundle: v1 });
    const backupsBefore = listDatabaseBackups(databasePath, join(directory, "backups"));

    let failure: unknown;
    try {
      target.importProjectData({ bundle: v2, strategy: "newer-wins", expectedPlanDigest: stale });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(ProjectDataTransferError);
    expect((failure as ProjectDataTransferError).code).toBe("import_plan_changed");
    expect(listDatabaseBackups(databasePath, join(directory, "backups"))).toEqual(backupsBefore);
    expect(target.exportProjectData(everyProject(target)).tables.sessions[0]?.summary).toBe("v1");

    const current = target.previewProjectDataImport({ bundle: v2, strategy: "newer-wins" }).planDigest;
    const result = target.importProjectData({ bundle: v2, strategy: "newer-wins", expectedPlanDigest: current });
    expect(result.updates.sessions).toBe(1);
    expect(target.exportProjectData(everyProject(target)).tables.sessions[0]?.summary).toBe("v2");
  });
});
