// Two computers that share one tracked project: each has its own database and checkout, and a transfer moves bundles.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach } from "vitest";
import type { ProjectDataExport, ProjectDataImportStrategy } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { importInputThrough, type ImportPath } from "./import-paths.js";
import { importChoosing } from "./import-choices.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

export function closeMachines(): void {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
}

afterEach(closeMachines);

export function machine(projectId?: string) {
  const parent = makeTemporaryDirectory("wi-two-machine-");
  tempDirs.push(parent);
  const root = join(parent, "orchard");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(join(parent, "data.sqlite"));
  stores.push(store);
  if (!projectId) {
    projectId = store.addProject("orchard", root).id;
    store.updateProject(projectId, { status: "tracked" });
  }
  return { store, db: (store as unknown as { db: DatabaseSync }).db, root, projectId };
}

export type Machine = ReturnType<typeof machine>;

export const bundleOf = (from: Machine): ProjectDataExport =>
  from.store.exportProjectData({ projectIds: [from.projectId] });

export function importRequest(
  from: Machine,
  to: Machine,
  bundle: ProjectDataExport,
  path: ImportPath,
  strategy: ProjectDataImportStrategy,
): ReturnType<typeof importInputThrough> {
  const remap = [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) }];
  return importInputThrough(path, bundle, { remap, strategy });
}

export function receive(
  from: Machine,
  to: Machine,
  bundle: ProjectDataExport,
  path: ImportPath,
  strategy: ProjectDataImportStrategy = "newer-wins",
) {
  const result = importChoosing(to.store, importRequest(from, to, bundle, path, strategy));
  to.store.updateProject(to.projectId, { status: "tracked" });
  return result;
}

export const send = (from: Machine, to: Machine, path: ImportPath, strategy?: ProjectDataImportStrategy) =>
  receive(from, to, bundleOf(from), path, strategy);
