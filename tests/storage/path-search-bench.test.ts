// The path-search measurement (packages/storage/bench/path-search.bench.mjs, #659 Phase 1 acceptance): the question
// lists are a pure function of (seed, data), the fixed and holdout lists never share a question, and a "complete"
// answer that differs from the unbudgeted truth fails the run.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Completeness } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { judgeAnswer, summarizeGroup, violationsOf } from "../../packages/storage/bench/lib/path-judge.mjs";
import {
  generateQuestions,
  questionKey,
  serializeQuestions,
} from "../../packages/storage/bench/lib/path-questions.mjs";
import { buildPathModel, readPathModel, truthDistance } from "../../packages/storage/bench/lib/path-truth.mjs";
import { identityReport } from "../../packages/storage/bench/lib/path-identity.mjs";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { settle } from "../helpers/session-paths-world.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const at = (day: number) => `2026-01-${String(day).padStart(2, "0")}T00:00:00.000Z`;

function smallModel() {
  const sessions = [];
  for (let project = 0; project < 3; project += 1) {
    for (let index = 0; index < 100; index += 1) {
      sessions.push({
        id: `s-${project}-${index}`,
        projectId: `id-${project}`,
        completedAt: at((index % 28) + 1),
        changedFiles: [`src/a${index % 7}.ts`, `src/b${index % 5}.ts`],
      });
    }
  }
  return buildPathModel({
    projects: [0, 1, 2].map((project) => ({ id: `id-${project}`, name: `Synthetic project ${project}` })),
    sessions,
    knowledge: [],
    evidence: [],
    links: [],
  });
}

const SIZE = 6;

describe("path-search question lists", () => {
  it("are byte-identical for the same seed and data", () => {
    const first = serializeQuestions(generateQuestions(smallModel(), { seed: 7, perGroup: SIZE }));
    const second = serializeQuestions(generateQuestions(smallModel(), { seed: 7, perGroup: SIZE }));
    expect(second).toBe(first);
    expect(serializeQuestions(generateQuestions(smallModel(), { seed: 8, perGroup: SIZE }))).not.toBe(first);
  });

  it("never put a question of the fixed list into the holdout list", () => {
    const model = smallModel();
    const fixed = generateQuestions(model, { seed: 7, perGroup: SIZE });
    const taken = new Set(Object.values(fixed).flat().map(questionKey));
    // The same seed is the worst case: without the exclusion the second list is the first one again.
    const holdout = generateQuestions(model, { seed: 7, perGroup: SIZE, exclude: taken });
    const shared = Object.values(holdout)
      .flat()
      .filter((question) => taken.has(questionKey(question)));
    expect(shared).toEqual([]);
    expect(Object.values(holdout).flat()).toHaveLength(Object.values(fixed).flat().length);
  });

  it("treat a question and its reverse as one question", () => {
    expect(questionKey({ from: "a", to: "b" })).toBe(questionKey({ from: "b", to: "a" }));
    expect(questionKey({ from: "a", to: "b", includeDerived: true })).not.toBe(questionKey({ from: "a", to: "b" }));
  });
});

