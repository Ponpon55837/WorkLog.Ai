import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentReviewContext,
  AgentReviewRequest,
  FinalizeSessionInput,
  KnowledgeRecord,
  OverturnAgentReviewResult,
  SubmitAgentReviewVerdictsResult,
} from "../../packages/core/src/index.js";
import { AGENT_REVIEW_UNCHECKED_GUIDANCE } from "../../packages/storage/src/agent-review-unchecked.js";
import { MAX_STORED_APPLIES_TO_JSON_BYTES } from "../../packages/storage/src/applies-to-match.js";
import { KnowledgeService } from "../../packages/storage/src/knowledge-service.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { overturnAsListed } from "../helpers/agent-review-overturn.js";
import { spawnBounded } from "../helpers/bounded-process.js";
import { refusal } from "../../packages/storage/src/policy-helper.js";
import { stalenessPending, withholdStaleness } from "../helpers/staleness-pending.js";
import { buildProjections } from "../helpers/build-projections.js";
import { holdClock } from "../helpers/held-clock.js";
import { openedKnowledge } from "../helpers/opened-knowledge.js";
import { shownReminders } from "../helpers/attention-pages.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { asRead, type UnreadVerdict } from "../helpers/submit-as-read.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const REPOSITORY = resolve(import.meta.dirname, "../..");
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function setup(database = ":memory:") {
  const store = new WorkIntelligenceStore(database);
  buildProjections(store);
  stores.push(store);
  const db = (store as unknown as { db: DatabaseSync }).db;
  const root = makeTemporaryDirectory("work-intelligence-agent-review-knowledge-");
  tempDirs.push(root);
  const project = store.addProject("Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  holdClock();
  vi.setSystemTime(Date.UTC(2030, 0, 1));
  const tick = () => vi.setSystemTime(Date.now() + 60_000);

  const finalize = (key: string, changedFiles: string[], overrides: Partial<FinalizeSessionInput> = {}) => {
    tick();
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: `Fictional summary for ${key}.`,
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles,
      verification: { status: "passed" },
      ...overrides,
    });
    if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    return result.session.id;
  };
  const record = (key: string, appliesTo: string[] = [], body = `${key} body.`) => {
    tick();
    const result = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: key,
        kind: "gotcha",
        title: `Orchard ${key}`,
        body,
        appliesTo,
      },
      "agent",
    );
    if (result.outcome !== "knowledge_recorded") throw new Error("Expected recorded Knowledge.");
    return result.knowledge.id;
  };
  const read = (id: string): KnowledgeRecord => {
    for (const status of ["active", "archived"] as const) {
      const result = store.searchKnowledge({ projectRoot: root, status, limit: 100 });
      const found = result.outcome === "knowledge" ? result.items.find((item) => item.id === id) : undefined;
      if (found) return found;
    }
    throw new Error("Expected the Knowledge.");
  };
  const open = (key = "review-1"): AgentReviewRequest => {
    tick();
    const result = store.requestAgentReview({ projectRoot: root, idempotencyKey: key });
    if (result.outcome !== "agent_review_request") throw new Error(`Expected a request, got ${result.outcome}.`);
    return result.request;
  };
  const context = (requestId: string, cursor?: string): AgentReviewContext => {
    const result = store.getAgentReviewContext({ requestId, ...(cursor ? { cursor } : {}) });
    if (result.outcome !== "agent_review_context") throw new Error("Expected context.");
    return result;
  };
  /** Every page of the request's context, following `completeness.nextCursor`. */
  const pages = (requestId: string): AgentReviewContext[] => {
    const read = [context(requestId)];
    for (let last = read[0]!; last.completeness.state === "partial" && "nextCursor" in last.completeness;) {
      last = context(requestId, last.completeness.nextCursor);
      read.push(last);
    }
    return read;
  };
  const submit = (
    requestId: string,
    verdicts: UnreadVerdict[],
    key = "submit-1",
  ): Extract<SubmitAgentReviewVerdictsResult, { outcome: "agent_review_verdicts_submitted" }> => {
    tick();
    const result = store.submitAgentReviewVerdicts(asRead(store, { requestId, idempotencyKey: key, verdicts }));
    if (result.outcome !== "agent_review_verdicts_submitted") throw new Error(`Got ${result.outcome}.`);
    return result;
  };
  const overturn = (knowledgeId: string): OverturnAgentReviewResult => {
    tick();
    return overturnAsListed(store, db, { projectRoot: root, itemKind: "knowledge", itemId: knowledgeId });
  };
  const reviewed = () => {
    const result = store.listAgentReviewedKnowledge({ projectRoot: root });
    if (result.outcome !== "agent_reviewed_knowledge") throw new Error("Expected reviewed Knowledge.");
    return result.items;
  };
  const itemRow = (knowledgeId: string) =>
    db
      .prepare(
        `SELECT request_id, verdict, outcome, reason, knowledge_id, decided_at, overturned_at, source_session_id
         FROM agent_review_request_items WHERE item_kind = 'knowledge' AND item_id = ?`,
      )
      .get(knowledgeId);
  return {
    store,
    db,
    root,
    projectId: project.id,
    tick,
    finalize,
    record,
    read,
    open,
    context,
    pages,
    submit,
    overturn,
    reviewed,
    itemRow,
  };
}

function verdict(
  itemId: string,
  kind: "confirm" | "archive" | "supersede",
  extra: { knowledge?: { title: string; body: string } } = {},
): UnreadVerdict {
  return { itemKind: "knowledge", itemId, verdict: kind, reason: `Fictional reason to ${kind}.`, ...extra };
}

function staleKnowledge(fixture: ReturnType<typeof setup>, key: string): string {
  const id = fixture.record(key, [`src/${key}/**`]);
  fixture.finalize(`touch-${key}`, [`src/${key}/file.ts`]);
  return id;
}

/** The projection passes over the Knowledge from now on. */
function failDerivation(id: string): void {
  const derive = SESSION_PATHS.derive;
  vi.spyOn(SESSION_PATHS, "derive").mockImplementation((db, owner) => {
    if (owner.type === "knowledge" && owner.id === id) throw new Error("This Knowledge cannot be derived.");
    return derive(db, owner);
  });
}

