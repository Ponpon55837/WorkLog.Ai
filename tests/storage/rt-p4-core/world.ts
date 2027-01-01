// Red team of 0202424e: fast computers cloned from one migrated database file, each with an author of its own.
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  VERSIONED_TABLES,
  type ProjectDataExport,
  type ProjectDataImportStrategy,
} from "../../../packages/core/src/index.js";
import { newVersionAuthor } from "../../../packages/storage/src/row-versions.js";
import { WorkIntelligenceStore } from "../../../packages/storage/src/store.js";
import { importAsking } from "../../helpers/import-choices.js";
import { makeTemporaryDirectory } from "../../helpers/temporary-directory.js";

export const base = makeTemporaryDirectory("rt-p4-");
const template = join(base, "template.sqlite");
new WorkIntelligenceStore(template).close();
export const DIAGRAM = (label: string) => JSON.stringify({ version: 1, nodes: [{ id: "valve", label }], edges: [] });
let made = 0;
const opened: WorkIntelligenceStore[] = [];
export interface Pc {
  name: string;
  store: WorkIntelligenceStore;
  db: WorkIntelligenceStore["databaseHandle"];
  root: string;
  path: string;
  projectId: string;
}

export function openPc(name: string, path: string, projectId: string): Pc {
  const store = new WorkIntelligenceStore(path);
  opened.push(store);
  return { name, store, db: store.databaseHandle, root: join(base, "root"), path, projectId };
}
export function blank(name: string): Pc {
  mkdirSync(join(base, "root"), { recursive: true });
  const path = join(base, `${(made += 1)}-${name}.sqlite`);
  copyFileSync(template, path);
  const pc = openPc(name, path, "");
  pc.db.prepare("UPDATE change_revisions SET author = ?").run(newVersionAuthor());
  return pc;
}
/** Another computer with a copy of a closed one's database, which this version then opens. */
export function reopened(from: Pc, name: string): Pc {
  const path = join(base, `${(made += 1)}-${name}.sqlite`);
  copyFileSync(from.path, path);
  const pc = openPc(name, path, from.projectId);
  pc.db.prepare("UPDATE change_revisions SET author = ?").run(newVersionAuthor());
  pc.store.updateProject(pc.projectId, { status: "tracked" });
  return pc;
}
/** Windows removes no open file. */
export function cleanup(): void {
  for (const store of opened.splice(0)) if (store.databaseHandle.isOpen) store.close();
  rmSync(base, { recursive: true, force: true });
}

export function finalize(pc: Pc, over: Record<string, unknown> = {}): string {
  const result = pc.store.finalizeSession({
    projectRoot: pc.root,
    idempotencyKey: "one",
    title: "Title 0",
    summary: "A fictional summary.",
    workSummary: {
      outcomes: ["The valve holds."],
      scope: ["src"],
      decisions: [{ text: "Keep it dry.", origin: "agent_autonomous" }],
      verification: ["Checked."],
      nextSteps: ["Measure the valve."],
    },
    diagrams: [{ kind: "architecture", formatVersion: 1, title: "Valve", source: DIAGRAM("Valve") }],
    changedFiles: ["src/valve.ts"],
    verification: { status: "passed" },
    ...over,
  } as never);
  if (result.outcome !== "finalized") throw new Error(JSON.stringify(result));
  return result.session.id;
}
/** One row in each of the nine tables. */
export function first(name = "A", over: Record<string, unknown> = {}): Pc {
  const pc = blank(name);
  pc.projectId = pc.store.addProject("Fictional", pc.root).id;
  pc.store.updateProject(pc.projectId, { status: "tracked" });
  finalize(pc, { idempotencyKey: "other", title: "Other", diagrams: [], workSummary: undefined });
  const id = finalize(pc, over);
  pc.store.attachEvidence({ sessionId: id, kind: "test", reference: "run", summary: "Passed." });
  pc.store.recordKnowledge(
    { projectRoot: pc.root, idempotencyKey: "k", kind: "gotcha", title: "K 0", body: "Dry." },
    "agent",
  );
  pc.store.requestKnowledgePageUpdate({ projectRoot: pc.root, slug: "valves", title: "Page 0", question: "How?" });
  return pc;
}
export const fileOf = (pc: Pc) => pc.store.exportProjectData({ projectIds: [pc.projectId] });
export function bring(to: Pc, bundle: ProjectDataExport, strategy: ProjectDataImportStrategy = "newer-wins") {
  const preview = to.store.previewProjectDataImport({ bundle, strategy });
  const result = importAsking(to.store, { bundle, strategy, expectedPlanDigest: preview.planDigest });
  to.store.updateProject(to.projectId, { status: "tracked" });
  return result;
}
export function twin(of: Pc, name: string): Pc {
  const pc = blank(name);
  pc.projectId = of.projectId;
  bring(pc, fileOf(of));
  return pc;
}
export const row = (pc: Pc, table: string, where = "1") =>
  pc.db.prepare(`SELECT * FROM ${table} WHERE ${where}`).get() as Record<string, string | null>;
/** The requests to write the page again that nobody has answered. */
export const openRequests = (pc: Pc): string[] =>
  pc.db
    .prepare("SELECT id FROM knowledge_page_update_requests WHERE answered_by IS NULL ORDER BY id")
    .all()
    .map(({ id }) => String(id));
export const conflicts = (r: { conflictDetails: ReadonlyArray<{ table: string; category?: string }> }) =>
  r.conflictDetails.map(({ table, category }) => `${table}:${category}`);
export const allVectors = (pc: Pc) =>
  Object.fromEntries(VERSIONED_TABLES.map((t) => [t, pc.db.prepare(`SELECT id, vv FROM ${t} ORDER BY id`).all()]));
