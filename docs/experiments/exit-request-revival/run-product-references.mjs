// node docs/experiments/exit-request-revival/run-product-references.mjs [--baseline]
// The rows that cite a request, on the real store and through each import entry: what arrives while the request stays
// behind, what is set once it is closed, and what makes an open request a completed one. The rules are references.mjs.
import { ENTRIES } from "../exit-open-requests/sequences.mjs";
import { allJudged, before as earlier, completedBy, PROOFS, REFERENCES, withoutOpen } from "./references.mjs";
import { at, Report } from "./report.mjs";
import { TABLES } from "./tables.mjs";
import { holdsPlace, same } from "./truth.mjs";
import { setClock, twoSides } from "./world.mjs";

const MINUTE = 60_000;
const FICTIONAL = "Fictional.";
const OPEN = Object.fromEntries(Object.values(TABLES).map(({ table, open }) => [table, open]));
let clock = Date.UTC(2030, 0, 1, 12);
const tick = (minutes = 1) => setClock((clock += minutes * MINUTE));
const report = new Report("product-references");

/**
 * What batch b3 takes of a file for a machine that has none of its open requests, so the cases can go on from there on
 * a product that still carries them.
 */
function settled(file) {
  const { tables, gone } = withoutOpen(file.tables, OPEN);
  for (const { table, column, parent, rule } of REFERENCES) {
    if (rule !== "emptied") continue;
    tables[table] = tables[table].map((row) => (gone[parent].has(row[column]) ? { ...row, [column]: null } : row));
  }
  return { ...file, tables };
}

class Case {
  constructor(name, entry) {
    this.table = TABLES[name];
    this.entry = entry;
    this.pairs = [];
    ({ a: this.a, b: this.b } = this.pair());
  }

  pair() {
    const sides = twoSides(this.table);
    this.pairs.push(sides);
    return sides;
  }

  all(side, sql, ...values) {
    return side.machine.db
      .prepare(sql)
      .all(...values)
      .map((row) => ({ ...row }));
  }

  /** A request asked for on a, open on both and on `others`. */
  shared(...others) {
    tick();
    const id = this.a.create("p1", "key-shared");
    for (const side of [this.b, ...others]) side.share(this.a, id);
    tick();
    return id;
  }

  /** -> the conflicts by table, those with none left out. */
  bring(from, to, change = (file) => file, strategy = "newer-wins") {
    tick();
    const result = to.import(change(from.file()), { strategy, entry: this.entry });
    const conflicts = Object.fromEntries(Object.entries(result.conflicts).filter(([, count]) => count > 0));
    return { conflicts, changed: result.changed };
  }

  close() {
    for (const sides of this.pairs) sides.close();
  }
}

const none = (conflicts) => [Object.keys(conflicts).length === 0, conflicts];

/** Per kind of reviewed row: how it reads, and how a leaves one and reviews it. */
const REVIEWED = {
  decision: {
    sql: `SELECT id, review_status AS status, reviewed_at AS "at", reviewed_by AS "by", knowledge_id AS knowledge,
            review_request_id AS ref, position, text FROM session_decisions WHERE id = ?`,
    leave: (side) => side.session("p1"),
    verdict: "confirm",
    person: (side, id) =>
      side.machine.store.reviewSessionDecision({
        projectRoot: side.machine.projects.p1.root,
        decisionId: id,
        reviewStatus: "rejected",
      }),
  },
  candidate: {
    sql: `SELECT id, status, decided_at AS "at", reviewed_by AS "by", knowledge_id AS knowledge,
            review_request_id AS ref, title, body FROM knowledge_candidates WHERE id = ?`,
    leave(side) {
      side.session("p1");
      const { store, projects } = side.machine;
      const { request } = store.requestKnowledgeCandidates(projects.p1.root);
      const text = { title: FICTIONAL, body: FICTIONAL, rationale: FICTIONAL };
      const [sourceSessionId] = request.sourceSessionIds;
      const candidate = { sourceSessionId, kind: "gotcha", ...text, tags: [], references: [], appliesTo: [] };
      store.submitKnowledgeCandidates({ requestId: request.id, candidates: [candidate] });
    },
    verdict: "reject",
  },
};

