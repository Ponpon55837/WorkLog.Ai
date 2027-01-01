import { rmSync } from "node:fs";
import { builtBeforeReads } from "../helpers/build-projections.js";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { FinalizeSessionInput } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { undoSchemaMigration } from "../helpers/schema-migration-fixture.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) {
    store.close();
  }
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function setup() {
  const root = makeTemporaryDirectory("work-intelligence-void-test-");
  tempDirs.push(root);
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  stores.push(store);
  const project = store.addProject("Void project", root);
  store.updateProject(project.id, { status: "tracked" });
  const finalize = (key: string, overrides: Partial<FinalizeSessionInput> = {}) => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: `Beehive ${key} summary.`,
      workSummary: { outcomes: [], scope: [], decisions: [`Decision ${key}.`], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "not_run" },
      ...overrides,
    });
    if (result.outcome !== "finalized") {
      throw new Error("Expected finalize");
    }
    return result.session.id;
  };
  return { store, root, projectId: project.id, finalize };
}

describe("voiding Sessions", () => {
  it("hides a voided Session everywhere except its own detail, and restores it", () => {
    const { store, root, finalize } = setup();
    const kept = finalize("kept");
    const mistake = finalize("mistake");

    const voided = store.setSessionVoid({ sessionId: mistake, voided: true, reason: "Recorded as a test." });
    expect(voided).toMatchObject({
      outcome: "session_void_updated",
      duplicate: false,
      session: { id: mistake, voided: { reason: "Recorded as a test." } },
    });

    expect(store.listSessions().map((session) => session.id)).toEqual([kept]);
    expect(store.listSessions({ voided: "only" }).map((session) => session.id)).toEqual([mistake]);
    expect(store.listSessions({ voided: "include" })).toHaveLength(2);
    expect(store.getDashboardSummary().finalizedSessions).toBe(1);

    const report = store.getReport({ language: "zh-TW", period: "week" });
    expect(report.outcome === "report" && report.sessions.map((session) => session.id)).toEqual([kept]);

    const graph = store.getGraph({});
    expect(graph.outcome === "graph" && graph.nodes.some((node) => node.sessionId === mistake)).toBe(false);

    const context = store.getContext(root);
    if (context.outcome !== "context") {
      throw new Error("Expected context");
    }
    expect(context.recentSessions.map((session) => session.id)).toEqual([kept]);
    expect(context.recentDecisions.map((decision) => decision.sessionId)).toEqual([kept]);
    expect(context.metadataFollowUps.needsBackfill).toBe(1);

    const recall = store.recall({ q: "beehive mistake" });
    expect(recall.outcome === "recall" && recall.hits.map((hit) => hit.id)).not.toContain(mistake);

    const detail = store.getSessionDetail(mistake);
    expect(detail?.session.voided?.reason).toBe("Recorded as a test.");
    expect(detail?.voidHistory).toEqual([
      expect.objectContaining({ targetType: "session", action: "voided", reason: "Recorded as a test." }),
    ]);

    expect(store.setSessionVoid({ sessionId: mistake, voided: true, reason: "Again." })).toMatchObject({
      duplicate: true,
      session: { voided: { reason: "Recorded as a test." } },
    });

    const restored = store.setSessionVoid({ sessionId: mistake, voided: false });
    expect(restored).toMatchObject({ outcome: "session_void_updated", duplicate: false });
    expect(restored.outcome === "session_void_updated" && restored.session.voided).toBeUndefined();
    expect(store.listSessions()).toHaveLength(2);
    const afterRestore = store.recall({ q: "beehive mistake" });
    expect(afterRestore.outcome === "recall" && afterRestore.hits.map((hit) => hit.id)).toContain(mistake);
    expect(store.getSessionDetail(mistake)?.voidHistory.map((entry) => entry.action)).toEqual(["restored", "voided"]);
  });

  it("requires a reason, reports missing Sessions, and respects the project policy", () => {
    const { store, projectId, finalize } = setup();
    const sessionId = finalize("policy");

    expect(() => store.setSessionVoid({ sessionId, voided: true, reason: "  " })).toThrow(/reason/);
    expect(store.setSessionVoid({ sessionId: "missing", voided: true, reason: "x" })).toEqual({
      outcome: "not_found",
      sessionId: "missing",
    });
    store.updateProject(projectId, { status: "paused" });
    expect(store.setSessionVoid({ sessionId, voided: true, reason: "x" })).toMatchObject({
      outcome: "skipped",
      projectStatus: "paused",
    });
  });
});

