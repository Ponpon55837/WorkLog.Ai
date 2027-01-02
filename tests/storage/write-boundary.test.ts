/*
 *   Commit(write) ⟹ everything the write decided on holds in its own transaction
 *
 * Another process commits in the moment before the write takes the lock: the last moment it can. A write that decided on
 * what it read before the lock would store its answer to a question that has changed.
 */
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FinalizeSessionInput } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const TABLES = [
  "sessions",
  "session_links",
  "session_summary_updates",
  "session_work_summary_updates",
  "knowledge",
  "knowledge_candidate_requests",
  "knowledge_candidates",
  "knowledge_pages",
  "knowledge_page_versions",
  "agent_review_requests",
  "report_synthesis_requests",
  "report_summaries",
  "metadata_backfill_requests",
];

function world() {
  const base = makeTemporaryDirectory("work-intelligence-write-boundary-");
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
  buildProjections(store);
  const user = open();
  const projectId = store.addProject("Orchard", root).id;
  store.updateProject(projectId, { status: "tracked" });
  const finalize = (key: string, more: Partial<FinalizeSessionInput> = {}) => {
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: "Synthetic work.",
      changedFiles: [`src/${key}.ts`],
      verification: { status: "passed" },
      ...more,
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    return saved.session.id;
  };
  const rows = () => TABLES.map((table) => user.databaseHandle.prepare(`SELECT * FROM ${table} ORDER BY 1`).all());

  /**
   * `act` commits in another process once `write` is about to take its first lock; answers the rows as `act` left them,
   * and how often the write took a lock.
   */
  const beforeLock = <T>(act: () => void, write: () => T): { answer: T; left: unknown[]; taken: number } => {
    const db = store.databaseHandle;
    const exec = db.exec.bind(db);
    let left: unknown[] | undefined;
    let taken = 0;
    const spy = vi.spyOn(db, "exec").mockImplementation((sql) => {
      if (sql === "BEGIN IMMEDIATE" && (taken += 1) === 1) {
        act();
        left = rows();
      }
      exec(sql);
    });
    try {
      const answer = write();
      if (!left) throw new Error("The write took no lock.");
      return { answer, left, taken };
    } finally {
      spy.mockRestore();
    }
  };
  return { store, user, root, projectId, finalize, rows, beforeLock };
}

type World = ReturnType<typeof world>;

const requestOf = (answer: { outcome: string; request?: { id: string } | undefined }): string => {
  if (!answer.request) throw new Error(answer.outcome);
  return answer.request.id;
};

const reportOf = (w: World) =>
  requestOf(w.store.createReportSynthesisRequest({ period: "day", projectId: w.projectId, idempotencyKey: "report" }));

