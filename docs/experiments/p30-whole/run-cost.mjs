// node run-cost.mjs [count=1000] [mutant]: VM steps of reads and writes on the same database, opened by the start and by the wired
// product, through the product's own calls where there is one.
import process from "node:process";
import { performance } from "node:perf_hooks";
import { base, wired } from "./copy.mjs";
import { build, fork, start, whole } from "./fixture.mjs";
import { pagesByFile, PROJECTIONS } from "./history.mjs";
import { must, tick } from "./machine.mjs";

const count = Number(process.argv[2] ?? 1000);
if (process.argv[3]) globalThis.p30Mutant = process.argv[3];
const probes = { start: await base("query/read-probe.js"), wired: await wired("query/read-probe.js") };
const parts = await wired("p30-whole.js");
const { derivedColumn, inDoubtSql } = await wired("p30-feedback.js");
const projector = await wired("projector/projector.js");
const m = build(count);
const at = { start: fork(m, start), wired: fork(m, whole) };
for (const x of Object.values(at)) x.db.exec("ANALYZE");

const settle = () => {
  for (const projection of PROJECTIONS)
    while (!projector.isProjectionCurrent(at.wired.db, projection))
      for (const work of ["changes", "walk"]) projector.runProjectionSlice(at.wired.db, projection, work, { maxEntities: 500 });
};
settle();
// The pages of five files, by plain objects: the answer both queries must give.
{
  const { db } = at.wired;
  const all = (sql) => db.prepare(sql).all();
  const five = new Set(m.files.slice(0, 5));
  const near = all("SELECT id, changed_files_json AS files FROM sessions").filter(({ files }) => JSON.parse(files).some((file) => five.has(file)));
  const wide = new Set(near.map(({ id }) => id));
  const truth = all("SELECT id, sections_json AS text FROM knowledge_pages")
    .filter(({ text }) => JSON.parse(text).some(({ sourceSessionIds }) => sourceSessionIds.some((id) => wide.has(id))))
    .map(({ id }) => id)
    .sort();
  for (const { complete, ids } of pagesByFile(db, m.projectId, [...five]))
    if (!complete || JSON.stringify(ids) !== JSON.stringify(truth)) throw new Error(`RED: ${ids.length} pages, not ${truth.length}`);
  console.log(`pages of five files: ${truth.length}, the same three ways`);
}
/** Median time of seven runs; steps of one more, all after the first. */
const read = (side, run) => {
  const { db } = at[side];
  run(at[side]);
  const times = Array.from({ length: 7 }, () => {
    const began = performance.now();
    run(at[side]);
    return performance.now() - began;
  }).sort((a, b) => a - b);
  const { totals } = probes[side].withReadProbe(db, () => run(at[side]));
  return { steps: totals.vmSteps, ms: Number(times[3].toFixed(2)) };
};
const both = (run) => ({ start: read("start", run), wired: read("wired", run) });
const only = (run) => ({ wired: read("wired", run) });
const sqlRead = (sql, ...values) => (x) => x.db.prepare(sql).all(...values);
const rule = m.rules[1];
const P = m.projectId;
const middle = m.db.prepare("SELECT completed_at AS at FROM sessions ORDER BY completed_at LIMIT 1 OFFSET ?").get(Math.floor(count / 2)).at;

const reads = {
  "1+2 one record with state and counts": both((x) => x.store.getKnowledgeHistory({ projectRoot: x.root, knowledgeId: rule, view: "current" })),
  "1 every item in doubt (the review list)": {
    start: read("start", sqlRead("SELECT id FROM knowledge k WHERE project_id = ? AND review_json IS NOT NULL", P)),
    wired: read("wired", sqlRead(`SELECT id FROM knowledge k WHERE project_id = ? AND ${inDoubtSql("k")}`, P)),
  },
  "1 last confirmation of one item": only(sqlRead(`SELECT ${derivedColumn("k", "last_confirmed_at")} FROM knowledge k WHERE id = ?`, rule)),
  "3 open items, one page": both((x) => x.store.listOutstandingItems({ projectId: P })),
  "4 pages by five files, both ways": {
    wired: read("wired", (x) => pagesByFile(x.db, P, m.files.slice(0, 5))),
  },
  "4 page side stored": only(sqlRead(parts.PAGES_BY_FILE_STORED, P, words(5))),
  "4 page side read from the pages": only(sqlRead(parts.PAGES_BY_FILE_READ, P, words(5))),
  "5 reminders, all kinds, shown": both((x) => x.store.getAttention({ projectId: P, pageSize: 50 })),
  "6 per day": {
    start: read("start", sqlRead(`SELECT substr(completed_at, 1, 10) AS day, COUNT(*), SUM(json_extract(verification_json, '$.status') = 'passed') FROM sessions WHERE project_id = ? AND voided_at IS NULL GROUP BY 1`, P)),
    wired: read("wired", sqlRead(parts.DAILY_SQL(), P)),
  },
  "6 in progress at one time": {
    start: read("start", sqlRead("SELECT COUNT(*) FROM sessions WHERE project_id = ? AND voided_at IS NULL AND completed_at >= ? AND started_at < ?", P, middle, middle)),
    wired: read("wired", (x) => parts.crossing(x.db, P, middle)),
  },
};

