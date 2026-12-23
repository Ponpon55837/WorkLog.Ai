// node docs/experiments/exit-request-revival/run-upgrade.mjs [--baseline]
// A project with three open candidate requests, consolidated on the real store: by the settled statement and index, and
// by the product's own migration once there is one. Then what the services answer for the requests the upgrade closed.
// `failed` is open in this table (it is read again under the same id), so the others become `cancelled`.
import { join } from "node:path";
import { attempt, consolidation, indexesOf, openRow, TARGETS } from "../exit-open-requests/index.mjs";
import {
  beforeUpgrade,
  CANDIDATES,
  folder,
  insertRow,
  ProductMachine,
  rowsIn,
  setClock,
} from "../exit-open-requests/world.mjs";
import { at, Report } from "./report.mjs";
import { TABLES } from "./tables.mjs";
import { isOpen, misconsolidated, same } from "./truth.mjs";

const report = new Report("upgrade");
const table = TABLES.knowledge_candidate;
const target = TARGETS.knowledge_candidate;
const statement = consolidation(target);

/** Each takes the closed-over database at `path` to the upgraded one, or answers false when it cannot. */
const UPGRADES = {
  "the settled statement"(machine, path, seed) {
    seed(machine.db);
    machine.db.exec(statement);
    const answer = attempt(() => machine.db.exec(indexesOf(target).expression[0]));
    report.check("the settled statement: the index can be built", answer === "accepted", answer);
    machine.close();
    return true;
  },
  "the product's migration": (machine, path, seed) => beforeUpgrade(machine, CANDIDATES, seed),
};

for (const [name, upgrade] of Object.entries(UPGRADES)) {
  at(name);
  setClock(Date.UTC(2030, 0, 1, 8));
  const path = join(folder("upgrade"), "work.db");
  const machine = new ProductMachine(path);
  machine.addProject("p1");
  const { id: project, root } = machine.projects.p1;
  const sources = ["failed", "working", "newest"].map(() => machine.session("p1"));
  // As the table holds them: a candidate request has no key.
  const stored = (...given) => Object.fromEntries(Object.entries(openRow(...given)).filter(([name]) => name !== "key"));
  const before = [
    stored("failed", project, { status: "failed", asked: 1, read: 2, reason: "timed out" }),
    stored("working", project, { status: "processing", asked: 3, read: 59 }),
    stored("newest", project, { asked: 5 }),
  ];
  const seed = (db) => before.forEach((row, index) => insertRow(db, row, JSON.stringify([sources[index]]), CANDIDATES));
  if (!upgrade(machine, path, seed)) {
    report.uncovered(name, `no migration after 65 names ${CANDIDATES}, or it has no partial unique index`);
    continue;
  }
  setClock(Date.UTC(2030, 0, 1, 8, 5));
  const { store, db } = new ProductMachine(path);
  const after = rowsIn(db, CANDIDATES);
  const open = after.filter((row) => isOpen(table, row)).map((row) => row.id);
  report.check(`${name}: one open request is left, the one created last`, same(open, ["newest"]), after);
  const wrong = misconsolidated(table, before, after);
  report.check(`${name}: the others are closed, without a time`, wrong.length === 0, wrong);
  const second = attempt(() => insertRow(db, openRow("second", project, { status: "failed" }), "[]", CANDIDATES));
  report.check(`${name}: the index refuses a second, also a failed one`, second.startsWith("UNIQUE"), second);
  report.check(`${name}: a second run writes nothing`, db.prepare(statement).run().changes === 0);

  for (const requestId of ["failed", "working"]) {
    const read = store.getKnowledgeCandidateContext({ requestId });
    report.check(`${name}: reading "${requestId}" answers request_not_open`, read.outcome === "request_not_open", read);
  }
  const submitted = store.submitKnowledgeCandidates({ requestId: "working", candidates: [] });
  report.check(`${name}: a submission to it is refused`, submitted.outcome === "request_not_open", submitted);
  report.check(`${name}: and none of that changes a row`, same(rowsIn(db, CANDIDATES), after));

  store.cancelKnowledgeCandidateRequest("newest");
  const next = store.requestKnowledgeCandidates(root);
  const taken = next.request?.sourceSessionIds ?? [];
  report.check(
    `${name}: the Sessions of the closed ones can be asked for again`,
    same(taken.toSorted(), sources.toSorted()),
    {
      taken,
      sources,
    },
  );
  store.close();
}
report.finish();
