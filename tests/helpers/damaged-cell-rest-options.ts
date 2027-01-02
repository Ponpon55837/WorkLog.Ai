/*
 * What the calls of `damaged-cell-entries.ts` and `rest-write-entries.ts` leave out: each option of a route, each value of
 * one that chooses what is read, and the next page of a list (`unusedInputs`).
 */
import { vi } from "vitest";
import { z } from "zod";
import { knowledgeContentOf, knowledgeSeenOf } from "../../packages/core/src/index.js";
import * as schemas from "../../packages/schema/src/index.js";
import { asked, filled, finish, MCP_READ_PAGES, MCP_WRITE_OPTIONS, wanted, WHOLE } from "./damaged-cell-options.js";
import { callOf } from "./rest-write-entries.js";
import { cancelOpen, reportOf, type WriteEntry, type WriteWorld } from "./write-world.js";

type Entries = Readonly<Record<string, WriteEntry>>;

const DAYS = "from=2026-09-01&to=2026-09-30&timeZone=UTC";
const OPERATION = "30000000-0000-4000-8000-000000000001";
const paramsOf = ({ root, projectId, ids, found }: WriteWorld) => ({
  ...ids,
  ...found,
  projectId,
  projectRoot: root,
  sessionId: ids.first,
  knowledgeId: ids.kept,
  summaryId: ids.summary,
});
/** Routes to read, with a name of `paramsOf` in place of each value that the seed gives. */
const reads = (queries: readonly string[], more: Partial<WriteEntry> = {}): Entries =>
  Object.fromEntries(
    queries.map((query) => [`GET /api/${query}`, { ...more, input: (w: WriteWorld) => ({ params: paramsOf(w) }) }]),
  );
const each = (values: readonly string[], query: (value: string) => string): string[] => values.map(query);
const continued = { continues: "cursor" } as const;

const SESSION_FILTERS = `q=zebra&projectId=:projectId&voided=include&${DAYS}`;
const LISTS = ["sessions", "unverified", "startedEarlier", "updatedInPeriod", "inProgress"];
const EVIDENCE = ["verification", "changed-files", "event"];

