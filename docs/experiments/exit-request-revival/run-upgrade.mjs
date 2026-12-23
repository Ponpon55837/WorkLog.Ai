// node docs/experiments/exit-request-revival/run-upgrade.mjs [--baseline]
// Several open requests per scope, consolidated on the real store: by the settled statement and index, and by the
// product's own migration once there is one. Then every closed id goes through every entry of its service, as an Agent
// that still holds it would: none takes the place of its scope again, so the request created last stays the only one.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { attempt, consolidation, indexesOf, openRow, TARGETS } from "../exit-open-requests/index.mjs";
import { randomOf } from "../exit-open-requests/sequences.mjs";
import {
  beforeUpgrade,
  unapply,
  withoutOpenIndex,
  folder,
  insertRow,
  migrations,
  ProductMachine,
  rowsIn,
  setClock,
} from "../exit-open-requests/world.mjs";
import { allJudged, before, completedBy, completionSql, PROOFS } from "./references.mjs";
import { at, Report } from "./report.mjs";
import { TABLES } from "./tables.mjs";
import { canRetry, doubledScopes, holdsPlace, misconsolidated, same } from "./truth.mjs";

const report = new Report("upgrade");
const FICTIONAL = "Fictional.";

/** [id, the project or null, status, the minute it was asked, the minute it was read]: `newest` is the one to stay. */
const OLD = {
  knowledge_candidate: [
    ["failed", "p1", "failed", 1, 2],
    ["waiting", "p1", "pending", 2, null],
    ["working", "p1", "processing", 3, 59],
    ["newest", "p1", "pending", 5, null],
    // Completed once and opened again by the import of an older version; asked last, so it must not count as open.
    ["answered", "p1", "processing", 6, 58],
  ],
  metadata_backfill: [
    ["waiting", "p1", "pending", 2, null],
    ["working", "p1", "processing", 3, 59],
    ["newest", "p1", "pending", 5, null],
    ["all-working", null, "processing", 3, 59],
    ["all-newest", null, "pending", 5, null],
  ],
};

/** The candidates of "answered", a minute apart. */
const ANSWERS = ["2030-01-01T07:50:00.000Z", "2030-01-01T07:51:00.000Z"];
const ANSWERED = { status: "completed", completedAt: before(ANSWERS[1]), reason: null };

/** Per table, each entry that takes a request id, in the order an Agent may call them, with the outcome it must have. */
const ENTRIES = {
  knowledge_candidate: [
    ["submit", (m, id, [session]) => submitCandidate(m, id, session), "request_not_open"],
    ["read", (m, id) => m.store.getKnowledgeCandidateContext({ requestId: id }), "request_not_open"],
    ["submit after the read", (m, id, [, session]) => submitCandidate(m, id, session), "request_not_open"],
    [
      "submit nothing",
      (m, id) => m.store.submitKnowledgeCandidates({ requestId: id, candidates: [] }),
      "request_not_open",
    ],
  ],
  // The work of an Agent on a closed one is still written; the request stays `failed`.
  metadata_backfill: [
    ["submit", (m, id, [session]) => m.apply(id, [session]), "backfill_applied"],
    ["read", (m, id) => m.read(id), "metadata_backfill_context"],
    ["ask again under its key", (m, id, _sessions, project) => m.create(project, `key-${id}`), (id) => id],
    ["submit the rest", (m, id, sessions) => m.apply(id, sessions), "backfill_applied"],
    ["read with nothing left", (m, id) => m.read(id), "metadata_backfill_context"],
    ["cancel", (m, id) => m.cancel(id), "metadata_backfill_cancel_rejected"],
  ],
};

function submitCandidate(machine, requestId, sourceSessionId) {
  const text = { title: FICTIONAL, body: FICTIONAL, rationale: FICTIONAL };
  const candidate = { sourceSessionId, kind: "gotcha", ...text, tags: [], references: [], appliesTo: [] };
  return machine.store.submitKnowledgeCandidates({ requestId, candidates: [candidate] });
}

/** A database file with the requests of an older version, and what its upgrade needs. */
function older(name) {
  const target = TARGETS[name];
  setClock(Date.UTC(2030, 0, 1, 8));
  const path = join(folder("upgrade"), "work.db");
  const machine = new ProductMachine(path);
  machine.addProject("p1");
  const projects = structuredCloneOf(machine.projects);
  const sessions = Object.fromEntries(OLD[name].map(([id]) => [id, [machine.session("p1"), machine.session("p1")]]));
  const before = OLD[name].map(([id, project, status, asked, read]) => {
    const reason = status === "failed" ? "timed out" : null;
    const row = openRow(id, project && projects[project].id, { status, asked, read, reason });
    // As the table holds them: a candidate request has no key.
    if (name === "knowledge_candidate") delete row.key;
    return row;
  });
  const seed = (db) => {
    // The rows are those of a database that has no unique index yet.
    withoutOpenIndex(db, target.table);
    before.forEach((row) => insertRow(db, row, JSON.stringify(sessions[row.id]), target.table));
    if (!PROOFS[name]) return;
    ANSWERS.forEach((time, index) => insertCandidate(db, `candidate ${index}`, "answered", projects.p1.id, time));
  };
  const reopen = () => {
    setClock(Date.UTC(2030, 0, 1, 8, 5));
    const upgraded = new ProductMachine(path);
    upgraded.projects = projects;
    return upgraded;
  };
  return { name, table: TABLES[name], target, machine, seed, sessions, reopen, before: byText(before) };
}

