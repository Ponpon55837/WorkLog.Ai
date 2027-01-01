/* The reads of the MCP server and of the REST router, and writes sent again; the other writes are those of `write-side-effects.ts` and `rest-write-entries.ts`. */
import { knowledgeContentOf, type KnowledgeContent } from "../../packages/core/src/index.js";
import { SESSION_WRITES } from "./rest-write-entries.js";
import type { WriteEntry, WriteWorld } from "./write-world.js";

type Entries = Readonly<Record<string, WriteEntry>>;

const PAGE = { limit: 50 };
const inProject: WriteEntry = { input: ({ root }) => ({ projectRoot: root }) };
const listed: WriteEntry = { input: ({ root }) => ({ projectRoot: root, ...PAGE }) };
const MONTH = { period: "month", date: "2026-09-20" };

export const MCP_READS: Entries = {
  work_get_project_status: inProject,
  work_get_session: { input: ({ ids }) => ({ sessionId: ids.first }) },
  work_list_outstanding_cleanup_requests: inProject,
  work_get_outstanding_cleanup_context: { input: ({ ids }) => ({ requestId: ids.cleanup }) },
  work_list_sessions: listed,
  work_list_decisions: listed,
  work_list_outstanding_items: listed,
  work_recall: { input: ({ root }) => ({ projectRoot: root, query: "zebra first", paths: ["src/first.ts"] }) },
  work_search: { input: ({ root }) => ({ projectRoot: root, q: "zebra" }) },
  work_get_context: inProject,
  work_get_file_history: { input: ({ root }) => ({ projectRoot: root, paths: ["src/first.ts", "src/second.ts"] }) },
  work_search_knowledge: listed,
  "work_search_knowledge by words": { input: ({ root }) => ({ projectRoot: root, q: "zebra", ...PAGE }) },
  work_get_knowledge_history: { input: ({ ids }) => ({ knowledgeId: ids.kept }) },
  "work_get_knowledge_history of the current text": {
    input: ({ ids }) => ({ knowledgeId: ids.kept, view: "current" }),
  },
  "work_get_knowledge_history of the changes": { input: ({ ids }) => ({ knowledgeId: ids.kept, view: "changes" }) },
  work_get_knowledge_page_context: { input: ({ root }) => ({ projectRoot: root, slug: "gates" }) },
  work_get_graph: inProject,
  work_get_graph_path: {
    input: ({ root, ids }) => ({ projectRoot: root, from: `session:${ids.first}`, to: `session:${ids.second}` }),
  },
  "work_get_graph_path from a file": {
    input: ({ root, ids, projectId }) => ({
      projectRoot: root,
      from: `file:${projectId}:src/first.ts`,
      to: `session:${ids.first}`,
    }),
  },
  work_get_report: { input: () => MONTH },
  work_export_report: { input: () => ({ ...MONTH, format: "markdown" }) },
  work_list_report_synthesis_requests: inProject,
  work_preview_metadata_backfill: inProject,
  work_list_metadata_backfill_requests: inProject,
  work_preview_handoff_import: inProject,
};

const none: WriteEntry = { input: () => ({}) };
const withParams = (params: (w: WriteWorld) => object): WriteEntry => ({ input: (w) => ({ params: params(w) }) });
const ofProject = withParams(({ root: projectRoot }) => ({ projectRoot }));
const ofId = (parameter: string, name: string) => withParams(({ ids }) => ({ [parameter]: ids[name] }));
const ofSession = ofId("sessionId", "first");
const REPORT = "period=month&date=2026-09-20&timeZone=UTC";