/** a has a review request with one item of `kind` answered and others left. */
function partly(c, kind) {
  tick();
  REVIEWED[kind].leave(c.a);
  c.a.session("p1");
  tick();
  const id = c.a.create("p1", "key-a");
  const item = c.a.read(id).items.find((entry) => entry.itemKind === kind);
  const { itemKind, id: itemId } = item;
  const verdicts = [{ itemKind, itemId, verdict: REVIEWED[kind].verdict, reason: FICTIONAL }];
  tick();
  c.a.machine.store.submitAgentReviewVerdicts({ requestId: id, idempotencyKey: "partly", complete: false, verdicts });
  const row = (side) => c.all(side, REVIEWED[kind].sql, itemId)[0];
  const first = row(c.a);
  const as = [
    holdsPlace(c.table, c.a.row(id)) && first.ref === id && first.by === "agent",
    { request: c.a.row(id), row: first },
  ];
  return { id, itemId, row, first, as };
}

/** A b that took a's file by the settled rules. */
function settledPair(c) {
  const { b } = c.pair();
  c.bring(c.a, b, settled);
  return b;
}

const REVIEW_CHILDREN = ["agent_review_submissions", "agent_review_request_items"];
const CLEANUP_CHILDREN = [
  "outstanding_cleanup_submissions",
  "outstanding_cleanup_request_items",
  "outstanding_cleanup_proposals",
];
const countsOf = (c, side, tables, id) =>
  Object.fromEntries(
    tables.map((table) => [
      table,
      c.all(side, `SELECT COUNT(*) AS count FROM ${table} WHERE request_id = ?`, id)[0].count,
    ]),
  );
const absent = (counts) => [Object.values(counts).every((count) => count === 0), counts];

const roundTrip = (kind) => ({
  on: "agent_review",
  run(c) {
    const { id, row, first, as } = partly(c, kind);
    const there = c.bring(c.a, c.b);
    const taken = row(c.b);
    const children = countsOf(c, c.b, REVIEW_CHILDREN, id);
    const b = settledPair(c);
    const back = c.bring(b, c.a);
    const home = row(c.a);
    tick();
    c.a.complete(id);
    const again = c.bring(c.a, b);
    const attached = row(b);
    const repeat = c.bring(c.a, b);
    return {
      "the case is what it says": as,
      "the verdict arrives, the reference empty": [same(taken, { ...first, ref: null }), taken],
      "the request, its submissions and its items stay behind": absent({ ...children, requests: c.b.row(id) ? 1 : 0 }),
      "without a conflict": none(there.conflicts),
      "the way back leaves the row here as it was": [same(home, first), home],
      "the way back is no conflict": none(back.conflicts),
      "once completed the reference arrives and both rows are equal": [
        same(attached, first) && same(row(c.a), first) && b.row(id)?.status === "completed",
        attached,
      ],
      "completed, it is no conflict": none(again.conflicts),
      "the same file again writes nothing": !repeat.changed,
    };
  },
});

/** An older version's import: closed here, then open again with none of what closing wrote. */
const revive = (side, table, id) =>
  side.machine.db
    .prepare(
      `UPDATE ${table} SET status = 'processing', started_at = ?, completed_at = NULL
         ${table === "knowledge_candidate_requests" ? ", candidate_count = 0" : ""} WHERE id = ?`,
    )
    .run(new Date(clock).toISOString(), id);

