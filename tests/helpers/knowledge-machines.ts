// Computers of their own that replace, decide on and carry Knowledge to one another.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import type { AttentionItem } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { everyReminder } from "./attention-pages.js";
import { importThrough, type ImportPath } from "./import-paths.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

export interface Machine {
  store: WorkIntelligenceStore;
  root: string;
  projectId: string;
}

const directories: string[] = [];
const stores: WorkIntelligenceStore[] = [];
let sequence = 0;

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A computer of its own: its database and its checkout of the project. */
export function machine(): Machine {
  const directory = makeTemporaryDirectory("wi-forks-");
  directories.push(directory);
  const root = join(directory, "orchard");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(join(directory, "worklog.db"));
  stores.push(store);
  const project = store.addProject("orchard", canonicalizeProjectRoot(root));
  store.updateProject(project.id, { status: "tracked" });
  return { store, root, projectId: project.id };
}

export function record(
  m: Machine,
  title: string,
  supersedesId?: string,
  extra: { appliesTo?: string[]; sessionId?: string } = {},
): string {
  const result = m.store.recordKnowledge(
    {
      projectRoot: m.root,
      idempotencyKey: `rule-${(sequence += 1)}`,
      kind: "decision",
      title,
      body: `${title}: pruning in winter`,
      ...(supersedesId ? { supersedesId } : {}),
      ...extra,
    },
    "agent",
  );
  if (result.outcome !== "knowledge_recorded") throw new Error(result.outcome);
  return result.knowledge.id;
}

export function setStatus(m: Machine, knowledgeId: string, status: "active" | "archived"): void {
  const result = m.store.updateKnowledge({ projectRoot: m.root, knowledgeId, status }, "agent");
  if (result.outcome !== "knowledge_updated") throw new Error(JSON.stringify(result));
}

export function carry(from: Machine, to: Machine, path: ImportPath = "bundle"): ReturnType<typeof importThrough> {
  return importThrough(path, to.store, from.store.exportProjectData({ projectIds: [from.projectId] }), {
    strategy: "newer-wins",
    remap: [{ from: from.root, to: to.root }],
  });
}

export function forkReminders(m: Machine): AttentionItem[] {
  return everyReminder(m.store, { kind: "knowledge" }).filter((item) => item.reason === "forked");
}

export function activeRules(m: Machine) {
  const result = m.store.searchKnowledge({ projectRoot: m.root });
  if (result.outcome !== "knowledge") throw new Error(result.outcome);
  return result.items.map((item) => [item.id, item.status]);
}

/** The rules the reader of `id` is told of. */
export function othersOf(m: Machine, id: string): string[] | undefined {
  const result = m.store.getKnowledgeHistory({ projectRoot: m.root, knowledgeId: id });
  if (result.outcome !== "knowledge_history") throw new Error(result.outcome);
  return result.knowledge.forkedWith?.ids;
}

export const keep = (m: Machine, knowledgeId: string, ruleIds: string[]) =>
  m.store.keepKnowledgeFork({ projectRoot: m.root, knowledgeId, ruleIds });
