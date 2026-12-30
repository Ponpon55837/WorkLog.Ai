import { mkdtempSync, rmSync } from "node:fs";
import { buildProjections, builtBeforeReads } from "../helpers/build-projections.js";
import { holdClock } from "../helpers/held-clock.js";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FinalizeSessionInput, KnowledgeRecord } from "../../packages/core/src/index.js";
import { matchesAppliesTo } from "../../packages/storage/src/applies-to-match.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { openedKnowledge } from "../helpers/opened-knowledge.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) {
    store.close();
  }
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-knowledge-trust-"));
  tempDirs.push(root);
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  buildProjections(store);
  stores.push(store);
  const project = store.addProject("Apiary", root);
  store.updateProject(project.id, { status: "tracked" });
  holdClock();
  vi.setSystemTime(Date.UTC(2030, 0, 1));
  const tick = () => vi.setSystemTime(Date.now() + 60_000);
  const finalize = (key: string, overrides: Partial<FinalizeSessionInput> = {}) => {
    tick();
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: `${key} summary.`,
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "passed" },
      ...overrides,
    });
    if (result.outcome !== "finalized") {
      throw new Error("Expected finalize");
    }
    return result;
  };
  const record = (key: string, extra: { appliesTo?: string[]; supersedesId?: string } = {}): KnowledgeRecord => {
    tick();
    const result = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: key,
        kind: "gotcha",
        title: `Hive ${key}`,
        body: "Queen excluder must be checked first.",
        ...extra,
      },
      "agent",
    );
    if (result.outcome !== "knowledge_recorded") {
      throw new Error("Expected Knowledge");
    }
    return result.knowledge;
  };
  const knowledgeById = (id: string) => {
    for (const status of ["active", "archived"] as const) {
      const result = store.searchKnowledge({ projectRoot: root, status, limit: 50 });
      const found = result.outcome === "knowledge" ? result.items.find((item) => item.id === id) : undefined;
      if (found) {
        return found;
      }
    }
    return undefined;
  };
  return { store, root, finalize, record, knowledgeById, tick };
}

describe("appliesTo matching", () => {
  it("matches globs, directories, and path suffixes", () => {
    expect(matchesAppliesTo("src/hive/queen.ts", "src/hive/*.ts")).toBe(true);
    expect(matchesAppliesTo("src/hive/deep/queen.ts", "src/hive/*.ts")).toBe(false);
    expect(matchesAppliesTo("src/hive/deep/queen.ts", "src/**/queen.ts")).toBe(true);
    expect(matchesAppliesTo("src/queen.ts", "src/**/queen.ts")).toBe(true);
    expect(matchesAppliesTo("src/hive/queen.ts", "src/hive")).toBe(true);
    expect(matchesAppliesTo("src/hive.config.ts", "src/hive")).toBe(false);
    expect(matchesAppliesTo("src/a.b.ts", "src/a?b.ts")).toBe(true);
  });
});