export const REST_READ_OPTIONS: Entries = {
  ...reads(
    [
      `insights/activity?projectId=:projectId&${DAYS}`,
      `insights/activity?projectRoot=:projectRoot&${DAYS}`,
      "agent-reads?projectId=:projectId&agent=test&page=1&pageSize=1",
      "agent-reads/stats?projectId=:projectId&agent=test",
      "agent-review-requests?projectId=:projectId&status=completed&page=1&pageSize=1",
      ...each(
        ["synthesis", "backfill", "decision", "knowledge", "knowledge_page", "outstanding", "metadata"],
        (kind) => `attention?projectId=:projectId&kind=${kind}`,
      ),
      "attention?view=suppressed&rows=5",
      "backfill/metadata/preview?projectRoot=:projectRoot&limit=1",
      "threads?q=Retitled&projectId=:projectId",
      "attention?projectId=:projectId&kind=decision&sourceId=:decision",
      "backfill/metadata-requests?scopeType=project&projectId=:projectId&status=pending&limit=1",
      "backfill/metadata-requests?requestId=:backfill",
      "graph/path?projectId=:projectId&from=:from&to=:to&includeDerived=true",
      "graph?projectId=:projectId&limit=20&maxNodes=100&maxEdges=200&includeDerived=true&coChangeMinSessions=2",
      "imports/handoffs/preview?projectRoot=:projectRoot&handoffDirectory=.openspec%2Fhandoffs&maxFiles=5",
      ...each(["file", "directory"], (by) => `insights/hotspots?projectId=:projectId&groupBy=${by}&q=src&${DAYS}`),
      "insights/hotspots?projectRoot=:projectRoot&limit=1",
      `insights/timeline?projectId=:projectId&${DAYS}`,
      ...each(["proposed", "accepted"], (status) => `knowledge/candidates?projectRoot=:projectRoot&status=${status}`),
      "knowledge/candidates?status=rejected&reviewedBy=agent",
      "knowledge-pages?projectRoot=:projectRoot",
      "knowledge/waiting?projectId=:projectId",
      "knowledge?projectId=:projectId&kind=pattern&status=active&page=1&pageSize=2",
      ...each(["convention", "possiblyStale", "unreported"], (only) => `knowledge?projectId=:projectId&${only}=true`),
      "outstanding-cleanup/requests?projectId=:projectId&status=pending&page=1&pageSize=1",
      "outstanding-cleanup/requests/:cleanup/proposals?reviewStatus=accepted&page=1&pageSize=5",
      ...each(
        ["pending", "completed&closedBy=user,cleanup_review"],
        (status) =>
          `outstanding-items?projectId=:projectId&status=${status}&sourceSessionId=:first&q=zebra&page=1&pageSize=5&${DAYS}`,
      ),
      `outstanding-items/ids?projectId=:projectId&status=completed&sourceSessionId=:first&q=zebra&closedBy=cleanup_review&${DAYS}`,
      ...each(
        ["reports?knowledgeCounts=true", "reports/export?format=markdown"],
        (route) => `${route}&projectId=:projectId&evidenceKind=attached&evidenceQuery=zebra&${DAYS}`,
      ),
      ...each(LISTS, (list) => `reports/lists/${list}?projectId=:projectId&${DAYS}`),
      "reports/lists/continuedLater?projectId=:projectId&from=2026-09-01&to=2026-09-19&timeZone=UTC",
      `reports/lists/decidedDecisions?${DAYS}`,
      ...each(
        EVIDENCE,
        (kind) => `reports/lists/evidence?evidenceKind=${kind}&evidenceQuery=first&projectId=:projectId&${DAYS}`,
      ),
      `reports/lists/evidence?evidenceKind=attached&evidenceQuery=zebra&projectId=:projectId&${DAYS}`,
      `reports/lists/evidence?evidenceKind=handoff&evidenceQuery=captured&projectId=:projectId&${DAYS}`,
      `reports/lists/evidence?${DAYS}`,
      "reports/summaries?period=day&date=2026-09-20&projectId=:projectId&scopeType=project&status=completed&limit=1",
      `reports/summaries?${DAYS}`,
      "reports/summaries?requestId=:saved",
      "reports/synthesis-requests?period=week&date=2026-09-20&projectId=:projectId&scopeType=project&status=pending&limit=1",
      `reports/synthesis-requests?${DAYS}`,
      "reports/synthesis-requests?requestId=:report",
      "reports/synthesis-state?period=week&date=2026-09-20&timeZone=UTC&projectId=:projectId",
      `reports/synthesis-state?period=custom&${DAYS}`,
      "search?q=zebra&projectRoot=:projectRoot&from=2026-09-01&to=2026-09-30",
      ...each(
        ["open", "unknown", "done", "not_needed", "rule"],
        (followUp) => `session-decisions?projectId=:projectId&followUp=${followUp}&status=all&retired=include`,
      ),
      ...each(
        ["pending", "confirmed", "agent_reviewed"],
        (status) => `session-decisions?origin=agent_autonomous&status=${status}&q=zebra&${DAYS}`,
      ),
      "session-decisions?projectRoot=:projectRoot&retired=only&status=all",
      `sessions?${SESSION_FILTERS}&openItems=only&page=1&pageSize=5`,
      `sessions?${SESSION_FILTERS}&limit=5`,
      ...each(
        ["passed", "partial", "failed", "in_progress", "not_run", "not_supplied"],
        (status) => `sessions?verification=${status}&page=1&pageSize=5`,
      ),
      ...each(
        ["include&verification=passed", "only&verification=passed"],
        (voided) => `sessions?voided=${voided}&projectId=:projectId&page=1&pageSize=5`,
      ),
      `sessions/:sessionId/adjacent?${SESSION_FILTERS}&verification=passed`,
    ],
    { given: filled },
  ),
  ...reads(
    [
      "sessions?agent=test&page=1&pageSize=5",
      "sessions?agent=test&openItems=only&limit=5",
      "sessions/:last/adjacent?agent=test&openItems=only",
    ],
    {
      given: (w) => ({
        last: finish(w, "by test", { workSummary: { ...WHOLE, nextSteps: ["Oil it"] } }, { agentClient: "test" }),
      }),
    },
  ),
  ...reads(
    [
      "attention?limit=1",
      "graph?projectRoot=:projectRoot&pageSize=3",
      `insights/timeline?projectId=:projectId&limit=1&${DAYS}`,
      `insights/hotspots/sessions?projectId=:projectId&path=src%2Ffirst.ts&limit=1&${DAYS}`,
      "knowledge/candidates?limit=1",
      "knowledge/:knowledgeId/history?projectRoot=:projectRoot&limit=1",
      "knowledge-pages?projectRoot=:projectRoot&limit=1",
      "outstanding-items/ids?projectId=:projectId&limit=1",
      "reports/summaries?limit=1",
      "session-decisions?projectId=:projectId&limit=1",
      "sessions?projectId=:projectId&limit=1",
      "agent-review-knowledge?projectRoot=:projectRoot&limit=1",
      "reports/summaries/:summaryId/presentation/history?limit=1",
    ],
    {
      ...continued,
      // A second of each list that the seed fills with one.
      given: (w) => {
        const { user, root, projectId, ids } = w;
        const more = wanted(user.requestKnowledgeCandidates(root), "knowledge_candidate_request").request;
        const candidate = {
          sourceSessionId: more.sourceSessionIds[0]!,
          kind: "gotcha" as const,
          title: "More",
          body: "Seen more.",
        };
        wanted(
          user.submitKnowledgeCandidates({ requestId: more.id, candidates: [{ ...candidate, rationale: "Seen." }] }),
          "knowledge_candidates_submitted",
        );
        for (const pinned of [["highlights"], []] as const)
          user.updateReportPresentation({
            summaryId: ids.summary!,
            expectedRevision: user.getReportPresentation(ids.summary!).revision,
            state: { pinned: [...pinned], hidden: [], overrides: [] },
          });
        cancelOpen(user, ids);
        user.updateSessionMetadata({ sessionId: ids.second!, contradictedKnowledgeIds: [ids.rule!] });
        finish(w, "again");
        finish(w, "bare", { changedFiles: undefined, verification: undefined });
        user.requestKnowledgePageUpdate({ projectRoot: root, slug: "sheds", title: "Sheds", question: "Which?" });
        const month = asked(user.createReportSynthesisRequest({ period: "month", projectId }));
        wanted(user.saveReportSummary(reportOf(month.request, ids.first!)), "report_summary_saved");
        const review = asked(user.requestAgentReview({ projectRoot: root, idempotencyKey: "second" }));
        const read = wanted(user.getAgentReviewContext({ requestId: review.request }), "agent_review_context");
        const { seen } = read.items.find(({ id }) => id === ids.rule)!;
        const verdict = { itemKind: "knowledge" as const, itemId: ids.rule!, seen: seen!, reason: "Contradicted." };
        wanted(
          user.submitAgentReviewVerdicts({
            requestId: review.request,
            idempotencyKey: "second",
            verdicts: [{ ...verdict, verdict: "archive" }],
          }),
          "agent_review_verdicts_submitted",
        );
      },
    },
  ),
  ...reads(["threads?projectId=:projectId&limit=1"], {
    ...continued,
    given: (w) => {
      for (const key of ["first", "second"])
        finish(w, `after ${key}`, {
          parentSessionId: w.ids[key],
          workSummary: { ...WHOLE, nextSteps: [`Step ${key}`] },
        });
    },
  }),
  ...reads(["sessions/:sessionId/links?limit=1", "threads/:sessionId/owed?limit=1"], {
    ...continued,
    given: (w) => {
      cancelOpen(w.user, w.ids);
      for (const key of ["next", "after"])
        finish(w, key, { parentSessionId: w.ids.first, workSummary: { ...WHOLE, nextSteps: [`Step ${key}`] } });
    },
  }),
  ...reads([`reports/lists/pendingDecisions?projectId=:projectId&${DAYS}`], {
    ...continued,
    given: (w) => {
      for (let index = 0; index < 25; index += 1)
        finish(w, `step ${index}`, {
          workSummary: { ...WHOLE, decisions: [{ text: `Choice ${index}`, origin: "agent_autonomous" }] },
        });
    },
  }),
  "GET /api/threads/:sessionId/segment?after=:sessionId&before=:last&limit=1": {
    ...continued,
    given: (w) => {
      let last = w.ids.first!;
      for (const key of ["one", "two", "three", "four"]) last = finish(w, key, { parentSessionId: last });
      return { last };
    },
    input: (w) => ({ params: paramsOf(w) }),
  },
  "GET /api/outstanding-cleanup/requests/:request/context?projectRoot=:projectRoot": {
    ...MCP_READ_PAGES["work_get_outstanding_cleanup_context and its next page"],
    input: (w) => ({ params: paramsOf(w) }),
  },
  "GET /api/reports/synthesis-requests/:report/context?limit=1&maxHandoffCharacters=1000": {
    ...continued,
    input: (w) => ({ params: paramsOf(w) }),
  },
  "GET /api/backfill/metadata-requests/:request/context?limit=1": {
    ...MCP_WRITE_OPTIONS["work_get_metadata_backfill_context and its next page"],
    input: (w) => ({ params: paramsOf(w) }),
  },
};

