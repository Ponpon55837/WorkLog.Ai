import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { IMPORT_PATHS, importThrough, type ImportPath } from "../helpers/import-paths.js";

interface Machine {
  store: WorkIntelligenceStore;
  root: string;
  projectId: string;
}

const directories: string[] = [];
const stores: WorkIntelligenceStore[] = [];
let sequence = 0;

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A computer of its own: its database and its checkout of the project. */
function machine(): Machine {
  const directory = mkdtempSync(join(tmpdir(), "wi-forks-"));
  directories.push(directory);
  const root = join(directory, "orchard");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(join(directory, "worklog.db"));
  stores.push(store);
  const project = store.addProject("orchard", canonicalizeProjectRoot(root));
  store.updateProject(project.id, { status: "tracked" });
  return { store, root, projectId: project.id };
}

function record(
  m: Machine,
  title: string,
  supersedesId?: string,
  extra: { appliesTo?: string[]; sessionId?: string } = {},
): string {
  const result = m.store.recordKnowledge({
    projectRoot: m.root,
    idempotencyKey: `rule-${(sequence += 1)}`,
    kind: "decision",
    title,
    body: `${title}: pruning in winter`,
    ...(supersedesId ? { supersedesId } : {}),
    ...extra,
  });
  if (result.outcome !== "knowledge_recorded") throw new Error(result.outcome);
  return result.knowledge.id;
}

function setStatus(m: Machine, knowledgeId: string, status: "active" | "archived"): void {
  const result = m.store.updateKnowledge({ projectRoot: m.root, knowledgeId, status });
  if (result.outcome !== "knowledge_updated") throw new Error(JSON.stringify(result));
}

function carry(from: Machine, to: Machine, path: ImportPath = "bundle") {
  return importThrough(path, to.store, from.store.exportProjectData({ type: "project", projectId: from.projectId }), {
    strategy: "newer-wins",
    remap: [{ from: from.root, to: to.root }],
  });
}

function activeRules(m: Machine) {
  const result = m.store.searchKnowledge({ projectRoot: m.root });
  if (result.outcome !== "knowledge") throw new Error(result.outcome);
  return result.items.map((item) => [item.id, item.status]);
}

/** The rules the reader of `id` is told of. */
function othersOf(m: Machine, id: string): string[] | undefined {
  const result = m.store.getKnowledgeHistory({ projectRoot: m.root, knowledgeId: id });
  if (result.outcome !== "knowledge_history") throw new Error(result.outcome);
  return result.knowledge.forkedWith?.ids;
}