describe("voiding evidence", () => {
  it("keeps voided evidence in detail but drops it from reports and the graph", () => {
    const { store, finalize } = setup();
    const sessionId = finalize("evidence");
    const attached = store.attachEvidence({
      sessionId,
      kind: "test-result",
      reference: "hive-tests.log",
      summary: "Wrong log attached.",
    });
    if (attached.outcome !== "evidence_attached") {
      throw new Error("Expected evidence");
    }
    const evidenceId = attached.evidence.id;

    const countAttached = () => {
      const report = store.getReport({ language: "zh-TW", period: "week" });
      return report.outcome === "report"
        ? report.evidence.filter((item) => item.reference === "hive-tests.log").length
        : -1;
    };
    const graphHasEvidence = () => {
      const graph = store.getGraph({});
      return graph.outcome === "graph" && graph.nodes.some((node) => node.kind === "evidence");
    };
    expect(countAttached()).toBe(1);
    expect(graphHasEvidence()).toBe(true);

    expect(store.setEvidenceVoid({ evidenceId, voided: true, reason: "Belongs to another run." })).toMatchObject({
      outcome: "evidence_void_updated",
      duplicate: false,
      evidence: { id: evidenceId, voided: { reason: "Belongs to another run." } },
    });
    expect(countAttached()).toBe(0);
    expect(graphHasEvidence()).toBe(false);
    const detail = store.getSessionDetail(sessionId);
    expect(detail?.evidence[0]?.voided?.reason).toBe("Belongs to another run.");
    expect(detail?.voidHistory[0]).toMatchObject({ targetType: "evidence", targetId: evidenceId });

    store.setEvidenceVoid({ evidenceId, voided: false });
    expect(countAttached()).toBe(1);
    expect(store.setEvidenceVoid({ evidenceId: "missing", voided: false })).toEqual({
      outcome: "not_found",
      evidenceId: "missing",
    });
  });
});

describe("correcting verification", () => {
  it("updates verification in place and keeps every change in the verification audit", () => {
    const { store, finalize } = setup();
    const sessionId = finalize("verify");

    const corrected = store.updateSessionVerification(sessionId, { status: "passed", summary: " pnpm test " }, "web");
    expect(corrected).toMatchObject({
      outcome: "updated",
      previous: { status: "not_run" },
      session: { verification: { status: "passed", summary: "pnpm test" } },
    });
    expect(store.updateSessionVerification(sessionId, { status: "passed", summary: "pnpm test" }, "web")).toMatchObject(
      {
        unchanged: true,
      },
    );

    store.updateSessionMetadata({
      sessionId,
      changedFiles: [],
      changedFilesMode: "merge",
      verification: { status: "failed", summary: "Flaky suite." },
    });
    expect(store.getSessionDetail(sessionId)?.verificationHistory).toEqual([
      expect.objectContaining({
        source: "agent",
        previous: { status: "passed", summary: "pnpm test" },
        resulting: { status: "failed", summary: "Flaky suite." },
      }),
      expect.objectContaining({ source: "web", previous: { status: "not_run" }, resulting: expect.anything() }),
    ]);
  });
});

