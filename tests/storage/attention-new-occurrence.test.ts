// A hidden reminder comes back when what it is about happens again (#659). "Again" is told by how many times, never by
// when: every write below happens with the clock standing still.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AttentionKind, FinalizeSessionInput } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { overturnAsListed } from "../helpers/agent-review-overturn.js";
import { buildProjections } from "../helpers/build-projections.js";
import { shownReminders } from "../helpers/attention-pages.js";
import { asRead } from "../helpers/submit-as-read.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const resources: Array<{ store: WorkIntelligenceStore; db: DatabaseSync; root: string }> = [];

afterEach(() => {
  vi.useRealTimers();
  for (const { store, db, root } of resources.splice(0)) {
    db.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

function setup() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1));
  const root = makeTemporaryDirectory("wi-attention-again-");
  mkdirSync(join(root, "apiary"));
  const projectRoot = canonicalizeProjectRoot(join(root, "apiary"));
  const databasePath = join(root, "work.db");
  const store = new WorkIntelligenceStore(databasePath);
  buildProjections(store);
  resources.push({ store, db: new DatabaseSync(databasePath), root });
  const db = resources.at(-1)!.db;
  const projectId = store.addProject("Apiary", projectRoot).id;
  store.updateProject(projectId, { status: "tracked" });
  let counter = 0;
  const finalize = (overrides: Partial<FinalizeSessionInput> = {}) => {
    counter += 1;
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: `session-${counter}`,
      title: `Session ${counter}`,
      summary: `Summary ${counter}.`,
      changedFiles: ["src/hive.ts"],
      verification: { status: "passed" },
      ...overrides,
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  const item = (kind: AttentionKind, view?: "suppressed") => {
    const result = store.getAttention({ projectId, kind, view });
    if (result.outcome !== "attention") throw new Error(result.outcome);
    return shownReminders(result.items)[0];
  };
  const hide = (kind: AttentionKind) => {
    const pointer = item(kind)!;
    store.updateAttentionPreference({
      projectId,
      kind,
      sourceId: pointer.sourceId,
      sourceRevision: pointer.sourceRevision,
      expectedRevision: pointer.preference!.revision,
      action: "hide",
    });
    expect(item(kind)).toBeUndefined();
  };
  /** One Agent review request answered with a confirmation, then overturned by a person. */
  const confirmThenOverturn = (itemKind: "decision" | "knowledge", itemId: string, key: string) => {
    const opened = store.requestAgentReview({ projectRoot, idempotencyKey: key });
    if (opened.outcome !== "agent_review_request") throw new Error(opened.outcome);
    store.getAgentReviewContext({ requestId: opened.request.id });
    const sent = store.submitAgentReviewVerdicts(
      asRead(store, {
        requestId: opened.request.id,
        idempotencyKey: key,
        verdicts: [{ itemKind, itemId, verdict: "confirm", reason: "Fictional." }],
      }),
    );
    expect(sent).toMatchObject({ outcome: "agent_review_verdicts_submitted" });
    expect(item(itemKind)).toBeUndefined();
    expect(overturnAsListed(store, db, { projectRoot, itemKind, itemId })).toMatchObject({
      outcome: "agent_review_overturned",
    });
  };
  return { store, db, projectRoot, projectId, finalize, item, hide, confirmThenOverturn };
}

describe("a new occurrence with the clock standing still", () => {
  it("brings back an outstanding item reopened again", () => {
    const { store, finalize, item, hide } = setup();
    finalize({ workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["Smoke"] } });
    const listed = store.listOutstandingItems({ status: "pending" });
    if (listed.outcome !== "outstanding_items") throw new Error(listed.outcome);
    const itemId = listed.items[0]!.id;
    const reopen = () => {
      store.updateOutstandingItemStatus(itemId, "completed", "web");
      store.updateOutstandingItemStatus(itemId, "pending", "web");
    };
    reopen();
    hide("outstanding");

    reopen();

    expect(item("outstanding")).toBeDefined();
  });

  it("brings back a decision when its Agent verdict is overturned", () => {
    const { finalize, item, hide, confirmThenOverturn } = setup();
    finalize({
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [{ text: "Smoke first", origin: "agent_autonomous" }],
        verification: [],
        nextSteps: [],
      },
    });
    const decisionId = item("decision")!.sourceId;
    hide("decision");

    // Once only: a decision a person has overturned is never handed to an Agent again.
    confirmThenOverturn("decision", decisionId, "review");

    expect(item("decision")).toBeDefined();
  });

  it("brings back Knowledge in doubt when its Agent verdict is overturned", () => {
    const { store, projectRoot, finalize, item, hide, confirmThenOverturn } = setup();
    const recorded = store.recordKnowledge(
      {
        projectRoot,
        idempotencyKey: "rule",
        kind: "gotcha",
        title: "Hive rule",
        body: "Body.",
        appliesTo: ["src/**"],
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
    vi.setSystemTime(Date.now() + 60_000);
    finalize();
    hide("knowledge");

    confirmThenOverturn("knowledge", recorded.knowledge.id, "review");

    expect(item("knowledge")).toBeDefined();
  });

  it("brings back a page whose cited Session is voided again", () => {
    const { store, projectRoot, finalize, item, hide } = setup();
    const cited = finalize();
    store.requestKnowledgePageUpdate({ projectRoot, slug: "architecture" });
    const read = store.getKnowledgePageContext({ projectRoot, slug: "architecture" });
    if (read.outcome !== "knowledge_page_context") throw new Error(read.outcome);
    store.saveKnowledgePage({
      projectRoot,
      slug: "architecture",
      idempotencyKey: "first",
      reviewToken: read.reviewToken,
      sections: [{ heading: "Hive", content: "Hive rule.", sourceSessionIds: [cited] }],
    });
    const voidCited = () => store.setSessionVoid({ sessionId: cited, voided: true, reason: "Fictional." });
    const toggle = () => {
      store.setSessionVoid({ sessionId: cited, voided: false });
      voidCited();
    };
    voidCited();
    // Restored and voided once already, so the next round adds no reason the reminder has not named.
    toggle();
    hide("knowledge_page");

    toggle();

    expect(item("knowledge_page")).toBeDefined();
  });

  it("brings back a page asked for again after a save answered the last request", () => {
    const { store, projectRoot, finalize, item, hide } = setup();
    const cited = finalize();
    const ask = () => store.requestKnowledgePageUpdate({ projectRoot, slug: "architecture" });
    const save = (key: string) => {
      const read = store.getKnowledgePageContext({ projectRoot, slug: "architecture" });
      if (read.outcome !== "knowledge_page_context") throw new Error(read.outcome);
      const saved = store.saveKnowledgePage({
        projectRoot,
        slug: "architecture",
        idempotencyKey: key,
        reviewToken: read.reviewToken,
        sections: [{ heading: "Hive", content: "Hive rule.", sourceSessionIds: [cited] }],
      });
      expect(saved).toMatchObject({ outcome: "knowledge_page_saved" });
    };
    ask();
    save("first");
    ask();
    hide("knowledge_page");

    save("second");
    ask();

    expect(item("knowledge_page")).toBeDefined();
  });
});
