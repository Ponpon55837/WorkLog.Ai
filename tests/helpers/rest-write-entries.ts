/*
 * Every REST route that writes, against another process and against failing statements. The list is the router's own: a
 * route that is neither here nor in OUTSIDE fails the first test.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { createApiHandler } from "../../apps/server/src/server.js";
import {
  cancelOpen,
  nextPageOf,
  reportOf,
  type Answer,
  type Call,
  type WriteEntry,
  type WriteWorld,
} from "./write-world.js";

/** Routes other than GET that store no record of a project in their own request. */
export const OUTSIDE: Readonly<Record<string, string>> = {
  "POST /api/desktop/open-agent-setup": "opens a window",
  "POST /api/desktop/open-port-settings": "opens a window",
  "POST /api/desktop/language": "stores the language outside the database",
  "POST /api/system/pick-folder": "opens the folder picker",
  "POST /api/backups": "writes a backup file",
  "DELETE /api/backups/:fileName*": "removes a backup file",
  "POST /api/export": "reads",
  "POST /api/export/preview": "reads",
  "POST /api/import/preview": "reads",
  "POST /api/import": "imports whole projects by its own policy, in a worker",
  "POST /api/import/staged": "keeps an uploaded file",
  "POST /api/import/staged/:stagingId/preview": "reads",
  "POST /api/import/staged/:stagingId/differences": "reads",
  "POST /api/import/staged/:stagingId": "imports whole projects by its own policy, in a worker",
  "DELETE /api/import/staged/:stagingId": "removes an uploaded file",
  "DELETE /api/sessions/:sessionId/links": "always refused: it names no other Session",
  "POST /api/usage/scan": "stores counts of tokens, of no project",
};

interface Sent {
  readonly params?: Readonly<Record<string, string | undefined>>;
  readonly body?: object;
}
interface RestEntry extends WriteEntry {
  readonly input: (w: WriteWorld) => Sent;
}

const cancelled: WriteEntry["given"] = (w) => cancelOpen(w.user, w.ids);
const voided = { voided: true, reason: "Wrong." };
const linked: WriteEntry["given"] = ({ user, ids }) =>
  void user.linkSessions(
    { sessionId: ids.first!, relatedSessionId: ids.second!, relation: "related", linked: true },
    "agent",
  );