describe("Agent review snapshot of Knowledge in doubt", () => {
  it("holds only active Knowledge that is possibly stale or contradicted", () => {
    const fixture = setup();
    const stale = fixture.record("stale", ["src/stale/**"]);
    const contradicted = fixture.record("contradicted", ["src/contradicted/**"]);
    const broad = fixture.record("broad", ["src/broad/**"]);
    const archived = fixture.record("archived", ["src/archived/**"]);
    fixture.record("untouched", ["src/untouched/**"]);
    fixture.record("plain");
    fixture.finalize("focused", ["src/stale/file.ts", "src/archived/file.ts"]);
    fixture.finalize("contradicting", [], { contradictedKnowledgeIds: [contradicted] });
    fixture.finalize("broad-session", [
      "src/broad/file.ts",
      ...Array.from({ length: 24 }, (_, index) => `vendor/file-${index}.ts`),
    ]);
    fixture.store.updateKnowledge({ projectRoot: fixture.root, knowledgeId: archived, status: "archived" }, "agent");
    expect(openedKnowledge(fixture.store, fixture.root, broad)).toMatchObject({ broadChangesSince: 1 });
    expect(fixture.read(broad).possiblyStale).toBeUndefined();

    const request = fixture.open();
    expect(request).toMatchObject({
      itemCount: 2,
      knowledgeCount: 2,
      decisionCount: 0,
      candidateCount: 0,
      openCount: 2,
    });
    expect(fixture.context(request.id).items.map((item) => [item.itemKind, item.id, item.state])).toEqual([
      ["knowledge", stale, "open"],
      ["knowledge", contradicted, "open"],
    ]);
    expect(fixture.itemRow(stale)).toMatchObject({ source_session_id: null, outcome: null });
  });

  it("holds the same Knowledge Attention lists for the project", () => {
    const fixture = setup();
    const stale = staleKnowledge(fixture, "stale");
    const contradicted = fixture.record("contradicted", ["src/contradicted/**"]);
    fixture.record("untouched", ["src/untouched/**"]);
    fixture.record("plain");
    fixture.finalize("contradicting", [], { contradictedKnowledgeIds: [contradicted] });
    const attention = fixture.store.getAttention({ projectId: fixture.projectId, kind: "knowledge" });
    if (attention.outcome !== "attention") throw new Error("Expected aggregate.");
    const request = fixture.open();
    const listed = fixture.context(request.id).items.map((item) => item.id);
    expect(
      shownReminders(attention.items)
        .map((item) => item.sourceId)
        .sort(),
    ).toEqual([contradicted, stale].sort());
    expect([...listed].sort()).toEqual(
      shownReminders(attention.items)
        .map((item) => item.sourceId)
        .sort(),
    );
    expect(fixture.store.listAgentReviewPending()).toMatchObject({ projects: [{ knowledgeCount: listed.length }] });
  });

  it("counts a Knowledge in doubt for two reasons once, and none that a person overturned", () => {
    const fixture = setup();
    const inDoubt = (state: string) => {
      const both = staleKnowledge(fixture, `${state}-both`);
      const contradicted = fixture.record(`${state}-contradicted`, [`src/${state}-contradicted/**`]);
      return { stale: staleKnowledge(fixture, `${state}-stale`), both, contradicted };
    };
    const open = inDoubt("open");
    const overturned = inDoubt("overturned");
    fixture.finalize("contradicting", [], {
      contradictedKnowledgeIds: [open.both, open.contradicted, overturned.both, overturned.contradicted],
    });
    const first = fixture.open();
    const ids = Object.values(overturned);
    fixture.submit(
      first.id,
      ids.map((id) => verdict(id, "confirm")),
    );
    fixture.store.cancelAgentReviewRequest(first.id);
    // Confirmed again after newer work: both of its confirmations are overturned, and it is still one Knowledge.
    fixture.finalize("touch-again", ["src/overturned-stale/file.ts"]);
    const second = fixture.open("review-2");
    fixture.submit(second.id, [verdict(overturned.stale, "confirm")], "submit-2");
    fixture.store.cancelAgentReviewRequest(second.id);
    for (const id of [...ids, overturned.stale])
      expect(fixture.overturn(id)).toMatchObject({ outcome: "agent_review_overturned" });

    expect(fixture.store.listAgentReviewPending()).toMatchObject({ projects: [{ knowledgeCount: 3 }] });
    const next = fixture.open("review-3");
    const listed = fixture.context(next.id).items.map((item) => item.id);
    expect(listed.sort()).toEqual(Object.values(open).sort());
  });

  it.each([
    ["whose derivation throws", (fixture: ReturnType<typeof setup>, id: string) => failDerivation(id)],
    [
      "with a scope above the load bound",
      ({ db }: ReturnType<typeof setup>, id: string) =>
        db
          .prepare("UPDATE knowledge SET applies_to_json = ? WHERE id = ?")
          .run(JSON.stringify(["src/skipped/**", "x".repeat(MAX_STORED_APPLIES_TO_JSON_BYTES)]), id),
    ],
  ])("counts a stale Knowledge once when a report comes against one %s", (_, breakIt) => {
    const fixture = setup();
    const skipped = staleKnowledge(fixture, "skipped");
    staleKnowledge(fixture, "healthy");
    expect(fixture.store.listAgentReviewPending()).toMatchObject({ projects: [{ knowledgeCount: 2 }] });
    breakIt(fixture, skipped);
    fixture.finalize("contradicting", [], { contradictedKnowledgeIds: [skipped] });

    const pending = fixture.store.listAgentReviewPending();
    expect(fixture.db.prepare("SELECT entity_id FROM projection_skips").all()).toEqual([{ entity_id: skipped }]);
    expect(pending).toMatchObject({ projects: [{ knowledgeCount: 2 }], completeness: stalenessPending("skipped") });
    expect(fixture.open()).toMatchObject({ itemCount: 2, knowledgeCount: 2 });
  });

  it("answers agent_review_not_needed when only broad Sessions touched the Knowledge", () => {
    const fixture = setup();
    fixture.record("broad", ["src/broad/**"]);
    fixture.finalize("broad-session", [
      "src/broad/file.ts",
      ...Array.from({ length: 24 }, (_, index) => `vendor/file-${index}.ts`),
    ]);
    expect(fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: "review-1" })).toMatchObject({
      outcome: "agent_review_not_needed",
    });
  });

  it("answers agent_review_unchecked, never agent_review_not_needed, while staleness cannot be told", () => {
    const fixture = setup();
    for (const key of ["first", "second", "third"]) staleKnowledge(fixture, key);
    const unchecked = {
      completeness: stalenessPending("newer_version"),
      reason: AGENT_REVIEW_UNCHECKED_GUIDANCE.newerVersion,
    };
    const restore = withholdStaleness(fixture.db);
    const empty = fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: "review-1" });
    expect(empty).toEqual({ outcome: "agent_review_unchecked", projectId: fixture.projectId, unchecked });
    // Nothing the Agent can act on: the project is not listed as pending (the list itself says it is pending).
    expect(fixture.store.listAgentReviewPending().projects).toEqual([]);

    fixture.finalize("decided", [], {
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [{ text: "Fictional autonomous choice.", origin: "agent_autonomous" }],
        verification: [],
        nextSteps: [],
      },
    });
    fixture.tick();
    const opened = fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: "review-2" });
    // omittedCount and remaining are the snapshot cap's leftovers only; Knowledge that could not be told is not in them.
    expect(opened).toMatchObject({
      outcome: "agent_review_request",
      request: { itemCount: 1, decisionCount: 1, knowledgeCount: 0, omittedCount: 0 },
      unchecked,
    });
    expect(opened).not.toHaveProperty("remaining");
    restore();

    // As the reason says: until the open request has ended, opening again answers with it.
    const again = (key: string) => {
      const result = fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: key });
      if (result.outcome !== "agent_review_request") throw new Error(`Expected a request, got ${result.outcome}.`);
      return result;
    };
    expect(again("review-3")).toMatchObject({ duplicate: true, request: { knowledgeCount: 0 } });
    fixture.store.cancelAgentReviewRequest(again("review-3").request.id);
    expect(again("review-2")).toMatchObject({ duplicate: true, request: { knowledgeCount: 0 } });
    expect(again("review-4")).toMatchObject({ duplicate: false, request: { knowledgeCount: 3 } });
    expect(again("review-4")).not.toHaveProperty("unchecked");
  });

  it("checks an imported appliesTo list above the write limits like any other Knowledge (#659 mcp-a round 4)", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "wide");
    // An imported list: 31 entries, one more than the write limit, stored unchanged.
    fixture.db
      .prepare("UPDATE knowledge SET applies_to_json = ? WHERE id = ?")
      .run(JSON.stringify(["src/wide/**", ...Array.from({ length: 30 }, (_, index) => `docs/x${index}.md`)]), id);

    const result = fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: "review-1" });

    expect(result).toMatchObject({ outcome: "agent_review_request", request: { knowledgeCount: 1 } });
    expect(result).not.toHaveProperty("unchecked");
  });

  it("leaves Knowledge that could not be told out of omittedCount when the snapshot cap is reached", () => {
    const fixture = setup();
    staleKnowledge(fixture, "unchecked");
    fixture.finalize("decided", [], {
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: Array.from({ length: 501 }, (_, index) => ({
          text: `Fictional autonomous choice ${index}.`,
          origin: "agent_autonomous" as const,
        })),
        verification: [],
        nextSteps: [],
      },
    });

    withholdStaleness(fixture.db);

    const opened = fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: "review-1" });

    expect(opened).toMatchObject({
      outcome: "agent_review_request",
      request: { itemCount: 500, omittedCount: 1 },
      remaining: 1,
      unchecked: { completeness: stalenessPending("newer_version") },
    });
  });

  it("returns the open request again instead of putting a Knowledge into a second one", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "orchard");
    const request = fixture.open();
    const again = fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: "review-2" });
    expect(again).toMatchObject({ outcome: "agent_review_request", duplicate: true, request: { id: request.id } });
    expect(fixture.db.prepare("SELECT COUNT(*) AS count FROM agent_review_requests").get()).toEqual({ count: 1 });
    expect(
      fixture.db.prepare("SELECT COUNT(*) AS count FROM agent_review_request_items WHERE item_id = ?").get(id),
    ).toEqual({ count: 1 });
  });
});

