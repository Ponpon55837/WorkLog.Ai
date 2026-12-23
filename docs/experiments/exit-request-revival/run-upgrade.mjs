// node docs/experiments/exit-request-revival/run-upgrade.mjs [--baseline]
// Several open requests per scope, consolidated on the real store: by the settled statement and index, and by the
// product's own migration once there is one. Then every closed id goes through every entry of its service, as an Agent
// that still holds it would: none takes the place of its scope again, so the request created last stays the only one.
import { join } from "node:path";
import { attempt, consolidation, indexesOf, openRow, TARGETS } from "../exit-open-requests/index.mjs";
import { beforeUpgrade, folder, insertRow, ProductMachine, rowsIn, setClock } from "../exit-open-requests/world.mjs";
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
  ],
  metadata_backfill: [
    ["waiting", "p1", "pending", 2, null],
    ["working", "p1", "processing", 3, 59],
    ["newest", "p1", "pending", 5, null],
    ["all-working", null, "processing", 3, 59],
    ["all-newest", null, "pending", 5, null],
  ],
};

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
  const seed = (db) => before.forEach((row) => insertRow(db, row, JSON.stringify(sessions[row.id]), target.table));
  const reopen = () => {
    setClock(Date.UTC(2030, 0, 1, 8, 5));
    const upgraded = new ProductMachine(path);
    upgraded.projects = projects;
    return upgraded;
  };
  return { name, table: TABLES[name], target, machine, seed, sessions, reopen, before: byText(before) };
}
const structuredCloneOf = (value) => JSON.parse(JSON.stringify(value));
const byText = (rows) => rows.toSorted((left, right) => (left.id < right.id ? -1 : 1));

/** Each takes the older database to the upgraded one, or answers false when it cannot. */
const UPGRADES = {
  "the settled statement"({ name, target, machine, seed }) {
    seed(machine.db);
    machine.db.exec(consolidation(target));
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
control();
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
  const wrong = misconsolidated(table, before, after);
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
  report.check(`${name}: a second run writes nothing`, db.prepare(consolidation(target)).run().changes === 0);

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
    const sources = Object.values(sessions).flat();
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

/** The checks above can fail: closed as `failed`, a candidate request is read again and two hold one place. */
function control() {
  const name = "(control) candidates closed as failed";
  at(name);
  const { table, target, machine, seed, reopen } = older("knowledge_candidate");
  seed(machine.db);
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
