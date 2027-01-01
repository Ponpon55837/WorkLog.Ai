/*
 *   the entry of a read catches its projections up, once and before its first snapshot
 *
 * The readers below an entry only read, and a catch-up inside a transaction throws. So each entry that shows what a
 * projection holds is listed here: after another connection saved more than its own save indexes, one call leaves the
 * projections it reads current.
 */
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { KNOWLEDGE_PAGE_STATE } from "../../packages/storage/src/projector/knowledge-page-state.js";
import { isProjectionCurrent, type ProjectionDefinition } from "../../packages/storage/src/projector/projector.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { buildProjections } from "../helpers/build-projections.js";
import { asRead } from "../helpers/submit-as-read.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function world() {
  const base = makeTemporaryDirectory("work-intelligence-read-entry-");
  cleanups.push(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const root = join(base, "orchard");
  mkdirSync(root);
  const open = () => {
    const store = new WorkIntelligenceStore(join(base, "work.sqlite"), {
      backup: { directory: join(base, "backups") },
    });
    cleanups.push(() => store.close());
    return store;
  };
  const store = open();
  const other = open();
  const projectId = store.addProject("Orchard", root).id;
  store.updateProject(projectId, { status: "tracked" });
  const finalize = (by: WorkIntelligenceStore, key: string, changedFiles: string[]) => {
    const saved = by.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Orchard ${key}`,
      summary: "Synthetic work.",
      changedFiles,
      verification: { status: "passed" },
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    return saved.session.id;
  };
  const recorded = store.recordKnowledge(
    {
      projectRoot: root,
      idempotencyKey: "gates",
      kind: "gotcha",
      title: "Orchard gates",
      body: "The gates stay closed.",
      appliesTo: ["src/gates/**"],
    },
    "agent",
  );
  if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
  const sessionId = finalize(store, "latch", ["src/gates/latch.ts"]);
  const knowledgeId = recorded.knowledge.id;
  const review = () => {
    const opened = store.requestAgentReview({ projectRoot: root, idempotencyKey: "review" });
    if (opened.outcome !== "agent_review_request") throw new Error(opened.outcome);
    return opened.request.id;
  };
  const submit = (requestId: string) =>
    store.submitAgentReviewVerdicts(
      asRead(store, {
        requestId,
        idempotencyKey: "submit",
        verdicts: [{ itemKind: "knowledge", itemId: knowledgeId, verdict: "confirm", reason: "It still holds." }],
      }),
    );
  buildProjections(store);
  /** A save, and a void after it: the answer to a save catches the pages up itself. */
  const saveElsewhere = () => {
    const saved = finalize(
      other,
      "sheds",
      Array.from({ length: 100 }, (_, index) => `src/sheds/${index}.ts`),
    );
    other.setSessionVoid({ sessionId: saved, voided: true, reason: "Recorded by mistake." });
  };
  return { store, root, projectId, knowledgeId, sessionId, review, submit, saveElsewhere };
}

type World = ReturnType<typeof world>;
type Entry = [name: string, prepare: (w: World) => () => { outcome: string } | object | undefined];

/** Hides the reminder of `kind` that the list shows now. */
function hideShown({ store, projectId }: World, kind: "knowledge" | "knowledge_page") {
  const listed = store.getAttention({ kind });
  if (listed.outcome !== "attention") throw new Error(listed.outcome);
  const shown = listed.items[0]!;
  if (!("sourceId" in shown)) throw new Error("One reminder of a kind is listed by itself.");
  const { sourceId, sourceRevision } = shown;
  return () =>
    store.updateAttentionPreference({
      projectId,
      kind,
      sourceId,
      sourceRevision,
      expectedRevision: 0,
      action: "hide",
    });
}

const PATH_READS: Entry[] = [
  [
    "getAttention",
    ({ store }) =>
      () =>
        store.getAttention({ kind: "knowledge" }),
  ],
  [
    "searchKnowledge",
    ({ store }) =>
      () =>
        store.searchKnowledge(),
  ],
  [
    "searchKnowledgeForAgent",
    ({ store }) =>
      () =>
        store.searchKnowledgeForAgent(),
  ],
  [
    "searchKnowledgeCompactForAgent, those in doubt",
    ({ store }) =>
      () =>
        store.searchKnowledgeCompactForAgent({ possiblyStale: true }),
  ],
  [
    "getKnowledgeHistory",
    ({ store, root, knowledgeId }) =>
      () =>
        store.getKnowledgeHistory({ projectRoot: root, knowledgeId }),
  ],
  [
    "getKnowledgeHistory, the record alone",
    ({ store, root, knowledgeId }) =>
      () =>
        store.getKnowledgeHistory({ projectRoot: root, knowledgeId, view: "current" }),
  ],
  [
    "getKnowledgeFork",
    ({ store, root, knowledgeId }) =>
      () =>
        store.getKnowledgeFork({ projectRoot: root, knowledgeId }),
  ],
  [
    "getSessionDetail",
    ({ store, sessionId }) =>
      () =>
        store.getSessionDetail(sessionId),
  ],
  [
    "getSessionDetailForAgent",
    ({ store, sessionId }) =>
      () =>
        store.getSessionDetailForAgent({ sessionId }),
  ],
  [
    "getContext",
    ({ store, root }) =>
      () =>
        store.getContext(root),
  ],
  [
    "listAgentReviewPending",
    ({ store }) =>
      () =>
        store.listAgentReviewPending(),
  ],
  [
    "requestAgentReview",
    ({ store, root }) =>
      () =>
        store.requestAgentReview({ projectRoot: root }),
  ],
  [
    "getAgentReviewContext",
    ({ store, root, review }) => {
      const requestId = review();
      return () => store.getAgentReviewContext({ projectRoot: root, requestId });
    },
  ],
  [
    "submitAgentReviewVerdicts",
    ({ review, submit }) => {
      const requestId = review();
      return () => submit(requestId);
    },
  ],
  [
    "listAgentReviewedKnowledge",
    ({ store, review, submit }) => {
      submit(review());
      return () => store.listAgentReviewedKnowledge();
    },
  ],
  [
    "updateKnowledge, whose answer tells what later work changed",
    ({ store, root, knowledgeId }) =>
      () =>
        store.updateKnowledge({ projectRoot: root, knowledgeId, body: "The gates stay closed at night." }, "agent"),
  ],
  [
    "updateAttentionPreference",
    (w) => {
      return hideShown(w, "knowledge");
    },
  ],
  [
    "getReport",
    ({ store }) =>
      () =>
        store.getReport({ period: "day", language: "zh-TW" }),
  ],
  [
    "getReportSources",
    ({ store }) =>
      () =>
        store.getReportSources({ period: "day", language: "zh-TW" }),
  ],
  [
    "getReportSynthesisContext",
    ({ store, projectId }) => {
      const opened = store.createReportSynthesisRequest({ period: "day", projectId });
      if (!("request" in opened)) throw new Error(opened.outcome);
      return () => store.getReportSynthesisContext({ requestId: opened.request.id });
    },
  ],
];

const PAGE_READS: Entry[] = [
  [
    "getAttention",
    ({ store }) =>
      () =>
        store.getAttention({ kind: "knowledge_page" }),
  ],
  [
    "listKnowledgePages",
    ({ store }) =>
      () =>
        store.listKnowledgePages(),
  ],
  [
    "listKnowledgePagesByCursor",
    ({ store }) =>
      () =>
        store.listKnowledgePagesByCursor(),
  ],
  [
    "getContext",
    ({ store, root }) =>
      () =>
        store.getContext(root),
  ],
  [
    "submitAgentReviewVerdicts",
    ({ review, submit }) => {
      const requestId = review();
      return () => submit(requestId);
    },
  ],
  [
    "updateAttentionPreference",
    (w) => {
      w.store.requestKnowledgePageUpdate({ projectRoot: w.root, slug: "architecture" });
      return hideShown(w, "knowledge_page");
    },
  ],
  [
    "submitAgentReviewVerdicts, sent again",
    ({ review, submit }) => {
      const requestId = review();
      submit(requestId);
      return () => submit(requestId);
    },
  ],
  [
    "listAgentReviewRequests, with a completed one",
    ({ store, review, submit }) => {
      submit(review());
      return () => store.listAgentReviewRequests();
    },
  ],
];

const CASES: Array<[string, ProjectionDefinition, Entry[]]> = [
  ["the changed paths", SESSION_PATHS, PATH_READS],
  ["the state of the Knowledge pages", KNOWLEDGE_PAGE_STATE, PAGE_READS],
];

for (const [what, projection, entries] of CASES) {
  describe(`one call after another connection's save brings ${what} up to date`, () => {
    it.each(entries)("%s", (_, prepare) => {
      const w = world();
      const read = prepare(w);
      buildProjections(w.store);
      w.saveElsewhere();
      expect(isProjectionCurrent(w.store.databaseHandle, projection)).toBe(false);

      const answer = read();
      expect(answer).toBeDefined();
      expect(JSON.stringify(answer)).not.toMatch(/"outcome":"(rejected|skipped|not_found|agent_review_unchecked)"/u);
      // Nor was a part of the answer read before the catch-up.
      expect(JSON.stringify(answer)).not.toContain(`"projection":"${projection.name}"`);
      expect(isProjectionCurrent(w.store.databaseHandle, projection)).toBe(true);
    });
  });
}
