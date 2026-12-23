// node docs/experiments/exit-open-requests/run-product-cases.mjs [--baseline]
// Named cases on the real store: each scope (one project, all projects) through each import entry. The checks state the
// contract of batch b3; baseline.json lists the ones today's product fails.
import { join } from "node:path";
import { attempt, openRow } from "./index.mjs";
import { at, Report } from "./report.mjs";
import { ENTRIES } from "./sequences.mjs";
import { doubledScopes, holdsPlace, revived, uncompleted, unsettled, wroteNothing } from "./truth.mjs";
import {
  beforeUpgrade,
  folder,
  insertRow,
  ProductMachine,
  rowsIn,
  setClock,
  share,
  TABLE,
  twoMachines,
  withoutOpenIndex,
} from "./world.mjs";

let clock = Date.UTC(2030, 0, 1, 12);
const tick = (minutes = 1) => setClock((clock += minutes * 60_000));
const NEWER = "newer-wins";

/** A request of `a` that an older version's import left open on `b` too. */
function sharedRequest({ a, b }, scope) {
  tick();
  const id = a.create(scope);
  share(a, b, id);
  tick();
  return id;
}

/** Imports the file of `from` into `to`; both states of `to`, and whether the same file again changes nothing. */
function bring(from, to, how) {
  tick();
  const file = from.file();
  const before = to.rows();
  to.import(file, how);
  const after = to.rows();
  tick();
  const again = to.import(file, how);
  return { before, after, repeats: !again.changed && wroteNothing(after, to.rows()) };
}

/** `a` completes the request; `b`, which does not know, closes its copy later. */
const LATER = {
  cancelled(b, id) {
    b.cancel(id);
  },
  failed(b, id) {
    b.read(id);
    tick(31);
    b.timeOut();
  },
};

/** Completed on one machine, closed otherwise and later on the other: both ways, under both strategies. */
const completedAndLater = Object.fromEntries(
  Object.entries(LATER).flatMap(([status, close]) =>
    ["merge", NEWER].map((strategy) => [
      `completed on one, ${status} later on the other, ${strategy}`,
      ({ a, b }, scope, entry) => {
        const id = sharedRequest({ a, b }, scope);
        a.complete(id);
        tick();
        close(b, id);
        const [done, closed] = [a, b].map((machine) => machine.rows().find((row) => row.id === id));
        const ready =
          done.status === "completed" && closed.status === status && closed.completedAt !== done.completedAt;
        const toCompleted = bring(b, a, { strategy, entry });
        const toOther = bring(a, b, { strategy, entry });
        const now = b.rows().find((row) => row.id === id);
        const expected = strategy === NEWER ? "completed" : status;
        return {
          "the case is what it says": [ready, [done, closed]],
          "the completed one is left as it is": [wroteNothing(toCompleted.before, toCompleted.after), a.rows()],
          "no completion is lost": uncompleted(toCompleted.before, toCompleted.after).length === 0,
          [`the other one is ${strategy === NEWER ? "completed too" : "left as it is"}`]: [
            now.status === expected,
            now,
          ],
          "both machines agree after a file each way": unsettled(a.rows(), b.rows(), strategy).length === 0,
          "the same files again write nothing": toCompleted.repeats && toOther.repeats,
        };
      },
    ]),
  ),
);

