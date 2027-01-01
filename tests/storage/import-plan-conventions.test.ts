import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1, 12));
});

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const tick = () => vi.setSystemTime(Date.now() + 60_000);
let keys = 0;

function machine(projectId?: string) {
  const parent = makeTemporaryDirectory("wi-plan-conventions-");
  tempDirs.push(parent);
  const root = join(parent, "p");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const db = (store as unknown as { db: DatabaseSync }).db;
  if (!projectId) {
    projectId = store.addProject("Convention fixture", root).id;
    store.updateProject(projectId, { status: "tracked" });
  }
  return { store, db, root, projectId };
}

type Machine = ReturnType<typeof machine>;

function record(m: Machine, title: string): string {
  tick();
  const result = m.store.recordKnowledge(
    {
      projectRoot: m.root,
      idempotencyKey: `convention-${(keys += 1)}`,
      kind: "gotcha",
      title,
      body: `${title} body.`,
    },
    "agent",
  );
  if (result.outcome !== "knowledge_recorded") throw new Error(`Got ${result.outcome}.`);
  return result.knowledge.id;
}

function convention(m: Machine, knowledgeId: string, confirmed = true) {
  tick();
  const result = m.store.setKnowledgeConvention({ projectRoot: m.root, knowledgeId, confirmed });
  if (result.outcome !== "knowledge_updated") throw new Error(JSON.stringify(result));
}

const fileOf = (from: Machine) => structuredClone(from.store.exportProjectData({ projectIds: [from.projectId] }));

function inputFor(to: Machine, from: Machine, path: ImportPath, file: ProjectDataExport, expectedPlanDigest?: string) {
  const remap = [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) }];
  const input = importInputThrough(path, file, { remap, strategy: "newer-wins" });
  if (expectedPlanDigest === undefined) return input;
  return "bundle" in input
    ? { ...input, expectedPlanDigest }
    : input.withOptions({ remap, strategy: "newer-wins", expectedPlanDigest });
}

function load(to: Machine, from: Machine, path: ImportPath) {
  tick();
  to.store.importProjectData(inputFor(to, from, path, fileOf(from)));
  to.store.updateProject(to.projectId, { status: "tracked" });
}

const snapshot = (m: Machine) =>
  ["projects", "knowledge", "knowledge_audit", "project_data_import_audits", "change_revisions"].map((table) =>
    m.db.prepare(`SELECT * FROM ${table}`).all(),
  );

/** Previews, lets `meanwhile` change this database, then confirms the old preview. */
function confirmAfter(to: Machine, from: Machine, path: ImportPath, meanwhile: () => void) {
  tick();
  const file = fileOf(from);
  const preview = to.store.previewProjectDataImport(inputFor(to, from, path, file));
  meanwhile();
  const before = snapshot(to);
  expect(() => to.store.importProjectData(inputFor(to, from, path, file, preview.planDigest))).toThrow(
    "匯入計畫與你看到的預覽不同",
  );
  expect(snapshot(to)).toEqual(before);
  return preview;
}

describe("a preview made stale by a convention set after it", () => {
  it.each(IMPORT_PATHS)("is refused when the file's convention now finds no place (%s)", (path) => {
    const a = machine();
    record(a, "base");
    const b = machine(a.projectId);
    load(b, a, path);
    convention(a, record(a, "Brought"));
    const local = [1, 2, 3, 4, 5].map((index) => record(b, `Local ${index}`));
    for (const id of local.slice(0, 4)) convention(b, id);
    const preview = confirmAfter(b, a, path, () => convention(b, local[4]!));
    expect(preview.conventionsWithdrawn).toBeUndefined();
  });

  it.each(IMPORT_PATHS)("is refused when its update now withdraws the convention (%s)", (path) => {
    const a = machine();
    const item = record(a, "Rule");
    const b = machine(a.projectId);
    load(b, a, path);
    tick();
    a.store.updateKnowledge({ projectRoot: a.root, knowledgeId: item, body: "changed on a" }, "agent");
    const preview = confirmAfter(b, a, path, () => convention(b, item));
    expect(preview.conventionsWithdrawn).toBeUndefined();
  });

  it.each(IMPORT_PATHS)("is refused when a person here has answered for the rule it brings a mark to (%s)", (path) => {
    const a = machine();
    const item = record(a, "Rule");
    const b = machine(a.projectId);
    load(b, a, path);
    convention(a, item);
    const preview = confirmAfter(b, a, path, () => {
      convention(b, item);
      convention(b, item, false);
    });
    expect(preview.conventionsBrought).toBe(1);
  });
});