describe("Knowledge trust", () => {
  it("redacts Knowledge writes and returns counts without storing token text", () => {
    const { store, root } = setup();
    const token = `gho_${"T".repeat(36)}`;
    const recorded = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: "redacted-knowledge-create",
        kind: "gotcha",
        title: `Credential ${token}`,
        body: `Never store ${token}.`,
        references: [token],
      },
      "agent",
    );
    expect(recorded).toMatchObject({ outcome: "knowledge_recorded", redactions: { total: 3 } });
    expect(JSON.stringify(recorded)).not.toContain(token);
    if (recorded.outcome !== "knowledge_recorded") {
      throw new Error("Expected Knowledge to be recorded.");
    }

    const updated = store.updateKnowledge(
      {
        projectRoot: root,
        knowledgeId: recorded.knowledge.id,
        body: `Rotated credential ${token}.`,
      },
      "agent",
    );
    expect(updated).toMatchObject({ outcome: "knowledge_updated", redactions: { total: 1 } });
    expect(JSON.stringify(updated)).not.toContain(token);
    expect(
      JSON.stringify(store.getKnowledgeHistory({ projectRoot: root, knowledgeId: recorded.knowledge.id })),
    ).not.toContain(token);
  });

  it("flags Knowledge as possibly stale when a later Session changes its paths, until it is confirmed", () => {
    const { store, root, finalize, record, knowledgeById, tick } = setup();
    const knowledge = record("stale", { appliesTo: ["src/hive/**"] });
    expect(knowledgeById(knowledge.id)?.possiblyStale).toBeUndefined();

    finalize("unrelated", { changedFiles: ["docs/readme.md"] });
    expect(knowledgeById(knowledge.id)?.possiblyStale).toBeUndefined();
    finalize("touching", { changedFiles: ["src/hive/queen.ts", "docs/readme.md"] });
    const newest = finalize("touching-again", { changedFiles: ["src/hive/drone.ts"] });

    expect(knowledgeById(knowledge.id)?.possiblyStale).toMatchObject({
      sessionId: newest.session.id,
      paths: ["src/hive/drone.ts"],
    });
    expect(openedKnowledge(store, root, knowledge.id).possiblyStale).toMatchObject({ sessionCount: 2 });
    const context = store.getContext(root);
    expect(context.outcome === "context" && context.recentKnowledge[0]).toMatchObject({ possiblyStale: true });

    tick();
    const confirmed = store.updateKnowledge({ projectRoot: root, knowledgeId: knowledge.id, confirm: true }, "agent");
    expect(confirmed).toMatchObject({
      outcome: "knowledge_updated",
      knowledge: { lastConfirmedAt: expect.any(String) },
    });
    expect(confirmed.outcome === "knowledge_updated" && confirmed.knowledge.possiblyStale).toBeUndefined();
  });

  it("computes staleness per Knowledge from its own start time when a whole list is checked at once", () => {
    const { store, root, finalize, record } = setup();
    const early = record("early", { appliesTo: ["src/hive/**"] });
    finalize("first-touch", { changedFiles: ["src/hive/queen.ts"] });
    const late = record("late", { appliesTo: ["src/hive/**"] });
    const glob = record("glob", { appliesTo: ["src/*/drone.ts"] });
    const plain = record("plain", { appliesTo: ["docs"] });
    const secondTouch = finalize("second-touch", { changedFiles: ["src/hive/drone.ts"] });

    const result = store.searchKnowledge({ projectRoot: root, limit: 50 });
    const byId = new Map(result.outcome === "knowledge" ? result.items.map((item) => [item.id, item]) : []);
    for (const { id } of [early, late])
      expect(byId.get(id)?.possiblyStale).toMatchObject({ sessionId: secondTouch.session.id });
    expect(openedKnowledge(store, root, early.id).possiblyStale).toMatchObject({ sessionCount: 2 });
    expect(openedKnowledge(store, root, late.id).possiblyStale).toMatchObject({ sessionCount: 1 });
    expect(byId.get(glob.id)?.possiblyStale).toMatchObject({
      sessionId: secondTouch.session.id,
      paths: ["src/hive/drone.ts"],
    });
    expect(byId.get(plain.id)?.possiblyStale).toBeUndefined();
  });

  it("confirms applied Knowledge and flags contradicted Knowledge from finalize", () => {
    const { store, root, finalize, record, knowledgeById } = setup();
    const applied = record("applied", { appliesTo: ["src/hive/**"] });
    const contradicted = record("contradicted");

    const result = finalize("feedback", {
      changedFiles: ["src/hive/queen.ts"],
      appliedKnowledgeIds: [applied.id, "missing-knowledge"],
      contradictedKnowledgeIds: [contradicted.id],
    });
    expect(result.referenceWarnings).toEqual([
      { id: "missing-knowledge", list: "appliedKnowledgeIds", code: "not_found" },
    ]);
    expect(knowledgeById(applied.id)).toMatchObject({
      lastConfirmedSessionId: result.session.id,
      lastConfirmedAt: result.session.completedAt,
    });
    expect(knowledgeById(applied.id)?.possiblyStale).toBeUndefined();
    expect(knowledgeById(contradicted.id)?.review).toMatchObject({
      reason: "contradicted",
      sessionId: result.session.id,
    });

    const recall = store.recall({ q: "hive contradicted" });
    expect(recall.outcome === "recall" && recall.hits.find((hit) => hit.id === contradicted.id)).toMatchObject({
      needsReview: true,
    });
    const context = store.getContext(root, { task: "hive contradicted" });
    expect(
      context.outcome === "context" && context.relevant?.knowledge.find((hit) => hit.id === contradicted.id),
    ).toMatchObject({ needsReview: true, evidence: { confirmed: 0, contradicted: 1 } });

    const history = store.getKnowledgeHistory({
      projectRoot: store.getProjectById(contradicted.projectId)!.rootPath,
      knowledgeId: contradicted.id,
    });
    expect(history.outcome === "knowledge_history" && history.history.items[0]).toMatchObject({
      action: "updated",
      changedFields: ["review"],
    });

    finalize("reapplied", { appliedKnowledgeIds: [contradicted.id] });
    expect(knowledgeById(contradicted.id)?.review).toMatchObject({ sessionId: result.session.id });
    store.updateKnowledge({ projectRoot: root, knowledgeId: contradicted.id, confirm: true }, "agent");
    expect(knowledgeById(contradicted.id)?.review).toBeUndefined();
  });

  it("archives the superseded Knowledge and reports an unknown supersedesId", () => {
    const { store, root, record, knowledgeById } = setup();
    const old = record("old");
    const replacement = record("new", { supersedesId: old.id });
    expect(replacement.supersedesId).toBe(old.id);
    expect(knowledgeById(old.id)?.status).toBe("archived");

    const activeSearch = store.searchKnowledge({ projectRoot: root, q: "queen excluder checked", limit: 50 });
    expect(activeSearch.outcome === "knowledge" && activeSearch.items.map((item) => item.id)).toEqual([replacement.id]);
    const history = store.getKnowledgeHistory({ projectRoot: root, knowledgeId: old.id });
    expect(history.outcome === "knowledge_history" && history.knowledge.status).toBe("archived");
    expect(history.outcome === "knowledge_history" && history.history.items).toContainEqual(
      expect.objectContaining({ action: "archived", changedFields: ["status"] }),
    );

    const orphan = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: "orphan",
        kind: "pattern",
        title: "Orphan",
        body: "Body.",
        supersedesId: "missing",
      },
      "agent",
    );
    expect(orphan).toMatchObject({ warnings: ["supersedesId missing was not found in this project."] });
  });
});