describe("Agent review context of a Knowledge item", () => {
  it("describes the Knowledge, its doubt and the later Sessions, newest first", () => {
    const fixture = setup();
    const id = fixture.record("hives", ["src/hives/**"], "Smoke the hive before opening it.");
    fixture.finalize("first", ["src/hives/one.ts", "README.md"]);
    fixture.finalize("second", ["src/hives/two.ts"]);
    const request = fixture.open();

    const page = fixture.context(request.id);
    expect(page.request.status).toBe("processing");
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      itemKind: "knowledge",
      id,
      state: "open",
      kind: "gotcha",
      title: "Orchard hives",
      body: "Smoke the hive before opening it.",
      appliesTo: ["src/hives/**"],
      createdAt: fixture.read(id).createdAt,
      doubt: { possiblyStale: { sessionCount: 2 } },
      laterSessions: [
        { title: "Session second", paths: ["src/hives/two.ts"] },
        { title: "Session first", paths: ["src/hives/one.ts"] },
      ],
    });
    expect(page.items[0]!.doubt!.contradicted).toBeUndefined();
    expect(page.items[0]!.laterSessionsOmitted).toBeUndefined();
    expect(page.truncated).toBe(false);
  });

  it("names the contradicting Session of a contradicted Knowledge", () => {
    const fixture = setup();
    const id = fixture.record("hives", ["src/hives/**"]);
    const sessionId = fixture.finalize("contradicting", [], { contradictedKnowledgeIds: [id] });
    const item = fixture.context(fixture.open().id).items[0]!;
    expect(item.doubt).toMatchObject({ contradicted: { sessionId, sessionTitle: "Session contradicting" } });
    expect(item.doubt!.possiblyStale).toBeUndefined();
  });

  it("cuts the titles of later and contradicting Sessions between code points", () => {
    const fixture = setup();
    const title = `${"t".repeat(159)}😀`;
    const id = fixture.record("hives", ["src/hives/**"]);
    fixture.finalize("later", ["src/hives/one.ts"], { title });
    fixture.finalize("contradicting", [], { title, contradictedKnowledgeIds: [id] });
    const item = fixture.context(fixture.open().id).items[0]!;
    const shown = `${"t".repeat(159)}…`;
    expect(item.laterSessions!.map((session) => session.title)).toEqual([shown]);
    expect(item.doubt!.contradicted!.sessionTitle).toBe(shown);
  });

  it("keeps item fields whole and pages the items when they outgrow one answer", () => {
    const fixture = setup();
    const body = "b".repeat(1_500);
    const ids = Array.from({ length: 10 }, (_, index) => fixture.record(`area-${index}`, [`area-${index}/**`], body));
    const long = "d".repeat(100);
    ids.forEach((_, index) => {
      for (let session = 0; session < 5; session += 1) {
        fixture.finalize(`later-${index}-${session}-${"t".repeat(120)}`, [
          ...Array.from({ length: 5 }, (_, file) => `area-${index}/${long}/${session}-${file}-${long}.ts`),
        ]);
      }
    });
    for (let index = 0; index < 20; index += 1) fixture.record(`other-${index}`, [], "Other.");
    const read = fixture.pages(fixture.open().id);
    const items = read.flatMap((page) => page.items);

    expect(read.length).toBeGreaterThan(1);
    expect(items.map((item) => item.id)).toEqual(ids);
    expect(items.every((item) => item.body === body && !item.bodyTruncated && !item.titleTruncated)).toBe(true);
    for (const page of read) expect(JSON.stringify(page).length).toBeLessThanOrEqual(24_000);
  });
});