/** A route that takes what an operation of an Agent takes, `id` of it in the path. */
function asAgent(name: string, id?: string, place = id): WriteEntry {
  const entry = MCP_WRITE_OPTIONS[name];
  if (!entry) throw new Error(name);
  return {
    ...entry,
    input: (w) => {
      const { [id ?? ""]: value, ...body } = entry.input(w) as Record<string, unknown>;
      return id === undefined ? { body } : { params: { [place!]: value }, body };
    },
  };
}
const ruleOf = ({ user, root, ids }: WriteWorld, knowledgeId = ids.rule!) =>
  wanted(user.getKnowledgeHistory({ projectRoot: root, knowledgeId, view: "current" }), "knowledge_current").knowledge;
const basis = (w: WriteWorld) => ({ basedOn: JSON.stringify(knowledgeSeenOf(ruleOf(w))) });
const itemSeen = ({ user, ids }: WriteWorld) => {
  const { items } = wanted(user.listOutstandingItems({ status: "pending" }), "outstanding_items");
  return { version: items.find(({ id }) => id === ids.item)!.version };
};
const cancelled: WriteEntry["given"] = (w) => cancelOpen(w.user, w.ids);

export const REST_WRITE_OPTIONS: Entries = {
  "POST /api/work/finalize with all that it may say": asAgent("work_finalize_session with all that it may say"),
  "POST /api/work/finalize with a block to mask": asAgent("work_finalize_session with a block to mask"),
  "POST /api/work/finalize with what it names": {
    given: cancelled,
    input: ({ root, ids }) => ({
      body: {
        projectRoot: root,
        idempotencyKey: "names",
        title: "Names",
        summary: "Synthetic work.",
        changedFiles: ["src/first.ts"],
        verification: { status: "passed" },
        workSummary: WHOLE,
        handoffContent: "Done.",
        relatedSessionIds: [ids.second],
        appliedKnowledgeIds: [ids.rule],
        maintainedKnowledgePages: ["gates"],
        resolvedOutstandingItemIds: [ids.item],
        diagrams: [],
      },
    }),
  },
  "PATCH /api/sessions/:sessionId/metadata that adds files": asAgent(
    "work_update_session_metadata that adds files",
    "sessionId",
  ),
  "PATCH /api/sessions/:sessionId/metadata of times and Knowledge": {
    input: ({ ids }) => ({
      params: { sessionId: ids.first },
      body: {
        verification: { status: "failed" },
        startedAt: "2026-09-20T10:00:00.000Z",
        completedAt: "2026-09-20T11:00:00.000Z",
        appliedKnowledgeIds: [ids.rule],
      },
    }),
  },
  "PATCH /api/sessions/:sessionId/summary that masks a block": asAgent(
    "work_update_session_summary that masks a block",
    "sessionId",
  ),
  "PATCH /api/sessions/:sessionId/summary that appends": asAgent(
    "work_update_session_summary that appends",
    "sessionId",
  ),
  "PATCH /api/sessions/:sessionId/work-summary that masks a block": asAgent(
    "work_update_session_work_summary that masks a block",
    "sessionId",
  ),
  "PATCH /api/sessions/:sessionId/work-summary as a whole": asAgent(
    "work_update_session_work_summary as a whole",
    "sessionId",
  ),
  "PUT /api/sessions/:sessionId/edits of every part": {
    copied: ({ user, ids }) => ({ version: user.getSessionDetail(ids.first!)!.session.writeRevision! }),
    input: ({ ids, found }) => ({
      params: { sessionId: ids.first },
      body: {
        idempotencyKey: "parts",
        summary: "<private>zebra</private>",
        workSummary: WHOLE,
        verification: { status: "passed", gaps: ["One platform"] },
        privateBlocks: [{ field: "summary", start: 0, end: 24 }],
        baseVersion: found.version,
      },
    }),
  },
  "POST /api/sessions/:sessionId/evidence that corrects one": asAgent(
    "work_attach_evidence that corrects one",
    "sessionId",
  ),
  "POST /api/sessions/:sessionId/links that continues": {
    input: ({ ids }) => ({
      params: { sessionId: ids.second },
      body: { relatedSessionId: ids.first, relation: "continues" },
    }),
  },
  "PATCH /api/projects/:projectId of its state and address": {
    input: ({ projectId }) => ({
      params: { projectId },
      body: { status: "paused", repositoryUrl: "https://example.com/orchard", expectedRepositoryUrl: null },
    }),
  },
  "PATCH /api/projects/:projectId/git-source of a checkout": {
    input: ({ projectId }) => ({ params: { projectId }, body: { checkoutRoot: null } }),
  },
  "POST /api/imports/handoffs of a folder": asAgent("work_import_handoffs of a folder"),
  "POST /api/knowledge with all that it may say": asAgent("work_record_knowledge with all that it may say"),
  "PATCH /api/knowledge/:knowledgeId in all its parts": {
    copied: basis,
    input: ({ root, ids, found }) => ({
      params: { knowledgeId: ids.rule },
      body: {
        projectRoot: root,
        kind: "gotcha",
        body: "Shut.",
        tags: ["orchard"],
        references: ["docs/gate.md"],
        appliesTo: ["src/**"],
        status: "archived",
        basedOn: JSON.parse(found.basedOn!) as object,
        operationId: OPERATION,
      },
    }),
  },
  "PATCH /api/knowledge/:knowledgeId that confirms": {
    given: ({ user, ids }) =>
      void user.updateSessionMetadata({ sessionId: ids.second!, contradictedKnowledgeIds: [ids.rule!] }),
    input: ({ root, ids }) => ({
      params: { knowledgeId: ids.rule },
      body: { projectRoot: root, confirm: true, seenContradictions: [ids.second] },
    }),
  },
  "PUT /api/knowledge/:knowledgeId/convention as it was read": {
    copied: basis,
    input: ({ root, ids, found }) => ({
      params: { knowledgeId: ids.rule },
      body: {
        projectRoot: root,
        confirmed: true,
        basedOn: JSON.parse(found.basedOn!) as object,
        operationId: OPERATION,
      },
    }),
  },
  "POST /api/knowledge/:knowledgeId/fork/keep as they were read": {
    copied: (w) => {
      const rules = [w.ids.forkA!, w.ids.forkB!].map((id) => ({ ...knowledgeContentOf(ruleOf(w, id)), id }));
      return { rules: JSON.stringify(rules) };
    },
    input: ({ root, ids, found }) => ({
      params: { knowledgeId: ids.old },
      body: { projectRoot: root, ruleIds: [ids.forkA, ids.forkB], seenRules: JSON.parse(found.rules!) as object },
    }),
  },
  "POST /api/knowledge/candidates/:candidateId/decision with other words": {
    input: ({ ids }) => ({
      params: { candidateId: ids.proposed },
      body: { decision: "accept", edits: { title: "Gate", tags: ["orchard"], appliesTo: ["src/**"] } },
    }),
  },
  "POST /api/knowledge/candidates/:candidateId/decision that rejects": {
    input: ({ ids }) => ({ params: { candidateId: ids.proposed }, body: { decision: "reject" } }),
  },
  ...Object.fromEntries(
    Object.entries({
      rejected: () => ({}),
      promoted: ({ found }: WriteWorld) => ({ knowledgeId: found.made }),
      "promoted anew": () => ({ knowledge: { kind: "pattern", title: "Gate", body: "Shut.", idempotencyKey: "anew" } }),
    }).map(([state, more]) => [
      `PATCH /api/session-decisions/:decisionId/review as ${state}`,
      {
        given: ({ user, root, ids }: WriteWorld) => {
          const made = { kind: "pattern" as const, title: "Made", body: "Of it.", sessionId: ids.first! };
          const { knowledge } = wanted(
            user.recordKnowledge({ projectRoot: root, idempotencyKey: "made", ...made }, "agent"),
            "knowledge_recorded",
          );
          return { made: knowledge.id };
        },
        input: (w: WriteWorld) => ({
          params: { decisionId: w.ids.decision },
          body: { projectRoot: w.root, reviewStatus: state.split(" ")[0], expectedStatus: "pending", ...more(w) },
        }),
      },
    ]),
  ),
  "PATCH /api/knowledge-pages/:pageId as it was read": {
    given: ({ user, root }) => {
      const { page } = wanted(
        user.requestKnowledgePageUpdate({ projectRoot: root, slug: "gates" }),
        "knowledge_page_update_requested",
      );
      return { request: page.updateRequests![0]!.id };
    },
    input: ({ ids, found }) => ({
      params: { pageId: ids.page },
      body: {
        title: "Changed",
        sections: [{ heading: "All", content: "Open.", sourceSessionIds: [ids.first] }],
        baseVersion: 1,
        seenRequestIds: [found.request],
      },
    }),
  },
  "PATCH /api/outstanding-items/batch as they were read": {
    given: cancelled,
    copied: itemSeen,
    input: ({ ids, found }) => ({
      body: {
        itemIds: [ids.item],
        status: "not_needed",
        expectedStatus: "pending",
        versions: { [ids.item!]: found.version },
      },
    }),
  },
  "PATCH /api/outstanding-items/:itemId as it was read": {
    given: cancelled,
    copied: itemSeen,
    input: ({ ids, found }) => ({
      params: { itemId: ids.item },
      body: { status: "not_needed", expectedStatus: "pending", versions: { [ids.item!]: found.version } },
    }),
  },
  "POST /api/reports/synthesis-requests of some days": {
    given: cancelled,
    input: () => ({ body: { period: "custom", from: "2026-09-01", to: "2026-09-30", timeZone: "UTC" } }),
  },
  "POST /api/reports/synthesis-requests of a day": {
    given: cancelled,
    input: () => ({ body: { period: "month", date: "2026-09-20" } }),
  },
  "POST /api/reports/synthesis-requests/:requestId/retry in another time zone": asAgent(
    "work_retry_report_synthesis in another time zone",
    "requestId",
  ),
  "POST /api/reports/summaries with all that it may say": asAgent("work_save_report_summary with all that it may say"),
  "POST /api/backfill/metadata-requests with a key": {
    given: cancelled,
    input: ({ projectId }) => ({ body: { projectId, idempotencyKey: "again" } }),
  },
};