function insertCandidate(db, id, requestId, projectId, createdAt) {
  db.prepare(
    `INSERT INTO knowledge_candidates (id, request_id, project_id, kind, title, body, tags_json, references_json,
       applies_to_json, rationale, status, created_at) VALUES (?, ?, ?, 'gotcha', ?, ?, '[]', '[]', '[]', ?, 'proposed', ?)`,
  ).run(id, requestId, projectId, `Fictional ${id}`, FICTIONAL, FICTIONAL, createdAt);
}

/** The statements of the upgrade, in their order. */
const statementsOf = (name, target) => [
  ...(PROOFS[name] ? [completionSql(target.table, PROOFS[name])] : []),
  consolidation(target),
];
const structuredCloneOf = (value) => JSON.parse(JSON.stringify(value));
const byText = (rows) => rows.toSorted((left, right) => (left.id < right.id ? -1 : 1));

/** Each takes the older database to the upgraded one, or answers false when it cannot. */
const UPGRADES = {
  "the settled statement"({ name, target, machine, seed }) {
    seed(machine.db);
    for (const sql of statementsOf(name, target)) machine.db.exec(sql);
    const answer = attempt(() => machine.db.exec(indexesOf(target).expression[0]));
    report.check(`${name}, the settled statement: the index can be built`, answer === "accepted", answer);
    machine.close();
    return true;
  },
  "the product's migration": ({ target, machine, seed }) => beforeUpgrade(machine, target.table, seed),
};

for (const table of Object.keys(OLD)) {
  for (const [upgrade, run] of Object.entries(UPGRADES)) {
    at(`${table}, ${upgrade}`);
    const old = older(table);
    if (run(old)) judge(`${table}, ${upgrade}`, old);
    else
      report.uncovered(
        `${table}, ${upgrade}`,
        `no migration after 65 names ${old.target.table} and gives it the index`,
      );
  }
}
for (const name of Object.keys(PROOFS)) sameAsTheFormula(name);
reviews();
control();
withoutTheFormula();
report.finish();

function judge(name, { name: tableName, table, target, before, sessions, reopen }) {
  const machine = reopen();
  const { db, store } = machine;
  const read = () => rowsIn(db, target.table);
  const after = read();
  const holders = (rows) => rows.filter((row) => holdsPlace(table, row)).map((row) => row.id);
  const kept = OLD[tableName].map(([id]) => id).filter((id) => id.endsWith("newest"));
  report.check(
    `${name}: one open request is left per scope, the one created last`,
    same(holders(after), kept.toSorted()),
    after,
  );
  // What the consolidation finds: the requests whose children speak for them are completed by then.
  const found = before.map((row) => (row.id === "answered" ? { ...row, ...ANSWERED } : row));
  const wrong = misconsolidated(table, found, after);
  report.check(`${name}: the others are closed, without a time`, wrong.length === 0, wrong);
  const closed = after.filter((row) => !kept.includes(row.id));
  report.check(
    `${name}: none of them can be retried under its id`,
    !closed.some((row) => canRetry(table, row)),
    closed,
  );
  const status = target.open.at(-1);
  const second = attempt(() => insertRow(db, openRow("second", before[0].projectId, { status }), "[]", target.table));
  report.check(`${name}: the index refuses a second one, also a ${status} one`, second.startsWith("UNIQUE"), second);
  const repeats = statementsOf(tableName, target).map((sql) => db.prepare(sql).run().changes);
  report.check(
    `${name}: a second run writes nothing`,
    repeats.every((count) => count === 0),
    repeats,
  );
  if (PROOFS[tableName]) answered(name, machine, after);

  for (const { id, projectId } of closed) {
    const [answers, moved] = [[], []];
    for (const [entry, call, expected] of ENTRIES[tableName]) {
      at(`${name}: ${entry} "${id}"`);
      const answer = call(machine, id, sessions[id], projectId && "p1");
      const wanted = typeof expected === "function" ? expected(id) : expected;
      if ((answer?.outcome ?? answer) !== wanted) answers.push([entry, answer]);
      if (!same(read(), after)) moved.push([entry, read()]);
    }
    report.check(`${name}: "${id}" is answered as closed by every entry`, answers.length === 0, answers);
    report.check(`${name}: "${id}" takes no place again, and no request changes`, moved.length === 0, moved);
  }
  const newest = "newest";
  if (tableName === "knowledge_candidate") {
    store.cancelKnowledgeCandidateRequest(newest);
    const taken = store.requestKnowledgeCandidates(machine.projects.p1.root).request?.sourceSessionIds ?? [];
    const sources = Object.keys(sessions)
      .filter((id) => id !== "answered")
      .flatMap((id) => sessions[id]);
    report.check(
      `${name}: the Sessions of the closed ones can be asked for again`,
      same(taken.toSorted(), sources.toSorted()),
      {
        taken,
        sources,
      },
    );
  } else {
    machine.complete(newest);
    const row = read().find((entry) => entry.id === newest);
    report.check(`${name}: the one that stayed can be completed`, row.status === "completed", row);
  }
  machine.close();
}

