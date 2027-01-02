import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport, ProjectDataExportScope } from "../../packages/core/src/index.js";
import { BackupExportStore } from "../../packages/storage/src/backup-export-store.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { addSyntheticRows, TEST_ROW_LIMIT } from "../helpers/project-row-limit.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

vi.mock("@work-intelligence/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/core/src/index.js")>()),
  MAX_PROJECT_DATA_ROWS: (await import("../helpers/project-row-limit.js")).TEST_ROW_LIMIT,
}));

const ROWS_REFUSAL = { name: "ProjectDataTransferError", code: "export_too_large", limit: "rows" };
const roots: string[] = [];

interface Fixture {
  root: string;
  databasePath: string;
  projectId: string;
  otherId: string;
  all: ProjectDataExportScope;
  directory(): string;
  rows(scope: ProjectDataExportScope): number;
  padTo(total: number, table: "sessions" | "work_events", projectName?: "Alpha" | "Beta"): void;
  write(scope: ProjectDataExportScope, target: string, maxBytes?: number): { bytes: number };
}

function fixture(): Fixture {
  const root = makeTemporaryDirectory("work-intelligence-export-rows-");
  roots.push(root);
  const databasePath = join(root, "source.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  const ids = ["Alpha", "Beta"].map((name) => {
    const projectRoot = join(root, name);
    mkdirSync(projectRoot);
    const project = store.addProject(name, projectRoot);
    store.updateProject(project.id, { status: "tracked" });
    store.finalizeSession({ projectRoot, idempotencyKey: name, title: `${name} Session`, summary: "Synthetic." });
    return project.id;
  });
  store.close();
  const withStore = <T>(task: (active: WorkIntelligenceStore) => T): T => {
    const active = new WorkIntelligenceStore(databasePath);
    try {
      return task(active);
    } finally {
      active.close();
    }
  };
  const rows = (scope: ProjectDataExportScope): number =>
    withStore((active) =>
      Object.values(active.exportProjectData(scope).tables).reduce((total, table) => total + table.length, 0),
    );
  const all = { projectIds: ids };
  return {
    root,
    databasePath,
    all,
    projectId: ids[0] as string,
    otherId: ids[1] as string,
    directory: () => makeTemporaryDirectory("export-", root),
    rows,
    padTo(total, table, projectName = "Alpha") {
      const id = ids[projectName === "Alpha" ? 0 : 1];
      const where =
        table === "sessions"
          ? `project_id = '${id}'`
          : `session_id IN (SELECT id FROM sessions WHERE project_id = '${id}')`;
      const missing = total - rows(all);
      expect(missing).toBeGreaterThan(0);
      addSyntheticRows(databasePath, table, where, missing);
      expect(rows(all)).toBe(total);
    },
    write: (scope, target, maxBytes) => withStore((active) => active.writeProjectDataExport(scope, target, maxBytes)),
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("project data export row limit", () => {
  it("writes exactly the limit and the same version imports that file", () => {
    const source = fixture();
    source.padTo(TEST_ROW_LIMIT, "work_events");
    const target = join(source.directory(), "export.json");
    source.write(source.all, target);

    const destination = new WorkIntelligenceStore(join(source.root, "destination.sqlite"));
    try {
      const bundle = JSON.parse(readFileSync(target, "utf8")) as ProjectDataExport;
      expect(destination.importProjectData({ bundle }).outcome).toBe("project_data_imported");
    } finally {
      destination.close();
    }
  });

  it.each([
    ["rows kept in the side file", "work_events" as const],
    ["work records in the main file", "sessions" as const],
  ])("refuses one row over the limit, counted in %s, and leaves no file", (_name, table) => {
    const source = fixture();
    source.padTo(TEST_ROW_LIMIT + 1, table);
    const directory = source.directory();

    expect(() => source.write(source.all, join(directory, "export.json"))).toThrow(
      expect.objectContaining(ROWS_REFUSAL),
    );
    expect(readdirSync(directory)).toEqual([]);
  });

  it("counts the projects of the main file when no work record follows the side file", () => {
    const root = makeTemporaryDirectory("work-intelligence-export-rows-");
    roots.push(root);
    const databasePath = join(root, "source.sqlite");
    const store = new WorkIntelligenceStore(databasePath);
    try {
      const project = store.addProject("No work yet", join(root, "project"));
      const db = new DatabaseSync(databasePath);
      const insert = db.prepare(
        "INSERT INTO knowledge_pages (id, project_id, slug, title, question, created_at, updated_at) VALUES (?, ?, ?, 'Page', 'Question?', ?, ?)",
      );
      const at = "2026-01-02T03:04:05.000Z";
      for (let index = 0; index < TEST_ROW_LIMIT; index += 1) {
        insert.run(`page-${index}`, project.id, `page-${index}`, at, at);
      }
      db.close();
      const directory = makeTemporaryDirectory("export-", root);

      expect(() => store.writeProjectDataExport(everyProject(store), join(directory, "export.json"))).toThrow(
        expect.objectContaining(ROWS_REFUSAL),
      );
      expect(readdirSync(directory)).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("refuses the same rows through the background exporter", async () => {
    const source = fixture();
    source.padTo(TEST_ROW_LIMIT + 1, "work_events");
    const directory = source.directory();
    const exporter = new BackupExportStore(source.databasePath, { expectedSchemaVersion: LATEST_SCHEMA_VERSION });
    try {
      await expect(exporter.writeProjectData(source.all, join(directory, "export.json"))).rejects.toMatchObject(
        ROWS_REFUSAL,
      );
      expect(readdirSync(directory)).toEqual([]);
    } finally {
      exporter.close();
    }
  });

  it("exports one project that fits while all projects together do not", () => {
    const source = fixture();
    source.padTo(TEST_ROW_LIMIT + 1, "work_events", "Beta");
    const scope: ProjectDataExportScope = { projectIds: [source.projectId] };
    expect(source.rows(scope)).toBeLessThan(TEST_ROW_LIMIT);
    const target = join(source.directory(), "export.json");

    source.write(scope, target);
    expect(existsSync(target)).toBe(true);
    expect(() => source.write(source.all, join(source.directory(), "all.json"))).toThrow(
      expect.objectContaining(ROWS_REFUSAL),
    );
  });

  it("says a file over the byte limit is refused for its size", () => {
    const source = fixture();
    const directory = source.directory();

    expect(() => source.write(source.all, join(directory, "export.json"), 10)).toThrow(
      expect.objectContaining({ code: "export_too_large", limit: "bytes" }),
    );
    expect(readdirSync(directory)).toEqual([]);
  });
});
