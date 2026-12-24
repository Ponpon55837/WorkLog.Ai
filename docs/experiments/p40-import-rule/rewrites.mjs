// The three places where the plan writes a row unlike the file's, each walked through the product.
import { cases, history, lib } from "./lab.mjs";
import { World } from "./truth.mjs";
import { RULES } from "./rule.mjs";

const rows = (world, sql, ...values) => world.machines.map(({ name, store }) => {
  const row = store.db.prepare(sql).get(...values);
  return `${name} ${row ? Object.values(row).map((value) => value ?? "none").join(" ") : "no row"}`;
}).join(" | ");
const shown = (world, table, column, id) => rows(world, `SELECT t.${column}, v.vv FROM ${table} t JOIN row_versions v ON v.tbl = '${table}' AND v.id = t.id WHERE t.id = ?`, id);
const lists = (world, machine, id, nextSteps, key) =>
  world.edit(machine, (store) => store.updateSessionWorkSummary({ sessionId: id, idempotencyKey: key, workSummary: { outcomes: ["The valve holds."], scope: ["src"], verification: ["Checked."], decisions: ["Keep it dry."], nextSteps } }));
const send = (world, from, to) => world.import(to, world.export(from));

function item(world) {
  const [a] = world.machines;
  const session = a.store.db.prepare("SELECT id FROM sessions ORDER BY idempotency_key LIMIT 1").get().id;
  const { id, text } = a.store.db.prepare("SELECT id, text FROM outstanding_items WHERE source_session_id = ?").get(session);
  return { session, id, text };
}
const complete = (world, machine, id) => world.edit(machine, (store) => store.updateOutstandingItemStatus(id, "completed"));

/** One finished verdict of a review of two decisions: the request is still open, so no file carries it. */
function review(world) {
  const [a] = world.machines;
  const request = world.edit(a, (store) => lib.expect(store.requestAgentReview({ projectRoot: world.root, idempotencyKey: "review" }), "agent_review_request")).request;
  const items = a.store.db.prepare("SELECT item_id AS id, item_kind AS kind FROM agent_review_request_items WHERE request_id = ? ORDER BY item_id").all(request.id);
  const submit = (list, key) =>
    world.edit(a, (store) => store.submitAgentReviewVerdicts({ requestId: request.id, idempotencyKey: key, verdicts: list.map(({ id, kind }) => ({ itemKind: kind, itemId: id, verdict: "confirm", reason: "Fictional." })) }));
  return { request, items, submit };
}

export const SCENES = {
  "overruled: the file's Session has seen the leaving": (world) => {
    const [a, b] = world.machines;
    const { session, id, text } = item(world);
    lists(world, b, session, ["Another."], "drop");
    send(world, b, a);
    lists(world, a, session, ["Another.", text], "again");
    send(world, a, b);
    return () => shown(world, "outstanding_items", "status", id);
  },
  "overruled: an old file where it had left": (world) => {
    const [a, b] = world.machines;
    const { session, id, text } = item(world);
    lists(world, a, session, ["Another."], "drop");
    const old = world.export(a);
    send(world, a, b);
    lists(world, b, session, ["Another.", text], "again");
    world.import(b, old);
    return () => shown(world, "outstanding_items", "status", id);
  },
  "overruled: completed there, left here": (world) => {
    const [a, b] = world.machines;
    const { session, id } = item(world);
    lists(world, b, session, ["Another."], "drop");
    complete(world, a, id);
    send(world, b, a);
    world.edit(a, (store) => store.updateSessionTitle({ sessionId: session, title: "Titled on A" }));
    send(world, a, b);
    return () => shown(world, "outstanding_items", "status", id);
  },
  "overruled: completed here, left in the file": (world) => {
    const [a, b] = world.machines;
    const { session, id } = item(world);
    lists(world, a, session, ["Another."], "drop");
    const old = world.export(a);
    complete(world, b, id);
    world.import(b, old);
    world.edit(b, (store) => store.updateSessionTitle({ sessionId: session, title: "Titled on B" }));
    world.import(b, old);
    return () => shown(world, "outstanding_items", "status", id);
  },
  "verdict taken back without a time (old data)": (world) => {
    const [key] = cases.CASES.verdictTakenBack(world).rows;
    return () => shown(world, "session_decisions", "review_status", key.split(" ")[1]);
  },
  "verdict taken back with its time (today)": (world) => {
    const [a, b] = world.machines;
    const { id } = a.store.db.prepare("SELECT id FROM session_decisions ORDER BY text LIMIT 1").get();
    world.edit(a, (store) => lib.expect(store.reviewSessionDecision({ projectRoot: world.root, decisionId: id, reviewStatus: "rejected", reason: "Fictional." }), "session_decision_reviewed"));
    send(world, a, b);
    world.edit(a, (store) =>
      store.db.prepare("UPDATE session_decisions SET review_status = 'pending', reviewed_at = ?, reviewed_by = NULL, review_reason = NULL WHERE id = ?").run(new Date().toISOString(), id));
    send(world, a, b);
    return () => shown(world, "session_decisions", "review_status", id);
  },
  "citation: the request is still open": (world) => {
    const [a, b] = world.machines;
    const { items, submit } = review(world);
    submit(items.slice(0, 1), "first");
    send(world, a, b);
    return () => shown(world, "session_decisions", "review_request_id IS NOT NULL", items[0].id);
  },
  "citation: the request arrives later": (world) => {
    const [a, b] = world.machines;
    const { items, submit } = review(world);
    submit(items.slice(0, 1), "first");
    send(world, a, b);
    submit(items.slice(1), "rest");
    send(world, a, b);
    return () => shown(world, "session_decisions", "review_request_id IS NOT NULL", items[0].id);
  },
  "citation: only here (the file has it empty)": (world) => {
    const [a, b] = world.machines;
    const { items, submit } = review(world);
    submit(items, "all");
    send(world, a, b);
    world.edit(a, (store) => store.db.prepare("UPDATE session_decisions SET review_request_id = NULL WHERE id = ?").run(items[0].id), { deletes: true });
    send(world, a, b);
    return () => shown(world, "session_decisions", "review_request_id IS NOT NULL", items[0].id);
  },
  "citation: open there, another verdict here": (world) => {
    const [a, b] = world.machines;
    const { items, submit } = review(world);
    submit(items.slice(0, 1), "first");
    world.edit(b, (store) => store.reviewSessionDecision({ projectRoot: world.root, decisionId: items[0].id, reviewStatus: "rejected", reason: "Mine." }));
    send(world, a, b);
    return () => shown(world, "session_decisions", "review_request_id IS NOT NULL", items[0].id);
  },
};

export function runRewrite({ scene, off = [], strategy }) {
  history.useClock();
  const world = new World(`rewrite-${scene.replace(/\W/g, "")}-${off.join("")}-${strategy}`, 2, { rule: RULES.causes, off, strategy });
  history.seedRows(world);
  world.share();
  world.walked.length = 0;
  const view = SCENES[scene](world);
  const middle = view();
  const walked = world.walked.map(({ what, verdict, fileWins }) => ({ what, verdict, fileWins }));
  const listed = world.lists.map(({ at, key, why }) => `${at} ${key.split(" ")[0]} ${why}`);
  const faults = world.faults.length;
  const report = world.report();
  const answer = { walked, listed, middle, end: view(), rounds: report.rounds, silent: report.silent, later: report.later, faults, first: report.faults[0], open: report.lastLists, split: report.end["other content, not listed"] };
  world.close();
  return answer;
}
