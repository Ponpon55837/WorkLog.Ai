// node docs/experiments/exit-open-requests/run-preview.mjs [--baseline]
// PlannedChanges = AppliedChanges for this table: what the preview counts is what the import writes, under one digest,
// and an open request in the file is planned as no write.
import { openRow } from "./index.mjs";
import { at, Report } from "./report.mjs";
import { ENTRIES } from "./sequences.mjs";
import { holdsPlace, written } from "./truth.mjs";
import { insertRow, setClock, share, TABLE, twoMachines, withoutOpenIndex } from "./world.mjs";

let clock = Date.UTC(2030, 0, 1, 12);
const tick = () => setClock((clock += 60_000));

/** What the file holds beside what this machine holds. */
const FILES = {
  "a new open request": ({ a }) => a.create("p1"),
  "an open request that is closed here": ({ a, b }) => {
    const id = a.create("p1");
    share(a, b, id);
    tick();
    b.cancel(id);
    tick();
    a.read(id);
  },
  "an open request read later there": ({ a, b }) => {
    const id = a.create(null);
    share(a, b, id);
    tick();
    a.read(id);
  },
  "two open requests of one scope": ({ a }) => {
    withoutOpenIndex(a.db);
    insertRow(a.db, openRow("old-1", null, { asked: 1 }));
    insertRow(a.db, openRow("old-2", null, { asked: 2 }));
  },
  "open and closed ones together": ({ a, b }) => {
    const shared = a.create("p2");
    share(a, b, shared);
    tick();
    a.complete(shared);
    a.cancel(a.create("p1"));
    a.session("p1");
    a.create("p1");
  },
};

const report = new Report("preview");
const totals = (counts) =>
  ["additions", "updates", "skipped", "conflicts", "keptLocal"].map((k) => counts[k][TABLE] ?? 0);

for (const [name, fill] of Object.entries(FILES)) {
  for (const strategy of ["merge", "newer-wins"]) {
    const plans = [];
    for (const entry of ENTRIES) {
      const where = `${name} [${strategy}, ${entry}]`;
      at(where);
      tick();
      const machines = twoMachines();
      const { a, b } = machines;
      fill(machines);
      tick();
      const file = a.file();
      const openIds = new Set(file.tables[TABLE].filter(holdsPlace).map((row) => row.id));
      const how = { strategy, entry };
      const preview = b.preview(file, how);
      const before = b.rows();
      const result = b.import(file, { ...how, expectedPlanDigest: preview.planDigest });
      const { added, updated, removed } = written(before, b.rows());
      const [additions, updates] = totals(preview);
      const applied = { added, updated, removed, preview: totals(preview) };
      report.check(
        `${where}: the counts are the writes`,
        additions === added.length && updates === updated.length && removed.length === 0,
        applied,
      );
      report.check(`${where}: one digest`, preview.planDigest === result.planDigest);
      report.check(
        `${where}: every row of the file has one outcome`,
        totals(preview).reduce((sum, count) => sum + count, preview.openRequestsNotCarried?.[TABLE] ?? 0) ===
          file.tables[TABLE].length,
        applied,
      );
      const carried = [...added, ...updated].filter((id) => openIds.has(id));
      report.check(`${where}: no open request is written`, carried.length === 0, applied);
      plans.push(JSON.stringify(totals(preview)));
      a.close();
      b.close();
    }
    report.check(`${name} [${strategy}]: both entries plan the same`, plans[0] === plans[1], plans);
  }
}

// A plan confirmed before the request here changed: refused, or the same writes as previewed.
for (const entry of ENTRIES) {
  const where = `the request is cancelled between the preview and the import [${entry}]`;
  at(where);
  tick();
  const { a, b } = twoMachines();
  const id = a.create("p1");
  share(a, b, id);
  tick();
  a.complete(id);
  tick();
  const file = a.file();
  const how = { strategy: "newer-wins", entry };
  const { planDigest } = b.preview(file, how);
  b.cancel(id);
  const before = b.rows();
  let answer = "imported";
  try {
    b.import(file, { ...how, expectedPlanDigest: planDigest });
  } catch (error) {
    answer = error.code;
  }
  const { updated } = written(before, b.rows());
  report.check(`${where}: refused, nothing written`, answer === "import_plan_changed" && updated.length === 0, answer);
  a.close();
  b.close();
}
report.finish();
