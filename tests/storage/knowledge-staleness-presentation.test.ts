import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KnowledgeRecord } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { withoutChangeLabels } from "../helpers/staleness-labels.js";

// The direct and area counts are labels: the flags below are what the staleness rule produced before they existed.
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function setup() {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-staleness-presentation-"));
  tempDirs.push(root);
  const project = store.addProject("Meadow", root);
  store.updateProject(project.id, { status: "tracked" });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1));
  const tick = () => vi.setSystemTime(Date.now() + 60_000);
  const record = (key: string, appliesTo: string[], body = `${key} note.`) => {
    tick();
    const result = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: key,
      kind: "gotcha",
      title: `Meadow ${key}`,
      body,
      appliesTo,
    });
    if (result.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge");
    return result.knowledge.id;
  };
  const finalize = (key: string, changedFiles: string[]) => {
    tick();
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: `${key} summary.`,
      changedFiles,
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected finalize");
    return result;
  };
  const read = (id: string): KnowledgeRecord => {
    const result = store.searchKnowledge({ projectRoot: root, limit: 50 });
    const item = result.outcome === "knowledge" ? result.items.find((candidate) => candidate.id === id) : undefined;
    if (!item) throw new Error("Expected the Knowledge in the list");
    return item;
  };
  return { store, root, record, finalize, read };
}

function flagsOf(item: KnowledgeRecord) {
  return {
    possiblyStale: withoutChangeLabels(item.possiblyStale),
    broadChangesSince: item.broadChangesSince,
    stalenessUnchecked: item.stalenessUnchecked,
  };
}

const wide = (key: string): string[] => Array.from({ length: 24 }, (_, index) => `vendor/${key}/file-${index}.ts`);