const SCHEMAS = Object.entries<unknown>(schemas).filter(
  (entry): entry is [string, z.ZodType] => entry[1] instanceof z.ZodType,
);

/**
 * The options of each schema of the REST routes that no entry of `all` gives, by `<schema> <option>`. A route that reads a
 * query names what it takes of it, so what it does not even name is said apart: no request gets there.
 */
export async function unusedInputs(all: Entries, open: (entry: WriteEntry) => WriteWorld): Promise<string[]> {
  const given = new Map<string, Set<string>>();
  const named = new Map<string, Set<string>>();
  const spies = SCHEMAS.flatMap(([name, schema]) => {
    const parse = schema.safeParse.bind(schema);
    return vi.spyOn(schema, "safeParse").mockImplementation((value, context) => {
      const input = Object.entries(Object(value) as object);
      const of = (all: typeof input) => all.map(([key]) => key);
      named.set(name, new Set([...(named.get(name) ?? []), ...of(input)]));
      given.set(name, new Set([...(given.get(name) ?? []), ...of(input.filter(([, part]) => part !== undefined))]));
      return parse(value, context);
    });
  });
  try {
    for (const [name, entry] of Object.entries(all)) await callOf(name)(open(entry), entry);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return [...given].flatMap(([name, keys]) =>
    optionsOf(new Map(SCHEMAS).get(name)!)
      .filter((key) => !keys.has(key))
      .map((key) => `${name} ${key}${/Query/u.test(name) && !named.get(name)!.has(key) ? ", not read" : ""}`),
  );
}
function optionsOf(schema: z.ZodType): string[] {
  const parts = (shape: z.core.JSONSchema.BaseSchema): string[] => [
    ...Object.keys(shape.properties ?? {}),
    ...[...(shape.anyOf ?? []), ...(shape.oneOf ?? []), ...(shape.allOf ?? [])].flatMap((one) =>
      parts(one as z.core.JSONSchema.BaseSchema),
    ),
  ];
  return [...new Set(parts(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" })))];
}
