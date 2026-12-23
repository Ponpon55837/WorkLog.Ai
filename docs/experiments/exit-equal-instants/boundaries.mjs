// The comparisons that are right on equal instants, each shown on them, and what today's product does that no check
// asks it to change.
import { ProductWorld, expect } from "./product.mjs";
import { check, note, step } from "./report.mjs";

const ENTRIES = [2, 0, 3, 1].map((id) => ({ at: 0, id }));
const once = (values, wanted) =>
  values.length === wanted.length &&
  new Set(values).size === values.length &&
  wanted.every((id) => values.includes(id));

function pages(read) {
  const all = [];
  for (let cursor; ;) {
    const page = read(cursor);
    all.push(page);
    cursor = page.nextCursor ?? page.completeness?.nextCursor;
    if (!cursor) return all;
    if (all.length > 100) throw new Error("The walk did not end.");
  }
}

function totalOrders() {
  const world = new ProductWorld();
  world.setClock(60);
  const made = [];
  for (const entry of ENTRIES) {
    const relatedSessionIds = made.slice(-1);
    made.push(world.finalize(entry, { relatedSessionIds }).session.id);
  }
  const { store, projectId } = world;
  const range = { projectId, from: "2029-12-30", to: "2030-01-03", limit: 1 };
  const timeline = pages((cursor) => expect(store.getTimeline({ ...range, cursor }), "timeline"));
  const links = timeline.flatMap((page) =>
    page.links.map((link) => [link.sessionId, link.relatedSessionId].sort().join()),
  );
  const sessions = timeline.flatMap((page) => page.sessions.map((session) => session.id));
  check(
    "timeline-repository.ts:432: tied Sessions and their links are each listed once",
    once(sessions, made) &&
      once(
        links,
        made.slice(1).map((id, at) => [id, made[at]].sort().join()),
      ),
    JSON.stringify({ sessions, links }),
  );

  const graph = pages((cursor) => expect(store.getGraph({ projectId, pageSize: 1, cursor }), "graph"));
  const nodes = graph.flatMap((page) =>
    page.nodes.filter((node) => node.kind === "session").map((node) => node.sessionId),
  );
  check(
    "graph-builder.ts:239: tied Sessions are each reached",
    made.every((id) => nodes.includes(id)),
    JSON.stringify(nodes),
  );
}

function requestTimes() {
  const world = new ProductWorld();
  const { store, projectId } = world;
  world.setClock(-1);
  world.finalize({ id: 9 }, { nextSteps: ["Fictional next step."] });
  world.setClock(0);
  const before = world.finalize({ id: 1 }).session.id;
  const { request } = store.createOutstandingCleanupRequest({ projectId, idempotencyKey: world.key() });
  world.setClock(1);
  const later = world.finalize({ id: 2 }).session.id;
  const late = world.finalize({ at: -0.5, id: 3 }).session.id;
  const context = expect(store.getOutstandingCleanupContext({ requestId: request.id }), "outstanding_cleanup_context");
  const [upTo, since] = [context.sessions, context.completedAfterRequest.sessions].map((list) =>
    list.map(({ id }) => id),
  );
  check(
    "outstanding-cleanup-service.ts:973: work finished at the request's own instant is on one list, once",
    once(
      [...upTo, ...since].filter((id) => id !== late),
      [before, later],
    ) &&
      upTo.includes(before) &&
      since.includes(later),
    JSON.stringify({ upTo, since }),
  );
  if (![...upTo, ...since].includes(late))
    note("late write: finished before a cleanup request, saved after it: on neither list the Agent reads");

  const day = { period: "custom", from: "2030-01-01", to: "2030-01-01", timeZone: "UTC", projectId };
  const report = store.createReportSynthesisRequest({ ...day, idempotencyKey: world.key() }).request;
  world.finalize({ id: 4 });
  const read = store.getReportSynthesisContext({ requestId: report.id });
  const sources = expect(read, "report_context").sessions.map((session) => session.id);
  check(
    "session-repository.ts:554, 581 and report-synthesis-service.ts:1215: a source finished at the request's own instant stays eligible",
    [before, later, late].every((id) => sources.includes(id)),
    JSON.stringify(sources),
  );
}

/** The bound of the reads a save is asked about: the Agent's previous save. */
function unreported() {
  const world = new ProductWorld();
  const { store, projectId } = world;
  const agentClient = "fictional-agent";
  const [early, late] = [world.knowledge(), world.knowledge()];
  const read = (id) =>
    store.recordAgentRead({
      tool: "work_get_context",
      agentClient,
      projectId,
      result: { items: [{ id, projectId, kind: "gotcha", title: "full", body: "Fictional body." }] },
      now: new Date().toISOString(),
    });
  const save = (id, minutes) => {
    world.setClock(minutes);
    const { unreportedKnowledge } = world.finalize({ id }, { startedAt: world.instant(-30) }, { agentClient });
    return (unreportedKnowledge?.items ?? []).map((item) => item.id);
  };
  world.setClock(-10);
  read(early);
  save(1, 0);
  read(late);
  const tied = save(2, 0);
  const next = save(3, 5);
  check(
    "unreported-knowledge.ts:39: a read at the instant of the previous save is not lost",
    tied.includes(late) && next.includes(late),
  );
  if (tied.includes(early))
    note("unreported-knowledge.ts:39: two saves of one instant both ask about the same earlier read");
  if (next.includes(early)) throw new Error("A previous save must bound the reads.");
}

/** (T, b) < (T, a), and b is written after a: the contract calls b earlier, so its fix alone does not show it. */
function lowerId() {
  const world = new ProductWorld();
  const rule = world.knowledge(["src/fictional.ts"]);
  world.setClock(60);
  world.finalize({ at: 0, id: 2 }, { appliedKnowledgeIds: [rule] });
  const { knowledgeToReview } = world.finalize({ at: 0, id: 1 }, { changedFiles: ["src/fictional.ts"] });
  const { items } = world.store.searchKnowledge({ projectId: world.projectId });
  if (!knowledgeToReview && !items[0].possiblyStale)
    note("lower id: a tied Session written after the confirmation, with the smaller id, never marks the rule");
}

export function boundaryCases() {
  for (const run of [totalOrders, requestTimes, unreported, lowerId]) {
    step(run.name);
    run();
  }
}