/** name -> (machines, scope, how) -> { check: holds or [holds, detail] } */
const CASES = {
  ...completedAndLater,
  "gap 3: cancelled and asked again here, read later there"({ a, b }, scope, entry) {
    const id = sharedRequest({ a, b }, scope);
    b.cancel(id);
    tick();
    b.session("p1");
    b.create(scope);
    tick();
    a.read(id);
    const { before, after, repeats } = bring(a, b, { strategy: NEWER, entry });
    return {
      "one open per scope": doubledScopes(after).length === 0,
      "the cancelled one stays closed": revived(before, after).length === 0,
      "the same file again writes nothing": repeats,
    };
  },
  "cancelled here, read later there"({ a, b }, scope, entry) {
    const id = sharedRequest({ a, b }, scope);
    b.cancel(id);
    tick();
    a.read(id);
    const { before, after } = bring(a, b, { strategy: NEWER, entry });
    return { "stays closed": [revived(before, after).length === 0, after] };
  },
  "completed here, read later there"({ a, b }, scope, entry) {
    const id = sharedRequest({ a, b }, scope);
    b.complete(id);
    tick();
    a.read(id);
    const { before, after } = bring(a, b, { strategy: NEWER, entry });
    return { "stays closed": [revived(before, after).length === 0, after] };
  },
  "timed out here, read later there"({ a, b }, scope, entry) {
    const id = sharedRequest({ a, b }, scope);
    b.read(id);
    tick(31);
    b.timeOut();
    a.read(id);
    const { before, after } = bring(a, b, { strategy: NEWER, entry });
    return { "stays closed": [revived(before, after).length === 0, after] };
  },
  "an open request this machine never had"({ a, b }, scope, entry) {
    tick();
    a.create(scope);
    const by = (strategy) => bring(a, b, { strategy, entry }).after.filter(holdsPlace).length === 0;
    return { "merge does not add it": by("merge"), "newer-wins does not add it": by(NEWER) };
  },
  "an open request read later there"({ a, b }, scope, entry) {
    const id = sharedRequest({ a, b }, scope);
    a.read(id);
    const { before, after } = bring(a, b, { strategy: NEWER, entry });
    return { "stays as it is here": [wroteNothing(before, after), after] };
  },
  "a file of an older version with two open ones"({ a, b }, scope, entry) {
    const id = scope === null ? null : a.projects[scope].id;
    withoutOpenIndex(a.db);
    insertRow(a.db, openRow("old-1", id, { asked: 1 }));
    insertRow(a.db, openRow("old-2", id, { status: "processing", asked: 2, read: 3 }));
    const { after } = bring(a, b, { strategy: NEWER, entry });
    return {
      "one open per scope": doubledScopes(after).length === 0,
      "neither is added": [after.length === 0, after],
    };
  },
  "completed there after this machine shared it"({ a, b }, scope, entry) {
    const id = sharedRequest({ a, b }, scope);
    a.complete(id);
    const { after } = bring(a, b, { strategy: NEWER, entry });
    return { "the completion arrives": after.find((row) => row.id === id).status === "completed" };
  },
  "cancelled there before it was read here"({ a, b }, scope, entry) {
    const id = sharedRequest({ a, b }, scope);
    a.cancel(id);
    tick();
    b.read(id);
    const { after } = bring(a, b, { strategy: NEWER, entry });
    bring(b, a, { strategy: NEWER, entry });
    return {
      "closed dominates open": [after.every((row) => !holdsPlace(row)), after],
      "both machines agree after a file each way": unsettled(a.rows(), b.rows(), NEWER).length === 0,
    };
  },
  "completed there and cancelled here at one time"({ a, b }, scope, entry) {
    const id = sharedRequest({ a, b }, scope);
    a.complete(id);
    b.cancel(id);
    bring(a, b, { strategy: NEWER, entry });
    bring(b, a, { strategy: NEWER, entry });
    return { "both machines agree after a file each way": unsettled(a.rows(), b.rows(), NEWER).length === 0 };
  },
};

const report = new Report("product-cases");
for (const [name, run] of Object.entries(CASES)) {
  for (const scope of ["p1", null]) {
    for (const entry of ENTRIES) {
      const where = `[${scope ?? "all"}, ${entry}]`;
      at(`${name} ${where}`);
      const machines = twoMachines();
      const checks = run(machines, scope, entry);
      for (const [check, answer] of Object.entries(checks)) {
        const [holds, detail] = [answer].flat();
        report.check(`${name}: ${check} ${where}`, holds, detail);
      }
      machines.a.close();
      machines.b.close();
    }
  }
}

judgeUpgrade("the upgrade of a database with several open requests per scope");
report.finish();

/** Runs the product's own migration of this table, once there is one. */
function judgeUpgrade(name) {
  at(name);
  const path = join(folder("upgrade"), "work.db");
  const machine = new ProductMachine(path);
  machine.addProject("p1");
  const { id } = machine.projects.p1;
  const doubled = [
    openRow("read-last", id, { status: "processing", asked: 1, read: 59 }),
    openRow("asked-last", id, { asked: 58 }),
    openRow("all-1", null, { asked: 1 }),
    openRow("all-2", null, { asked: 2 }),
  ];
  const seed = (db) => doubled.forEach((row) => insertRow(db, row));
  if (!beforeUpgrade(machine, TABLE, seed)) {
    report.uncovered(name, `no migration after 65 names ${TABLE}, or it has no partial unique index`);
    return;
  }
  setClock(Date.UTC(2030, 0, 1, 8, 5));
  const upgraded = new ProductMachine(path);
  const rows = rowsIn(upgraded.db);
  const refused = attempt(() => insertRow(upgraded.db, openRow("one-more", null)));
  report.check(
    `${name}: the one created last is left per scope`,
    rows
      .filter(holdsPlace)
      .map((row) => row.id)
      .join() === "all-2,asked-last",
    rows,
  );
  const others = rows.filter((row) => !holdsPlace(row));
  const closed = others.every((row) => row.status === "failed" && row.completedAt === null);
  report.check(`${name}: the others are failed, without a time`, closed && others.length === 2, rows);
  report.check(`${name}: the index refuses a second for all projects`, refused.startsWith("UNIQUE"), refused);
  upgraded.close();
}