const revived = (name) => ({
  on: name,
  run(c) {
    const { child, counts } = PROOFS[name];
    const { table } = c.table;
    tick();
    const id = c.a.create("p1", "key-a");
    c.a.complete(id);
    tick();
    revive(c.a, table, id);
    const stored = (side) => c.all(side, `SELECT * FROM ${table} WHERE id = ?`, id)[0];
    const times = c.all(c.a, `SELECT created_at AS at FROM ${child} WHERE request_id = ?`, id).map((row) => row.at);
    const before = stored(c.a);
    const wanted = completedBy(before, times, { counts });
    const there = c.bring(c.a, c.b);
    const row = stored(c.b);
    const read = (of) => of && [of.status, of.completed_at, of.failure_reason, counts && of[counts]];
    return {
      "the case is what it says": [before.status === "processing" && times.length === 1, before],
      "it arrives completed, at the time of its last child and with their number": [same(read(row), read(wanted)), row],
      "its child arrives": [same(c.b.results(), c.a.results()), c.b.results()],
      "without a conflict": none(there.conflicts),
    };
  },
});

/** The children of `child` whose request is open. */
const early = (c, side, { child }) => {
  const open = c.table.open.map((status) => `'${status}'`).join(", ");
  const sql = `SELECT x.id FROM ${child} x JOIN ${c.table.table} r ON r.id = x.request_id WHERE r.status IN (${open})`;
  return c.all(side, sql);
};

const premise = (name) => ({
  on: name,
  run(c) {
    const { child, counts } = PROOFS[name];
    const third = c.pair().b;
    const id = c.shared(third);
    const stored = (side) => c.all(side, `SELECT * FROM ${c.table.table} WHERE id = ?`, id)[0];
    c.a.complete(id);
    const own = early(c, c.a, PROOFS[name]);
    tick();
    c.b.complete(id);
    // Both completed it, so the file of b has the child of each.
    c.bring(c.a, c.b);
    const open = stored(third);
    const times = c.all(c.b, `SELECT created_at AS at FROM ${child} WHERE request_id = ?`, id).map((row) => row.at);
    const wanted = completedBy(open, times, { counts });
    const there = c.bring(c.b, third, undefined, "merge");
    const row = stored(third);
    const read = (of) => [of.status, of.completed_at, of.failure_reason, counts && of[counts]];
    const other = early(c, third, PROOFS[name]);
    return {
      "completing writes the child and the state together": [c.a.results().length === 1 && own.length === 0, own],
      "merge leaves no child with a request still open here": [other.length === 0, { row, other }],
      "merge completes it at the time of its last child and with their number": [
        times.length === 2 && same(read(row), read(wanted)),
        { row, wanted },
      ],
      "its children are no conflict": [there.conflicts[child] === undefined, there.conflicts],
    };
  },
});

/** Every item of the open review request `id`, as the question of the last cases reads them. */
const itemsOf = (c, side, id) =>
  c.all(
    side,
    "SELECT item_id AS id, outcome FROM agent_review_request_items WHERE request_id = ? ORDER BY position",
    id,
  );

function judge(c, side, id, itemIds, complete) {
  const verdicts = itemIds.map((itemId) => ({ itemKind: "decision", itemId, verdict: "confirm", reason: FICTIONAL }));
  tick();
  side.machine.store.submitAgentReviewVerdicts({
    requestId: id,
    idempotencyKey: `judge-${clock}`,
    ...(complete !== undefined && { complete }),
    verdicts,
  });
}

function asked(c) {
  tick();
  c.a.session("p1");
  c.a.session("p1");
  tick();
  const id = c.a.create("p1", "key-a");
  c.a.read(id);
  return { id, ids: itemsOf(c, c.a, id).map((item) => item.id) };
}

/** What a file by the settled rules leaves behind of the request `id`, and whether its decisions still arrive. */
function behind(c, id) {
  const { b } = c.pair();
  const { conflicts } = c.bring(c.a, b, settled);
  const sql = "SELECT COUNT(*) AS count FROM session_decisions WHERE review_status = 'confirmed'";
  const [here, there] = [c.a, b].map((side) => c.all(side, sql)[0].count);
  return {
    left: countsOf(c, c.a, REVIEW_CHILDREN, id),
    arrived: countsOf(c, b, REVIEW_CHILDREN, id),
    decisions: here === there && here > 0,
    conflicts,
  };
}

