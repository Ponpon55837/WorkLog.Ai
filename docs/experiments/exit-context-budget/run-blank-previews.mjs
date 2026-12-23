// node --no-warnings docs/experiments/exit-context-budget/run-blank-previews.mjs [--baseline]
// Question 5: a Session with one filled section: only scope, only verification (the contract's three sections are empty),
// or only nextSteps, which some previews leave out as well. For
// every read that shows it to an Agent: does its entry hold a word of its content, or a mark that content is left out?
// An entry is blank when it carries the fields of a preview and neither; one with no preview field at all (a list of
// titles) makes no claim and is only noted. A control Session with an outcome shows that the reader finds content.
import { at, Report } from "./report.mjs";
import { SECTIONS } from "./truth.mjs";
import { inWorld, instant } from "./world.mjs";

const report = new Report("run-blank-previews");
const NOTHING = { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] };
const PREVIEW_FIELDS = [...SECTIONS, "summary", "excerpt", "workSummary"];
const SHAPES = {
  "an outcome (control)": { outcomes: ["contentword outcome"] },
  "scope only": { scope: ["contentword scope"] },
  "verification only": { verification: ["contentword verification"] },
  "nextSteps only": { nextSteps: ["contentword step"] },
};
const READS = {
  "knowledge candidate context": ["work_get_knowledge_candidate_context", ({ root }) => ({ projectRoot: root })],
  "agent review context": ["work_get_agent_review_context", ({ root }) => ({ projectRoot: root })],
  "knowledge page context": ["work_get_knowledge_page_context", ({ root }) => ({ projectRoot: root, slug: "facts" })],
  report: ["work_get_report", () => ({ period: "month", date: "2026-01-10" })],
  "report context": ["work_get_report_context", (_world, { reportId }) => ({ requestId: reportId })],
  "search by content": ["work_search", ({ root }) => ({ projectRoot: root, q: "contentword" })],
  "search by title": ["work_search", ({ root }) => ({ projectRoot: root, q: "titleword" })],
  "recall by content": ["work_recall", ({ root }) => ({ projectRoot: root, q: "contentword" })],
  "recall by path": ["work_recall", ({ root }) => ({ projectRoot: root, paths: ["src/a.ts"] })],
  "context by path": ["work_get_context", ({ root }) => ({ projectRoot: root, paths: ["src/a.ts"] })],
  "context without a task": ["work_get_context", ({ root }) => ({ projectRoot: root })],
  "file history": ["work_get_file_history", ({ root }) => ({ projectRoot: root, paths: ["src/a.ts"] })],
  "list of Sessions": ["work_list_sessions", ({ root }) => ({ projectRoot: root })],
  "the Session itself": ["work_get_session", (_world, { sessionId }) => ({ sessionId })],
  "the Session itself, handoff": ["work_get_session", (_world, { sessionId }) => ({ sessionId, view: "handoff" })],
};

/** Every object of the answer that stands for the Session: its id under `id` or `sessionId`, and no knowledge record. */
function* entriesOf(value, sessionId) {
  if (value === null || typeof value !== "object") return;
  if (value.id === sessionId) yield value;
  for (const inner of Object.values(value)) yield* entriesOf(inner, sessionId);
}
/** A key that says something is left out, with a value that says so. */
const marks = (value) =>
  value !== null && typeof value === "object"
    ? Object.entries(value).flatMap(([key, inner]) => [
        ...(/truncated|omitted|total|empty/i.test(key) && inner !== false && inner !== 0 ? [key] : []),
        ...marks(inner),
      ])
    : [];

for (const [shape, sections] of Object.entries(SHAPES))
  await inWorld(async (first) => {
    at(shape);
    const sessionId = first.finalize("s", {
      title: "titleword",
      summary: "contentword summary",
      completedAt: instant(1),
      workSummary: { ...NOTHING, ...sections },
    }).id;
    // The selection of a request passes over a plain Session, so another one opens it and the import names ours.
    first.finalize("opener", {
      completedAt: instant(2),
      workSummary: { ...NOTHING, decisions: [{ text: "opener decision", origin: "agent_autonomous" }] },
    });
    first.store.requestKnowledgeCandidates(first.root);
    const world = first.imported((tables) => {
      tables.knowledge_candidate_requests[0].source_session_ids_json = JSON.stringify([sessionId]);
    });
    const { store, root } = world;
    const answers = {};
    const read = async (name) => {
      const [operation, argumentsOf] = READS[name];
      answers[name] = await world.call(operation, argumentsOf(world, { sessionId, reportId: answers.reportId }));
    };
    await read("knowledge candidate context");
    const candidates = store.submitKnowledgeCandidates({
      requestId: answers["knowledge candidate context"].json.request.id,
      candidates: [
        { kind: "gotcha", title: "Candidate", body: "Body", rationale: "Why", sourceSessionId: sessionId },
      ],
    });
    if (candidates.outcome !== "knowledge_candidates_submitted") throw new Error(JSON.stringify(candidates).slice(0, 300));
    store.requestAgentReview({ projectRoot: root });
    store.requestKnowledgePageUpdate({ projectRoot: root, slug: "facts", title: "Page", question: "What?" });
    answers.reportId = store.requestReportSynthesis({ period: "month", date: "2026-01-10" }).request.id;

    console.log(`\n${shape}`);
    for (const name of Object.keys(READS)) {
      at(`${shape}, ${name}`);
      if (!answers[name]) await read(name);
      const { json, text } = answers[name];
      const label = `${shape}: ${name}`;
      const entries = [...entriesOf(json, sessionId)];
      const previews = entries.filter((entry) => PREVIEW_FIELDS.some((field) => field in entry));
      if (json === undefined || json.error || json.outcome === "not_found") {
        report.check(`${label} answers`, false, text.slice(0, 200));
        continue;
      }
      if (previews.length === 0) {
        console.log(`note      ${label}: ${entries.length} entries, no preview field`);
        continue;
      }
      const holds = (entry) => JSON.stringify(entry).includes("contentword");
      const blank = previews.find((entry) => !holds(entry) && marks(entry).length === 0);
      const why = previews.every(holds) ? "content" : `mark ${marks(previews.find((entry) => !holds(entry)) ?? {})}`;
      report.check(`${label} shows content or marks its absence`, !blank, blank && JSON.stringify(blank).slice(0, 260));
      if (!blank && why !== "content") console.log(`            by ${why}`);
      if (blank && json.omittedSessionFields)
        console.log(`            the answer as a whole says omittedSessionFields ${JSON.stringify(json.omittedSessionFields)}`);
    }
  });
report.finish();