describe("path-search truth and verdicts", () => {
  let directory: string;
  let store: WorkIntelligenceStore;
  let projectId: string;
  let sessionIds: string[];

  beforeAll(() => {
    directory = makeTemporaryDirectory("path-bench-");
    const root = join(directory, "project");
    mkdirSync(root);
    store = new WorkIntelligenceStore(join(directory, "data.sqlite"));
    projectId = store.addProject("Synthetic project 0", root).id;
    store.updateProject(projectId, { status: "tracked" });
    sessionIds = [["src/a.ts", "src/b.ts"], ["src/b.ts", "src/c.ts"], ["src/d.ts"]].map((changedFiles, index) => {
      const result = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `bench-${index}`,
        title: `Synthetic ${index}`,
        summary: "Synthetic.",
        completedAt: at(index + 1),
        changedFiles,
      });
      if (result.outcome !== "finalized") throw new Error("not finalized");
      return result.session.id;
    });
    settle(store.databaseHandle, SESSION_PATHS);
  });

  afterAll(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const model = () => readPathModel(store.databaseHandle);
  const ids = () => [
    `project:${projectId}`,
    ...sessionIds.map((id) => `session:${id}`),
    ...["a", "b", "c", "d"].map((name) => `file:${projectId}:src/${name}.ts`),
  ];

  it("agrees with the product on every pair of a graph the budget does not cut", () => {
    const truth = model();
    for (const from of ids()) {
      for (const to of ids()) {
        const answer = store.getGraphPath({ projectId, from, to });
        const verdict = judgeAnswer(truth, { from, to, projectId }, answer);
        expect([from, to, verdict.wrongComplete, verdict.invalidPath]).toEqual([from, to, false, false]);
      }
    }
  });

  it("has no path between nodes of different components", () => {
    const truth = smallModel();
    expect(truthDistance(truth, "file:id-0:src/a0.ts", "file:id-1:src/a0.ts", {})).toBeNull();
    expect(truthDistance(truth, "file:id-0:src/a0.ts", "file:id-0:src/b0.ts", { projectId: "id-0" })).toBe(2);
  });

  it("walks derived co-change edges only when asked, from three shared Sessions on", () => {
    const sessions = [1, 2, 3].map((index) => ({
      id: `s-0-${index}`,
      projectId: "id-0",
      completedAt: at(index),
      changedFiles: ["x.ts", "y.ts"],
    }));
    const projects = [{ id: "id-0", name: "Synthetic project 0" }];
    const three = buildPathModel({ projects, sessions, knowledge: [], evidence: [], links: [] });
    const two = buildPathModel({ projects, sessions: sessions.slice(1), knowledge: [], evidence: [], links: [] });
    const ask = (truth: ReturnType<typeof buildPathModel>, includeDerived: boolean) =>
      truthDistance(truth, "file:id-0:x.ts", "file:id-0:y.ts", { includeDerived });
    expect([ask(three, true), ask(three, false), ask(two, true)]).toEqual([1, 2, 2]);
  });

  it("fails a product answer that is one step longer and still marked complete", () => {
    const question = { from: `session:${sessionIds[0]}`, to: `session:${sessionIds[1]}`, projectId };
    const real = store.getGraphPath(question);
    if (real.outcome !== "graph_path") throw new Error("no path");
    const planted = { ...real, steps: [...real.steps, real.steps.at(-1)!] };
    const truth = model();
    const honest = summarizeGroup([{ ...judgeAnswer(truth, question, real), ms: 1 }]);
    const wrong = summarizeGroup([{ ...judgeAnswer(truth, question, planted), ms: 1 }]);
    expect(violationsOf({ group: honest })).toEqual([]);
    expect(violationsOf({ group: wrong })).toEqual([
      "group: 1 complete answer(s) differ from the truth",
      "group: 1 path(s) are not paths of the data",
    ]);
  });

  it("splits answers that prove nothing by what they lacked", () => {
    const question = { from: `session:${sessionIds[0]}`, to: `session:${sessionIds[2]}`, projectId };
    const unresumable = { window: "graph.pathSearch", examined: 1, limit: 1 };
    const pending = { state: "pending", projection: SESSION_PATHS.name, reason: "behind" } as const;
    const lacking: Completeness[] = [
      { state: "partial", reason: "work_budget", unresumable },
      pending,
      { ...pending, unresumable },
    ];
    const truth = model();
    const judged = lacking.map((completeness) => {
      const answer = { outcome: "graph_path" as const, found: false, steps: [], searchedNodes: 0, completeness };
      return { ...judgeAnswer(truth, question, answer), ms: 1 };
    });
    const summary = summarizeGroup(judged);
    expect(summary.partialCauses).toEqual({ candidates: 1, index: 1, both: 1 });
    expect(summary.outcomes.partialMissing).toBe(3);
    expect(summary.partialRate).toBe(1);
    expect(violationsOf({ group: summary })).toEqual(["no answer is complete, so none is compared with the truth"]);
  });

  it("counts an answer slower than the limit as timed out", () => {
    const question = { from: `session:${sessionIds[0]}`, to: `session:${sessionIds[1]}`, projectId };
    const answer = store.getGraphPath(question);
    const slow = { ...judgeAnswer(model(), question, answer), ms: 11 };
    expect(summarizeGroup([slow], { timeoutMs: 10 }).outcomes).toMatchObject({ timeout: 1, shortest: 0 });
  });
});

describe("path identity", () => {
  it("finds the same edge from a Session to a file and from the file back", () => {
    const report = identityReport(WorkIntelligenceStore, (opened) => settle(opened.databaseHandle, SESSION_PATHS));
    expect(report.edgesChecked).toBeGreaterThan(5);
    expect(report.inconsistencies).toEqual([]);
    expect(report.questions.every((question) => !question.wrongComplete)).toBe(true);
  });
});