describe("linking Sessions", () => {
  it("links a planning Session to its implementation both ways and surfaces the link in the Session and the graph", () => {
    const { store, root, finalize } = setup();
    const plan = finalize("plan", { title: "Plan the pollination scheduler" });
    const build = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "build",
      title: "Implement the pollination scheduler",
      summary: "Built it.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "passed" },
      parentSessionId: plan,
      relatedSessionIds: ["missing-session"],
    });
    if (build.outcome !== "finalized") {
      throw new Error("Expected finalize");
    }
    expect(build.referenceWarnings).toEqual([
      { id: "missing-session", list: "relatedSessionIds", code: "related_not_found" },
    ]);

    expect(store.getSessionDetail(build.session.id)?.links.items).toEqual([
      expect.objectContaining({ sessionId: plan, relation: "continues" }),
    ]);
    expect(store.getSessionDetail(plan)?.links.items).toEqual([
      expect.objectContaining({ sessionId: build.session.id, relation: "continued_by" }),
    ]);

    // Recall hits carry no links (1.8.0): the Session detail above is where they are read.
    const recall = store.recall({ q: "plan pollination" });
    const planHit = recall.outcome === "recall" ? recall.hits.find((hit) => hit.id === plan) : undefined;
    expect(planHit).toBeDefined();
    expect(planHit).not.toHaveProperty("related");

    const graph = store.getGraph({});
    expect(graph.outcome === "graph" && graph.edges.filter((edge) => edge.kind === "session_link")).toEqual([
      expect.objectContaining({ from: `session:${plan}`, to: `session:${build.session.id}` }),
    ]);

    store.setSessionVoid({ sessionId: build.session.id, voided: true, reason: "test" });
    expect(store.getSessionDetail(plan)?.links.items[0]).toMatchObject({ voided: true });
  });

  it("sends a link whose Sessions land on different graph pages so the pages can be joined", () => {
    const { store, finalize } = setup();
    const keys = Array.from({ length: 8 }, (_, index) => finalize(`paged-${index}`));
    const [first, last] = [keys[0]!, keys[keys.length - 1]!];
    store.linkSessions({ sessionId: last, relatedSessionId: first, relation: "related", linked: true }, "agent");

    const pages: Array<{ nodes: Set<string>; links: string[] }> = [];
    let cursor: string | undefined;
    do {
      const page = store.getGraph({ pageSize: 3, cursor });
      if (page.outcome !== "graph") {
        throw new Error("Expected a graph page");
      }
      pages.push({
        nodes: new Set(page.nodes.map((node) => node.id)),
        links: page.edges.filter((edge) => edge.kind === "session_link").map((edge) => edge.id),
      });
      cursor = page.nextCursor;
    } while (cursor && pages.length < 20);

    const linkId = `session_link:${last}:${first}`;
    const withLink = pages.filter((page) => page.links.includes(linkId));
    expect(withLink.length).toBeGreaterThan(0);
    expect(withLink.every((page) => !(page.nodes.has(`session:${first}`) && page.nodes.has(`session:${last}`)))).toBe(
      true,
    );
    const allNodes = new Set(pages.flatMap((page) => [...page.nodes]));
    expect(allNodes.has(`session:${first}`) && allNodes.has(`session:${last}`)).toBe(true);
  });

  it("replaces, removes, and rejects links", () => {
    const { store, projectId, finalize } = setup();
    const first = finalize("first");
    const second = finalize("second");

    expect(
      store.linkSessions({ sessionId: first, relatedSessionId: second, relation: "related", linked: true }, "agent"),
    ).toMatchObject({
      outcome: "session_link_updated",
      duplicate: false,
      links: { items: [expect.objectContaining({ sessionId: second, relation: "related" })] },
    });
    expect(
      store.linkSessions({ sessionId: first, relatedSessionId: second, relation: "related", linked: true }, "agent"),
    ).toMatchObject({
      duplicate: true,
    });
    expect(
      store.linkSessions({ sessionId: second, relatedSessionId: first, relation: "continues", linked: true }, "web"),
    ).toMatchObject({
      duplicate: false,
      links: { items: [expect.objectContaining({ sessionId: first, relation: "continues" })] },
    });
    expect(store.getSessionDetail(first)?.links.items).toEqual([expect.objectContaining({ relation: "continued_by" })]);

    expect(
      store.linkSessions({ sessionId: first, relatedSessionId: second, relation: "related", linked: false }, "agent"),
    ).toMatchObject({
      duplicate: false,
      links: { items: [], completeness: { state: "complete" } },
    });
    expect(
      store.linkSessions({ sessionId: first, relatedSessionId: first, relation: "related", linked: true }, "agent"),
    ).toMatchObject({
      outcome: "invalid_link",
    });
    expect(
      store.linkSessions({ sessionId: "missing", relatedSessionId: first, relation: "related", linked: true }, "agent"),
    ).toEqual({
      outcome: "not_found",
      sessionId: "missing",
    });
    store.updateProject(projectId, { status: "paused" });
    expect(
      store.linkSessions({ sessionId: first, relatedSessionId: second, relation: "related", linked: true }, "agent"),
    ).toMatchObject({
      outcome: "skipped",
    });
  });
});

