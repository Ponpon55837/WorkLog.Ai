// 隨機歷史的操作。每一個都走產品的公開方法；產品拒絕的不寫任何東西，也就不是編輯。
import { randomUUID } from "node:crypto";

export const pick = (list, below) => list[below(list.length)];
const rows = (store, sql, ...values) => store.db.prepare(sql).all(...values);
export function expect(result, outcome) {
  if (result?.outcome !== outcome) throw new Error(`Expected ${outcome}: ${JSON.stringify(result).slice(0, 400)}`);
  return result;
}
export const finalize = (store, root, key, extra = {}) =>
  expect(
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Fictional ${key}`,
      summary: `Fictional summary of ${key}.`,
      workSummary: {
        outcomes: ["The valve holds."],
        scope: ["src"],
        decisions: [{ text: `Keep ${key} dry.`, origin: "agent_autonomous" }],
        verification: ["Checked."],
        nextSteps: [`Measure ${key}.`],
      },
      changedFiles: ["src/valve.ts"],
      verification: { status: "passed" },
      ...extra,
    }),
    "finalized",
  ).session;
export const knowledge = (store, root, key, extra = {}) =>
  expect(
    store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: key,
      kind: "gotcha",
      title: key,
      body: `Body of ${key}.`,
      ...extra,
    }),
    "knowledge_recorded",
  ).knowledge;
export const sections = (session, text) => [{ heading: "Fictional", content: text, sourceSessionIds: [session] }];
export function report(store, projectId, sources) {
  const date = new Date().toISOString().slice(0, 10);
  const asked = store.createReportSynthesisRequest({
    period: "day",
    date,
    timeZone: "UTC",
    ...(projectId ? { projectId } : {}),
  });
  if (asked.outcome !== "report_synthesis_request") return asked;
  return store.saveReportSummary({
    requestId: asked.request.id,
    title: "Fictional report",
    executiveSummary: `A fictional day ${sources.length}.`,
    highlights: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: sources,
    generatedByAgent: "claude",
    promptVersion: "report-synthesis-v2",
  });
}
/** Agent 複查：請求、讀完整份、送出全部答案。 */
export function agentReview(store, root, key, verdictOf) {
  const asked = store.requestAgentReview({ projectRoot: root, idempotencyKey: key });
  const requestId = asked.request?.id;
  if (!requestId) return asked;
  const items = [];
  for (let cursor; ;) {
    const page = store.getAgentReviewContext({ requestId, ...(cursor ? { cursor } : {}) });
    if (page.outcome !== "agent_review_context") return page;
    items.push(...(page.items ?? []));
    cursor = page.completeness?.nextCursor;
    if (!cursor) break;
  }
  const verdicts = items.map((item) => verdictOf(item)).filter(Boolean);
  return store.submitAgentReviewVerdicts({ requestId, idempotencyKey: `${key}-submit`, verdicts });
}

const SESSIONS =
  "SELECT s.id, p.root_path AS root FROM sessions s JOIN projects p ON p.id = s.project_id ORDER BY s.idempotency_key";
const NOTES =
  "SELECT k.id, k.project_id AS project, p.root_path AS root FROM knowledge k JOIN projects p ON p.id = k.project_id ORDER BY k.idempotency_key";
const DECISIONS =
  "SELECT d.id, p.root_path AS root FROM session_decisions d JOIN projects p ON p.id = d.project_id WHERE d.retired_at IS NULL ORDER BY d.text, d.session_id, d.id";
const withOne = (sql, run) => (store, context) => {
  const list = rows(store, sql);
  return list.length > 0 ? run(store, pick(list, context.below), context) : undefined;
};
export const OPERATIONS = {
  "session title": withOne(SESSIONS, (store, { id }, { step }) =>
    store.updateSessionTitle({ sessionId: id, title: `Title ${step}` }),
  ),
  "session summary": withOne(SESSIONS, (store, { id }, { step }) =>
    store.updateSessionSummary({ sessionId: id, idempotencyKey: `s${step}`, summary: `Summary ${step}` }),
  ),
  "session lists": withOne(SESSIONS, (store, { id }, { step, below }) =>
    store.updateSessionWorkSummary({
      sessionId: id,
      idempotencyKey: `w${step}`,
      workSummary: {
        outcomes: ["The valve holds."],
        scope: ["src"],
        verification: ["Checked."],
        decisions: [`Decide ${below(4)}.`, `Decide ${4 + below(4)}.`],
        nextSteps: [`Measure ${below(4)}.`],
      },
    }),
  ),
  "session void": withOne(SESSIONS, (store, { id }) =>
    store.setSessionVoid({
      sessionId: id,
      voided: store.db.prepare("SELECT voided_at AS at FROM sessions WHERE id = ?").get(id).at === null,
      reason: "Fictional.",
    }),
  ),
  "session new": (store, { step, name, below, roots }) =>
    finalize(store, pick(Object.values(roots), below), `x${step}${name}`),
  "knowledge new": withOne(SESSIONS, (store, { id, root }, { step }) =>
    store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: `n${step}`,
      kind: "gotcha",
      title: `Note ${step}`,
      body: `Note ${step}`,
      sessionId: id,
    }),
  ),
  "knowledge text": withOne(NOTES, (store, { id, root }, { step }) =>
    store.updateKnowledge({ projectRoot: root, knowledgeId: id, body: `Text ${step}` }),
  ),
  "knowledge status": withOne(NOTES, (store, { id, root }, { below }) =>
    store.updateKnowledge({ projectRoot: root, knowledgeId: id, status: pick(["archived", "active"], below) }),
  ),
  "knowledge superseded": withOne(NOTES, (store, { id, root }, { step }) =>
    store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: `k${step}`,
      kind: "gotcha",
      title: `Text ${step}`,
      body: `Text ${step}`,
      supersedesId: id,
    }),
  ),
  "knowledge confirm": withOne(NOTES, (store, { id, root }) =>
    store.updateKnowledge({ projectRoot: root, knowledgeId: id, confirm: true }),
  ),
  "confirmation withdrawn": withOne(NOTES, (store, { id, project }) =>
    store.knowledgeService.withdrawConfirmation(project, id, "2000-01-01T00:00:00.000Z"),
  ),
  "applied or contradicted": withOne(NOTES, (store, { id, root }, { step, name, below }) =>
    finalize(store, root, `x${step}${name}`, { [below(2) ? "appliedKnowledgeIds" : "contradictedKnowledgeIds"]: [id] }),
  ),
  "decision review": withOne(DECISIONS, (store, { id, root }, { step, below }) =>
    store.reviewSessionDecision({
      projectRoot: root,
      decisionId: id,
      reviewStatus: pick(["confirmed", "rejected"], below),
      reason: `Reason ${step}`,
    }),
  ),
  "agent review": (store, { step, name, below, roots }) =>
    agentReview(store, pick(Object.values(roots), below), `r${step}${name}`, (item) => {
      const kind = item.itemKind;
      const verdict = pick(
        kind === "knowledge" ? ["confirm", "archive", "supersede"] : ["confirm", "reject", "promote"],
        below,
      );
      const draft =
        verdict === "supersede" || verdict === "promote"
          ? { knowledge: { kind: "gotcha", title: `Agent ${step}`, body: `Agent ${step}` } }
          : {};
      return below(3) === 0
        ? undefined
        : { itemKind: kind, itemId: item.id, verdict, reason: `Agent reason ${step}.`, ...draft };
    }),
  "agent review finished": withOne(
    "SELECT id FROM agent_review_requests WHERE status IN ('pending', 'processing') ORDER BY requested_at",
    (store, { id }, { step }) =>
      store.submitAgentReviewVerdicts({ requestId: id, idempotencyKey: `f${step}`, verdicts: [], complete: true }),
  ),
  "item status": withOne(
    "SELECT id FROM outstanding_items WHERE retired_at IS NULL ORDER BY text, source_session_id, id",
    (store, { id }, { below }) =>
      store.updateOutstandingItemStatus(id, pick(["pending", "completed", "not_needed"], below)),
  ),
  "page edit": withOne(
    "SELECT id, project_id AS project FROM knowledge_pages ORDER BY slug",
    (store, { id, project }, { step }) => {
      const source = store.db
        .prepare("SELECT id FROM sessions WHERE voided_at IS NULL AND project_id = ? ORDER BY idempotency_key")
        .get(project);
      return (
        source &&
        store.updateKnowledgePage({ pageId: id, title: `Page ${step}`, sections: sections(source.id, `Text ${step}`) })
      );
    },
  ),
  "page checked": withOne(
    "SELECT g.slug, g.project_id AS project, p.root_path AS root FROM knowledge_pages g JOIN projects p ON p.id = g.project_id ORDER BY g.slug",
    (store, { slug, project, root }) => {
      const read = store.getKnowledgePageContext({ projectRoot: root, slug });
      const last = store.db
        .prepare(
          "SELECT id FROM sessions WHERE voided_at IS NULL AND project_id = ? ORDER BY completed_at DESC, id DESC",
        )
        .get(project);
      return (
        last &&
        store.markKnowledgePageChecked({
          projectRoot: root,
          slug,
          throughSessionId: last.id,
          reviewToken: read.reviewToken,
        })
      );
    },
  ),
  "page refresh asked": withOne(
    "SELECT g.slug, p.root_path AS root FROM knowledge_pages g JOIN projects p ON p.id = g.project_id ORDER BY g.slug",
    (store, { slug, root }) => store.requestKnowledgePageUpdate({ projectRoot: root, slug }),
  ),
  report: withOne(
    "SELECT id, project_id AS project FROM sessions WHERE voided_at IS NULL ORDER BY idempotency_key DESC LIMIT 2",
    (store, { id, project }, { below }) => report(store, below(3) ? project : undefined, [id]),
  ),
};
export const DELETIONS = {
  "delete session": withOne(
    "SELECT id FROM sessions WHERE voided_at IS NOT NULL ORDER BY idempotency_key",
    (store, { id }) => store.deleteSession(id),
  ),
  "delete page": withOne("SELECT id FROM knowledge_pages WHERE slug LIKE 'notes%' ORDER BY slug", (store, { id }) =>
    store.deleteKnowledgePage(id),
  ),
  "delete report": withOne("SELECT id FROM report_summaries ORDER BY created_at, id", (store, { id }) =>
    store.deleteReportSummary(id),
  ),
};
const NOTES_PAGE = { slug: "notes", title: "Fictional notes", question: "What do we note?" };
export function seed(world) {
  const [first] = world.machines;
  world.edit(first, (store) => {
    for (const [label, root] of Object.entries(world.roots)) {
      const made = (label === "P" ? [1, 2, 3] : [1]).map((n) => finalize(store, root, `${label}-session-${n}`));
      (label === "P" ? [1, 2, 3, 4] : [1]).forEach((n) =>
        knowledge(store, root, `${label}-note-${n}`, { sessionId: made[n % made.length].id }),
      );
      store.requestKnowledgePageUpdate({ projectRoot: root, slug: "architecture" });
      expect(
        store.saveKnowledgePage({
          projectRoot: root,
          slug: "architecture",
          idempotencyKey: "page",
          sections: sections(made[0].id, "Text 0"),
        }),
        "knowledge_page_saved",
      );
    }
  });
  world.edit(first, (store) => {
    const { root } = world.project(first, "P");
    const { id } = store.db.prepare("SELECT id FROM sessions ORDER BY idempotency_key").get();
    store.requestKnowledgePageUpdate({ projectRoot: root, ...NOTES_PAGE });
    return expect(
      store.saveKnowledgePage({
        projectRoot: root,
        slug: "notes",
        idempotencyKey: "notes",
        sections: sections(id, "Text 0"),
      }),
      "knowledge_page_saved",
    );
  });
}
export const token = () => randomUUID();