/** Projects, Sessions and what hangs on them. */
export const SESSION_WRITES: Readonly<Record<string, RestEntry>> = {
  "POST /api/projects": { input: ({ root }) => ({ body: { name: "Meadow", rootPath: join(root, "..", "meadow") } }) },
  "PATCH /api/projects/:projectId": {
    input: ({ projectId }) => ({ params: { projectId }, body: { name: "Changed" } }),
  },
  "DELETE /api/projects/:projectId": {
    supplements: ["backupFileName", "fileRewritten"],
    input: ({ projectId }) => ({ params: { projectId }, body: { confirmationName: "Orchard" } }),
  },
  "PATCH /api/projects/:projectId/location": {
    given: ({ root }) => void mkdirSync(join(root, "..", "moved"), { recursive: true }),
    input: ({ projectId, root }) => ({
      params: { projectId },
      body: { rootPath: join(root, "..", "moved"), confirmedTrackedScope: true },
    }),
  },
  "PATCH /api/projects/:projectId/git-source": {
    given: ({ root }) => execFileSync("git", ["init", "--quiet", root]) && undefined,
    input: ({ projectId }) => ({ params: { projectId }, body: { followWorktrees: true } }),
  },
  "POST /api/work/finalize": {
    supplements: ["relatedOutstandingItems", "knowledgePageMaintenanceHint"],
    input: ({ root }) => ({
      body: {
        projectRoot: root,
        idempotencyKey: "new",
        title: "New",
        summary: "Synthetic work.",
        changedFiles: ["src/new.ts"],
        verification: { status: "passed" },
      },
    }),
  },
  "DELETE /api/sessions/:sessionId": {
    supplements: ["backupFileName", "fileRewritten"],
    given: ({ user, ids }) => void user.setSessionVoid({ sessionId: ids.gap!, ...voided }),
    input: ({ ids }) => ({ params: { sessionId: ids.gap }, body: { confirm: true } }),
  },
  "PATCH /api/sessions/:sessionId/metadata": {
    input: ({ ids }) => ({ params: { sessionId: ids.first }, body: { changedFiles: ["src/other.ts"] } }),
  },
  "PUT /api/sessions/:sessionId/edits": {
    copied: ({ user, ids }) => ({ version: user.getSessionDetail(ids.first!)!.session.writeRevision! }),
    input: ({ ids, found }) => ({
      params: { sessionId: ids.first },
      body: { idempotencyKey: "e", title: "Changed", summary: "Changed.", baseVersion: found.version },
    }),
  },
  "PATCH /api/sessions/:sessionId/title": {
    input: ({ ids }) => ({ params: { sessionId: ids.first }, body: { title: "Changed" } }),
  },
  "PATCH /api/sessions/:sessionId/summary": {
    input: ({ ids }) => ({ params: { sessionId: ids.first }, body: { idempotencyKey: "u", summary: "Changed." } }),
  },
  "PATCH /api/sessions/:sessionId/work-summary": {
    input: ({ ids }) => ({
      params: { sessionId: ids.first },
      body: { idempotencyKey: "u", mode: "patch", workSummary: { outcomes: ["Changed."] } },
    }),
  },
  "POST /api/sessions/:sessionId/evidence": {
    input: ({ ids }) => ({
      params: { sessionId: ids.first },
      body: { kind: "log", reference: "logs/b.txt", summary: "More." },
    }),
  },
  "POST /api/sessions/:sessionId/links": {
    input: ({ ids }) => ({ params: { sessionId: ids.first }, body: { relatedSessionId: ids.second } }),
  },
  "DELETE /api/sessions/:sessionId/links/:relatedSessionId": {
    given: linked,
    input: ({ ids }) => ({ params: { sessionId: ids.first, relatedSessionId: ids.second } }),
  },
  "PATCH /api/sessions/:sessionId/verification": {
    input: ({ ids }) => ({ params: { sessionId: ids.first }, body: { status: "failed" } }),
  },
  "PATCH /api/sessions/:sessionId/void": { input: ({ ids }) => ({ params: { sessionId: ids.second }, body: voided }) },
  "PATCH /api/evidence/:evidenceId/void": {
    input: ({ ids }) => ({ params: { evidenceId: ids.evidence }, body: voided }),
  },
  "PATCH /api/diagrams/:diagramId/void": { input: ({ ids }) => ({ params: { diagramId: ids.diagram }, body: voided }) },
  "POST /api/imports/handoffs": {
    input: ({ root }) => ({ body: { projectRoot: root, sourcePaths: [".openspec/handoffs/one.md"] } }),
  },
};