describe("Session start and update times", () => {
  it("keeps a reported start, derives one from earlier events, and never invents one", () => {
    const { store, root } = setup();
    const base = {
      projectRoot: root,
      summary: "Times.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "passed" as const },
      completedAt: "2030-01-02T09:00:00.000Z",
    };
    const finalizeWith = (key: string, extra: Partial<FinalizeSessionInput>) => {
      const result = store.finalizeSession({ ...base, idempotencyKey: key, title: key, ...extra });
      if (result.outcome !== "finalized") {
        throw new Error("Expected finalize");
      }
      return result.session;
    };

    expect(finalizeWith("reported", { startedAt: "2030-01-01T15:00:00.000Z" })).toMatchObject({
      startedAt: "2030-01-01T15:00:00.000Z",
      completedAt: "2030-01-02T09:00:00.000Z",
    });
    expect(
      finalizeWith("derived", {
        events: [
          { type: "planning", summary: "Planned.", occurredAt: "2030-01-01T20:00:00.000Z" },
          { type: "execution", summary: "Built.", occurredAt: "2030-01-02T08:00:00.000Z" },
        ],
      }).startedAt,
    ).toBe("2030-01-01T20:00:00.000Z");
    expect(
      store.finalizeSession({
        ...base,
        idempotencyKey: "after-completion",
        title: "after-completion",
        startedAt: "2030-01-03T00:00:00.000Z",
      }),
    ).toMatchObject({ outcome: "rejected", code: "started_after_completed" });
    expect(finalizeWith("unknown", {}).startedAt).toBeUndefined();

    const unknown = store.listSessions({ voided: "include" }).find((session) => session.title === "unknown")!;
    store.updateSessionMetadata({
      sessionId: unknown.id,
      changedFiles: [],
      changedFilesMode: "merge",
      startedAt: "2030-01-02T07:30:00.000Z",
    });
    expect(store.getSessionById(unknown.id)?.startedAt).toBe("2030-01-02T07:30:00.000Z");
  });

  it("does not keep a start record's start that is after the backfilled completion, and says so (review F3b C2)", () => {
    const { store, root } = setup();
    const finalizeWith = (extra: Partial<FinalizeSessionInput>) =>
      store.finalizeSession({
        projectRoot: root,
        idempotencyKey: "rewritten-start",
        title: "Rewritten start",
        summary: "Times.",
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [],
        ...extra,
      } as FinalizeSessionInput);
    const started = finalizeWith({
      startedAt: "2026-04-10T09:00:00.000Z",
      completedAt: "2026-04-10T09:30:00.000Z",
      verification: { status: "in_progress" },
    });
    expect(started.outcome).toBe("finalized");
    const finished = finalizeWith({ completedAt: "2026-04-09T08:00:00.000Z", verification: { status: "passed" } });
    if (finished.outcome !== "finalized") throw new Error(`Expected finalized: ${finished.outcome}`);
    const stored = store.getSessionById(finished.session.id)!;
    expect(stored.completedAt).toBe("2026-04-09T08:00:00.000Z");
    expect(stored.startedAt).toBeUndefined();
    expect(finished.timestampWarnings?.join(" ")).toContain(
      "startedAt 2026-04-10T09:00:00.000Z is after completedAt 2026-04-09T08:00:00.000Z and was not applied",
    );
  });

  it("warns about supplied times that look estimated and still stores them", () => {
    const { store, root } = setup();
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    const finalizeWith = (key: string, extra: Partial<FinalizeSessionInput>) =>
      store.finalizeSession({
        projectRoot: root,
        idempotencyKey: key,
        title: key,
        summary: "Times.",
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [],
        verification: { status: "passed" },
        ...extra,
      });

    const justFinished = finalizeWith("just-finished", { startedAt: hoursAgo(1) });
    expect(justFinished.outcome === "finalized" && justFinished.timestampWarnings).toBeFalsy();

    const backfill = hoursAgo(48);
    const backfilled = finalizeWith("backfilled", { completedAt: backfill });
    expect(backfilled.outcome === "finalized" && backfilled.timestampWarnings?.[0]).toContain("before the server time");
    expect(backfilled.outcome === "finalized" && backfilled.session.completedAt).toBe(backfill);

    const inverted = finalizeWith("inverted", { startedAt: hoursAgo(-1) });
    expect(inverted.outcome === "finalized" && inverted.timestampWarnings?.join(" ")).toContain("was not applied");

    const longSpan = finalizeWith("long-span", { startedAt: hoursAgo(24 * 10) });
    expect(longSpan.outcome === "finalized" && longSpan.timestampWarnings?.join(" ")).toContain("days before");
  });

  it("records the server clock as completedAt for completedAtNow and labels the note", () => {
    const { store, finalize } = setup();
    const earlier = new Date(Date.now() - 3_600_000).toISOString();
    const sessionId = finalize("continued-work", { completedAt: earlier });
    const before = Date.now();

    const result = store.updateSessionMetadata({ sessionId, completedAtNow: true });
    const after = Date.now();
    const applied = store.getSessionById(sessionId)!.completedAt;
    expect(result).toMatchObject({ outcome: "updated", session: { id: sessionId, completedAt: applied } });
    expect(Date.parse(applied)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(applied)).toBeLessThanOrEqual(after);
    const detail = store.getSessionDetailForAgent({ sessionId });
    const note = detail.outcome === "session_detail" ? detail.events.find((event) => event.type === "note") : undefined;
    expect(note?.summary).toBe(`完成時間由 ${earlier} 更新為 ${applied}（伺服器時間，工作延續）。`);
    expect(note?.details).toMatchObject({
      field: "completedAt",
      previous: earlier,
      next: applied,
      source: "server_clock",
    });
  });

  it("does not apply completedAtNow when it would fall before startedAt", () => {
    const { store, finalize } = setup();
    const sessionId = finalize("clock-before-start", { completedAt: new Date(Date.now() - 3_600_000).toISOString() });
    const before = store.getSessionById(sessionId)!.completedAt;
    const futureStart = new Date(Date.now() + 3_600_000).toISOString();

    const result = store.updateSessionMetadata({ sessionId, completedAtNow: true, startedAt: futureStart });
    expect(result.outcome === "updated" && result.timestampWarnings?.join(" ")).toContain("was not applied");
    expect(store.getSessionById(sessionId)?.completedAt).toBe(before);
  });

  it("corrects completedAt with a note event instead of voiding and recreating the Session", () => {
    const { store, finalize } = setup();
    const sessionId = finalize("wrong-completion");
    const original = store.getSessionById(sessionId)!;
    const corrected = new Date(Date.parse(original.completedAt) - 2 * 3_600_000).toISOString();

    const result = store.updateSessionMetadata({
      sessionId,
      changedFiles: [],
      changedFilesMode: "merge",
      completedAt: corrected,
    });
    expect(result).toMatchObject({ outcome: "updated", session: { id: sessionId, completedAt: corrected } });
    expect(result.outcome === "updated" && result.timestampWarnings).toBeFalsy();
    const detail = store.getSessionDetailForAgent({ sessionId });
    const note = detail.outcome === "session_detail" ? detail.events.find((event) => event.type === "note") : undefined;
    expect(note?.summary).toContain(`完成時間由 ${original.completedAt} 更正為 ${corrected}`);
    expect(note?.details).toMatchObject({ field: "completedAt", previous: original.completedAt, next: corrected });

    const started = new Date(Date.parse(corrected) - 3_600_000).toISOString();
    store.updateSessionMetadata({ sessionId, changedFiles: [], changedFilesMode: "merge", startedAt: started });
    const beforeStart = new Date(Date.parse(started) - 60_000).toISOString();
    const rejected = store.updateSessionMetadata({
      sessionId,
      changedFiles: [],
      changedFilesMode: "merge",
      completedAt: beforeStart,
    });
    expect(rejected.outcome === "updated" && rejected.timestampWarnings?.[0]).toContain("was not applied");
    expect(store.getSessionById(sessionId)?.completedAt).toBe(corrected);

    const afterCompletion = new Date(Date.parse(corrected) + 60_000).toISOString();
    const ignored = store.updateSessionMetadata({
      sessionId,
      changedFiles: [],
      changedFilesMode: "merge",
      startedAt: afterCompletion,
    });
    expect(ignored.outcome === "updated" && ignored.timestampWarnings?.[0]).toContain("was not applied");
    expect(store.getSessionById(sessionId)?.startedAt).toBe(started);
  });

  it("moves updatedAt forward on every later change but not on finalize", () => {
    const { store, finalize } = setup();
    const sessionId = finalize("updates");
    const other = finalize("other");
    const created = store.getSessionById(sessionId)!;
    expect(created.updatedAt).toBe(created.createdAt);

    let last = created.updatedAt;
    const expectMoved = () => {
      const now = store.getSessionById(sessionId)!.updatedAt;
      expect(now >= last).toBe(true);
      last = now;
      return now;
    };
    const wait = () => {
      const until = Date.now() + 5;
      while (Date.now() < until) {
        // Timestamps have millisecond precision; wait until the change is observable.
      }
    };

    wait();
    store.updateSessionSummary({ sessionId, idempotencyKey: "u-1", mode: "append", summary: "Follow-up." });
    expect(expectMoved() > created.updatedAt).toBe(true);
    wait();
    store.attachEvidence({ sessionId, kind: "command", reference: "pnpm test" });
    const afterEvidence = expectMoved();
    wait();
    store.linkSessions({ sessionId, relatedSessionId: other, relation: "related", linked: true }, "agent");
    expect(expectMoved() > afterEvidence).toBe(true);
    expect(store.getSessionById(other)!.updatedAt).toBe(last);
    wait();
    store.updateSessionVerification(sessionId, { status: "passed" }, "web");
    expect(expectMoved() > afterEvidence).toBe(true);
  });

  it("moves the linked Sessions' updatedAt when finalize links them, like linking them later", () => {
    const { store, finalize } = setup();
    const plan = finalize("plan");
    const related = finalize("related");
    const untouched = finalize("untouched");
    const updatedAt = (id: string) => store.getSessionById(id)!.updatedAt;
    const untouchedAt = updatedAt(untouched);
    const until = Date.now() + 5;
    while (Date.now() < until) {
      // Timestamps have millisecond precision; wait until the change is observable.
    }

    const childInput = {
      parentSessionId: plan,
      relatedSessionIds: [related, plan, related, "missing-session"],
    };
    const child = finalize("child", childInput);
    const childSession = store.getSessionById(child)!;
    expect(childSession.updatedAt).toBe(childSession.createdAt);
    expect(updatedAt(plan)).toBe(childSession.createdAt);
    expect(updatedAt(related)).toBe(childSession.createdAt);
    expect(updatedAt(untouched)).toBe(untouchedAt);

    const later = Date.now() + 5;
    while (Date.now() < later) {
      // Timestamps have millisecond precision; wait until the change is observable.
    }
    expect(finalize("child", childInput)).toBe(child);
    expect(updatedAt(plan)).toBe(childSession.createdAt);
    expect(updatedAt(related)).toBe(childSession.createdAt);
  });

  it("backfills start and update times for Sessions written before the migration", () => {
    const databasePath = join(makeTemporaryDirectory("work-intelligence-times-"), "times.sqlite");
    tempDirs.push(dirname(databasePath));
    const root = makeTemporaryDirectory("work-intelligence-times-root-");
    tempDirs.push(root);
    const store = builtBeforeReads(new WorkIntelligenceStore(databasePath));
    const project = store.addProject("Times", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "legacy-times",
      title: "Legacy",
      summary: "Legacy.",
      changedFiles: [],
      verification: { status: "passed" },
      events: [{ type: "planning", summary: "Planned.", occurredAt: "2020-01-01T00:00:00.000Z" }],
    });
    if (finalized.outcome !== "finalized") {
      throw new Error("Expected finalize");
    }
    store.updateSessionSummary({
      sessionId: finalized.session.id,
      idempotencyKey: "legacy-edit",
      mode: "append",
      summary: "Edited later.",
    });
    const editedAt = store.getSessionById(finalized.session.id)!.updatedAt;
    store.close();

    const database = new DatabaseSync(databasePath);
    // Migration 57's stored-time triggers and migration 55's stamp guard name both columns; both are applied again
    // after version 6. Migrations 58, 59, 83 and 86 index the `walk_seq` column migration 55 adds, so they go first, and
    // migrations 82 and 92 index `started_at` and `updated_at`. A trigger of 91 names a column of 85, and one of
    // 94 fills a table of 85. The Knowledge feedback triggers of 84 write a table of 76.
    for (const version of [96, 95, 94, 93, 92, 91, 86, 85, 84, 83, 82, 79, 78, 77])
      undoSchemaMigration(database, version);
    undoSchemaMigration(database, 76);
    undoSchemaMigration(database, 59);
    undoSchemaMigration(database, 58);
    undoSchemaMigration(database, 57);
    undoSchemaMigration(database, 55);
    database.exec(`
      ALTER TABLE sessions DROP COLUMN started_at;
      ALTER TABLE sessions DROP COLUMN updated_at;
      DELETE FROM schema_migrations WHERE version = 6;
    `);
    database.close();

    const reopened = builtBeforeReads(new WorkIntelligenceStore(databasePath));
    stores.push(reopened);
    expect(reopened.getSessionById(finalized.session.id)).toMatchObject({
      startedAt: "2020-01-01T00:00:00.000Z",
      updatedAt: editedAt,
    });
  });
});