describe("Agent review verdicts on Knowledge", () => {
  it("confirms: the Knowledge is no longer possibly stale and the verdict is recorded", () => {
    const fixture = setup();
    const id = fixture.record("hives", ["src/hives/**"]);
    fixture.finalize("contradicting", ["src/hives/one.ts"], { contradictedKnowledgeIds: [id] });
    const before = fixture.read(id);
    expect(before.possiblyStale).toBeDefined();
    expect(before.review).toBeDefined();
    const request = fixture.open();

    const result = fixture.submit(request.id, [verdict(id, "confirm")]);
    expect(result.results).toEqual([{ itemKind: "knowledge", itemId: id, outcome: "applied" }]);
    expect(result.request).toMatchObject({ status: "completed", appliedCount: 1, openCount: 0 });
    const after = fixture.read(id);
    expect(after.possiblyStale).toBeUndefined();
    expect(after.review).toBeUndefined();
    expect(after.lastConfirmedAt).toBeDefined();
    expect(after.status).toBe("active");
    expect(after.evidence!.confirmed).toBe(before.evidence!.confirmed + 1);
    expect(fixture.itemRow(id)).toMatchObject({
      request_id: request.id,
      verdict: "confirm",
      outcome: "applied",
      reason: "Fictional reason to confirm.",
      knowledge_id: null,
    });
    expect(fixture.reviewed()).toMatchObject([
      { knowledge: { id }, verdict: "confirm", reason: "Fictional reason to confirm.", requestId: request.id },
    ]);
    expect(fixture.reviewed()[0]!.successor).toBeUndefined();
  });

  it("archives the Knowledge", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "hives");
    const request = fixture.open();
    const result = fixture.submit(request.id, [verdict(id, "archive")]);
    expect(result.results[0]).toMatchObject({ outcome: "applied" });
    expect(fixture.read(id).status).toBe("archived");
    expect(fixture.itemRow(id)).toMatchObject({ verdict: "archive", outcome: "applied" });
    expect(fixture.reviewed()).toMatchObject([{ knowledge: { id, status: "archived" }, verdict: "archive" }]);
  });

  it("supersedes: records the replacement, archives the old one and keeps unchanged fields", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "hives");
    const request = fixture.open();
    const result = fixture.submit(request.id, [
      verdict(id, "supersede", { knowledge: { title: "Smoke every hive", body: "Smoke every hive first." } }),
    ]);
    const successorId = result.results[0]!.knowledgeId!;
    expect(result.results[0]).toMatchObject({ outcome: "applied" });
    expect(fixture.read(id).status).toBe("archived");
    expect(fixture.read(successorId)).toMatchObject({
      status: "active",
      supersedesId: id,
      kind: "gotcha",
      title: "Smoke every hive",
      body: "Smoke every hive first.",
      appliesTo: ["src/hives/**"],
    });
    expect(fixture.itemRow(id)).toMatchObject({ verdict: "supersede", outcome: "applied", knowledge_id: successorId });
    expect(fixture.reviewed()).toMatchObject([
      {
        knowledge: { id },
        verdict: "supersede",
        successor: { id: successorId, title: "Smoke every hive", status: "active" },
      },
    ]);
  });

  it("skips a Knowledge a person confirmed or edited after the snapshot, or archived", () => {
    const fixture = setup();
    const confirmed = staleKnowledge(fixture, "confirmed");
    const edited = staleKnowledge(fixture, "edited");
    const archived = staleKnowledge(fixture, "archived");
    const request = fixture.open();
    fixture.tick();
    fixture.store.updateKnowledge({ projectRoot: fixture.root, knowledgeId: confirmed, confirm: true }, "agent");
    fixture.store.updateKnowledge(
      { projectRoot: fixture.root, knowledgeId: edited, body: "A person reworded this." },
      "agent",
    );
    fixture.store.updateKnowledge({ projectRoot: fixture.root, knowledgeId: archived, status: "archived" }, "agent");

    const states = fixture.context(request.id).items.map((item) => item.state);
    expect(states).toEqual(["stale", "stale", "reviewed"]);
    const result = fixture.submit(request.id, [
      verdict(confirmed, "archive"),
      verdict(edited, "archive"),
      verdict(archived, "confirm"),
    ]);
    expect(result.results.map((entry) => entry.outcome)).toEqual([
      "skipped_stale",
      "skipped_stale",
      "skipped_reviewed",
    ]);
    expect(fixture.read(confirmed).status).toBe("active");
    expect(fixture.read(edited).status).toBe("active");
    expect(result.request).toMatchObject({ appliedCount: 0, skippedCount: 3, openCount: 0 });
  });

  it("reports knowledge_rejected without closing the item, then applies a resubmitted draft", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "hives");
    const request = fixture.open();
    const failing = vi
      .spyOn(KnowledgeService.prototype, "recordKnowledge")
      .mockReturnValueOnce(
        refusal({ projectStatus: "tracked", reason: "Recording is off." }, { projectRoot: fixture.root }),
      );
    const draft = { knowledge: { title: "Smoke every hive", body: "Smoke every hive first." } };

    const rejected = fixture.submit(request.id, [verdict(id, "supersede", draft)]);
    expect(failing).toHaveBeenCalledTimes(1);
    expect(rejected.results).toEqual([
      {
        itemKind: "knowledge",
        itemId: id,
        outcome: "knowledge_rejected",
        knowledgeOutcome: "skipped",
        knowledgeReason: "Recording is off.",
      },
    ]);
    expect(rejected.request).toMatchObject({ appliedCount: 0, skippedCount: 0, openCount: 1 });
    expect(fixture.itemRow(id)).toMatchObject({ outcome: null, verdict: null, reason: null, knowledge_id: null });
    expect(fixture.read(id).status).toBe("active");
    expect(fixture.context(request.id).items[0]).toMatchObject({ id, state: "open" });
    expect(fixture.reviewed()).toEqual([]);

    const applied = fixture.submit(request.id, [verdict(id, "supersede", draft)], "submit-2");
    expect(applied.results[0]).toMatchObject({ outcome: "applied" });
    expect(applied.results[0]!.knowledgeId).toBeDefined();
    expect(applied.request).toMatchObject({ status: "completed", appliedCount: 1, openCount: 0 });
    expect(fixture.read(id).status).toBe("archived");
  });

  it("reports knowledge_rejected for a refused confirm and keeps the item open", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "hives");
    const request = fixture.open();
    vi.spyOn(fixture.store, "updateKnowledge").mockReturnValueOnce(
      refusal({ projectStatus: "tracked", reason: "Recording is off." }, { projectRoot: fixture.root }),
    );
    const rejected = fixture.submit(request.id, [verdict(id, "confirm")]);
    expect(rejected.results[0]).toMatchObject({ outcome: "knowledge_rejected", knowledgeOutcome: "skipped" });
    expect(fixture.itemRow(id)).toMatchObject({ outcome: null });
    expect(fixture.read(id).lastConfirmedAt).toBeUndefined();
  });
});