/** Each prepares what the write needs and returns the write. Every tool and route is in tests/{mcp,server}/write-entries*. */
const WRITES: Array<[string, (w: World) => () => { outcome: string }]> = [
  [
    "linkSessions",
    (w) => {
      const [sessionId, relatedSessionId] = [w.finalize("a"), w.finalize("b")];
      return () => w.store.linkSessions({ sessionId, relatedSessionId, relation: "related", linked: true }, "agent");
    },
  ],
  [
    "updateSessionSummary",
    (w) => {
      const sessionId = w.finalize("a");
      return () => w.store.updateSessionSummary({ sessionId, idempotencyKey: "u", summary: "Changed." });
    },
  ],
  [
    "updateSessionTitle",
    (w) => {
      const sessionId = w.finalize("a");
      return () => w.store.updateSessionTitle({ sessionId, title: "Changed" });
    },
  ],
  [
    "updateSessionWorkSummary",
    (w) => {
      const sessionId = w.finalize("a");
      return () =>
        w.store.updateSessionWorkSummary(
          {
            sessionId,
            idempotencyKey: "u",
            mode: "patch",
            workSummary: { outcomes: ["Changed."] },
          },
          "web",
        );
    },
  ],
  [
    "setSessionVoid",
    (w) => {
      const sessionId = w.finalize("a");
      return () => w.store.setSessionVoid({ sessionId, voided: true, reason: "Wrong." });
    },
  ],
  [
    "createReportSynthesisRequest",
    (w) => {
      w.finalize("a");
      return () => w.store.createReportSynthesisRequest({ period: "day", projectId: w.projectId });
    },
  ],
  [
    "cancelReportSynthesisRequest",
    (w) => {
      const id = reportOf(w);
      return () => w.store.cancelReportSynthesisRequest(id);
    },
  ],
  [
    "retryReportSynthesisRequest",
    (w) => {
      const id = reportOf(w);
      w.store.cancelReportSynthesisRequest(id);
      return () => w.store.retryReportSynthesisRequest(id);
    },
  ],
  [
    "saveReportSummary",
    (w) => {
      const source = w.finalize("a");
      const requestId = reportOf(w);
      return () =>
        w.store.saveReportSummary({
          requestId,
          title: "Day",
          executiveSummary: "One Session.",
          highlights: [],
          risks: [],
          decisions: [],
          nextSteps: [],
          sourceSessionIds: [source],
          generatedByAgent: "test",
          promptVersion: "4",
        });
    },
  ],
  [
    "createMetadataBackfillRequest",
    (w) => {
      w.finalize("a", { changedFiles: undefined, verification: undefined });
      return () => w.store.createMetadataBackfillRequest({ projectId: w.projectId });
    },
  ],
  [
    "cancelMetadataBackfillRequest",
    (w) => {
      w.finalize("a", { changedFiles: undefined, verification: undefined });
      const id = requestOf(w.store.createMetadataBackfillRequest({ projectId: w.projectId }));
      return () => w.store.cancelMetadataBackfillRequest(id);
    },
  ],
  [
    "recordKnowledge",
    (w) => () =>
      w.store.recordKnowledge(
        {
          projectRoot: w.root,
          idempotencyKey: "k",
          kind: "gotcha",
          title: "Gate",
          body: "Shut.",
        },
        "agent",
      ),
  ],
  [
    "requestKnowledgeCandidates",
    (w) => {
      w.finalize("a");
      return () => w.store.requestKnowledgeCandidates(w.root);
    },
  ],
  [
    "submitKnowledgeCandidates",
    (w) => {
      const sourceSessionId = w.finalize("a");
      const requestId = requestOf(w.store.requestKnowledgeCandidates(w.root));
      return () =>
        w.store.submitKnowledgeCandidates({
          requestId,
          candidates: [{ sourceSessionId, kind: "gotcha", title: "Gate", body: "Shut.", rationale: "Seen." }],
        });
    },
  ],
  [
    "requestKnowledgePageUpdate",
    (w) => () =>
      w.store.requestKnowledgePageUpdate({ projectRoot: w.root, slug: "gates", title: "Gates", question: "?" }),
  ],
  [
    "requestAgentReview",
    (w) => {
      const session = w.finalize("a");
      w.store.updateSessionWorkSummary(
        {
          sessionId: session,
          idempotencyKey: "d",
          mode: "patch",
          workSummary: { decisions: [{ text: "Keep the gate shut.", origin: "agent_autonomous" }] },
        },
        "agent",
      );
      // An index that is behind catches up under a lock of its own.
      buildProjections(w.store);
      return () => w.store.requestAgentReview({ projectRoot: w.root, idempotencyKey: "r" });
    },
  ],
];

describe("a write whose project another process pauses just before it takes the lock", () => {
  it.each(WRITES)("%s is skipped and stores nothing", (_name, prepare) => {
    const w = world();
    const write = prepare(w);
    const { answer, left, taken } = w.beforeLock(
      () => void w.user.updateProject(w.projectId, { status: "paused" }),
      write,
    );
    expect(taken).toBe(1);
    expect(answer).toMatchObject({ outcome: "skipped", projectStatus: "paused" });
    expect(w.rows()).toEqual(left);
  });

  it.each(WRITES)("%s is stored when nothing changes", (_name, prepare) => {
    const w = world();
    const write = prepare(w);
    const { answer, left } = w.beforeLock(() => undefined, write);
    expect(answer.outcome).not.toBe("skipped");
    expect(w.rows()).not.toEqual(left);
  });
});

