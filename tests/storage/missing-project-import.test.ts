// Importing a project whose row here is only the placeholder an upgrade added for it (#736).
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectDataExport, ProjectDataImportStrategy } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { insertProject } from "../helpers/project-rows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const AT = "2025-03-04T05:06:07.000Z";
const strategies: ProjectDataImportStrategy[] = ["merge", "newer-wins"];

interface World {
  readonly bundle: ProjectDataExport;
  readonly id: string;
  /** The root the file's project has, as the store writes it. */
  readonly root: string;
  readonly store: WorkIntelligenceStore;
  readonly path: string;
  readonly directory: string;
}

function open(path: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(path);
  stores.push(store);
  return store;
}

function edit(path: string, work: (db: DatabaseSync) => void): void {
  const db = new DatabaseSync(path);
  try {
    work(db);
  } finally {
    db.close();
  }
}

function projectRow(world: World): Record<string, unknown> {
  const db = new DatabaseSync(world.path, { readOnly: true });
  try {
    return { ...db.prepare("SELECT * FROM projects WHERE id = ?").get(world.id) };
  } finally {
    db.close();
  }
}

const placeholderRoot = (id: string) => `/dev/null/missing-project:${id}`;
const placeholderName = (id: string) => `找不到的專案 Missing project (${id.slice(0, 8)})`;

/** A file with a real project and its Session, and a database that holds that project's placeholder only. */
function world(): World {
  const directory = makeTemporaryDirectory("wi-missing-import-");
  directories.push(directory);
  const root = canonicalizeProjectRoot(join(directory, "alpha"));
  const source = open(join(directory, "source.sqlite"));
  const { id } = source.addProject("Synthetic alpha", root);
  source.updateProject(id, { status: "tracked" });
  const session = source.finalizeSession({
    projectRoot: root,
    idempotencyKey: "alpha-1",
    title: "Alpha work",
    summary: "One Session of alpha.",
    handoffContent: "Alpha handoff.",
    completedAt: "2025-06-01T00:00:00.000Z",
  });
  if (session.outcome !== "finalized") throw new Error("The Session must be recorded.");
  const bundle = source.exportProjectData({ projectIds: [id] });
  const path = join(directory, "destination.sqlite");
  const store = open(path);
  const placeholder = {
    id,
    name: placeholderName(id),
    root_path: placeholderRoot(id),
    status: "paused",
    created_at: AT,
    updated_at: AT,
  };
  edit(path, (db) => insertProject(db, placeholder, "as-written"));
  return { bundle, id, root, store, path, directory };
}