/** The request that had children is completed by them, and they reach a machine that has neither. */
function answered(name, machine, after) {
  const row = after.find((entry) => entry.id === "answered");
  const { count } = machine.db
    .prepare("SELECT candidate_count AS count FROM knowledge_candidate_requests WHERE id = ?")
    .get(row.id);
  const done = same({ ...row, ...ANSWERED }, row) && count === ANSWERS.length;
  report.check(`${name}: "answered" is completed by its candidates`, done, { row, count });
  const other = new ProductMachine();
  const { conflicts } = other.import(machine.file(), { strategy: "newer-wins", entry: "bundle" });
  const arrived = other.db
    .prepare("SELECT COUNT(*) AS count FROM knowledge_candidates WHERE request_id = 'answered'")
    .get();
  report.check(
    `${name}: its candidates reach another machine`,
    arrived.count === ANSWERS.length && conflicts.knowledge_candidates === 0,
    { arrived, conflicts: conflicts.knowledge_candidates },
  );
  other.close();
}

/** Random requests with none to three children: the statement and `completedBy` leave the same rows. */
function sameAsTheFormula(name) {
  const { table, open } = TABLES[name];
  const { child, at: time, counts, answered: judged } = PROOFS[name];
  at(`${name}, random tables`);
  const db = new DatabaseSync(":memory:");
  const random = randomOf(659);
  const below = (count) => Math.floor(random() * count);
  // Two bare tables with the columns the statement reads: the product's demand far more of a summary.
  db.exec(`CREATE TABLE ${table} (id, status, completed_at, failure_reason, candidate_count)`);
  db.exec(`CREATE TABLE ${child} (request_id, ${time}, outcome)`);
  const sql = completionSql(table, PROOFS[name]);
  const differs = [];
  for (let round = 0; round < 300; round += 1) {
    db.exec(`DELETE FROM ${table}; DELETE FROM ${child}`);
    const wanted = [];
    for (let id = 0; id < 5; id += 1) {
      const status = [...open, "failed", "cancelled", "completed"][below(open.length + 3)];
      const closed = status === "cancelled" || status === "completed";
      const row = { id, status, completed_at: closed ? "t0" : null, failure_reason: status, candidate_count: 0 };
      const children = Array.from({ length: below(4) }, () => {
        const left = judged !== undefined && below(4) === 0;
        return { at: left ? null : `2030-01-01T00:00:0${1 + below(5)}.000Z`, outcome: left ? null : "applied" };
      });
      db.prepare(`INSERT INTO ${table} VALUES (?, ?, ?, ?, ?)`).run(...Object.values(row));
      for (const { at: when, outcome } of children) {
        db.prepare(`INSERT INTO ${child} VALUES (?, ?, ?)`).run(id, when, outcome);
      }
      const proves = judged === undefined || allJudged(children);
      wanted.push(completedBy(row, proves ? children.map((entry) => entry.at) : [], { counts, answered: judged }));
    }
    db.exec(sql);
    const rows = db.prepare(`SELECT * FROM ${table} ORDER BY id`).all();
    if (!same(rows, wanted)) differs.push({ rows, wanted });
    if (db.prepare(sql).run().changes !== 0) differs.push("a second run writes");
  }
  report.check(
    `${name}: 300 random tables, the statement leaves what the formula says`,
    differs.length === 0,
    differs[0],
  );
  db.close();
}