describe("a write whose record another process changes just before it takes the lock", () => {
  it("does not void a Session that is gone", () => {
    const w = world();
    const sessionId = w.finalize("a");
    const { answer } = w.beforeLock(
      () => {
        w.user.setSessionVoid({ sessionId, voided: true, reason: "Wrong." });
        w.user.deleteSession(sessionId);
      },
      () => w.store.setSessionVoid({ sessionId, voided: true, reason: "Wrong." }),
    );
    expect(answer).toEqual({ outcome: "not_found", sessionId });
  });

  it("does not put a page's old title back", () => {
    const w = world();
    const ask = (store: WorkIntelligenceStore, more: { title?: string; question?: string }) =>
      store.requestKnowledgePageUpdate({ projectRoot: w.root, slug: "gates", ...more }, "web");
    ask(w.store, { title: "Gates", question: "Which are shut?" });
    const { answer } = w.beforeLock(
      () => void ask(w.user, { title: "Gates and sheds" }),
      () => ask(w.store, { question: "Which are open?" }),
    );
    expect(answer).toMatchObject({ page: { title: "Gates and sheds", question: "Which are open?" } });
  });

  it("does not publish a report that cites a Session voided meanwhile", () => {
    const w = world();
    const write = WRITES.find(([name]) => name === "saveReportSummary")![1](w);
    const [{ id }] = w.user.databaseHandle.prepare("SELECT id FROM sessions").all() as [{ id: string }];
    const voidIt = () => void w.user.setSessionVoid({ sessionId: id, voided: true, reason: "Wrong." });
    const { answer: saved } = w.beforeLock(voidIt, write);
    expect(saved).toMatchObject({ outcome: "report_summary_blocks_invalid" });
    expect(JSON.stringify(saved)).toContain(id);
    expect(w.user.databaseHandle.prepare("SELECT 1 FROM report_summaries").all()).toEqual([]);
  });
});

/** The table of a request, how one is asked for, and the calls that write it. */
const REQUESTS: Array<
  [
    table: string,
    ask: (w: World) => { outcome: string; request?: { id: string } | undefined },
    calls: Record<string, (w: World, requestId: string) => { outcome: string }>,
  ]
> = [
  [
    "report_synthesis_requests",
    (w) => w.store.createReportSynthesisRequest({ period: "day", projectId: w.projectId }),
    {
      context: ({ store }, requestId) => store.getReportSynthesisContext({ requestId }),
      cancel: ({ store }, requestId) => store.cancelReportSynthesisRequest(requestId),
      retry: ({ store }, requestId) => store.retryReportSynthesisRequest(requestId),
    },
  ],
  [
    "metadata_backfill_requests",
    (w) => w.store.createMetadataBackfillRequest({ projectId: w.projectId }),
    {
      context: ({ store }, requestId) => store.getMetadataBackfillContext({ requestId }),
      cancel: ({ store }, requestId) => store.cancelMetadataBackfillRequest(requestId),
    },
  ],
  [
    "knowledge_candidate_requests",
    (w) => w.store.requestKnowledgeCandidates(w.root),
    {
      context: ({ store }, requestId) => store.getKnowledgeCandidateContext({ requestId }),
      cancel: ({ store }, requestId) => store.cancelKnowledgeCandidateRequest(requestId),
    },
  ],
  [
    "agent_review_requests",
    (w) => w.store.requestAgentReview({ projectRoot: w.root, idempotencyKey: "r" }),
    {
      context: ({ store }, requestId) => store.getAgentReviewContext({ requestId }),
      cancel: ({ store }, requestId) => store.cancelAgentReviewRequest(requestId),
    },
  ],
];

/** The locks of a call = 1: what is recovered, claimed, read back and answered shares it, so a call waits once. */
describe("a request an Agent left half an hour ago", () => {
  it.each(
    REQUESTS.flatMap(([table, ask, calls]) =>
      Object.entries(calls).map(([name, call]) => ({ table, name, ask, call })),
    ),
  )("$table: $name takes the lock once", ({ table, ask, call }) => {
    const w = world();
    w.finalize("a", {
      changedFiles: undefined,
      verification: undefined,
      workSummary: {
        outcomes: [],
        scope: [],
        verification: [],
        nextSteps: [],
        decisions: [{ text: "Keep the gate shut.", origin: "agent_autonomous" }],
      },
    });
    buildProjections(w.store);
    const requestId = requestOf(ask(w));
    w.user.databaseHandle
      .prepare(`UPDATE ${table} SET status = 'processing', started_at = '2026-01-01T00:00:00.000Z' WHERE id = ?`)
      .run(requestId);
    const { answer, taken } = w.beforeLock(
      () => undefined,
      () => call(w, requestId),
    );
    expect(answer.outcome).not.toBe("skipped");
    expect(taken).toBe(1);
  });
});
