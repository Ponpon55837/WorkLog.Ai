import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KnowledgeRecord } from "../../packages/core/src/index.js";
import type { ContextFocus } from "../../packages/storage/src/context-recall-service.js";
import { KnowledgeService } from "../../packages/storage/src/knowledge-service.js";
import { setStalenessUnitLimits } from "../../packages/storage/src/later-change-index.js";
import type { ReadScope } from "../../packages/storage/src/read-scope.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";

interface Internals {
  readScope: ReadScope;
  knowledgeService: KnowledgeService;
}

interface Load {
  projectId: string;
  since: string;
}

type LoadLaterSessions = (projectId: string, since: string, ...rest: unknown[]) => unknown;

const START = Date.UTC(2030, 0, 1);
const MINUTE = 60_000;
const WORDS = ["prune", "graft", "harvest", "trellis", "compost"];
const PATTERNS = ["src/a/**", "src/b/**", "src/a/one.ts", "src/*/two.ts", "src/c/**", "**/three.ts", "docs/**", "**"];

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) / 16_777_216;
  };
}

function internals(store: WorkIntelligenceStore): Internals {
  return store as unknown as Internals;
}

function open(path: string, sharing = true): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(path);
  stores.push(store);
  if (!sharing) internals(store).readScope.run = (read) => read();
  return store;
}

function spyLoads(): Load[] {
  const loads: Load[] = [];
  const prototype = KnowledgeService.prototype as unknown as { loadLaterSessions: LoadLaterSessions };
  const original = prototype.loadLaterSessions;
  vi.spyOn(prototype, "loadLaterSessions").mockImplementation(function (this: unknown, projectId, since, ...rest) {
    loads.push({ projectId, since });
    return original.call(this, projectId, since, ...rest);
  });
  return loads;
}

/** Per project, a build for the first time asked and one more each time an earlier one than all before is asked. */
function runningMinima(loads: readonly Load[]): number {
  const earliest = new Map<string, string>();
  let builds = 0;
  for (const { projectId, since } of loads) {
    const held = earliest.get(projectId);
    if (held === undefined || since < held) {
      earliest.set(projectId, since);
      builds += 1;
    }
  }
  return builds;
}

interface Shape {
  projects: number;
  sessions: number;
  knowledge: number;
  broadEvery: number;
}

function build(seed: number, shape: Shape) {
  const next = random(seed);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!;
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-shared-index-"));
  tempDirs.push(root);
  const path = join(root, "shared.sqlite");
  const store = open(path);
  vi.useFakeTimers({ toFake: ["Date"] });
  const at = (slot: number) => vi.setSystemTime(START + slot * MINUTE);
  const span = shape.sessions * 10;
  const roots = Array.from({ length: shape.projects }, (_, index) => join(root, `orchard-${index}`));
  const knowledge: KnowledgeRecord[] = [];
  const projectIds: string[] = [];

  roots.forEach((projectRoot, p) => {
    at(p);
    const project = store.addProject(`Orchard ${p}`, projectRoot);
    store.updateProject(project.id, { status: "tracked" });
    projectIds.push(project.id);
    for (let index = 0; index < shape.knowledge; index += 1) {
      at(Math.floor(next() * span));
      const recorded = store.recordKnowledge({
        projectRoot,
        idempotencyKey: `p${p}-k${index}`,
        kind: "gotcha",
        title: `${pick(WORDS)} ${pick(WORDS)} ${index}`,
        body: `About ${pick(WORDS)} in the orchard.`,
        appliesTo: [pick(PATTERNS), ...(next() < 0.3 ? [pick(PATTERNS)] : [])],
      });
      if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge");
      knowledge.push(recorded.knowledge);
    }
    const own = knowledge.slice(-shape.knowledge);
    for (let index = 0; index < shape.sessions; index += 1) {
      at(index * 10 + 1 + p);
      const file = () => `src/${pick(["a", "b", "c"])}/${pick(["one", "two", "three", "four"])}.ts`;
      const count = index % shape.broadEvery === shape.broadEvery - 1 ? 40 : 1 + Math.floor(next() * 3);
      const finalized = store.finalizeSession({
        projectRoot,
        idempotencyKey: `p${p}-s${index}`,
        title: `${pick(WORDS)} ${pick(WORDS)} session ${index}`,
        summary: `Worked on ${pick(WORDS)}.`,
        workSummary: {
          outcomes: [],
          scope: [],
          decisions: next() < 0.4 ? [`Keep ${pick(WORDS)} small ${p}-${index}`] : [],
          verification: [],
          nextSteps: [],
        },
        changedFiles: Array.from({ length: count }, (_, n) => (count > 3 ? `src/b/file-${n}.ts` : file())),
        verification: { status: "passed" },
        ...(next() < 0.3 ? { appliedKnowledgeIds: [pick(own).id] } : {}),
      });
      if (finalized.outcome !== "finalized") throw new Error(`Expected finalize ${JSON.stringify(finalized)}`);
      if (next() < 0.05) {
        store.setSessionVoid({ sessionId: finalized.session.id, voided: true, reason: "recorded twice" });
      }
    }
  });
  at(span + 100);
  buildProjections(store);
  return { path, roots, projectIds, knowledge, next, pick, store, at, span };
}