describe("Evidence that arrives while a Knowledge item is under review", () => {
  it("skips a verdict when another focused Session touched the Knowledge after the snapshot", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "hives");
    const other = staleKnowledge(fixture, "sheds");
    const request = fixture.open();
    fixture.context(request.id);
    fixture.finalize("meanwhile", ["src/hives/two.ts"]);

    const result = fixture.submit(request.id, [verdict(id, "confirm"), verdict(other, "confirm")]);
    expect(result.results).toEqual([
      expect.objectContaining({ itemId: id, outcome: "skipped_stale" }),
      expect.objectContaining({ itemId: other, outcome: "applied" }),
    ]);
    expect(openedKnowledge(fixture.store, fixture.root, id).possiblyStale).toMatchObject({ sessionCount: 2 });
  });

  it("still applies a verdict when the Session in between touched nothing the Knowledge applies to", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "hives");
    const request = fixture.open();
    fixture.finalize("elsewhere", ["docs/unrelated.md"]);

    expect(fixture.submit(request.id, [verdict(id, "archive")]).results).toEqual([
      expect.objectContaining({ itemId: id, outcome: "applied" }),
    ]);
  });

  /** A Knowledge of 2030-01-01 with a Session of June that changed it, the newest, and `earlier` ones of May. */
  function reviewedSinceJune(earlier: number) {
    const fixture = setup();
    const id = fixture.record("hives", ["src/hives/**"]);
    const may = (key: string, files: string[] = ["src/hives/one.ts"]) =>
      fixture.finalize(key, files, { completedAt: "2030-05-01T00:00:00.000Z" });
    vi.setSystemTime(Date.UTC(2030, 6, 1));
    const sessionIds = Array.from({ length: earlier }, (_, index) => may(`may-${index}`));
    const june = fixture.finalize("june", ["src/hives/two.ts"], { completedAt: "2030-06-01T00:00:00.000Z" });
    return { ...fixture, id, may, june, sessionIds };
  }
  type Reviewed = ReturnType<typeof reviewedSinceJune>;
  const edit = ({ store }: Reviewed, sessionId: string, fields: object) =>
    expect(store.updateSessionMetadata({ sessionId, ...fields })).toMatchObject({ outcome: "updated" });

  it.each<[string, (reviewed: Reviewed) => unknown]>([
    ["is backfilled", ({ may }) => may("backfilled")],
    [
      "is voided",
      ({ store, sessionIds }) =>
        store.setSessionVoid({ sessionId: sessionIds[0]!, voided: true, reason: "A duplicate." }),
    ],
    [
      "is moved in time",
      (reviewed) => edit(reviewed, reviewed.sessionIds[0]!, { completedAt: "2030-04-01T00:00:00.000Z" }),
    ],
    [
      "is given another file the Knowledge covers",
      (reviewed) => edit(reviewed, reviewed.sessionIds[0]!, { changedFiles: ["src/hives/three.ts"] }),
    ],
  ])("skips a verdict once an earlier Session %s, the newest being the same", (_, change) => {
    const reviewed = reviewedSinceJune(1);
    const request = reviewed.open();
    reviewed.context(request.id);
    change(reviewed);

    expect(reviewed.submit(request.id, [verdict(reviewed.id, "confirm")]).results).toEqual([
      expect.objectContaining({ itemId: reviewed.id, outcome: "skipped_stale" }),
    ]);
    expect(openedKnowledge(reviewed.store, reviewed.root, reviewed.id).possiblyStale).toMatchObject({
      sessionId: reviewed.june,
    });
  });

  it("skips a verdict once an earlier voided Session is restored", () => {
    const reviewed = reviewedSinceJune(1);
    reviewed.store.setSessionVoid({ sessionId: reviewed.sessionIds[0]!, voided: true, reason: "A duplicate." });
    const request = reviewed.open();
    reviewed.store.setSessionVoid({ sessionId: reviewed.sessionIds[0]!, voided: false, reason: "Not a duplicate." });

    expect(reviewed.submit(request.id, [verdict(reviewed.id, "confirm")]).results).toEqual([
      expect.objectContaining({ itemId: reviewed.id, outcome: "skipped_stale" }),
    ]);
  });

  it.each(["submitting a verdict", "opening a request"])(
    "reads again what another process changed between the reading and the write of %s",
    (step) => {
      const reviewed = reviewedSinceJune(1);
      const writeAtTheLock = () => {
        const exec = reviewed.db.exec.bind(reviewed.db);
        const spy = vi.spyOn(reviewed.db, "exec").mockImplementation((sql) => {
          if (sql.startsWith("BEGIN IMMEDIATE")) {
            spy.mockRestore();
            reviewed.may("meanwhile");
          }
          exec(sql);
        });
      };
      if (step === "opening a request") writeAtTheLock();
      const request = reviewed.open();
      if (step === "submitting a verdict") writeAtTheLock();

      expect(reviewed.submit(request.id, [verdict(reviewed.id, "confirm")]).results).toEqual([
        expect.objectContaining({ outcome: step === "opening a request" ? "applied" : "skipped_stale" }),
      ]);
    },
  );

  it("judges a verdict on what another process of the system wrote after the reading, and only then takes the lock", () => {
    const directory = makeTemporaryDirectory("work-intelligence-agent-review-processes-");
    tempDirs.push(directory);
    const database = join(directory, "w.sqlite");
    const fixture = setup(database);
    vi.setSystemTime(Date.UTC(2029, 11, 1));
    const cited = fixture.record("cited", ["src/cited.ts"]);
    const sheds = fixture.record("sheds", ["src/sheds/**"]);
    fixture.finalize("cited", ["src/cited.ts"]);
    fixture.finalize("sheds", ["src/sheds/one.ts"]);
    const request = fixture.open();

    const loader = pathToFileURL(createRequire(join(REPOSITORY, "apps/server/package.json")).resolve("tsx/esm")).href;
    const worker = join(REPOSITORY, "tests/helpers/knowledge-page-worker.ts");
    const exec = fixture.db.exec.bind(fixture.db);
    const ran: string[] = [];
    const spy = vi.spyOn(fixture.db, "exec").mockImplementation((sql) => {
      ran.push(sql);
      // The transaction that writes the verdicts is the first to follow a read of its own: those before it catch up.
      if (sql.startsWith("BEGIN IMMEDIATE") && ran.includes("BEGIN")) {
        spy.mockRestore();
        const args = ["--import", loader, worker, "write", database, fixture.root, "2"];
        const other = spawnBounded(process.execPath, args, { input: "go\n" });
        expect(other).toMatchObject({ status: 0, stdout: "ready\ndone\n" });
      }
      exec(sql);
    });
    const result = fixture.submit(request.id, [verdict(cited, "confirm"), verdict(sheds, "confirm")]);
    expect(result.results).toEqual([
      expect.objectContaining({ itemId: cited, outcome: "skipped_stale" }),
      expect.objectContaining({ itemId: sheds, outcome: "applied" }),
    ]);
  });

  it.each<[reason: "newer_version" | "rebuilding" | "behind", hold: (reviewed: Reviewed) => () => void]>([
    ["newer_version", ({ db }) => withholdStaleness(db)],
    // Rows of an older projection, as after an upgrade: the app's sweep rebuilds them, a call does not.
    [
      "rebuilding",
      ({ db, store }) => {
        db.prepare("UPDATE projection_state SET version = version - 1 WHERE name = ?").run(SESSION_PATHS.name);
        return () => buildProjections(store);
      },
    ],
    // A later write that no read has caught up, and a call with no time for it; sending again catches up itself.
    [
      "behind",
      ({ finalize, store }) => {
        const elsewhere = finalize("elsewhere", ["docs/notes.md"]);
        store.setSessionVoid({ sessionId: elsewhere, voided: true, reason: "A duplicate." });
        let now = 0;
        const clock = vi.spyOn(performance, "now").mockImplementation(() => (now += 60_000));
        return () => void clock.mockRestore();
      },
    ],
  ])(
    "takes no verdict while its rows are %s, and the same one under the same key once they can be read",
    (reason, hold) => {
      const reviewed = reviewedSinceJune(0);
      const request = reviewed.open();
      const release = hold(reviewed);
      const send = () =>
        reviewed.store.submitAgentReviewVerdicts(
          asRead(reviewed.store, {
            requestId: request.id,
            idempotencyKey: "submit-1",
            verdicts: [verdict(reviewed.id, "confirm")],
          }),
        );
      const stored = () =>
        reviewed.db.prepare("SELECT COUNT(*) AS count FROM agent_review_submissions").get() as { count: number };
      expect(send()).toEqual({
        outcome: "rejected",
        reason: "index_behind",
        requestId: request.id,
        completeness: stalenessPending(reason),
      });
      expect(reviewed.itemRow(reviewed.id)).toMatchObject({ outcome: null, verdict: null });
      expect(stored().count).toBe(0);
      release();
      expect(send()).toMatchObject({ duplicate: false, results: [{ itemId: reviewed.id, outcome: "applied" }] });
      expect(send()).toMatchObject({ duplicate: true, results: [{ itemId: reviewed.id, outcome: "applied" }] });
      expect(stored().count).toBe(1);
    },
  );

  it("applies a verdict when an earlier Session was only retitled or given a file the Knowledge does not cover", () => {
    const reviewed = reviewedSinceJune(1);
    const request = reviewed.open();
    edit(reviewed, reviewed.sessionIds[0]!, { title: "Another title", summary: "Another summary." });
    edit(reviewed, reviewed.sessionIds[0]!, { changedFiles: ["src/hives/one.ts", "docs/unrelated.md"] });

    expect(reviewed.submit(request.id, [verdict(reviewed.id, "confirm")]).results).toEqual([
      expect.objectContaining({ itemId: reviewed.id, outcome: "applied" }),
    ]);
  });
});

