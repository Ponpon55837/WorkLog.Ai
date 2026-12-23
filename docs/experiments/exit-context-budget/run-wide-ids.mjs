// node --no-warnings docs/experiments/exit-context-budget/run-wide-ids.mjs [--baseline]
// Question 4: which answers take an id as short. One world with a record of every kind is exported, one id in it is
// written with 30,000 characters wherever it occurs (a project data file may hold it), and every read and context runs
// on both. Red: the answer outgrows B, or it answered before and now fails. Then the tokens and cursors that carry an
// id are sent back, with the shortest id for which the product refuses its own token.
import { at, Report } from "./report.mjs";
import { B } from "./truth.mjs";
import { inWorld, instant, times } from "./world.mjs";

const report = new Report("run-wide-ids");
const SLUG = "facts";

function fill(world) {
  const { store, root } = world;
  const ids = times(6, (index) => {
    const session = world.finalize(`needle ${index}`, {
      completedAt: instant(index),
      workSummary: {
        outcomes: ["needle outcome"],
        scope: ["scope"],
        decisions: [{ text: `needle decision ${index}`, origin: "agent_autonomous" }],
        verification: ["checked"],
        nextSteps: [`needle step ${index}`],
      },
    });
    store.attachEvidence({ sessionId: session.id, kind: "test", reference: `run ${index}`, summary: "passed" });
    return session.id;
  });
  store.linkSessions({ sessionId: ids[5], relatedSessionId: ids[4] });
  const recorded = store.recordKnowledge({
    projectRoot: root,
    idempotencyKey: "k",
    kind: "gotcha",
    title: "needle knowledge",
    body: "needle body",
    sessionId: ids[5],
    appliesTo: ["src/a.ts"],
  });
  const newest = world.finalize("gap", { completedAt: instant(7), changedFiles: [], verification: { status: "not_run" } });
  store.requestKnowledgeCandidates(root);
  store.requestAgentReview({ projectRoot: root });
  store.requestOutstandingCleanup({ projectRoot: root });
  store.requestMetadataBackfill({});
  store.requestReportSynthesis({ period: "month", date: "2026-01-10", projectId: world.projectId });
  store.requestKnowledgePageUpdate({ projectRoot: root, slug: SLUG, title: "needle page", question: "What?" });
  store.saveKnowledgePage({
    projectRoot: root,
    slug: SLUG,
    idempotencyKey: "p",
    sections: [{ heading: "needle", content: "needle content", sourceSessionIds: [ids[5]] }],
  });
  return { session: ids[5], newest: newest.id, other: ids[4], knowledge: recorded.knowledge.id };
}
const calls = (world, ids) => {
  const projectRoot = world.root;
  const tables = world.store.exportProjectData({ type: "all" }).tables;
  const requestId = (table) => tables[table][0].id;
  return {
    work_get_project_status: { projectRoot },
    work_get_session: { sessionId: ids.other },
    work_list_sessions: { projectRoot },
    work_list_outstanding_items: { projectRoot },
    work_list_outstanding_cleanup_requests: { projectRoot },
    work_get_outstanding_cleanup_context: { projectRoot },
    work_recall: { projectRoot, q: "needle" },
    work_search: { projectRoot, q: "needle" },
    work_get_context: { projectRoot, task: "needle", paths: ["src/a.ts"] },
    work_get_file_history: { projectRoot, paths: ["src/a.ts"] },
    work_search_knowledge: { projectRoot, q: "needle" },
    work_get_knowledge_history: { projectRoot, knowledgeId: ids.knowledge },
    work_get_knowledge_page_context: { projectRoot, slug: SLUG },
    work_get_graph: { projectRoot },
    work_get_report: { period: "month", date: "2026-01-10" },
    work_list_report_synthesis_requests: {},
    work_get_report_context: { requestId: requestId("report_synthesis_requests") },
    work_preview_metadata_backfill: { projectRoot },
    work_list_metadata_backfill_requests: {},
    work_get_metadata_backfill_context: { requestId: requestId("metadata_backfill_requests") },
    work_get_agent_review_context: { projectRoot },
    work_get_knowledge_candidate_context: { projectRoot },
  };
};
const KINDS = {
  "sessions.id": (tables, ids) => ids.session,
  "projects.id": (tables) => tables.projects[0].id,
  "knowledge.id": (tables, ids) => ids.knowledge,
  "session_decisions.id": (tables) => tables.session_decisions[0].id,
  "outstanding_items.id": (tables) => tables.outstanding_items[0].id,
  "evidence.id": (tables) => tables.evidence[0].id,
  "report_synthesis_requests.id": (tables) => tables.report_synthesis_requests[0].id,
  "metadata_backfill_requests.id": (tables) => tables.metadata_backfill_requests[0].id,
  "outstanding_cleanup_requests.id": (tables) => tables.outstanding_cleanup_requests[0].id,
  "agent_review_requests.id": (tables) => tables.agent_review_requests[0].id,
};
/** `from` everywhere in the file, ids inside JSON columns and derived keys included. */
function replaceId(tables, from, to) {
  Object.assign(tables, JSON.parse(JSON.stringify(tables).replaceAll(from, to)));
}
const failed = (answer) => answer.isError || answer.json === undefined || "error" in answer.json;

