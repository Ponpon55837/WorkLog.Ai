import { mkdtempSync, rmSync } from "node:fs";
import { buildProjections, builtBeforeReads } from "../helpers/build-projections.js";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import type { ContextResult, FinalizeSessionInput, WorkSessionRecord } from "../../packages/core/src/index.js";
import type { DatabaseSync } from "node:sqlite";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { LINK_READS } from "../../packages/storage/src/query/link-candidates.js";
import { copyRows } from "../helpers/repro-fixture.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { sizedRoot } from "../helpers/sized-root.js";

interface TestProject {
  root: string;
  store: WorkIntelligenceStore;
}

interface SessionOptions {
  parentSessionId?: string;
  relatedSessionIds?: string[];
  appliedKnowledgeIds?: string[];
  contradictedKnowledgeIds?: string[];
  changedFiles?: string[];
  completedAt?: string;
  decisions?: string[];
}

interface RecordedSession {
  id: string;
  record: WorkSessionRecord;
}

const stores: WorkIntelligenceStore[] = [];
const roots: string[] = [];
// The Sessions are completed after the Knowledge the tests record now, whatever the date the suite runs on.
const LATER_YEAR = new Date().getUTCFullYear() + 4;
const LONG_DECISION =
  "The calibration procedure preserves the documented pressure limit and recovery sequence. ".repeat(6);
const LONG_TITLE = "Synthetic maintenance record documenting the safe recovery sequence and repeatable checks. ".repeat(
  4,
);

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function createTrackedProject(): TestProject {
  const { parent, root } = sizedRoot("worklog-d1-context-");
  roots.push(parent);
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  stores.push(store);
  const project = store.addProject("Synthetic D1 context", root);
  store.updateProject(project.id, { status: "tracked" });
  return { root, store };
}

function finalizeSession(
  store: WorkIntelligenceStore,
  root: string,
  idempotencyKey: string,
  title: string,
  summary: string,
  options: SessionOptions = {},
): RecordedSession {
  const input: FinalizeSessionInput = {
    projectRoot: root,
    idempotencyKey,
    title,
    summary,
    workSummary: {
      outcomes: [],
      scope: [],
      decisions: options.decisions ?? [],
      verification: [],
      nextSteps: [],
    },
    changedFiles: options.changedFiles ?? [],
    verification: { status: "passed" },
    ...(options.parentSessionId ? { parentSessionId: options.parentSessionId } : {}),
    ...(options.relatedSessionIds ? { relatedSessionIds: options.relatedSessionIds } : {}),
    ...(options.appliedKnowledgeIds ? { appliedKnowledgeIds: options.appliedKnowledgeIds } : {}),
    ...(options.contradictedKnowledgeIds ? { contradictedKnowledgeIds: options.contradictedKnowledgeIds } : {}),
    ...(options.completedAt ? { completedAt: options.completedAt } : {}),
  };
  const result = store.finalizeSession(input);
  if (result.outcome !== "finalized") throw new Error(`Expected ${idempotencyKey} to finalize.`);
  return { id: result.session.id, record: result.session };
}

function recordKnowledge(
  store: WorkIntelligenceStore,
  root: string,
  idempotencyKey: string,
  title: string,
  body: string,
  options: { appliesTo?: string[]; supersedesId?: string } = {},
): string {
  const result = store.recordKnowledge({
    projectRoot: root,
    idempotencyKey,
    kind: "pattern",
    title,
    body,
    tags: ["synthetic", "d1"],
    ...(options.appliesTo ? { appliesTo: options.appliesTo } : {}),
    ...(options.supersedesId ? { supersedesId: options.supersedesId } : {}),
  });
  if (result.outcome !== "knowledge_recorded") throw new Error(`Expected ${idempotencyKey} to create Knowledge.`);
  return result.knowledge.id;
}

function contextFor(store: WorkIntelligenceStore, root: string, task: string): ContextResult {
  const result = store.getContext(root, { task });
  if (result.outcome !== "context") throw new Error("Expected focused synthetic context.");
  if (!result.relevant) throw new Error("Expected focused context to include relevant results.");
  return result;
}

function directRecallIds(
  store: WorkIntelligenceStore,
  root: string,
  task: string,
  type: "session" | "knowledge",
): string[] {
  const result = store.recall({ projectRoot: root, q: task, limit: 20 });
  if (result.outcome !== "recall") throw new Error("Expected synthetic recall results.");
  return result.hits
    .filter((hit) => hit.type === type)
    .slice(0, 5)
    .map((hit) => hit.id);
}

