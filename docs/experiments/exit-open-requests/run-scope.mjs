// node docs/experiments/exit-open-requests/run-scope.mjs [--baseline]
// Contract 4: every Session an apply with a requestId writes belongs to the request's scope.
//   written(s) => request.project_id IS NULL or s.project_id = request.project_id
import { at, Report } from "./report.mjs";
import { ProductMachine, setClock } from "./world.mjs";

const report = new Report("scope");
const machine = new ProductMachine();
for (const name of ["p1", "p2", "paused"]) machine.addProject(name);
let clock = Date.UTC(2030, 0, 1, 12);

const stateOf = (id) =>
  machine.db
    .prepare("SELECT project_id, changed_files_json, verification_json, change_seq FROM sessions WHERE id = ?")
    .get(id);

/** Applies `sessions` under a new request of `scope`; which of them were written, and the answer. */
function applyUnder(scope, make, between = () => undefined) {
  setClock((clock += 60_000));
  const sessions = make();
  const requestId = machine.create(scope);
  between(sessions);
  const before = sessions.map(stateOf);
  const answer = machine.apply(requestId, sessions);
  const wrote = sessions.map((id, index) => JSON.stringify(stateOf(id)) !== JSON.stringify(before[index]));
  machine.cancel(requestId);
  return { wrote, answer };
}
const session = (name) => machine.session(name);

function judge(name, { wrote, answer }, expected) {
  at(name);
  const detail = { written: wrote, expected, updated: answer.updated?.length, failures: answer.failures };
  report.check(name, JSON.stringify(wrote) === JSON.stringify(expected), detail);
}

judge(
  "a project's request writes its own Session",
  applyUnder("p1", () => [session("p1")]),
  [true],
);
judge(
  "a project's request does not write another project's Session",
  applyUnder("p1", () => (session("p1"), [session("p2")])),
  [false],
);
const mixed = applyUnder("p1", () => [session("p1"), session("p2")]);
judge("in one batch the Session of the scope is written and the other is not", mixed, [true, false]);
const { requestedCount, updated, skipped, failures } = mixed.answer;
report.check(
  "the Session outside the scope is answered as not found",
  failures.length === 1 && /not.found/i.test(failures[0].reason),
  mixed.answer.failures,
);
report.check(
  "every Session of the batch is answered once",
  requestedCount === updated.length + skipped.length + failures.length,
);
judge(
  "a request for all projects writes Sessions of each tracked project",
  applyUnder(null, () => [session("p1"), session("p2")]),
  [true, true],
);
judge(
  "a request for all projects does not write a paused project's Session",
  applyUnder(
    null,
    () => [session("p1"), session("paused")],
    () => machine.store.updateProject(machine.projects.paused.id, { status: "paused" }),
  ),
  [true, false],
);
const later = [];
judge(
  "a Session made after the request is of its scope too",
  applyUnder(
    "p1",
    () => (session("p1"), later),
    () => later.push(session("p1")),
  ),
  [true],
);

/** No entry of the product moves a Session; the row is written directly, with the checks of other tables off. */
const move = ([id]) => {
  machine.db.exec("PRAGMA foreign_keys = OFF");
  machine.db.prepare("UPDATE sessions SET project_id = ? WHERE id = ?").run(machine.projects.p2.id, id);
  machine.db.exec("PRAGMA foreign_keys = ON");
};
judge(
  "a Session moved to another project after the request is not written by it",
  applyUnder("p1", () => [session("p1")], move),
  [false],
);
judge(
  "a moved Session is still written by a request for all projects",
  applyUnder(null, () => [session("p1")], move),
  [true],
);
machine.close();
report.finish();