const measured = {};
await inWorld(async (source) => {
  const ids = fill(source);
  const measure = async (world, given) => {
    const answers = {};
    for (const [operation, args] of Object.entries(calls(world, given))) {
      at(operation);
      const wideInput = Object.values(args).some((value) => typeof value === "string" && value.length > 1_000);
      const answer = wideInput ? undefined : await world.call(operation, args);
      answers[operation] = answer && { size: answer.size, failed: failed(answer), text: answer.text.slice(0, 160) };
    }
    return answers;
  };
  const before = await measure(
    source.imported(() => {}),
    ids,
  );
  for (const [operation, answer] of Object.entries(before))
    if (answer.failed) throw new Error(`${operation} fails with short ids: ${answer.text}`);
  for (const [kind, idOf] of Object.entries(KINDS)) {
    at(kind);
    let long;
    const world = source.imported((tables) => {
      const from = idOf(tables, ids);
      long = from.padEnd(30_000, "w");
      replaceId(tables, from, long);
    });
    measured[kind] = await measure(world, ids);
  }

  console.log("\nanswer in characters with one id of 30,000 (. = same as before, FAILS = error, - = the id is an input)");
  const kinds = Object.keys(KINDS);
  console.log(`${"".padEnd(42)}${"short".padStart(7)}${kinds.map((_, index) => `[${index}]`.padStart(8)).join("")}`);
  for (const [operation, { size }] of Object.entries(before)) {
    const cells = kinds.map((kind) => {
      const after = measured[kind][operation];
      return !after ? "-" : after.failed ? "FAILS" : after.size <= B ? "." : String(after.size);
    });
    console.log(`${operation.padEnd(42)}${String(size).padStart(7)}${cells.map((cell) => cell.padStart(8)).join("")}`);
  }
  console.log(`${kinds.map((kind, index) => `[${index}] ${kind}`).join("  ")}\n`);
  for (const operation of Object.keys(before)) {
    const bad = kinds.flatMap((kind) => {
      const after = measured[kind][operation];
      if (!after || (!after.failed && after.size <= B)) return [];
      return [`${kind}: ${after.failed ? after.text : after.size}`];
    });
    report.check(`${operation} stays at most B and answers`, bad.length === 0, bad.join("\n            "));
  }

  at("tokens that carry an id");
  // Last through the project's newest Session, whose id the token of the page read carries.
  const refusedAt = async (units) => {
    const world = source.imported((tables) => replaceId(tables, ids.newest, ids.newest.padEnd(units, "w")));
    const page = await world.call("work_get_knowledge_page_context", { projectRoot: world.root, slug: SLUG });
    const { reviewToken } = page.json;
    const saved = await world.call("work_save_knowledge_page", {
      projectRoot: world.root,
      slug: SLUG,
      idempotencyKey: `again-${units}`,
      sections: [{ heading: "needle", content: "資料不足", sourceSessionIds: [] }],
      reviewToken,
    });
    return failed(saved) ? { units, token: reviewToken.length, text: saved.text.slice(0, 200) } : undefined;
  };
  let low = 36;
  let high = 3_000;
  let refusal = await refusedAt(high);
  while (refusal && low + 1 < high) {
    const middle = (low + high) >> 1;
    const next = await refusedAt(middle);
    if (next) [high, refusal] = [middle, next];
    else low = middle;
  }
  report.check(
    "the product takes back the reviewToken it gave",
    !refusal,
    refusal && `from a Session id of ${refusal.units} characters: token of ${refusal.token}, ${refusal.text}`,
  );
});
report.finish();
