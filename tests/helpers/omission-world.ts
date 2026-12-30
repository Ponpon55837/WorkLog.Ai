// Fictional projects for the tests of what a context, recall or search leaves out.
import { rmSync } from "node:fs";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { sizedRoot } from "./sized-root.js";

export function omissionWorld() {
  const directories: string[] = [];
  const store = new WorkIntelligenceStore(":memory:");
  let sequence = 0;
  let clock = Date.parse("2026-01-01T00:00:00.000Z");
  const addProject = (name: string, folder?: string) => {
    const { parent, root } = folder ? { parent: undefined, root: folder } : sizedRoot("wi-omission-");
    if (parent) directories.push(parent);
    const project = store.addProject(name, root);
    store.updateProject(project.id, { status: "tracked" });
    return { root, id: project.id };
  };
  const session = (root: string, title: string, fields: Record<string, unknown> = {}) => {
    sequence += 1;
    clock += 60_000;
    const { summary, decisions = [], nextSteps = [], ...rest } = fields;
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `s-${sequence}`,
      title,
      summary: (summary as string | undefined) ?? `Summary ${sequence}.`,
      workSummary: { outcomes: [], scope: [], decisions, verification: [], nextSteps },
      verification: { status: "passed" },
      completedAt: new Date(clock).toISOString(),
      ...rest,
    } as never);
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  const knowledge = (root: string, title: string, fields: Record<string, unknown> = {}) => {
    sequence += 1;
    const result = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: `k-${sequence}`,
        kind: "gotcha",
        title,
        body: `Body ${sequence}.`,
        ...fields,
      } as never,
      "agent",
    );
    if (result.outcome !== "knowledge_recorded") throw new Error(result.outcome);
    return result.knowledge.id;
  };
  const close = () => {
    store.close();
    for (const directory of directories) rmSync(directory, { recursive: true, force: true });
  };
  return { store, addProject, session, knowledge, close };
}
