// The two-computer world the verdict tests (#698, #608) are written against.
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, vi } from "vitest";
import type { AgentReviewItemKind, AgentReviewVerdict } from "../../packages/core/src/index.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { overturnAsListed } from "./agent-review-overturn.js";
import { fixture } from "./repro-fixture.js";
import { MCP_BUDGET } from "./review-budget.js";
import { buildProjections } from "./build-projections.js";
import { everyProject } from "./every-project.js";
import { importChoosing } from "./import-choices.js";

export const START = Date.UTC(2030, 0, 1);
export const tick = (ms = 60_000) => vi.setSystemTime(Date.now() + ms);
/** Call once per test file: a clock the test moves. */
export function fakeClock() {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(START);
  });
  afterEach(() => vi.useRealTimers());
}

export function verdictWorld() {
  const f = fixture();
  const owner = f.project("one");
  let keys = 0;
  const on = (store: WorkIntelligenceStore, db: DatabaseSync, root: string) => {
    const record = (
      title: string,
      supersedesId?: string,
      review?: { seen: string; reason: string },
      actor: "user" | "agent" = "agent",
    ) => {
      const input = {
        projectRoot: root,
        idempotencyKey: `k${++keys}`,
        kind: "gotcha" as const,
        title,
        body: `${title} body.`,
        appliesTo: [`src/${title.toLowerCase()}/**`],
        ...(supersedesId ? { supersedesId } : {}),
        ...(review ? { review } : {}),
      };
      return store.recordKnowledge(input, actor);
    };
    const recorded = (...args: Parameters<typeof record>) => {
      const result = record(...args);
      if (result.outcome !== "knowledge_recorded") throw new Error(JSON.stringify(result));
      return result.knowledge.id;
    };
    const update = (id: string, change: object, actor: "user" | "agent") =>
      store.updateKnowledge({ projectRoot: root, knowledgeId: id, ...change } as never, actor);
    const status = (id: string) =>
      (db.prepare("SELECT status FROM knowledge WHERE id = ?").get(id) as { status: string }).status;
    const doubt = (...ids: string[]) => {
      const result = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `s${++keys}`,
        title: "Session",
        summary: "Session.",
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [],
        verification: { status: "passed" },
        contradictedKnowledgeIds: ids,
      });
      if (result.outcome !== "finalized") throw new Error(result.outcome);
    };
    const open = () => {
      buildProjections(store);
      const result = store.requestAgentReview({ projectRoot: root, idempotencyKey: `r${++keys}` });
      if (result.outcome !== "agent_review_request") throw new Error(result.outcome);
      const seen = new Map<string, string | undefined>();
      let cursor: string | undefined;
      do {
        const context = store.getAgentReviewContext({
          requestId: result.request.id,
          budget: MCP_BUDGET,
          ...(cursor ? { cursor } : {}),
        });
        if (context.outcome !== "agent_review_context") throw new Error(context.outcome);
        for (const item of context.items) seen.set(item.id, (item as { seen?: string }).seen);
        cursor = (context.completeness as { nextCursor?: string }).nextCursor;
      } while (cursor);
      const submit = (itemKind: AgentReviewItemKind, itemId: string, verdict: string, extra: object = {}) => {
        const answer = store.submitAgentReviewVerdicts({
          requestId: result.request.id,
          idempotencyKey: `v${++keys}`,
          verdicts: [
            {
              itemKind,
              itemId,
              verdict,
              reason: "Evidence.",
              seen: seen.get(itemId),
              ...extra,
            } as unknown as AgentReviewVerdict,
          ],
        });
        if (answer.outcome !== "agent_review_verdicts_submitted") throw new Error(JSON.stringify(answer));
        return answer.results[0]!;
      };
      return { id: result.request.id, seen, submit };
    };
    const overturn = (itemKind: AgentReviewItemKind, itemId: string) =>
      overturnAsListed(store, db, { projectRoot: root, itemKind, itemId });
    const listed = () => {
      const result = store.listAgentReviewedKnowledge({ projectRoot: root });
      if (result.outcome !== "agent_reviewed_knowledge") throw new Error(result.outcome);
      return result.items.map((item) => item.knowledge.id);
    };
    const seenNow = (id: string) => {
      const read = store.getKnowledgeHistory({ knowledgeId: id, view: "current" } as never) as { seen?: string };
      return read.seen!;
    };
    const lastConfirmed = (id: string) => {
      const read = store.getKnowledgeHistory({ knowledgeId: id, view: "current" } as never);
      return (read as { knowledge: { lastConfirmedAt?: string } }).knowledge.lastConfirmedAt;
    };
    return { store, db, root, lastConfirmed, record, recorded, update, status, doubt, open, overturn, listed, seenNow };
  };
  const second = () => {
    const g = fixture();
    const move = (
      from: WorkIntelligenceStore,
      to: WorkIntelligenceStore,
      strategy: "newer-wins" | "merge" = "newer-wins",
    ) => {
      const result = importChoosing(to, { bundle: from.exportProjectData(everyProject(from)), strategy } as never);
      if (result.outcome !== "project_data_imported") throw new Error(JSON.stringify(result).slice(0, 2000));
    };
    move(f.store, g.store);
    const root = (g.db.prepare("SELECT root_path FROM projects LIMIT 1").get() as { root_path: string }).root_path;
    g.db.exec("UPDATE projects SET status = 'tracked'");
    return { ...on(g.store, g.db, root), move };
  };
  return { ...on(f.store, f.db, owner.root), f, owner, second };
}