function words(n) {
  return JSON.stringify(m.files.slice(0, n).map((file) => [pathHashOf(file), file]));
}
function pathHashOf(file) {
  return at.wired.db.prepare("SELECT exact_hash AS h FROM session_paths WHERE path_exact = ? LIMIT 1").get(file).h;
}

const { sessionWith, plain } = {
  sessionWith: (kind) => (x, n) =>
    must(
      x.store.finalizeSession({
        projectRoot: x.root,
        idempotencyKey: `cost-${kind}-${n}`,
        title: "Fictional work",
        summary: "Fictional work.",
        completedAt: tick(),
        startedAt: "2030-01-01T08:00:00.000Z",
        changedFiles: m.files.slice(0, 5),
        verification: { status: "passed" },
        ...(kind ? { [`${kind}KnowledgeIds`]: m.rules.slice(0, 5) } : {}),
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["Fictional item"] },
      }),
      "finalized",
    ),
  plain: (work) => (x, n) => {
    tick();
    work(x, n);
  },
};
const live = m.live;
const writes = {
  "save a Session": sessionWith(""),
  "save a Session that reports five items": sessionWith("applied"),
  "report from a stored Session": plain((x, n) => must(x.store.updateSessionMetadata({ sessionId: live[n], contradictedKnowledgeIds: [m.rules[7 + n]] }), "updated")),
  "a person confirms": plain((x, n) => must(x.store.updateKnowledge({ projectRoot: x.root, knowledgeId: m.rules[7 + n], confirm: true }), "knowledge_updated")),
  "void a Session": plain((x, n) => must(x.store.setSessionVoid({ sessionId: live[n], voided: true, reason: "Fictional." }), "session_void_updated")),
  "restore it": plain((x, n) => must(x.store.setSessionVoid({ sessionId: live[n], voided: false }), "session_void_updated")),
  "move a completion time": plain((x, n) => must(x.store.updateSessionMetadata({ sessionId: live[n + 9], completedAt: "2030-01-01T08:59:00.000Z", startedAt: "2030-01-01T08:01:00.000Z" }), "updated")),
};
const written = {};
for (const [name, run] of Object.entries(writes)) {
  written[name] = {};
  for (const side of ["start", "wired"]) {
    // Three writes of each kind; the median.
    const steps = [];
    const times = [];
    for (const n of [0, 1, 2]) {
      const began = performance.now();
      const { totals } = probes[side].withReadProbe(at[side].db, () => run(at[side], n));
      times.push(performance.now() - began);
      steps.push(totals.vmSteps);
    }
    written[name][side] = { steps: steps.sort((a, b) => a - b)[1], ms: Number(times.sort((a, b) => a - b)[1].toFixed(1)) };
  }
}
const behind = {};
for (const projection of PROJECTIONS) {
  const { db } = at.wired;
  const changes = () => {
    while (!projector.isProjectionCurrent(db, projection)) projector.runProjectionSlice(db, projection, "changes", { maxEntities: 500 });
  };
  changes();
  for (const [name, run] of [["a saved Session", (n) => sessionWith("")(at.wired, `behind-${projection.name}-${n}`)], ["a saved page", () => at.wired.writePage([live[20]], "page-99")]]) {
    run(1);
    changes();
    run(2);
    behind[`${projection.name}: catching up after ${name}`] = probes.wired.withReadProbe(db, changes).totals.vmSteps;
  }
  db.exec("BEGIN IMMEDIATE");
  projector.resetProjection(db, projection);
  db.exec("COMMIT");
  // The first slice empties the tables with `exec`, which the probe refuses to count.
  projector.runProjectionSlice(db, projection, "walk", { maxEntities: 1 });
  behind[`${projection.name}: built from nothing`] = probes.wired.withReadProbe(db, () => {
    while (!projector.isProjectionCurrent(db, projection))
      for (const work of ["changes", "walk"]) projector.runProjectionSlice(db, projection, work, { maxEntities: 500 });
  }).totals.vmSteps;
}
const heavy = probes.wired.withReadProbe(at.wired.db, () => at.wired.store.getAttention({ projectId: P, pageSize: 50 })).totals.bySql;
const light = probes.start.withReadProbe(at.start.db, () => at.start.store.getAttention({ projectId: P, pageSize: 50 })).totals.bySql;
const line = (name, { start: s, wired: w }) =>
  console.log(`${name.padEnd(48)} start ${s ? `${s.steps} (${s.ms} ms)` : "-"}  wired ${w.steps} (${w.ms} ms)`);
console.log(`${count} Sessions, ${m.rules.length} items, ${count / 100} pages; VM steps (median ms)`);
for (const [name, one] of Object.entries(reads)) line(name, one);
console.log("--- writes, with their triggers");
for (const [name, one] of Object.entries(written)) line(name, one);
console.log("--- projections");
for (const [name, steps] of Object.entries(behind)) console.log(`${name.padEnd(60)} ${steps}`);
console.log("--- the dearest statements of the reminders, wired and start");
for (const by of [heavy, light])
  for (const [sql, { vmSteps, executions }] of [...by].sort((a, b) => b[1].vmSteps - a[1].vmSteps).slice(0, 4))
    console.log(`${String(vmSteps).padStart(9)} in ${executions}: ${sql.slice(0, 150)}`);
for (const x of Object.values(at)) x.close();
m.close();
process.exit(0);