describe("Overturning Agent verdicts on Knowledge", () => {
  it("withdraws a confirmation and restores the previous confirmation date", () => {
    const fixture = setup();
    const id = fixture.record("hives", ["src/hives/**"]);
    fixture.tick();
    fixture.store.updateKnowledge({ projectRoot: fixture.root, knowledgeId: id, confirm: true }, "user");
    const confirmedByPerson = fixture.read(id).lastConfirmedAt;
    fixture.finalize("later", ["src/hives/one.ts"]);
    const before = fixture.read(id);
    expect(before.possiblyStale).toBeDefined();
    const request = fixture.open();
    fixture.submit(request.id, [verdict(id, "confirm")]);
    expect(fixture.read(id).possiblyStale).toBeUndefined();
    expect(fixture.read(id).lastConfirmedAt).not.toBe(confirmedByPerson);

    expect(fixture.overturn(id)).toMatchObject({
      outcome: "agent_review_overturned",
      itemKind: "knowledge",
      reviewedKnowledge: { action: "confirmation_withdrawn", knowledge: { id } },
    });
    const after = fixture.read(id);
    expect(after.lastConfirmedAt).toBe(confirmedByPerson);
    expect(after.possiblyStale).toBeDefined();
    expect(after.evidence).toEqual(before.evidence);
    expect(fixture.reviewed()).toEqual([]);
    expect(fixture.itemRow(id)).toMatchObject({ overturned_at: expect.any(String) });
  });

  it("sends the person who overturned the only one in doubt to the list that still holds it", () => {
    const fixture = setup();
    const id = fixture.record("hives", ["src/hives/**"]);
    fixture.finalize("later", ["src/hives/one.ts"]);
    fixture.submit(fixture.open().id, [verdict(id, "confirm")]);
    fixture.overturn(id);

    expect(fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: "again" })).toMatchObject({
      outcome: "agent_review_not_needed",
      reason: expect.stringContaining("你推翻過的項目不再送審，請到「需要處理」自己決定。"),
    });
    const waiting = fixture.store.getAttention({ kind: "knowledge" });
    if (waiting.outcome !== "attention") throw new Error("Expected the reminders");
    expect(shownReminders(waiting.items).map(({ sourceId }) => sourceId)).toEqual([id]);
  });

  it("withdraws a confirmation of never-confirmed, contradicted Knowledge back to the review", () => {
    const fixture = setup();
    const id = fixture.record("hives", ["src/hives/**"]);
    fixture.finalize("contradicting", ["src/hives/one.ts"], { contradictedKnowledgeIds: [id] });
    const before = fixture.read(id);
    const request = fixture.open();
    fixture.submit(request.id, [verdict(id, "confirm")]);
    expect(fixture.read(id).review).toBeUndefined();

    fixture.overturn(id);
    const after = fixture.read(id);
    expect(after.lastConfirmedAt).toBeUndefined();
    expect(after.review).toEqual(before.review);
    expect(after.possiblyStale).toBeDefined();
    expect(after.evidence).toEqual(before.evidence);
  });

  it("keeps a person's later confirmation when the Agent's earlier one is overturned", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "hives");
    fixture.submit(fixture.open().id, [verdict(id, "confirm")]);
    fixture.tick();
    fixture.store.updateKnowledge({ projectRoot: fixture.root, knowledgeId: id, confirm: true }, "user");
    const confirmedByPerson = fixture.read(id);

    expect(fixture.overturn(id)).toMatchObject({ reviewedKnowledge: { action: "unchanged", knowledge: { id } } });
    const after = fixture.read(id);
    expect(after.lastConfirmedAt).toBe(confirmedByPerson.lastConfirmedAt);
    expect(after.possiblyStale).toBeUndefined();
    expect(after.evidence).toEqual(confirmedByPerson.evidence);
    expect(fixture.itemRow(id)).toMatchObject({ overturned_at: expect.any(String) });
  });

  it("keeps a person's confirmation made in the same millisecond as the Agent's", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "hives");
    fixture.submit(fixture.open().id, [verdict(id, "confirm")]);
    fixture.store.updateKnowledge({ projectRoot: fixture.root, knowledgeId: id, confirm: true }, "user");
    const confirmedByPerson = fixture.read(id);

    expect(fixture.overturn(id)).toMatchObject({ reviewedKnowledge: { action: "unchanged" } });
    expect(fixture.read(id).lastConfirmedAt).toBe(confirmedByPerson.lastConfirmedAt);
    expect(fixture.read(id).evidence).toEqual(confirmedByPerson.evidence);
  });

  it("keeps a contradiction reported after the Agent's confirmation when it is overturned", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "hives");
    fixture.submit(fixture.open().id, [verdict(id, "confirm")]);
    const contradicting = fixture.finalize("contradicting", [], { contradictedKnowledgeIds: [id] });

    expect(fixture.overturn(id)).toMatchObject({ reviewedKnowledge: { action: "confirmation_withdrawn" } });
    const after = fixture.read(id);
    expect(after.lastConfirmedAt).toBeUndefined();
    expect(after.review).toMatchObject({ reason: "contradicted", sessionId: contradicting });
    expect(after.possiblyStale).toBeDefined();
  });

  it("keeps a Session's later applied confirmation when the Agent's earlier one is overturned", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "hives");
    fixture.submit(fixture.open().id, [verdict(id, "confirm")]);
    const applying = fixture.finalize("applying", [], { appliedKnowledgeIds: [id] });
    const confirmedBySession = fixture.read(id);

    expect(fixture.overturn(id)).toMatchObject({ reviewedKnowledge: { action: "unchanged" } });
    expect(fixture.read(id)).toMatchObject({
      lastConfirmedAt: confirmedBySession.lastConfirmedAt,
      lastConfirmedSessionId: applying,
    });
  });

  it("answers a repeated overturn without changing the Knowledge again", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "hives");
    fixture.submit(fixture.open().id, [verdict(id, "confirm")]);
    fixture.overturn(id);
    const overturned = fixture.read(id);

    expect(fixture.overturn(id)).toEqual({ outcome: "rejected", reason: "not_agent_reviewed" });
    expect(fixture.read(id)).toEqual(overturned);
  });

  it("restores archived Knowledge to active", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "hives");
    fixture.submit(fixture.open().id, [verdict(id, "archive")]);
    expect(fixture.overturn(id)).toMatchObject({ reviewedKnowledge: { action: "restored", knowledge: { id } } });
    expect(fixture.read(id).status).toBe("active");
    expect(fixture.reviewed()).toEqual([]);
  });

  it("archives the replacement and restores the replaced Knowledge", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "hives");
    const result = fixture.submit(fixture.open().id, [
      verdict(id, "supersede", { knowledge: { title: "Smoke every hive", body: "Smoke every hive first." } }),
    ]);
    const successorId = result.results[0]!.knowledgeId!;

    expect(fixture.overturn(id)).toMatchObject({
      reviewedKnowledge: { action: "restored", knowledge: { id, status: "active" } },
      knowledge: { id: successorId, action: "archived", status: "archived" },
    });
    expect(fixture.read(id).status).toBe("active");
    expect(fixture.read(successorId).status).toBe("archived");
    expect(fixture.reviewed()).toEqual([]);
  });

  it("keeps an overturned Knowledge out of the next request and out of the reviewed list", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "hives");
    const other = staleKnowledge(fixture, "meadow");
    const first = fixture.open();
    fixture.submit(first.id, [verdict(id, "archive")]);
    fixture.overturn(id);
    fixture.store.cancelAgentReviewRequest(first.id);

    const next = fixture.open("review-2");
    expect(next).toMatchObject({ knowledgeCount: 1, itemCount: 1 });
    expect(fixture.context(next.id).items.map((item) => item.id)).toEqual([other]);
  });

  it("rejects Knowledge no Agent verdict covers, and reports an unknown one", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "hives");
    expect(fixture.overturn(id)).toEqual({ outcome: "rejected", reason: "not_agent_reviewed" });
    expect(fixture.overturn("missing")).toMatchObject({ outcome: "not_found", itemId: "missing" });
    fixture.submit(fixture.open().id, [verdict(id, "archive")]);
    fixture.overturn(id);
    expect(fixture.overturn(id)).toEqual({ outcome: "rejected", reason: "not_agent_reviewed" });
  });
});