/** Knowledge, its candidates and pages, and decisions. */
export const KNOWLEDGE_WRITES: Readonly<Record<string, RestEntry>> = {
  "POST /api/knowledge": {
    supplements: ["appliesToBreadth", "completeness"],
    input: ({ root }) => ({
      body: {
        projectRoot: root,
        idempotencyKey: "k",
        kind: "gotcha",
        title: "Gate",
        body: "Shut.",
        appliesTo: ["a/**"],
      },
    }),
  },
  "PATCH /api/knowledge/:knowledgeId": {
    input: ({ root, ids }) => ({ params: { knowledgeId: ids.rule }, body: { projectRoot: root, title: "Changed" } }),
  },
  "PUT /api/knowledge/:knowledgeId/convention": {
    input: ({ root, ids }) => ({ params: { knowledgeId: ids.rule }, body: { projectRoot: root, confirmed: true } }),
  },
  "POST /api/knowledge/:knowledgeId/fork/keep": {
    input: ({ root, ids }) => ({
      params: { knowledgeId: ids.old },
      body: { projectRoot: root, ruleIds: [ids.forkA, ids.forkB] },
    }),
  },
  "POST /api/knowledge/:knowledgeId/overturn": {
    copied: ({ user, root }) => {
      const list = user.listAgentReviewedKnowledge({ projectRoot: root });
      if (list.outcome !== "agent_reviewed_knowledge") throw new Error(list.outcome);
      return { revision: list.items[0]!.knowledgeRevision };
    },
    input: ({ root, ids, found }) => ({
      params: { knowledgeId: ids.kept },
      body: { projectRoot: root, expectedRequestId: ids.reviewed, expectedKnowledgeRevision: found.revision },
    }),
  },
  "POST /api/knowledge/candidate-requests": {
    given: cancelled,
    input: ({ root }) => ({ body: { projectRoot: root } }),
  },
  "POST /api/knowledge/candidate-requests/:requestId/cancel": {
    input: ({ ids }) => ({ params: { requestId: ids.candidateRequest }, body: {} }),
  },
  "POST /api/knowledge/candidates/:candidateId/decision": {
    input: ({ ids }) => ({ params: { candidateId: ids.proposed }, body: { decision: "accept" } }),
  },
  "POST /api/knowledge/candidates/:candidateId/overturn": {
    input: ({ root, ids }) => ({
      params: { candidateId: ids.rejected },
      body: { projectRoot: root, expectedRequestId: ids.reviewed },
    }),
  },
  "PATCH /api/session-decisions/:decisionId/review": {
    input: ({ root, ids }) => ({
      params: { decisionId: ids.decision },
      body: { projectRoot: root, reviewStatus: "confirmed" },
    }),
  },
  "POST /api/session-decisions/:decisionId/overturn": {
    input: ({ root, ids }) => ({
      params: { decisionId: ids.decided },
      body: { projectRoot: root, expectedRequestId: ids.reviewed },
    }),
  },
  "POST /api/knowledge-pages/update-requests": {
    input: ({ root }) => ({ body: { projectRoot: root, slug: "sheds", title: "Sheds", question: "Which?" } }),
  },
  "POST /api/knowledge-pages/:pageId/request-answers": {
    given: ({ user, root }) => {
      const asked = user.requestKnowledgePageUpdate({ projectRoot: root, slug: "gates" });
      if (!("page" in asked)) throw new Error(asked.outcome);
      return { request: asked.page.updateRequests![0]!.id };
    },
    input: ({ ids, found }) => ({
      params: { pageId: ids.page },
      body: { answer: "checked", requestIds: [found.request] },
    }),
  },
  "PATCH /api/knowledge-pages/:pageId": {
    input: ({ ids }) => ({
      params: { pageId: ids.page },
      body: { sections: [{ heading: "All", content: "Open.", sourceSessionIds: [ids.first] }] },
    }),
  },
  "DELETE /api/knowledge-pages/:pageId": {
    input: ({ ids }) => ({ params: { pageId: ids.page }, body: { confirm: true, expectedVersionCount: 1 } }),
  },
};

