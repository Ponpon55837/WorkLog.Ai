// Fast computers of the red-team tests here, cloned from one migrated database file. Synthetic data only.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectDataExport } from "../../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../../packages/storage/src/store.js";

const base = mkdtempSync(join(tmpdir(), "rt-p4-"));
const template = join(base, "template.sqlite");
new WorkIntelligenceStore(template).close();
const opened: WorkIntelligenceStore[] = [];
export interface Pc {
  store: WorkIntelligenceStore;
  db: WorkIntelligenceStore["databaseHandle"];
  root: string;
  projectId: string;
}

export function blank(name: string): Pc {
  const root = join(base, "root");
  mkdirSync(root, { recursive: true });
  const path = join(base, `${opened.length}-${name}.sqlite`);
  copyFileSync(template, path);
  const store = new WorkIntelligenceStore(path);
  opened.push(store);
  return { store, db: store.databaseHandle, root, projectId: "" };
}
/** Windows removes no open file. */
export function cleanup(): void {
  for (const store of opened.splice(0)) store.close();
  rmSync(base, { recursive: true, force: true });
}

/** A computer with one Session and one requested page. */
export function first(name: string): Pc {
  const pc = blank(name);
  pc.projectId = pc.store.addProject("Fictional", pc.root).id;
  pc.store.updateProject(pc.projectId, { status: "tracked" });
  const result = pc.store.finalizeSession({
    projectRoot: pc.root,
    idempotencyKey: "one",
    title: "Title 0",
    summary: "A fictional summary.",
    verification: { status: "passed" },
  });
  if (result.outcome !== "finalized") throw new Error(JSON.stringify(result));
  pc.store.requestKnowledgePageUpdate({ projectRoot: pc.root, slug: "valves", title: "Page 0", question: "How?" });
  return pc;
}
export const fileOf = (pc: Pc) => pc.store.exportProjectData({ projectIds: [pc.projectId] });
export function bring(to: Pc, bundle: ProjectDataExport) {
  const request = { bundle, strategy: "newer-wins" as const };
  const { planDigest } = to.store.previewProjectDataImport(request);
  const result = to.store.importProjectData({ ...request, expectedPlanDigest: planDigest });
  to.store.updateProject(to.projectId, { status: "tracked" });
  return result;
}
export function twin(of: Pc, name: string): Pc {
  const pc = blank(name);
  pc.projectId = of.projectId;
  bring(pc, fileOf(of));
  return pc;
}
export const row = (pc: Pc, table: string) =>
  pc.db.prepare(`SELECT * FROM ${table}`).get() as Record<string, string | null>;
export const conflicts = (r: { conflictDetails: ReadonlyArray<{ table: string; category?: string }> }) =>
  r.conflictDetails.map(({ table, category }) => `${table}:${category}`);
