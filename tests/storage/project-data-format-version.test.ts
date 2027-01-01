import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  PROJECT_DATA_FORMAT_VERSION,
  type ProjectDataCarriedTable,
  type ProjectDataExport,
} from "../../packages/core/src/index.js";
import { projectDataExportSchema } from "../../packages/schema/src/index.js";
import { ProjectDataTransferError, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const NEW_COLUMNS = {
  session_decisions: ["retired_at"],
  knowledge_feedback: ["reversed_at"],
  session_links: ["removed_at", "changed_at"],
} as const;
/** Format 2 numbers each audit step of a Knowledge from 1; a format-1 row has no number and imports as 0. */
const SEQUENCE_COLUMNS = { knowledge_audit: ["sequence"] } as const;

const stores: WorkIntelligenceStore[] = [];
const roots: string[] = [];

function source() {
  const root = makeTemporaryDirectory("wi-format-version-");
  roots.push(root);
  const projectRoot = join(root, "project");
  mkdirSync(projectRoot);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const project = store.addProject("Format fixture", projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  const finalize = (key: string, completedAt: string, parentSessionId?: string) => {
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: `format-${key}`,
      title: `Format ${key}`,
      summary: `Format ${key}.`,
      completedAt,
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [{ text: `Decision of ${key}.`, origin: "agent_autonomous" }],
        verification: [],
        nextSteps: [],
      },
      changedFiles: ["src/format.ts"],
      verification: { status: "passed" },
      parentSessionId,
    });
    if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    return result.session.id;
  };
  const earlier = finalize("earlier", "2026-03-01T00:00:00.000Z");
  // Linked by the finalize: a link a person set has a `changed_at`, which a version 1 file cannot carry.
  finalize("later", "2026-03-02T00:00:00.000Z", earlier);
  const recorded = store.recordKnowledge(
    {
      projectRoot,
      idempotencyKey: "format-rule",
      kind: "gotcha",
      title: "Format rule",
      body: "Format rule body.",
    },
    "agent",
  );
  if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected recorded Knowledge.");
  store.updateKnowledge({ projectRoot, knowledgeId: recorded.knowledge.id, confirm: true }, "agent");
  return { store, root, projectRoot, projectId: project.id };
}

function asVersionOne(bundle: ProjectDataExport): ProjectDataExport {
  const copy = structuredClone(bundle);
  copy.formatVersion = 1;
  for (const [table, columns] of Object.entries({ ...NEW_COLUMNS, ...SEQUENCE_COLUMNS })) {
    for (const row of copy.tables[table as ProjectDataCarriedTable] ?? [])
      for (const column of columns) delete row[column];
  }
  return copy;
}

function withSequence(bundle: ProjectDataExport, value: number): ProjectDataExport {
  const copy = structuredClone(bundle);
  for (const row of copy.tables.knowledge_audit) row.sequence = value;
  return copy;
}

function rowsOf(bundle: ProjectDataExport): Omit<ProjectDataExport["tables"], "projects"> {
  const { projects: _projects, ...rest } = bundle.tables;
  return rest;
}

/**
 * What a database that took these rows exports. Every key is the file's but a review request's: here that is the
 * request's address, so that a call made here under the same key is not answered with another computer's request.
 */
function onceImported(rows: ReturnType<typeof rowsOf>): ReturnType<typeof rowsOf> {
  const requests = rows.agent_review_requests.map((row) => ({ ...row, idempotency_key: `record:${String(row.id)}` }));
  return { ...rows, agent_review_requests: requests };
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("project data format version", () => {
  it("exports version 2 with the kept-state columns", () => {
    const { store } = source();
    const bundle = store.exportProjectData(everyProject(store));
    expect(bundle.formatVersion).toBe(PROJECT_DATA_FORMAT_VERSION);
    expect(bundle.formatVersion).toBe(2);
    expect(projectDataExportSchema.safeParse(bundle).success).toBe(true);
    for (const [table, columns] of Object.entries(NEW_COLUMNS)) {
      const rows = bundle.tables[table as keyof typeof NEW_COLUMNS];
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) for (const column of columns) expect(row).toHaveProperty(column, null);
    }
    // Recorded, then confirmed: the two audit steps are numbered in the order they were written.
    expect(
      bundle.tables.knowledge_audit
        .map((row) => [row.action, row.sequence])
        .sort((a, b) => Number(a[1]) - Number(b[1])),
    ).toEqual([
      ["created", 1],
      ["updated", 2],
    ]);
  });

  it.each(IMPORT_PATHS)("imports a version 1 file without the new columns (%s path)", (path) => {
    const { store, projectId } = source();
    const versionOne = asVersionOne(store.exportProjectData({ projectIds: [projectId] }));
    expect(projectDataExportSchema.safeParse(versionOne).success).toBe(true);
    const target = new WorkIntelligenceStore(":memory:");
    stores.push(target);
    const result = importThrough(path, target, versionOne);
    expect(result.additions.session_decisions).toBe(2);
    expect(result.additions.knowledge_feedback).toBe(1);
    expect(result.additions.session_links).toBe(1);
    expect(target.exportProjectData(everyProject(target)).tables.knowledge_audit.map((row) => row.sequence)).toEqual([
      0, 0,
    ]);
    expect(rowsOf(withSequence(target.exportProjectData(everyProject(target)), 0))).toEqual(
      onceImported(rowsOf(withSequence(store.exportProjectData({ projectIds: [projectId] }), 0))),
    );
  });

  it.each(IMPORT_PATHS)("round-trips a version 2 file into a fresh database (%s path)", (path) => {
    const { store, projectId } = source();
    const bundle = store.exportProjectData({ projectIds: [projectId] });
    const target = new WorkIntelligenceStore(":memory:");
    stores.push(target);
    importThrough(path, target, bundle);
    expect(rowsOf(target.exportProjectData(everyProject(target)))).toEqual(onceImported(rowsOf(bundle)));
  });

  it("refuses an unknown format version before reading any row", () => {
    const { store } = source();
    const bundle = {
      ...store.exportProjectData(everyProject(store)),
      formatVersion: 3,
    } as unknown as ProjectDataExport;
    const target = new WorkIntelligenceStore(":memory:");
    stores.push(target);
    expect(() => target.importProjectData({ bundle })).toThrow(ProjectDataTransferError);
    expect(target.listProjects()).toEqual([]);
  });
});