/** Requests to an Agent, with what answers them, and the lists of the Web. */
export const REQUEST_WRITES: Readonly<Record<string, RestEntry>> = {
  "POST /api/agent-review-requests": {
    given: cancelled,
    input: ({ projectId }) => ({ body: { projectId, idempotencyKey: "r" } }),
  },
  "POST /api/agent-review-requests/:requestId/cancel": {
    input: ({ ids }) => ({ params: { requestId: ids.review }, body: {} }),
  },
  "POST /api/reports/synthesis-requests": {
    given: cancelled,
    input: ({ projectId }) => ({ body: { period: "week", projectId, idempotencyKey: "again" } }),
  },
  "POST /api/reports/synthesis-requests/:requestId/retry": {
    given: cancelled,
    input: ({ ids }) => ({ params: { requestId: ids.report }, body: {} }),
  },
  "POST /api/reports/synthesis-requests/:requestId/cancel": {
    input: ({ ids }) => ({ params: { requestId: ids.report } }),
  },
  "POST /api/reports/summaries": { input: ({ ids }) => ({ body: reportOf(ids.report!, ids.first!) }) },
  "DELETE /api/reports/summaries/:summaryId": { input: ({ ids }) => ({ params: { summaryId: ids.summary } }) },
  "PATCH /api/reports/summaries/:summaryId/presentation": {
    copied: ({ user, ids }) => ({ revision: String(user.getReportPresentation(ids.summary!).revision) }),
    input: ({ ids, found }) => ({
      params: { summaryId: ids.summary },
      body: { expectedRevision: Number(found.revision), state: { pinned: ["highlights"], hidden: [], overrides: [] } },
    }),
  },
  "POST /api/backfill/metadata-requests": {
    given: cancelled,
    input: ({ projectId }) => ({ body: { projectId } }),
  },
  "POST /api/backfill/metadata-requests/:requestId/cancel": {
    input: ({ ids }) => ({ params: { requestId: ids.backfill } }),
  },
  "POST /api/backfill/metadata": {
    input: ({ ids }) => ({
      body: { requestId: ids.backfill, updates: [{ sessionId: ids.gap, changedFiles: ["src/gap.ts"] }] },
    }),
  },
  "PATCH /api/outstanding-items/batch": {
    given: cancelled,
    input: ({ ids }) => ({ body: { itemIds: [ids.item], status: "completed" } }),
  },
  "PATCH /api/outstanding-items/:itemId": {
    given: cancelled,
    input: ({ ids }) => ({ params: { itemId: ids.item }, body: { status: "completed" } }),
  },
  "POST /api/outstanding-cleanup/requests": {
    given: cancelled,
    input: ({ projectId }) => ({ body: { projectId, idempotencyKey: "c" } }),
  },
  "POST /api/outstanding-cleanup/requests/:requestId/proposals": {
    input: ({ ids }) => ({
      params: { requestId: ids.cleanup },
      body: {
        idempotencyKey: "s",
        examinedItemIds: [ids.item],
        proposals: [{ itemId: ids.item, status: "completed", reason: "Done.", evidenceSessionIds: [ids.second] }],
      },
    }),
  },
  "POST /api/outstanding-cleanup/requests/:requestId/cancel": {
    input: ({ ids }) => ({ params: { requestId: ids.cleanup }, body: {} }),
  },
  "PATCH /api/attention/preferences": {
    given: ({ user, projectId }) => {
      const attention = user.getAttention({ projectId });
      if (attention.outcome !== "attention") throw new Error(attention.outcome);
      const reminder = attention.items.find((entry) => "sourceId" in entry)!;
      return { kind: reminder.kind, sourceId: reminder.sourceId, revision: reminder.sourceRevision };
    },
    input: ({ projectId, found }) => ({
      body: {
        projectId,
        kind: found.kind,
        sourceId: found.sourceId,
        sourceRevision: found.revision,
        expectedRevision: 0,
        action: "hide",
      },
    }),
  },
};

async function ask(server: Server, method: string, path: string, body?: object): Promise<Answer> {
  const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
    method,
    headers: { "content-type": "application/json", connection: "close" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const { status } = response;
  const answered = (await response.json()) as object;
  return { failed: status >= 400, refused: status >= 400 && status < 500, body: { status, ...answered } };
}

export const callOf =
  (route: string): Call =>
  async (w, entry) => {
    const [method, pattern] = route.split(" ") as [string, string];
    const { params = {}, body } = (entry as RestEntry).input(w);
    const path = pattern.replace(/:(\w+)/gu, (_, name: string) => encodeURIComponent(params[name]!));
    let handler: ReturnType<typeof createApiHandler>;
    try {
      handler = createApiHandler(w.store);
    } catch (error) {
      return { failed: true, body: { error: String(error) } }; // The server did not start.
    }
    const server = createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const first = await ask(server, method, path, body);
      if (!entry.continues || first.failed) return first;
      const cursor = nextPageOf(first.body);
      if (!cursor) return { ...first, body: { first: first.body } };
      const more = `${path.includes("?") ? "&" : "?"}cursor=${encodeURIComponent(cursor)}`;
      const next = await ask(server, method, `${path}${more}`);
      return { ...next, body: { first: first.body, next: next.body } };
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  };