describe("Agent review verdicts and project conventions", () => {
  const mark = (fixture: ReturnType<typeof setup>, id: string) =>
    fixture.store.setKnowledgeConvention({ projectRoot: fixture.root, knowledgeId: id, confirmed: true });

  it("withdraws a convention on an archive verdict and tells the Agent", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "hives");
    mark(fixture, id);
    const result = fixture.submit(fixture.open().id, [verdict(id, "archive")]);
    expect(result.results[0]).toMatchObject({ outcome: "applied", conventionWithdrawn: true });
    expect(result.warnings).toEqual([expect.stringContaining("project convention")]);
    expect(fixture.read(id).conventionConfirmedAt).toBeUndefined();
    expect(fixture.read(id).conventionWithdrawal).toMatchObject({ by: "agent", reason: "archived" });
  });

  it("withdraws a convention on a supersede verdict and tells the Agent", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "hives");
    mark(fixture, id);
    const result = fixture.submit(fixture.open().id, [
      verdict(id, "supersede", { knowledge: { title: "Smoke every hive", body: "Smoke every hive first." } }),
    ]);
    expect(result.results[0]).toMatchObject({ outcome: "applied", conventionWithdrawn: true });
    expect(result.warnings).toHaveLength(1);
    expect(fixture.read(id).conventionWithdrawal).toMatchObject({ by: "system", reason: "superseded" });
    expect(fixture.read(result.results[0]!.knowledgeId!).conventionConfirmedAt).toBeUndefined();
  });

  it("keeps a convention on a confirm verdict, with no warning, and the same on replay", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "hives");
    mark(fixture, id);
    const request = fixture.open();
    const first = fixture.submit(request.id, [verdict(id, "confirm")]);
    expect(first.warnings).toBeUndefined();
    expect(fixture.read(id).conventionConfirmedAt).toBeDefined();
    expect(fixture.submit(request.id, [verdict(id, "confirm")]).duplicate).toBe(true);
  });

  it("repeats the warning when an archive verdict is replayed", () => {
    const fixture = setup();
    const id = staleKnowledge(fixture, "hives");
    mark(fixture, id);
    const request = fixture.open();
    fixture.submit(request.id, [verdict(id, "archive")]);
    const replay = fixture.submit(request.id, [verdict(id, "archive")]);
    expect(replay).toMatchObject({ duplicate: true, warnings: [expect.any(String)] });
  });

  it("withdraws a convention when overturning a confirmation puts the review mark back", () => {
    const fixture = setup();
    const id = fixture.record("hives", ["src/hives/**"]);
    fixture.finalize("contradicting", ["src/hives/one.ts"], { contradictedKnowledgeIds: [id] });
    fixture.submit(fixture.open().id, [verdict(id, "confirm")]);
    expect(mark(fixture, id)).toMatchObject({ outcome: "knowledge_updated" });

    fixture.overturn(id);
    const after = fixture.read(id);
    expect(after.review).toBeDefined();
    expect(after.conventionConfirmedAt).toBeUndefined();
    expect(after.conventionWithdrawal).toMatchObject({ by: "system", reason: "needs_review" });
  });

  type Judged = [kind: "archive" | "supersede", extra: Parameters<typeof verdict>[2]];
  const VERDICTS: Judged[] = [
    ["archive", {}],
    ["supersede", { knowledge: { title: "Smoke every hive", body: "Smoke every hive first." } }],
  ];

  /** A convention an Agent verdict archived, and when the person had marked it. */
  function archivedConvention(...[kind, extra]: Judged) {
    const fixture = setup();
    const id = staleKnowledge(fixture, "hives");
    mark(fixture, id);
    const markedAt = fixture.read(id).conventionConfirmedAt!;
    fixture.submit(fixture.open().id, [verdict(id, kind, extra)]);
    fixture.tick();
    return { fixture, id, markedAt };
  }
  const outcomeOf = (result: OverturnAgentReviewResult) =>
    result.outcome === "agent_review_overturned" ? result.reviewedKnowledge : undefined;

  it.each(VERDICTS)("puts the mark back with its own time when the %s is overturned", (...judged) => {
    const { fixture, id, markedAt } = archivedConvention(...judged);

    expect(outcomeOf(fixture.overturn(id))).toMatchObject({ action: "restored", convention: "restored" });
    const after = fixture.read(id);
    expect(after).toMatchObject({ status: "active", conventionConfirmedAt: markedAt });
    expect(after.conventionWithdrawal).toBeUndefined();
    expect(mark(fixture, id)).toMatchObject({ conventionCount: 1, knowledge: { conventionConfirmedAt: markedAt } });
    const [last] = fixture.db
      .prepare(
        "SELECT changed_fields_json AS changed FROM knowledge_audit WHERE knowledge_id = ? ORDER BY sequence DESC",
      )
      .all(id) as Array<{ changed: string }>;
    expect(JSON.parse(last!.changed)).toEqual(["convention"]);
  });

  it.each(VERDICTS)("puts the mark back on a rule whose source was voided while it was marked (%s)", (...judged) => {
    const [kind, extra] = judged;
    const fixture = setup();
    const source = fixture.finalize("source", ["src/other.ts"]);
    const id = staleKnowledge(fixture, "hives");
    fixture.db.prepare("UPDATE knowledge SET session_id = ? WHERE id = ?").run(source, id);
    mark(fixture, id);
    const markedAt = fixture.read(id).conventionConfirmedAt!;
    fixture.store.setSessionVoid({ sessionId: source, voided: true, reason: "Fictional." });
    expect(fixture.read(id)).not.toHaveProperty("review");
    fixture.submit(fixture.open().id, [verdict(id, kind, extra)]);

    expect(outcomeOf(fixture.overturn(id))).toMatchObject({ action: "restored", convention: "restored" });
    expect(fixture.read(id)).toMatchObject({ status: "active", conventionConfirmedAt: markedAt });
    expect(fixture.read(id)).not.toHaveProperty("review");
  });

  it.each(VERDICTS)(
    "restores the rule alone when the copy of what the archive changed is damaged (%s)",
    (...judged) => {
      const { fixture, id } = archivedConvention(...judged);
      fixture.db
        .prepare("UPDATE knowledge_audit SET before_json = '{' WHERE knowledge_id = ? AND action = 'archived'")
        .run(id);

      expect(outcomeOf(fixture.overturn(id))).toMatchObject({ action: "restored" });
      expect(fixture.read(id)).toMatchObject({ status: "active" });
      expect(fixture.read(id).conventionConfirmedAt).toBeUndefined();
    },
  );

  it.each(VERDICTS)("restores the rule alone while the project has five conventions (%s)", (...judged) => {
    const { fixture, id } = archivedConvention(...judged);
    for (const key of ["a", "b", "c", "d", "e"]) mark(fixture, fixture.record(key));

    expect(outcomeOf(fixture.overturn(id))).toMatchObject({
      action: "restored",
      convention: "convention_limit_reached",
    });
    expect(fixture.read(id)).toMatchObject({ status: "active", conventionWithdrawal: expect.any(Object) });
    expect(fixture.read(id).conventionConfirmedAt).toBeUndefined();
  });

  it.each(VERDICTS)("restores the rule alone when it needs review by then (%s)", (...judged) => {
    const { fixture, id } = archivedConvention(...judged);
    fixture.finalize("contradicting", [], { contradictedKnowledgeIds: [id] });

    expect(outcomeOf(fixture.overturn(id))).toMatchObject({ action: "restored", convention: "needs_review" });
    expect(fixture.read(id).conventionConfirmedAt).toBeUndefined();
  });

  it.each(VERDICTS)("leaves the mark off a text that changed while the rule was archived (%s)", (...judged) => {
    const { fixture, id } = archivedConvention(...judged);
    fixture.store.updateKnowledge({ projectRoot: fixture.root, knowledgeId: id, body: "Another text." }, "agent");

    expect(outcomeOf(fixture.overturn(id))).toMatchObject({ action: "restored", convention: "text_changed" });
    expect(fixture.read(id).conventionConfirmedAt).toBeUndefined();
  });

  it.each(VERDICTS.flatMap(([kind, extra]) => [false, true].map((before) => [kind, before, extra] as const)))(
    "marks nothing when the %s took no mark (one withdrawn before it: %s)",
    (kind, withdrawnBefore, extra) => {
      const fixture = setup();
      const id = staleKnowledge(fixture, "hives");
      if (withdrawnBefore) {
        mark(fixture, id);
        for (const status of ["archived", "active"] as const) {
          fixture.tick();
          fixture.store.updateKnowledge({ projectRoot: fixture.root, knowledgeId: id, status }, "user");
        }
      }
      fixture.submit(fixture.open().id, [verdict(id, kind, extra)]);

      const answer = outcomeOf(fixture.overturn(id));
      expect(answer).toMatchObject({ action: "restored" });
      expect(answer).not.toHaveProperty("convention");
      expect(fixture.read(id).conventionConfirmedAt).toBeUndefined();
    },
  );
});