function expectDirectListsKeepRecallOrder(
  context: ContextResult,
  sessionRecallIds: string[],
  knowledgeRecallIds: string[],
): void {
  const relevant = context.relevant;
  if (!relevant) throw new Error("Expected focused context to include relevant results.");
  expect(relevant.sessions.map((hit) => hit.id)).toEqual(sessionRecallIds.slice(0, relevant.sessions.length));
  expect(relevant.knowledge.map((hit) => hit.id)).toEqual(knowledgeRecallIds.slice(0, relevant.knowledge.length));
}

/** Every Session id of a Session section of the context, shown or listed as omitted: the reads' allowance. */
function undecidedSessionIds(context: ContextResult): Set<string> {
  const omitted = (context.omitted ?? []).filter((omission) =>
    ["relevant.sessions", "recentSessions", "recentDecisions"].includes(omission.section),
  );
  if (omitted.some((omission) => omission.moreIds)) throw new Error("Expected every omitted Session id to be listed.");
  return new Set([
    ...context.relevant!.sessions.map((session) => session.id),
    ...context.recentSessions.map((session) => session.id),
    ...context.recentDecisions.map((decision) => decision.sessionId),
    ...omitted.flatMap((omission) => omission.ids ?? []),
  ]);
}

/**
 * A source Session linked first to `linked`, then to two older Sessions, in a project whose twelve most recent Sessions
 * are eleven long fillers and `linked`, the oldest of them. The context is over its budget before the fit, so the fit's
 * first step moves `linked` from recentSessions to the omitted list: it becomes excluded only after the fit.
 */