/** Two review requests an older import opened again: one was completed by its last item, the other with items left. */
function reviews() {
  const { table } = TABLES.agent_review;
  const upgrades = {
    "the settled statement"(machine) {
      machine.db.exec(completionSql(table, PROOFS.agent_review));
      return true;
    },
    // Its index is there already, so the migration is found by what it says about completed items.
    "the product's migration"(machine) {
      const names = (version) => migrations.schemaMigrationSql(version, machine.db) ?? "";
      const step = migrations.SCHEMA_MIGRATION_VERSIONS.find(
        (version) =>
          version > 65 && names(version).includes(table) && names(version).includes(PROOFS.agent_review.child),
      );
      if (step !== undefined) unapply(machine.db, step);
      return step !== undefined;
    },
  };
  for (const [upgrade, run] of Object.entries(upgrades)) {
    const name = `agent_review, ${upgrade}`;
    at(name);
    setClock(Date.UTC(2030, 0, 1, 8));
    const path = join(folder("upgrade"), "work.db");
    const machine = new ProductMachine(path);
    // One open review per project, so each has its own.
    const wanted = Object.entries({ judged: true, "with items left": false }).map(([project, all]) => {
      machine.addProject(project);
      const root = machine.projects[project].root;
      const decisions = ["one", "two"].map((text) => ({ text: `Fictional ${text}`, origin: "agent_autonomous" }));
      machine.store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `session ${project}`,
        title: FICTIONAL,
        summary: FICTIONAL,
        workSummary: { outcomes: [FICTIONAL], scope: [], decisions, verification: [], nextSteps: [] },
        changedFiles: [],
        verification: { status: "passed" },
      });
      const { request } = machine.store.requestAgentReview({ projectRoot: root, idempotencyKey: `review ${project}` });
      const { items } = machine.store.getAgentReviewContext({ requestId: request.id });
      const verdicts = items
        .slice(0, all ? items.length : 1)
        .map(({ itemKind, id }) => ({ itemKind, itemId: id, verdict: "confirm", reason: FICTIONAL }));
      const answer = { requestId: request.id, idempotencyKey: `answer ${project}`, complete: true, verdicts };
      machine.store.submitAgentReviewVerdicts(answer);
      return { id: request.id, all, done: rowsIn(machine.db, table).find((row) => row.id === request.id) };
    });
    machine.db.exec(`UPDATE ${table} SET status = 'processing', started_at = requested_at, completed_at = NULL`);
    const found = run(machine);
    machine.close();
    if (!found) {
      report.uncovered(name, `no migration after 65 names ${table} and its items`);
      continue;
    }
    const upgraded = new ProductMachine(path);
    const rows = rowsIn(upgraded.db, table);
    const of = (all) => wanted.find((entry) => entry.all === all);
    const now = (all) => rows.find((row) => row.id === of(all).id);
    const closed = of(true).done;
    report.check(
      `${name}: every item judged, it is completed at the time of the last`,
      closed.status === "completed" && now(true).status === "completed" && now(true).completedAt === before(closed.completedAt),
      now(true),
    );
    report.check(
      `${name}: completed with items left, it stays open (known limitation)`,
      of(false).done.status === "completed" && now(false).status === "processing",
      now(false),
    );
    upgraded.close();
  }
}

/** Left out, or run after the consolidation: the request that has candidates takes the place of the newest one. */
function withoutTheFormula() {
  for (const [name, order] of [
    ["left out", (_completion, consolidated) => [consolidated]],
    ["after the consolidation", (completion, consolidated) => [consolidated, completion]],
  ]) {
    at(`(control) the completion ${name}`);
    const { target, machine, seed, reopen } = older("knowledge_candidate");
    seed(machine.db);
    for (const sql of order(...statementsOf("knowledge_candidate", target))) machine.db.exec(sql);
    machine.close();
    const upgraded = reopen();
    const newest = rowsIn(upgraded.db, target.table).find((row) => row.id === "newest");
    report.check(
      `(control) the completion ${name}: the newest request is closed`,
      newest.status === "cancelled",
      newest,
    );
    upgraded.close();
  }
}

/** The checks above can fail: closed as `failed`, a candidate request is read again and two hold one place. */
function control() {
  const name = "(control) candidates closed as failed";
  at(name);
  const { table, target, machine, seed, reopen } = older("knowledge_candidate");
  seed(machine.db);
  machine.db.exec(completionSql(target.table, PROOFS.knowledge_candidate));
  machine.db.exec(consolidation(target, { closed: "failed" }));
  const refused = attempt(() => machine.db.exec(indexesOf(target).expression[0]));
  machine.close();
  const upgraded = reopen();
  const read = upgraded.store.getKnowledgeCandidateContext({ requestId: "waiting" });
  const rows = rowsIn(upgraded.db, target.table);
  report.check(`${name}: the index cannot be built`, refused.startsWith("UNIQUE"), refused);
  const running = rows.filter((row) => ["pending", "processing"].includes(row.status)).map((row) => row.id);
  const doubled = doubledScopes(table, rows).length === 1 && same(running, ["newest", "waiting"]);
  report.check(`${name}: reading an old id starts it beside the newest`, doubled, { outcome: read.outcome, rows });
  upgraded.close();
}