/** A route with the query it is asked with. */
export const REST_READS: Entries = {
  "GET /api/backfill/metadata-requests": none,
  "GET /api/backfill/metadata-requests/:requestId/context": ofId("requestId", "backfill"),
  "GET /api/backfill/metadata/preview": none,
  "GET /api/context?projectRoot=:projectRoot": ofProject,
  "GET /api/attention": none,
  "GET /api/reports/summaries/:summaryId/presentation": ofId("summaryId", "summary"),
  "GET /api/reports/summaries/:summaryId/presentation/export?revision=2&locale=en-US": ofId("summaryId", "summary"),
  "GET /api/reports/summaries/:summaryId/presentation/history": ofId("summaryId", "summary"),
  "GET /api/sessions/:sessionId/related": ofSession,
  "GET /api/sessions/:sessionId/adjacent": ofSession,
  "GET /api/dashboard": none,
  "GET /api/export/projects": none,
  "GET /api/graph": none,
  "GET /api/graph/path?projectRoot=:projectRoot&from=:from&to=:to": withParams(({ root, ids }) => ({
    projectRoot: root,
    from: `session:${ids.first}`,
    to: `session:${ids.second}`,
  })),
  "GET /api/import/history": none,
  "GET /api/imports/handoffs/preview?projectRoot=:projectRoot": ofProject,
  "GET /api/insights/activity?from=2026-09-01&to=2026-09-30": none,
  "GET /api/insights/hotspots": none,
  "GET /api/insights/hotspots/sessions?projectId=:projectId&path=src%2Ffirst.ts": withParams(({ projectId }) => ({
    projectId,
  })),
  "GET /api/insights/timeline": none,
  "GET /api/knowledge?projectRoot=:projectRoot": ofProject,
  "GET /api/knowledge?q=zebra&limit=50": none,
  "GET /api/knowledge/waiting": none,
  "GET /api/outstanding-items": none,
  "GET /api/outstanding-items/ids": none,
  "GET /api/outstanding-cleanup/requests": none,
  "GET /api/outstanding-cleanup/requests/:requestId/context": ofId("requestId", "cleanup"),
  "GET /api/outstanding-cleanup/requests/:requestId/proposals": ofId("requestId", "cleanup"),
  "GET /api/agent-review-requests": none,
  "GET /api/agent-review-pending": none,
  "GET /api/agent-review-knowledge?projectRoot=:projectRoot": ofProject,
  "GET /api/knowledge-pages": none,
  "GET /api/knowledge-pages?limit=20": none,
  "GET /api/knowledge-pages/search?q=shut": none,
  "GET /api/knowledge-pages/:pageId/version-count": ofId("pageId", "page"),
  "GET /api/knowledge-pages/:pageId/versions": ofId("pageId", "page"),
  "GET /api/knowledge-pages/:pageId/versions/:versionId": {
    given: ({ user, ids }) => {
      const list = user.listKnowledgePageVersions(ids.page!);
      if (!("versions" in list)) throw new Error(list.outcome);
      return { version: list.versions[0]!.id };
    },
    input: ({ ids, found }) => ({ params: { pageId: ids.page, versionId: found.version } }),
  },
  "GET /api/knowledge/:knowledgeId/fork?projectRoot=:projectRoot": withParams(({ root, ids }) => ({
    knowledgeId: ids.old,
    projectRoot: root,
  })),
  "GET /api/knowledge/:knowledgeId/history?projectRoot=:projectRoot": withParams(({ root, ids }) => ({
    knowledgeId: ids.kept,
    projectRoot: root,
  })),
  "GET /api/knowledge/candidates": none,
  "GET /api/project-deletion-audits": none,
  "GET /api/projects": none,
  "GET /api/projects/:projectId/deletion-impact": withParams(({ projectId }) => ({ projectId })),
  [`GET /api/reports?${REPORT}`]: none,
  [`GET /api/reports/export?${REPORT}&format=json`]: none,
  [`GET /api/reports/lists/:list?${REPORT}`]: withParams(() => ({ list: "pendingDecisions" })),
  "GET /api/reports/summaries": none,
  "GET /api/reports/synthesis-state?period=day&timeZone=UTC&scopeType=project&projectId=:projectId": withParams(
    ({ projectId }) => ({ projectId }),
  ),
  "GET /api/reports/synthesis-requests": none,
  "GET /api/reports/synthesis-requests/:requestId": ofId("requestId", "report"),
  "GET /api/reports/synthesis-requests/:requestId/context": ofId("requestId", "report"),
  "GET /api/search?q=zebra": none,
  "GET /api/session-decisions": none,
  "GET /api/agent-reads": none,
  "GET /api/agent-reads/stats": none,
  "GET /api/knowledge/:knowledgeId/agent-reads": ofId("knowledgeId", "rule"),
  "GET /api/sessions": none,
  "GET /api/sessions?limit=50": none,
  "GET /api/sessions?verification=passed&limit=50": none,
  "GET /api/sessions/:sessionId/agent-reads": ofSession,
  "GET /api/sessions/agents": none,
  "GET /api/sessions/:sessionId": ofSession,
  "GET /api/sessions/:sessionId/links": ofSession,
  "GET /api/threads": none,
  "GET /api/threads/:sessionId": ofSession,
  "GET /api/threads/:sessionId/owed": ofSession,
  "GET /api/threads/:sessionId/segment?after=:sessionId&before=:other": withParams(({ ids }) => ({
    sessionId: ids.first,
    other: ids.second,
  })),
  "GET /api/sessions/:sessionId/deletion-impact": ofSession,
  "GET /api/sessions/:sessionId/void-impact": ofSession,
};