describe("Knowledge staleness flags with direct and area labels", () => {
  it("flags a later Session that changed a mentioned path, and labels it direct", () => {
    const { record, finalize, read } = setup();
    const id = record("hive", ["src/hive/**"], "Smoke the hive. See src/hive/one.ts.");
    const session = finalize("touch", ["src/hive/one.ts"]);

    expect(flagsOf(read(id))).toEqual({
      possiblyStale: {
        sessionId: session.session.id,
        sessionTitle: "Session touch",
        completedAt: session.session.completedAt,
        paths: ["src/hive/one.ts"],
        sessionCount: 1,
        reason: "applies_to_changed",
        appliesToBreadth: { share: 1, sessions: 1 },
      },
      broadChangesSince: undefined,
      stalenessUnchecked: undefined,
    });
    expect(read(id).possiblyStale).toMatchObject({ directSessions: 1, areaSessions: 0 });
  });

  it("flags one later Session that changed only an unmentioned covered path, and labels it area", () => {
    const { record, finalize, read } = setup();
    const id = record("shed", ["src/shed/**"], "Lock the shed. See src/shed/door.ts.");
    const session = finalize("other", ["src/shed/roof.ts"]);

    expect(flagsOf(read(id))).toEqual({
      possiblyStale: {
        sessionId: session.session.id,
        sessionTitle: "Session other",
        completedAt: session.session.completedAt,
        paths: ["src/shed/roof.ts"],
        sessionCount: 1,
        reason: "applies_to_changed",
        appliesToBreadth: { share: 1, sessions: 1 },
      },
      broadChangesSince: undefined,
      stalenessUnchecked: undefined,
    });
    expect(read(id).possiblyStale).toMatchObject({ directSessions: 0, areaSessions: 1 });
  });

  it("flags a glob appliesTo as broad_applies_to once it touches over 15% of the recent Sessions", () => {
    const { record, finalize, read } = setup();
    const id = record("wide", ["src/wide/**"], "Wide note about src/wide/a.ts.");
    for (let index = 0; index < 7; index += 1) finalize(`filler-${index}`, [`docs/${index}.md`]);
    finalize("first", ["src/wide/a.ts"]);
    finalize("second", ["src/wide/b.ts"]);
    finalize("third", ["src/wide/c.ts"]);

    const item = read(id);
    expect(flagsOf(item)).toMatchObject({
      possiblyStale: {
        sessionCount: 3,
        reason: "broad_applies_to",
        paths: ["src/wide/a.ts"],
        appliesToBreadth: { share: 0.3, sessions: 10 },
      },
    });
    expect(item.possiblyStale).toMatchObject({ directSessions: 1, areaSessions: 2 });
  });

  it("counts a mixed history without changing sessionCount, paths or broadChangesSince", () => {
    const { record, finalize, read } = setup();
    const id = record("mixed", ["src/mixed/**"], "Mixed note about src/mixed/named.ts and `src/mixed/also.ts`.");
    const first = finalize("area-first", ["src/mixed/other.ts"]);
    finalize("direct", ["src/mixed/named.ts", "README.md"]);
    finalize("area-second", ["src/mixed/another.ts"]);
    finalize("bulk", ["src/mixed/bulk.ts", ...wide("bulk")]);
    finalize("unrelated", ["docs/unrelated.md"]);

    const item = read(id);
    expect(flagsOf(item)).toEqual({
      possiblyStale: {
        sessionId: first.session.id,
        sessionTitle: "Session area-first",
        completedAt: first.session.completedAt,
        paths: ["src/mixed/other.ts"],
        sessionCount: 3,
        reason: "applies_to_changed",
        appliesToBreadth: { share: 0.75, sessions: 4 },
      },
      broadChangesSince: 1,
      stalenessUnchecked: undefined,
    });
    expect(item.possiblyStale).toMatchObject({ directSessions: 1, areaSessions: 2 });
  });

  it("flags the same Knowledge identically whatever its text mentions", () => {
    const { record, finalize, read } = setup();
    const mentioned = record("named", ["src/lawn/**"], "Rule about src/lawn/a.ts.");
    const unnamed = record("unnamed", ["src/lawn/**"], "Rule with no file in it.");
    const sessions = [finalize("a", ["src/lawn/a.ts"]), finalize("b", ["src/lawn/b.ts"])];

    const named = read(mentioned);
    const plain = read(unnamed);
    expect(flagsOf(named)).toEqual(flagsOf(plain));
    expect(named.possiblyStale).toMatchObject({ sessionId: sessions[0]!.session.id, sessionCount: 2 });
    expect(named.possiblyStale).toMatchObject({ directSessions: 1, areaSessions: 1 });
    expect(plain.possiblyStale).toMatchObject({ directSessions: 0, areaSessions: 2 });
  });

  it("labels nothing for Knowledge no later Session changed", () => {
    const { record, finalize, read } = setup();
    const id = record("quiet", ["src/quiet/**"]);
    finalize("elsewhere", ["docs/a.md"]);

    expect(read(id).possiblyStale).toBeUndefined();
  });

  it("marks each later Session of an Agent review item as direct or area, newest first", () => {
    const { store, root, record, finalize } = setup();
    const id = record("hive", ["src/hive/**"], "Smoke the hive. See src/hive/one.ts.");
    finalize("first", ["src/hive/one.ts"]);
    finalize("second", ["src/hive/two.ts"]);
    const request = store.requestAgentReview({ projectRoot: root, idempotencyKey: "review-1" });
    if (request.outcome !== "agent_review_request") throw new Error("Expected a request");

    const page = store.getAgentReviewContext({ requestId: request.request.id, page: 1 });
    if (page.outcome !== "agent_review_context") throw new Error("Expected context");
    const item = page.items.find((candidate) => candidate.id === id)!;
    expect(item.doubt?.possiblyStale).toEqual({
      reason: "applies_to_changed",
      sessionCount: 2,
      directSessions: 1,
      areaSessions: 1,
    });
    expect(item.laterSessions?.map(({ title, scope }) => [title, scope])).toEqual([
      ["Session second", "area"],
      ["Session first", "direct"],
    ]);
  });
});