const CASES = {
  "decision answered while the request is open": roundTrip("decision"),
  "candidate answered while the request is open": roundTrip("candidate"),
  "decision of an equal verdict in a newer row": {
    on: "agent_review",
    run(c) {
      const { id, itemId, row, first, as } = partly(c, "decision");
      const b = settledPair(c);
      tick();
      const [{ session, words }] = c.all(
        b,
        "SELECT session_id AS session, text AS words FROM session_decisions WHERE id = ?",
        itemId,
      );
      const decisions = ["Fictional choice before", words].map((text) => ({ text, origin: "agent_autonomous" }));
      const update = { sessionId: session, idempotencyKey: "newer", mode: "patch", workSummary: { decisions } };
      const answer = b.machine.store.updateSessionWorkSummary(update);
      const newer = row(b);
      const back = c.bring(b, c.a);
      const home = row(c.a);
      tick();
      c.a.complete(id);
      c.bring(c.a, b);
      return {
        "the case is what it says": [
          as[0] && newer.position !== first.position && newer.at === first.at && newer.ref === null,
          { answer: answer.outcome, newer },
        ],
        "the newer row arrives": [home.position === newer.position, home],
        "the reference here stays": [home.ref === id, home],
        "without a conflict": none(back.conflicts),
        "once completed both rows are equal": [same(row(b), row(c.a)) && row(b).ref === id, [row(c.a), row(b)]],
      };
    },
  },
  "decision a person decides again there": {
    on: "agent_review",
    run(c) {
      const { itemId, row, as } = partly(c, "decision");
      const b = settledPair(c);
      tick();
      REVIEWED.decision.person(b, itemId);
      const back = c.bring(b, c.a);
      return {
        "the case is what it says": as,
        "the verdict of the person arrives, without a reference": [
          same(row(c.a), row(b)) && row(c.a).by === "user" && row(c.a).ref === null,
          row(c.a),
        ],
        "without a conflict": none(back.conflicts),
      };
    },
  },
  "cleanup verdict taken while the request is open": {
    on: "outstanding_cleanup",
    run(c) {
      tick();
      c.a.session("p1");
      c.a.session("p1");
      tick();
      const id = c.a.create("p1", "key-a");
      const order =
        "SELECT item_id AS id FROM outstanding_cleanup_request_items WHERE request_id = ? ORDER BY position";
      const itemId = c.all(c.a, order, id)[0].id;
      tick();
      c.a.machine.store.submitOutstandingCleanupProposals({
        requestId: id,
        idempotencyKey: "partly",
        examinedItemIds: [itemId],
        proposals: [{ itemId, status: "acknowledged", reason: FICTIONAL, evidenceSessionIds: [] }],
      });
      const item = (side) => c.all(side, "SELECT * FROM outstanding_items WHERE id = ?", itemId)[0];
      const events = (side) =>
        c.all(side, "SELECT id FROM outstanding_item_events WHERE cleanup_request_id = ? ORDER BY id", id);
      const as = [holdsPlace(c.table, c.a.row(id)) && item(c.a).status === "not_needed", item(c.a)];
      const there = c.bring(c.a, c.b);
      const children = { ...countsOf(c, c.b, CLEANUP_CHILDREN, id), events: events(c.b).length };
      const arrived = item(c.b);
      const b = settledPair(c);
      const [without, one] = [events(b).length, events(c.a).length];
      tick();
      c.a.complete(id);
      const again = c.bring(c.a, b);
      const counts = [c.a, b].map((side) => countsOf(c, side, CLEANUP_CHILDREN, id));
      return {
        "the case is what it says": as,
        "the state of the item arrives": [arrived?.status === "not_needed", arrived],
        "the request, its rows and the event stay behind": absent({ ...children, requests: c.b.row(id) ? 1 : 0 }),
        "without a conflict": none(there.conflicts),
        "until then one event is missing there": [without === 0 && one === 1, { here: one, there: without }],
        "once completed all of them arrive": [same(...counts) && same(events(b), events(c.a)), counts],
        "completed, it is no conflict": none(again.conflicts),
      };
    },
  },
  "candidate request completed, then open again": revived("knowledge_candidate"),
  "report request completed, then open again": revived("report_synthesis"),
  "candidate rows and their request": premise("knowledge_candidate"),
  "report rows and their request": premise("report_synthesis"),
  // The one question left: can a review request that is open again be told from its items? By the product's own rule.
  "review completed by its last item, then open again": {
    on: "agent_review",
    run(c) {
      const { id, ids } = asked(c);
      judge(c, c.a, id, ids.slice(0, 1), false);
      const between = [c.a.row(id).status, allJudged(itemsOf(c, c.a, id))];
      judge(c, c.a, id, ids.slice(1), false);
      const done = c.a.row(id).status;
      const at = c.a.row(id).completedAt;
      revive(c.a, c.table.table, id);
      const there = c.bring(c.a, c.b);
      const arrived = c.b.row(id);
      return {
        "it arrives completed, at the time of its last item": [
          arrived?.status === "completed" && arrived.completedAt === earlier(at),
          arrived,
        ],
        "without a conflict": none(there.conflicts),
        "open with an item left, and the formula says so": [same(between, ["processing", false]), between],
        "the last item completes it": [done === "completed", done],
        "open again, the formula finds it": allJudged(itemsOf(c, c.a, id)),
      };
    },
  },
  "review completed with items left, then open again": {
    on: "agent_review",
    run(c) {
      const { id, ids } = asked(c);
      judge(c, c.a, id, ids.slice(0, 1), true);
      const done = c.a.row(id).status;
      revive(c.a, c.table.table, id);
      const { left, arrived, decisions, conflicts } = behind(c, id);
      const outcomes = (items) => items.map((item) => item.outcome);
      const looks = [c.a.row(id).status, outcomes(itemsOf(c, c.a, id))];
      const twin = new Case("agent_review", c.entry);
      const other = asked(twin);
      judge(twin, twin.a, other.id, other.ids.slice(0, 1), false);
      const same2 = [twin.a.row(other.id).status, outcomes(itemsOf(twin, twin.a, other.id))];
      twin.close();
      return {
        "it was completed": [done === "completed", done],
        "it reads as one that was never completed": [same(looks, same2), [looks, same2]],
        [`its submission and its ${ids.length} items stay behind`]: [
          same(Object.values(left), [1, ids.length]) && absent(arrived)[0],
          { left, arrived },
        ],
        "its decisions arrive": decisions,
        "without a conflict": none(conflicts),
      };
    },
  },
  "review never completed, the Session of its last item deleted": {
    on: "agent_review",
    run(c) {
      const { id, ids } = asked(c);
      judge(c, c.a, id, ids.slice(0, -1), false);
      const [{ session }] = c.all(c.a, "SELECT session_id AS session FROM session_decisions WHERE id = ?", ids.at(-1));
      c.a.machine.store.setSessionVoid({ sessionId: session, voided: true, reason: FICTIONAL });
      c.a.machine.store.deleteSession(session);
      const items = itemsOf(c, c.a, id);
      const next = c.a.machine.store.getAgentReviewContext({ requestId: id });
      return {
        "the deletion completes it, as the formula says": [c.a.row(id).status === "completed" && allJudged(items), items],
        "nothing is left to judge": [next.outcome === "request_not_open" && next.request.openCount === 0, next],
      };
    },
  },
};

for (const [name, { on, run }] of Object.entries(CASES)) {
  for (const entry of ENTRIES) {
    const where = `${name} [${entry}]`;
    at(where);
    const one = new Case(on, entry);
    for (const [check, answer] of Object.entries(run(one))) {
      const [holds, detail] = [answer].flat();
      report.check(`${where}: ${check}`, holds, Array.isArray(answer) ? answer[1] : detail);
    }
    one.close();
  }
}
report.uncovered("the preview counts the requests left behind", "today's answer has no field for them");
report.finish();