/** GET routes that read no stored record. */
export const REST_READS_OUTSIDE: Readonly<Record<string, string>> = {
  "GET /api/backups": "lists backup files",
  "GET /api/events": "a stream that names no record",
  "GET /api/health": "counts and versions of the process",
  "GET /api/system/status": "reads the computer",
  "GET /api/usage/projects": "reads the logs of Agents",
};

const newRule = ({ root }: WriteWorld) => ({
  projectRoot: root,
  idempotencyKey: "k",
  kind: "gotcha" as const,
  title: "Gate",
  body: "Shut.",
});
const rejection = ({ ids }: WriteWorld, seen: string) => ({
  requestId: ids.review!,
  idempotencyKey: "v",
  verdicts: [
    { itemKind: "decision" as const, itemId: ids.decision!, seen, verdict: "reject" as const, reason: "Not so." },
  ],
});
const newTitle = ({ root }: WriteWorld, basedOn: string) => ({
  projectRoot: root,
  title: "Changed",
  basedOn: JSON.parse(basedOn) as KnowledgeContent,
  operationId: "30000000-0000-4000-8000-000000000001",
});
const stored = <Result extends { outcome: string }>(result: Result, outcome: string): void => {
  if (result.outcome !== outcome) throw new Error(result.outcome);
};

/** A finished Session that says a page still holds: it moves the place up to which the page is checked. */
export const MCP_PAGE_CONFIRMED: Entries = {
  "work_finalize_session that confirms a page": {
    // The page covers the newest Session, so the one the call records is the next.
    given: ({ user, root, ids }) => {
      const sections = [{ heading: "All", content: "Shut.", sourceSessionIds: [ids.first!, ids.gap!] }];
      const page = { projectRoot: root, slug: "gates" };
      const read = user.getKnowledgePageContext(page);
      if (!("sessions" in read)) throw new Error(read.outcome);
      const saved = user.saveKnowledgePage({
        ...page,
        idempotencyKey: "covers",
        reviewToken: read.reviewToken!,
        sections,
      });
      stored(saved, "knowledge_page_saved");
    },
    input: ({ root }) => ({
      projectRoot: root,
      idempotencyKey: "confirms",
      title: "Gate kept",
      summary: "Kept.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      verification: { status: "passed" },
      changedFiles: [],
      maintainedKnowledgePages: ["gates"],
    }),
  },
};

/** Writes that were stored and are sent once more, since their answer never came: it is made from what they left. */
export const MCP_SENT_AGAIN: Entries = {
  "work_record_knowledge sent again": {
    given: (w) => stored(w.user.recordKnowledge(newRule(w), "agent"), "knowledge_recorded"),
    input: newRule,
  },
  "work_submit_agent_review_verdicts sent again": {
    given: (w) => {
      const read = w.user.getAgentReviewContext({ requestId: w.ids.review! });
      if (read.outcome !== "agent_review_context") throw new Error(read.outcome);
      const seen = read.items.find(({ id }) => id === w.ids.decision)!.seen!;
      stored(w.user.submitAgentReviewVerdicts(rejection(w, seen)), "agent_review_verdicts_submitted");
      return { seen };
    },
    input: (w) => rejection(w, w.found.seen!),
  },
};
export const REST_SENT_AGAIN: Entries = {
  "PATCH /api/knowledge/:knowledgeId sent again": {
    given: (w) => {
      const read = w.user.getKnowledgeHistory({ projectRoot: w.root, knowledgeId: w.ids.rule!, view: "current" });
      if (read.outcome !== "knowledge_current") throw new Error(read.outcome);
      const basedOn = JSON.stringify(knowledgeContentOf(read.knowledge));
      const change = { ...newTitle(w, basedOn), knowledgeId: w.ids.rule! };
      stored(w.user.updateKnowledgeByPerson(change), "knowledge_updated");
      return { basedOn };
    },
    input: (w) => ({ params: { knowledgeId: w.ids.rule }, body: newTitle(w, w.found.basedOn!) }),
  },
};

/** The permanent deletions; a call of these takes half a second, so they have a test file of their own. */
const isDeletion = ([route]: readonly [string, WriteEntry]) =>
  route === "DELETE /api/projects/:projectId" || route === "DELETE /api/sessions/:sessionId";
export const DELETIONS: Entries = Object.fromEntries(Object.entries(SESSION_WRITES).filter(isDeletion));
export const OTHER_SESSION_WRITES: Entries = Object.fromEntries(
  Object.entries(SESSION_WRITES).filter((write) => !isDeletion(write)),
);