describe("two replacements of one Knowledge item", () => {
  it.each(IMPORT_PATHS)("shows both computers the same fork after both imports (%s)", (path) => {
    const [a, b] = [machine(), machine()];
    const rule = record(a, "Old rule");
    carry(a, b, path);
    const x = record(a, "Prune in winter", rule);
    const y = record(b, "Prune in summer", rule);
    carry(a, b, path);
    carry(b, a, path);
    for (const m of [a, b]) {
      expect(activeRules(m)).toEqual(
        expect.arrayContaining([
          [x, "active"],
          [y, "active"],
        ]),
      );
      expect(othersOf(m, rule)).toBeUndefined();
      expect(othersOf(m, x)).toEqual([y]);
      expect(othersOf(m, y)).toEqual([x]);
    }
  });

  it("shows a fork made on one computer", () => {
    const m = machine();
    const rule = record(m, "Old rule");
    const x = record(m, "X", rule);
    expect(othersOf(m, x)).toBeUndefined();
    const y = record(m, "Y", rule);
    expect(othersOf(m, x)).toEqual([y]);
  });

  it("keeps asking when one of the replacements is replaced again", () => {
    const m = machine();
    const rule = record(m, "Old rule");
    const x = record(m, "X", rule);
    const y = record(m, "Y", rule);
    const x2 = record(m, "X, second version", x);
    expect(othersOf(m, x2)).toEqual([y]);
    expect(othersOf(m, y)).toEqual([x2]);
  });

  it("tells of every undecided fork above an item, the nearest first", () => {
    const m = machine();
    const rule = record(m, "Old rule");
    const x = record(m, "X", rule);
    const y = record(m, "Y", rule);
    const [first, second] = [record(m, "X, one way", x), record(m, "X, another way", x)];
    expect(othersOf(m, first)).toEqual([second, y]);
    expect(othersOf(m, second)).toEqual([first, y]);
    expect(othersOf(m, y)).toEqual([first, second].sort());
  });

  it("marks the item for every reader an Agent or the app has, and adds nothing without a fork", () => {
    const m = machine();
    const session = m.store.finalizeSession({
      projectRoot: m.root,
      idempotencyKey: "pruning",
      title: "Prune the orchard",
      summary: "Pruned the orchard.",
      changedFiles: ["src/orchard/prune.ts"],
      verification: { status: "passed" },
      workSummary: {
        outcomes: ["Pruned the orchard"],
        scope: [],
        decisions: [{ text: "Prune in winter", origin: "agent_autonomous" }],
        verification: [],
        nextSteps: [],
      },
    });
    if (session.outcome !== "finalized") throw new Error(session.outcome);
    const rule = record(m, "Old rule");
    const about = { sessionId: session.session.id, appliesTo: ["src/orchard/**"] };
    const x = record(m, "Prune in winter", rule, about);
    const requested = m.store.requestKnowledgeCandidates(m.root);
    if (requested.outcome !== "knowledge_candidate_request") throw new Error(requested.outcome);
    const scope = { projectRoot: m.root };
    const readers: Record<string, () => unknown> = {
      history: () => m.store.getKnowledgeHistory({ ...scope, knowledgeId: x }),
      list: () => m.store.searchKnowledge(scope),
      "Agent's list": () => m.store.searchKnowledgeForAgent({ ...scope, limit: 20 }),
      "compact list": () => m.store.searchKnowledgeCompactForAgent({ ...scope, limit: 20 }),
      "compact search": () => m.store.searchKnowledgeCompactForAgent({ ...scope, query: "winter", limit: 20 }),
      recall: () => m.store.recall({ ...scope, q: "prune winter" }),
      context: () => m.store.getContext(m.root),
      "file history": () => m.store.getFileHistory({ ...scope, paths: ["src/orchard/prune.ts"] }),
      graph: () => m.store.getGraph(scope),
      "graph path": () =>
        m.store.getGraphPath({ ...scope, from: `knowledge:${x}`, to: `session:${session.session.id}` }),
      "Session detail": () => m.store.getSessionDetail(session.session.id),
      "candidate titles": () => m.store.getKnowledgeCandidateContext({ requestId: requested.request.id }),
    };
    const sayFork = () => {
      buildProjections(m.store);
      return Object.keys(readers).filter((name) => JSON.stringify(readers[name]!()).includes('"fork'));
    };
    expect(sayFork()).toEqual([]);
    const y = record(m, "Prune in summer", rule);
    expect(sayFork()).toEqual(Object.keys(readers));
    const submitted = m.store.submitKnowledgeCandidates({
      requestId: requested.request.id,
      candidates: [
        {
          sourceSessionId: session.session.id,
          kind: "decision",
          title: "Prune in winter",
          body: "Prune in winter: pruning in winter",
          rationale: "Said in the Session.",
        },
      ],
    });
    if (submitted.outcome !== "knowledge_candidates_submitted") throw new Error(submitted.outcome);
    expect(submitted.candidates[0]?.overlaps?.find(({ id }) => id === x)).toMatchObject({ forked: true });
    const review = m.store.requestAgentReview({ ...scope, idempotencyKey: "review" });
    if (review.outcome !== "agent_review_request") throw new Error(review.outcome);
    const context = m.store.getAgentReviewContext({ requestId: review.request.id });
    expect(context).toMatchObject({
      existingKnowledge: { forked: { decision: expect.arrayContaining(["Prune in winter"]) } },
    });
    setStatus(m, y, "archived");
    expect(sayFork()).toEqual([]);
    setStatus(m, y, "active");
    expect(sayFork()).toEqual(Object.keys(readers).filter((name) => name !== "candidate titles"));
  });
});