describe("importing the project a placeholder stands for", () => {
  it.each(strategies)("gives the placeholder the file's name, root and times (%s)", (strategy) => {
    const here = world();
    const file = here.bundle.tables.projects[0]!;

    const preview = here.store.previewProjectDataImport({ bundle: here.bundle, strategy });
    expect(preview.updates.projects).toBe(1);
    expect(preview.selectedProjects).toEqual([
      {
        id: here.id,
        name: "Synthetic alpha",
        sourceRootPath: here.root,
        rootPath: here.root,
        resolution: "existing",
      },
    ]);
    here.store.importProjectData({ bundle: here.bundle, strategy });

    expect(projectRow(here)).toMatchObject({
      name: "Synthetic alpha",
      root_path: here.root,
      status: "paused",
      created_at: file.created_at,
      updated_at: file.updated_at,
    });
    expect(here.store.previewProjectDataImport({ bundle: here.bundle, strategy }).writesData).toBe(false);
  });

  it("keeps a name the user gave and the later update time", () => {
    const here = world();
    edit(here.path, (db) => db.exec("UPDATE projects SET name = 'My alpha', updated_at = '2099-01-01T00:00:00.000Z'"));

    here.store.importProjectData({ bundle: here.bundle });

    expect(projectRow(here)).toMatchObject({
      name: "My alpha",
      root_path: here.root,
      created_at: here.bundle.tables.projects[0]!.created_at,
      updated_at: "2099-01-01T00:00:00.000Z",
    });
  });

  it("leaves a project the user already gave a folder as it is", () => {
    const here = world();
    const moved = join(here.directory, "moved");
    here.store.updateProjectLocation(here.id, moved);
    const before = projectRow(here);

    here.store.importProjectData({ bundle: here.bundle });

    expect(projectRow(here)).toEqual(before);
  });

  it("keeps the placeholder root while another project holds the file's folder", () => {
    const here = world();
    const other = here.store.addProject("Holds the folder", here.root);
    const input = { bundle: here.bundle };

    expect(here.store.previewProjectDataImport(input).selectedProjects).toEqual([
      expect.objectContaining({
        sourceRootPath: here.root,
        rootPath: placeholderRoot(here.id),
        resolution: "existing",
      }),
    ]);
    here.store.importProjectData(input);

    expect(projectRow(here)).toMatchObject({
      name: "Synthetic alpha",
      root_path: placeholderRoot(here.id),
      created_at: here.bundle.tables.projects[0]!.created_at,
    });
    expect(here.store.getProjectById(other.id)).toMatchObject({ name: "Holds the folder", rootPath: here.root });
    const db = new DatabaseSync(here.path, { readOnly: true });
    const source = db.prepare("SELECT source_path FROM raw_snapshots").all();
    db.close();
    expect(source).toEqual(here.bundle.tables.raw_snapshots.map(({ source_path }) => ({ source_path })));
    expect(here.store.previewProjectDataImport(input).writesData).toBe(false);
  });

  it.each([true, false])("gives one folder of the file to one project only (the placeholder's first: %s)", (first) => {
    const here = world();
    const file = here.bundle.tables.projects[0]!;
    const twin = { ...file, id: "a-twin-project", name: "Twin" };
    const projects = first ? [file, twin] : [twin, file];
    const bundle = { ...here.bundle, scope: { type: "all" as const }, tables: { ...here.bundle.tables, projects } };

    here.store.importProjectData({ bundle });

    // With the folder given to the placeholder's project, the twin's data goes to that project.
    const ids = here.store.listProjects().map((project) => project.id);
    expect(ids.sort()).toEqual(first ? [here.id] : [here.id, "a-twin-project"].sort());
    expect(projectRow(here).root_path).toBe(first ? here.root : placeholderRoot(here.id));
  });

  it("does not let a tracked placeholder read a folder nobody chose here", () => {
    const here = world();
    here.store.updateProject(here.id, { status: "tracked" });

    here.store.importProjectData({ bundle: here.bundle });

    expect(projectRow(here)).toMatchObject({ root_path: here.root, status: "paused" });
  });

  it("takes the folder a remap names", () => {
    const here = world();
    const local = canonicalizeProjectRoot(join(here.directory, "local"));

    here.store.importProjectData({ bundle: here.bundle, remap: [{ from: here.root, to: local }] });

    expect(projectRow(here)).toMatchObject({ name: "Synthetic alpha", root_path: local });
  });

  it("changes nothing when the file holds the placeholder too, or only it", () => {
    const here = world();
    const file = here.bundle.tables.projects[0]!;
    const own = { ...file, name: placeholderName(here.id), root_path: placeholderRoot(here.id) };
    const bundle = { ...here.bundle, tables: { ...here.bundle.tables, projects: [own] } };
    const placeholder = projectRow(here);
    here.store.importProjectData({ bundle });
    expect(projectRow(here)).toEqual(placeholder);

    here.store.updateProjectLocation(here.id, join(here.directory, "real"));
    const real = projectRow(here);
    here.store.importProjectData({ bundle });
    expect(projectRow(here)).toEqual(real);
  });

  it("exports the project it completed and imports it again without a change", () => {
    const here = world();
    here.store.importProjectData({ bundle: here.bundle });
    const before = projectRow(here);

    const bundle = here.store.exportProjectData({ projectIds: [here.id] });

    expect(here.store.previewProjectDataImport({ bundle }).writesData).toBe(false);
    here.store.importProjectData({ bundle });
    expect(projectRow(here)).toEqual(before);
  });
});