function focusOf(next: () => number, pick: <T>(values: readonly T[]) => T): ContextFocus {
  const task = `${pick(WORDS)} ${pick(WORDS)}`;
  const paths = [`src/${pick(["a", "b", "c"])}/${pick(["one", "two", "three"])}.ts`];
  return pick<ContextFocus>([{}, { task }, { paths }, { task, paths }]);
}

function contextOf(store: WorkIntelligenceStore, projectRoot: string | undefined, focus: ContextFocus): string {
  const result = store.getContext(projectRoot, focus) as unknown as Record<string, unknown>;
  delete result.clock;
  return JSON.stringify(result);
}

afterEach(() => {
  setStalenessUnitLimits(undefined);
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("later-change indexes shared within one read", () => {
  it("answers 300 reads byte for byte as building every time does, across projects and orders of since", () => {
    let compared = 0;
    let shared = 0;
    let separate = 0;
    const loads = spyLoads();
    for (let seed = 1; seed <= 6; seed += 1) {
      const data = build(seed, { projects: 1 + (seed % 3), sessions: 60, knowledge: 90, broadEvery: 9 });
      for (const store of stores.splice(0)) store.close();
      for (let round = 0; round < 52; round += 1) {
        const focus = focusOf(data.next, data.pick);
        const projectRoot = data.next() < 0.2 ? undefined : data.pick(data.roots);
        loads.length = 0;
        const together = contextOf(open(data.path), projectRoot, focus);
        shared += loads.length;
        loads.length = 0;
        const apart = contextOf(open(data.path, false), projectRoot, focus);
        separate += loads.length;
        expect(together).toBe(apart);
        compared += 1;
        for (const store of stores.splice(0)) store.close();
      }
    }
    expect(compared).toBeGreaterThanOrEqual(300);
    expect(shared).toBeLessThan(separate);
  }, 120_000);

  it("under small limits answers as building every time does, or resolves what that left unchecked", () => {
    const data = build(11, { projects: 3, sessions: 80, knowledge: 30, broadEvery: 7 });
    for (const store of stores.splice(0)) store.close();
    const batches = () =>
      Array.from({ length: 2 + Math.floor(data.next() * 4) }, () =>
        Array.from({ length: 1 + Math.floor(data.next() * 6) }, () => data.pick(data.knowledge)),
      );
    const answer = (store: WorkIntelligenceStore, asked: KnowledgeRecord[][], sharing: boolean) => {
      const service = internals(store).knowledgeService;
      const read = () =>
        asked.map((batch) => ({
          records: service.withKnowledgeTrustMany(batch),
          later: service.laterSessionsOf(batch, 5),
        }));
      return sharing ? internals(store).readScope.run(read) : read();
    };
    const full = open(data.path);
    const complete = new Map(
      internals(full)
        .knowledgeService.withKnowledgeTrustMany(data.knowledge)
        .map((item) => [item.id, JSON.stringify(item)]),
    );
    const completeLater = internals(full).knowledgeService.laterSessionsOf(data.knowledge, 5);
    for (const store of stores.splice(0)) store.close();
    let unchecked = 0;
    let trials = 0;
    for (const limits of [{ history: 60_000 }, { history: 200_000 }, { match: 400 }, { match: 3_000 }, {}]) {
      setStalenessUnitLimits(limits);
      for (let round = 0; round < 60; round += 1) {
        const asked = batches();
        const together = answer(open(data.path), asked, true);
        const apart = answer(open(data.path, false), asked, false);
        together.forEach(({ records, later }, at) => {
          const other = apart[at]!;
          records.forEach((entry, position) => {
            const unresolved = other.records[position]!.stalenessUnchecked === true;
            if (unresolved) unchecked += 1;
            if (unresolved && !entry.stalenessUnchecked) expect(JSON.stringify(entry)).toBe(complete.get(entry.id));
            else expect(entry).toEqual(other.records[position]);
          });
          for (const id of new Set([...later.keys(), ...other.later.keys()])) {
            const mine = JSON.stringify(later.get(id));
            expect([JSON.stringify(other.later.get(id)), JSON.stringify(completeLater.get(id))]).toContain(mine);
          }
        });
        trials += 1;
        for (const store of stores.splice(0)) store.close();
      }
    }
    expect(trials).toBeGreaterThanOrEqual(300);
    expect(unchecked).toBeGreaterThan(0);
  }, 120_000);

  it("keeps the breadth window to the newest focused Sessions when an index is reused", () => {
    const data = build(3, { projects: 1, sessions: 260, knowledge: 30, broadEvery: 1000 });
    for (const store of stores.splice(0)) store.close();
    const oldestFirst = [...data.knowledge].sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    const older = oldestFirst.slice(0, 3);
    const newer = oldestFirst.slice(3);
    const trust = (sharing: boolean) => {
      const store = open(data.path, sharing);
      const service = internals(store).knowledgeService;
      const read = () => [service.withKnowledgeTrustMany(older), service.withKnowledgeTrustMany(newer)];
      return sharing ? internals(store).readScope.run(read) : read();
    };
    const loads = spyLoads();
    const together = trust(true);
    expect(loads).toHaveLength(1);
    expect(JSON.stringify(together)).toBe(JSON.stringify(trust(false)));
    expect(together[1]!.some((item) => item.possiblyStale?.appliesToBreadth?.sessions === 200)).toBe(true);
  }, 120_000);

  it("builds once per project plus once each time an earlier since is asked, and no more", () => {
    const data = build(5, { projects: 3, sessions: 60, knowledge: 90, broadEvery: 9 });
    for (const store of stores.splice(0)) store.close();
    const loads = spyLoads();
    let reads = 0;
    for (let round = 0; round < 60; round += 1) {
      const focus = focusOf(data.next, data.pick);
      const projectRoot = data.next() < 0.3 ? undefined : data.pick(data.roots);
      loads.length = 0;
      contextOf(open(data.path, false), projectRoot, focus);
      const batches = [...loads];
      loads.length = 0;
      contextOf(open(data.path), projectRoot, focus);
      expect(loads.length).toBe(runningMinima(batches));
      reads += batches.length - loads.length;
      for (const store of stores.splice(0)) store.close();
    }
    expect(reads).toBeGreaterThan(0);
  }, 120_000);

  it("builds one index for an Agent review page, whatever its batches", () => {
    const data = build(9, { projects: 1, sessions: 80, knowledge: 90, broadEvery: 9 });
    const requested = data.store.requestAgentReview({ projectRoot: data.roots[0]!, idempotencyKey: "review" });
    if (requested.outcome !== "agent_review_request") throw new Error("Expected request");
    for (const store of stores.splice(0)) store.close();
    const loads = spyLoads();
    const answerOf = (store: WorkIntelligenceStore) => {
      const result = store.getAgentReviewContext({ requestId: requested.request.id });
      return JSON.stringify(result, (key, value: unknown) => (key === "startedAt" ? undefined : value));
    };
    const together = answerOf(open(data.path));
    const builds = loads.length;
    const minima = runningMinima(loads);
    loads.length = 0;
    const apart = answerOf(open(data.path, false));
    expect(together).toBe(apart);
    expect(builds).toBe(minima);
    expect(builds).toBeLessThan(loads.length);
  });

  it("builds again after a write on the same connection, and holds nothing once the read ends", () => {
    const data = build(4, { projects: 1, sessions: 30, knowledge: 6, broadEvery: 9 });
    const { store, knowledge } = data;
    const { readScope, knowledgeService } = internals(store);
    const loads = spyLoads();
    const stale = (items: readonly KnowledgeRecord[]) =>
      knowledgeService.withKnowledgeTrustMany([...items]).map((item) => item.possiblyStale?.sessionCount ?? 0);
    const records = knowledge.filter((item) => item.appliesTo.some((entry) => entry === "**"));
    const target = records[0] ?? knowledge[0]!;

    readScope.run(() => {
      const before = stale([target]);
      data.at(data.span + 200);
      store.finalizeSession({
        projectRoot: data.roots[0]!,
        idempotencyKey: "inside",
        title: "Inside the read",
        summary: "A write between two batches.",
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: ["src/a/one.ts", "src/b/two.ts", "src/c/three.ts", "docs/x.md"],
        verification: { status: "passed" },
      });
      const after = stale([target]);
      expect(after).not.toEqual(before);
    });
    expect(loads).toHaveLength(2);
    expect(readScope.active).toBe(false);
    expect(readScope.mapOf(Symbol("any"))).toBeUndefined();
  });

  it("asks each project for its own index and reuses it only within one read", () => {
    const data = build(8, { projects: 2, sessions: 30, knowledge: 8, broadEvery: 9 });
    const { knowledge, store } = data;
    const { readScope, knowledgeService } = internals(store);
    const loads = spyLoads();
    const [first, second] = data.projectIds;
    const of = (projectId: string) => knowledge.filter((item) => item.projectId === projectId);
    const late = (items: readonly KnowledgeRecord[]) =>
      [...items].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    const trust = (items: readonly KnowledgeRecord[]) =>
      knowledgeService.withKnowledgeTrustMany([...items]).map((item) => item.possiblyStale);
    const [a1, a2] = late(of(first!)).reverse();
    const [b1] = late(of(second!)).reverse();

    const inOne = readScope.run(() => [trust([a1!]), trust([b1!]), trust([a2!])]);
    expect(loads.map((load) => load.projectId)).toEqual([first, second]);
    loads.length = 0;
    const apart = [open(data.path, false), open(data.path, false), open(data.path, false)].map((each, index) =>
      internals(each)
        .knowledgeService.withKnowledgeTrustMany([[a1!, b1!, a2!][index]!])
        .map((item) => item.possiblyStale),
    );
    expect(inOne).toEqual(apart);

    loads.length = 0;
    const third = late(of(first!))[0]!;
    readScope.run(() => trust([third]));
    expect(loads).toHaveLength(1);
  });
});