function sourceWithCrowdedLink(store: WorkIntelligenceStore, root: string, linkedAs: "parent" | "related") {
  const linked = finalizeSession(store, root, "m1-linked", "Workshop shelf inventory", "Counted fictional shelves.", {
    completedAt: `${LATER_YEAR}-02-01T00:00:00.000Z`,
  });
  const older = [0, 1].map(
    (index) =>
      finalizeSession(store, root, `m1-older-${index}`, `Archive drawer note ${index}`, "A fictional drawer.", {
        completedAt: `${LATER_YEAR}-01-0${index + 1}T00:00:00.000Z`,
      }).id,
  );
  const source = finalizeSession(
    store,
    root,
    "m1-source",
    "Quartz relay alignment task",
    "The quartz relay alignment task passed.",
    {
      completedAt: `${LATER_YEAR}-01-05T00:00:00.000Z`,
      ...(linkedAs === "parent"
        ? { parentSessionId: linked.id, relatedSessionIds: older }
        : { relatedSessionIds: [linked.id, ...older] }),
    },
  );
  for (let index = 0; index < 11; index += 1) {
    finalizeSession(store, root, `m1-filler-${index}`, `Filler ${index} ${LONG_TITLE}`, "A fictional filler.", {
      decisions: [LONG_DECISION, LONG_DECISION],
      completedAt: `${LATER_YEAR}-03-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
    });
  }
  return { linked: linked.id, older, source: source.id };
}

/**
 * The Session supplements the context chose, in order: those shown, then those the budget left out (listed under
 * `relevant.supplements`; the fit drops supplements from the end).
 */
function chosenSessionSupplements(context: ContextResult): string[] {
  const shown = (context.relevant!.supplements ?? []).filter((item) => item.type === "session").map((item) => item.id);
  const left = context.omitted?.find((omission) => omission.section === "relevant.supplements");
  if (left?.moreIds) throw new Error("Expected every left-out supplement to be listed.");
  return [...shown, ...(left?.ids ?? [])];
}

describe("task-aware context supplements", () => {
  it("adds compact one-hop related Session and applied Knowledge pointers with trust flags", () => {
    const { root, store } = createTrackedProject();
    const knowledgeId = recordKnowledge(
      store,
      root,
      "d1-supplement-trust-knowledge",
      "Pattern: ceramic nozzle recovery",
      "Reverse the nozzle before flushing ceramic residue from the line.",
      { appliesTo: ["src/ceramic-line.ts"] },
    );
    const related = finalizeSession(
      store,
      root,
      "d1-related",
      "Workshop packing checklist",
      "A fictional record of tools returned to storage.",
    );
    const source = finalizeSession(
      store,
      root,
      "d1-task-source",
      "Opal flow calibration task",
      "The opal flow calibration task verified the pressure return sequence.",
      {
        relatedSessionIds: [related.id],
        appliedKnowledgeIds: [knowledgeId],
        completedAt: `${LATER_YEAR}-01-01T00:00:00.000Z`,
      },
    );
    finalizeSession(store, root, "d1-later-contradiction", "Routine line check", "A fictional follow-up check.", {
      contradictedKnowledgeIds: [knowledgeId],
      changedFiles: ["src/ceramic-line.ts"],
      completedAt: `${LATER_YEAR}-01-02T00:00:00.000Z`,
    });

    const context = contextFor(store, root, "opal flow calibration");
    const supplements = context.relevant!.supplements ?? [];
    const sessionSupplement = supplements.find((item) => item.id === related.id);
    const knowledgeSupplement = supplements.find((item) => item.id === knowledgeId);

    expect(context.relevant!.sessions.map((hit) => hit.id)).toContain(source.id);
    expect(sessionSupplement).toEqual({
      type: "session",
      id: related.id,
      title: "Workshop packing checklist",
      includedBecause: { kind: "related_session", sourceSessionId: source.id, relation: "related" },
    });
    expect(knowledgeSupplement).toMatchObject({
      type: "knowledge",
      id: knowledgeId,
      title: "Pattern: ceramic nozzle recovery",
      includedBecause: { kind: "applied_knowledge", sourceSessionId: source.id },
      possiblyStale: true,
      needsReview: true,
    });
    expect(Object.keys(knowledgeSupplement ?? {}).sort()).toEqual(
      ["id", "includedBecause", "needsReview", "possiblyStale", "title", "type"].sort(),
    );
    expect(JSON.stringify(supplements)).not.toMatch(/excerpt|score|openItems/);
    expect(supplements.length).toBeLessThanOrEqual(4);
  });

  it("adds a direct parent Session pointer when its wording does not match the task", () => {
    const { root, store } = createTrackedProject();
    const parent = finalizeSession(
      store,
      root,
      "d1-live-parent",
      "Archive shelf maintenance record",
      "A fictional parent record with unrelated wording.",
    );
    const source = finalizeSession(
      store,
      root,
      "d1-live-parent-source",
      "Jade relay alignment task",
      "The jade relay alignment task completed its fictional checks.",
      { parentSessionId: parent.id },
    );

    const context = contextFor(store, root, "jade relay alignment");

    expect(context.relevant!.sessions.map((hit) => hit.id)).toContain(source.id);
    expect(context.relevant!.supplements).toContainEqual({
      type: "session",
      id: parent.id,
      title: "Archive shelf maintenance record",
      includedBecause: { kind: "related_session", sourceSessionId: source.id, relation: "parent" },
    });
  });

  it("keeps direct Session and Knowledge hits in the same order under a tight response budget", () => {
    const { root, store } = createTrackedProject();
    const omittedDirect = finalizeSession(
      store,
      root,
      "d1-tight-direct-target",
      "Quartz calibration task reference",
      `The quartz calibration task reference was checked. ${LONG_DECISION}`,
      { decisions: [LONG_DECISION, LONG_DECISION, LONG_DECISION] },
    );
    const appliedKnowledgeIds = [0, 1, 2, 3].map((index) =>
      recordKnowledge(
        store,
        root,
        `d1-tight-applied-${index}`,
        `Pattern: iridium fastener ${index}`,
        "A fictional fastener is stored with its matching tool.",
      ),
    );
    const source = finalizeSession(
      store,
      root,
      "d1-tight-source",
      "Quartz relay alignment calibration task",
      `The quartz relay alignment calibration task passed. ${LONG_DECISION}`,
      {
        relatedSessionIds: [omittedDirect.id],
        appliedKnowledgeIds,
        decisions: [LONG_DECISION, LONG_DECISION],
        completedAt: `${LATER_YEAR}-01-07T00:00:00.000Z`,
      },
    );
    for (let index = 0; index < 3; index += 1) {
      finalizeSession(
        store,
        root,
        `d1-tight-filler-${index}`,
        `Quartz relay alignment calibration check ${index} ${LONG_TITLE}`,
        `The quartz relay alignment calibration check ${index} passed. ${LONG_DECISION}`,
        { decisions: [LONG_DECISION, LONG_DECISION], completedAt: `${LATER_YEAR}-01-0${index + 3}T00:00:00.000Z` },
      );
    }
    for (let index = 0; index < 5; index += 1) {
      recordKnowledge(
        store,
        root,
        `d1-tight-direct-knowledge-${index}`,
        `Pattern: quartz relay alignment calibration ${index} ${LONG_TITLE.repeat(2)}`,
        `The quartz relay alignment calibration pattern ${index} documents a fictional sequence. ${LONG_DECISION.repeat(2)}`,
      );
    }
    for (let index = 0; index < 12; index += 1) {
      recordKnowledge(
        store,
        root,
        `d1-tight-recent-noise-${index}`,
        `Pattern: unrelated recent fixture ${index}`,
        "A newer fictional fixture that does not match the focused task.",
      );
    }

    const task = "quartz relay alignment calibration";
    const expectedSessionIds = directRecallIds(store, root, task, "session");
    const expectedKnowledgeIds = directRecallIds(store, root, task, "knowledge");
    const context = contextFor(store, root, task);
    const omittedSessions = context.omitted?.find((item) => item.section === "relevant.sessions");
    const omittedSupplements = context.omitted?.find((item) => item.section === "relevant.supplements");

    expectDirectListsKeepRecallOrder(context, expectedSessionIds, expectedKnowledgeIds);
    expect(context.relevant!.sessions.map((hit) => hit.id)).toContain(source.id);
    expect(JSON.stringify(omittedSessions)).toContain(omittedDirect.id);
    expect(context.relevant!.supplements?.map((item) => item.id) ?? []).not.toContain(omittedDirect.id);
    // How many supplements fit depends on a few characters of budget, and the project root (whose length differs per
    // OS temp directory) is part of it. Whatever fits, supplements never repeat a direct hit, and any that were left
    // out are counted under a budget pointer when that pointer fits.
    const directIds = new Set([...context.relevant!.sessions, ...context.relevant!.knowledge].map((hit) => hit.id));
    expect((context.relevant!.supplements ?? []).filter((item) => directIds.has(item.id))).toEqual([]);
    if (omittedSupplements) {
      expect(omittedSupplements.count).toBeGreaterThan(0);
      expect(omittedSupplements.reasons).toEqual(expect.arrayContaining([expect.stringContaining("預算")]));
    }
    expect(JSON.stringify(context).length).toBeLessThanOrEqual(9_800);
    expect(context.relevant!.sessions.map((hit) => hit.id)).not.toContain(omittedDirect.id);
    expect(expectedSessionIds).toContain(omittedDirect.id);
  });

  it("counts a cut supplement read's partial completeness in the fit, so a context at its limit still fits", () => {
    const { root, store } = createTrackedProject();
    const source = finalizeSession(
      store,
      root,
      "f5a-source",
      "Quartz relay alignment calibration task",
      `The quartz relay alignment calibration task passed. ${LONG_DECISION}`,
      { decisions: [LONG_DECISION, LONG_DECISION], completedAt: `${LATER_YEAR}-01-07T00:00:00.000Z` },
    );
    // Voided parents ahead of every live link: the parents read is cut, and the context says so.
    for (let index = 0; index < 40; index += 1) {
      const voided = finalizeSession(store, root, `f5a-voided-${index}`, `Withdrawn ${index}`, "Withdrawn.");
      store.linkSessions({ sessionId: source.id, relatedSessionId: voided.id, relation: "continues", linked: true });
      store.setSessionVoid({ sessionId: voided.id, voided: true, reason: "test" });
    }
    // Enough long hits that the context is trimmed to its limit.
    for (let index = 0; index < 6; index += 1) {
      finalizeSession(
        store,
        root,
        `f5a-filler-${index}`,
        `Quartz relay alignment calibration check ${index} ${LONG_TITLE}`,
        `The quartz relay alignment calibration check ${index} passed. ${LONG_DECISION}`,
        { decisions: [LONG_DECISION, LONG_DECISION], completedAt: `${LATER_YEAR}-01-0${index + 1}T00:00:00.000Z` },
      );
      recordKnowledge(
        store,
        root,
        `f5a-knowledge-${index}`,
        `Pattern: quartz relay alignment calibration ${index} ${LONG_TITLE.repeat(2)}`,
        `The quartz relay alignment calibration pattern ${index}. ${LONG_DECISION.repeat(2)}`,
      );
    }
    const context = contextFor(store, root, "quartz relay alignment calibration");
    expect(context.relevant!.sessions.map((hit) => hit.id)).toContain(source.id);
    expect(context.omitted?.length ?? 0).toBeGreaterThan(0);
    expect(context.completeness).toMatchObject({
      state: "partial",
      reason: "work_budget",
      unresumable: { window: "context.supplementLinks" },
    });
    const length = JSON.stringify(context).length;
    expect(length).toBeLessThanOrEqual(9_800);
    // At the limit: what was trimmed would not have fitted beside the marker, so the room left is less than one record.
    expect(9_800 - length).toBeLessThan(JSON.stringify(context.relevant!.knowledge[0]).length);
  });

  it("does not duplicate a Session already present in the direct relevant list", () => {
    const { root, store } = createTrackedProject();
    const related = finalizeSession(
      store,
      root,
      "d1-direct-related",
      "Amethyst valve recovery task",
      "A direct fixture for the same task.",
    );
    const source = finalizeSession(
      store,
      root,
      "d1-direct-source",
      "Amethyst valve recovery task procedure",
      "The amethyst valve recovery task procedure was verified.",
      { relatedSessionIds: [related.id] },
    );

    const context = contextFor(store, root, "amethyst valve recovery");
    expect(context.relevant!.sessions.map((hit) => hit.id)).toContain(source.id);
    expect(context.relevant!.sessions.map((hit) => hit.id)).toContain(related.id);
    expect(context.relevant!.supplements?.map((item) => item.id) ?? []).not.toContain(related.id);
  });

  it("excludes archived or superseded Knowledge and voided Sessions and sources", () => {
    const { root, store } = createTrackedProject();
    const archivedKnowledgeId = recordKnowledge(
      store,
      root,
      "d1-archived-knowledge",
      "Pattern: stored amber valve",
      "Keep the fictional valve in a labeled container.",
    );
    const supersededKnowledgeId = recordKnowledge(
      store,
      root,
      "d1-superseded-knowledge",
      "Pattern: old violet seal",
      "The old seal uses a fictional adhesive.",
    );
    const voidedLinked = finalizeSession(
      store,
      root,
      "d1-voided-linked",
      "Old inspection record",
      "A fictional old inspection.",
    );
    const liveSource = finalizeSession(
      store,
      root,
      "d1-exclusion-source",
      "Hazel engine check",
      "The hazel engine check inspected only fictional parts.",
      {
        parentSessionId: voidedLinked.id,
        appliedKnowledgeIds: [archivedKnowledgeId, supersededKnowledgeId],
      },
    );
    store.updateKnowledge({ projectRoot: root, knowledgeId: archivedKnowledgeId, status: "archived" });
    recordKnowledge(
      store,
      root,
      "d1-replacement-knowledge",
      "Pattern: current violet seal",
      "The replacement seal uses a fictional clamp.",
      { supersedesId: supersededKnowledgeId },
    );
    store.setSessionVoid({ sessionId: voidedLinked.id, voided: true, reason: "Synthetic void fixture." });

    const voidedSourceKnowledgeId = recordKnowledge(
      store,
      root,
      "d1-voided-source-knowledge",
      "Pattern: plum fastener",
      "A fictional latch turns once before release.",
    );
    const voidedSource = finalizeSession(
      store,
      root,
      "d1-voided-source-session",
      "Lilac compressor inspection",
      "The lilac compressor inspection checked a fictional latch.",
      { appliedKnowledgeIds: [voidedSourceKnowledgeId] },
    );
    store.setSessionVoid({ sessionId: voidedSource.id, voided: true, reason: "Synthetic void fixture." });

    const liveContext = contextFor(store, root, "hazel engine check");
    expect(liveContext.relevant!.sessions.map((hit) => hit.id)).toContain(liveSource.id);
    expect(liveContext.relevant!.supplements?.map((item) => item.id) ?? []).not.toContain(voidedLinked.id);
    expect(liveContext.relevant!.supplements?.map((item) => item.id) ?? []).not.toContain(archivedKnowledgeId);
    expect(liveContext.relevant!.supplements?.map((item) => item.id) ?? []).not.toContain(supersededKnowledgeId);

    const voidedSourceContext = contextFor(store, root, "lilac compressor inspection");
    expect(voidedSourceContext.relevant!.sessions.map((hit) => hit.id)).not.toContain(voidedSource.id);
    expect(voidedSourceContext.relevant!.supplements?.map((item) => item.id) ?? []).not.toContain(
      voidedSourceKnowledgeId,
    );
  });

  it("does not produce supplements without task or paths", () => {
    const { root, store } = createTrackedProject();
    const knowledgeId = recordKnowledge(
      store,
      root,
      "d1-no-focus-knowledge",
      "Pattern: indigo fastening",
      "Use a fictional hand tool.",
    );
    const parent = finalizeSession(
      store,
      root,
      "d1-no-focus-parent",
      "Archive shelf notes",
      "A fictional parent record.",
    );
    finalizeSession(store, root, "d1-no-focus-source", "Jade index task", "The jade index task was completed.", {
      parentSessionId: parent.id,
      appliedKnowledgeIds: [knowledgeId],
    });

    const context = store.getContext(root);
    if (context.outcome !== "context") throw new Error("Expected un-focused synthetic context.");
    expect(context.relevant).toBeUndefined();
    expect(JSON.stringify(context)).not.toContain("supplements");
  });

  it("keeps reading related links past a Session the fit then omits from recentSessions (review M1, case 1)", () => {
    const { root, store } = createTrackedProject();
    const { linked, older, source } = sourceWithCrowdedLink(store, root, "related");
    const context = contextFor(store, root, "quartz relay alignment");
    expect(context.relevant!.sessions.map((hit) => hit.id)).toContain(source);
    expect(context.recentSessions.map((session) => session.id)).not.toContain(linked);
    expect(JSON.stringify(context.omitted)).toContain("recentSessions");
    // A read after the fit passes over `linked` (now omitted) and takes the next two related links.
    expect(chosenSessionSupplements(context)).toEqual(older);
    expect(context.completeness).toEqual({ state: "complete" });
  });

  it("opens a related slot when the fit excludes the source's parent (review M1, case 3)", () => {
    const { root, store } = createTrackedProject();
    const { linked, older, source } = sourceWithCrowdedLink(store, root, "parent");
    const context = contextFor(store, root, "quartz relay alignment");
    expect(context.relevant!.sessions.map((hit) => hit.id)).toContain(source);
    expect(context.recentSessions.map((session) => session.id)).not.toContain(linked);
    // The parent is omitted after the fit, so both slots go to related Sessions, as a read after the fit gives.
    expect(chosenSessionSupplements(context)).toEqual(older);
    expect(context.completeness).toEqual({ state: "complete" });
  });

  it("chooses from applied Knowledge whose pointer the fit forgot, as a read after the fit would (review M1, case 2)", () => {
    const { root, store } = createTrackedProject();
    const knowledgeIds = Array.from({ length: 14 }, (_, index) =>
      recordKnowledge(
        store,
        root,
        `m1-path-${index}`,
        `Pattern: drawer ${index} ${LONG_TITLE.slice(0, -40)}`,
        `Body ${index}.`,
        {
          appliesTo: ["src/valve.ts"],
        },
      ),
    );
    for (let index = 0; index < 6; index += 1) {
      finalizeSession(store, root, `m1-path-filler-${index}`, `Filler ${index} ${LONG_TITLE}`, "A fictional filler.", {
        decisions: [LONG_DECISION, LONG_DECISION],
        changedFiles: ["src/valve.ts"],
      });
    }
    const related = [0, 1].map(
      (index) =>
        finalizeSession(
          store,
          root,
          `m1-path-related-${index}`,
          `Archive drawer note ${index}`,
          "A fictional drawer.",
          {
            completedAt: `2020-01-0${index + 1}T00:00:00.000Z`,
          },
        ).id,
    );
    // Seven short Sessions newer than the related ones keep those out of the twelve most recent Sessions.
    for (let index = 0; index < 7; index += 1) {
      finalizeSession(store, root, `m1-path-short-${index}`, `Short ${index}`, "Brief.", {
        completedAt: `2021-01-0${index + 1}T00:00:00.000Z`,
      });
    }
    const source = finalizeSession(
      store,
      root,
      "m1-path-source",
      "Quartz relay alignment task",
      "The quartz relay alignment task passed.",
      { appliedKnowledgeIds: knowledgeIds, relatedSessionIds: related, changedFiles: ["src/valve.ts"] },
    );
    const result = store.getContext(root, { task: "quartz relay alignment", paths: ["src/valve.ts"] });
    if (result.outcome !== "context" || !result.relevant) throw new Error("Expected a focused context.");
    expect(result.relevant.sessions.map((hit) => hit.id)).toContain(source.id);
    const pathPointers = result.omitted?.find((omission) => omission.section === "relevant.knowledge");
    // The pointers ranked beyond the limit stay counted: every applied Knowledge not shown in full.
    const inFull = new Set([...result.relevant.knowledge, ...result.recentKnowledge].map((hit) => hit.id));
    expect(pathPointers?.count).toBe(knowledgeIds.filter((id) => !inFull.has(id)).length);
    // The fitted context excludes what it shows or lists; a read after the fit offers the source one applied Knowledge it
    // does not exclude, then one related link, in the source's two slots. Knowledge ids are never link endpoints, so
    // the related read's limit does not depend on which Knowledge the fit excluded.
    const excluded = new Set([
      ...result.relevant.sessions.map((hit) => hit.id),
      ...result.relevant.knowledge.map((hit) => hit.id),
      ...(result.omitted ?? []).filter((o) => o.section !== "relevant.supplements").flatMap((o) => o.ids ?? []),
    ]);
    const shown = result.relevant.supplements ?? [];
    const left = result.omitted?.find((omission) => omission.section === "relevant.supplements")?.ids ?? [];
    const chosen = [...shown.map((item) => item.id), ...left];
    expect(chosen).toHaveLength(2);
    expect(knowledgeIds).toContain(chosen[0]);
    expect(excluded.has(chosen[0]!)).toBe(false);
    expect(chosen[1]).toBe(related[0]);
    expect(result.completeness).toEqual({ state: "complete" });
  });

  it("reads parents and related Sessions as their own index ranges, each within its own limit", () => {
    const { root, store } = createTrackedProject();
    const db = (store as unknown as { db: DatabaseSync }).db;
    const pausedRoot = mkdtempSync(join(tmpdir(), "worklog-d1-paused-"));
    roots.push(pausedRoot);
    const paused = store.addProject("Synthetic D1 paused", pausedRoot);
    store.updateProject(paused.id, { status: "tracked" });
    const source = finalizeSession(store, root, "meter-source", "Quartz relay alignment", "Aligned the quartz relay.");
    const parent = finalizeSession(store, root, "meter-parent", "Workshop bench layout", "Laid out the bench.");
    const contextOf = () => contextFor(store, root, "quartz relay alignment");
    const parentSupplement = (context: ContextResult) =>
      context.relevant!.supplements?.find((item) => item.id === parent.id);
    // 5,000 related links ahead of the parent link, alternating a Session of this project and one of a paused project.
    const near = finalizeSession(store, root, "meter-near", "Workbench neighbour", "Elsewhere.");
    const far = finalizeSession(store, pausedRoot, "meter-far", "Paused neighbour", "Elsewhere.");
    store.updateProject(paused.id, { status: "paused" });
    const template = (id: string) =>
      db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Record<string, unknown>;
    const [addNear, addFar] = [copyRows(db, "sessions", template(near.id)), copyRows(db, "sessions", template(far.id))];
    const insert = db.prepare(
      `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
       VALUES (?, ?, ?, ?, 'web', '${LATER_YEAR}-01-01T00:00:00.000Z')`,
    );
    db.exec("BEGIN");
    for (let index = 0; index < 5_000; index += 1) {
      const id = `meter-n-${index}`;
      (index % 2 === 0 ? addNear : addFar)({ id, idempotency_key: id });
      insert.run(`meter-l-${index}`, source.id, id, "related");
    }
    db.exec("COMMIT");
    store.linkSessions({ sessionId: source.id, relatedSessionId: parent.id, relation: "continues", linked: true });

    buildProjections(store);
    const probed = withReadProbe(db, contextOf);
    expect(parentSupplement(probed.value)?.includedBecause).toEqual({
      kind: "related_session",
      sourceSessionId: source.id,
      relation: "parent",
    });
    expect(probed.value.completeness).toEqual({ state: "complete" });
    const rowsOf = (sql: string) => probed.totals.bySql.get(sql.replace(/\s+/g, " ").trim())?.rows ?? 0;
    // The parents read is one range: the parent, and nothing to tell past it. The related read has its own limit (2,
    // whatever the parents read found): two Sessions of this project, the paused one between them, and one row to tell
    // "more".
    expect(rowsOf(LINK_READS.parents)).toBeLessThanOrEqual(3);
    expect(rowsOf(LINK_READS.parents)).toBeGreaterThan(0);
    expect(rowsOf(LINK_READS.related)).toBeLessThanOrEqual(4);
    expect(rowsOf(LINK_READS.all)).toBe(0);

    // Voided parents ahead of the live one, more than the read's limit and the ids already shown, fill the parents read:
    // the live parent is not read, and the context says so.
    db.prepare("DELETE FROM session_links WHERE session_id = ? AND related_session_id = ?").run(source.id, parent.id);
    for (const name of Array.from({ length: 40 }, (_, index) => `meter-voided-${index}`)) {
      const voided = finalizeSession(store, root, name, `Voided ${name}`, "Withdrawn.");
      store.linkSessions({ sessionId: source.id, relatedSessionId: voided.id, relation: "continues", linked: true });
      store.setSessionVoid({ sessionId: voided.id, voided: true, reason: "test" });
    }
    store.linkSessions({ sessionId: source.id, relatedSessionId: parent.id, relation: "continues", linked: true });
    const cut = contextOf();
    expect(parentSupplement(cut)).toBeUndefined();
    expect(cut.completeness).toMatchObject({
      state: "partial",
      reason: "work_budget",
      unresumable: { window: "context.supplementLinks" },
    });

    // Knowledge shown in the context is no link endpoint, so it adds nothing to the link reads' allowance.
    for (let index = 0; index < 4; index += 1) {
      recordKnowledge(
        store,
        root,
        `meter-k-${index}`,
        `Quartz relay alignment note ${index}`,
        "Quartz relay alignment.",
      );
    }
    buildProjections(store);
    const withKnowledge = withReadProbe(db, contextOf);
    const undecided = undecidedSessionIds(withKnowledge.value).size;
    expect(withKnowledge.value.relevant!.knowledge.length).toBeGreaterThan(0);
    // Every id the context left out is Knowledge too (before: each shown or left-out Knowledge id added a row per range).
    expect((withKnowledge.value.omitted ?? []).map((omission) => omission.section)).not.toContain("recentSessions");
    const parentRows = withKnowledge.totals.bySql.get(LINK_READS.parents.replace(/\s+/g, " ").trim())?.rows ?? 0;
    // One source with voided parents: its limit (2) plus one row per Session id of a Session section, plus the row that
    // tells "more".
    expect(parentRows).toBe(2 + undecided + 1);
  });
});

describe("supplements: one selector after the fit (review r6, R2 as restated in r6b)", () => {
  // B6 is reproduced in tests/redesign/fixed/review-r6-supplements.test.ts.
  it.each(["related", "parent"] as const)(
    "B7: with the neighbour's second row, a fit that omits the %s neighbour leaves the result of a read after the fit",
    (linkedAs) => {
      const { root, store } = createTrackedProject();
      const db = (store as unknown as { db: DatabaseSync }).db;
      const { linked, older, source } = sourceWithCrowdedLink(store, root, linkedAs);
      // The neighbour's second row, as an import can bring it (linked → source `related`), read before the older links.
      const unlinkOlder = db.prepare("DELETE FROM session_links WHERE session_id = ? AND related_session_id = ?");
      for (const id of older) unlinkOlder.run(source, id);
      db.prepare(
        `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
         VALUES ('r6-reverse', ?, ?, 'related', 'web', '${LATER_YEAR}-01-01T00:00:00.000Z')`,
      ).run(linked, source);
      for (const id of older)
        store.linkSessions({ sessionId: source, relatedSessionId: id, relation: "related", linked: true });
      buildProjections(store);
      const probed = withReadProbe(db, () => contextFor(store, root, "quartz relay alignment"));
      const context = probed.value;
      expect(context.recentSessions.map((session) => session.id)).not.toContain(linked);
      expect(chosenSessionSupplements(context)).toEqual(older);
      expect(context.completeness).toEqual({ state: "complete" });
      // Both rows of the neighbour are read and paid for, then the two older links.
      const rows = probed.totals.bySql.get(LINK_READS.related.replace(/\s+/g, " ").trim())?.rows ?? 0;
      expect(rows).toBeGreaterThanOrEqual(linkedAs === "related" ? 4 : 3);
    },
  );
});
