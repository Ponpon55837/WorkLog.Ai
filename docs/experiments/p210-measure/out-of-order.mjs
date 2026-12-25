// Question 1: N titles changed out of `walk_seq` order, then caught up.
//   node out-of-order.mjs <workDir> <none|sorted|automergeN|crisismergeN> <shuffled|ascending> <sweep|slice500|reader> [N=5000] [tier=M]
// `sweep` is the product's slice (500 owners or 50 ms), `slice500` the same without the time budget (the known model),
// `reader` calls `catchUpForRead` until nothing is behind, as consecutive reads with no sweep would.
// `sorted` keeps the product's rule and rows but writes the full-text rows at the end of the slice, by id. The slice is
// a nested write of one outer transaction, so the lock is held for both.
// holdMs = BEGIN IMMEDIATE to COMMIT; waitMs = what the caller waits: that, the reads before it and the checkpoint after.
import { performance } from "node:perf_hooks";
import { listeners } from "./lock-probe.mjs";
import {
  copyOf, CORES, median, projector, quantile, readGate, round, SEARCH, segments, shuffled, sqliteFts, storage, sweep,
  tokenize, transaction,
} from "./lib.mjs";

const [work, strategy, order, driver, count = "5000", tier = "M"] = process.argv.slice(2);
const store = new storage.WorkIntelligenceStore(copyOf(work, tier));
const db = store.databaseHandle;
const setting = /^(automerge|crisismerge)(\d+)$/.exec(strategy);
if (setting) db.exec(`INSERT INTO search_fts (search_fts, rank) VALUES ('${setting[1]}', ${setting[2]})`);

const live = db.prepare("SELECT id FROM sessions WHERE voided_at IS NULL ORDER BY walk_seq").all().map((row) => row.id);
const chosen = shuffled(live).slice(0, Number(count));
const place = new Map(live.map((id, index) => [id, index]));
const written = order === "ascending" ? [...chosen].sort((a, b) => place.get(a) - place.get(b)) : chosen;
const update = db.prepare("UPDATE sessions SET title = ? WHERE id = ?");
transaction.runImmediateTransaction(db, () => {
  written.forEach((id, index) => update.run(`Renamed synthetic title ${index} quarterly ${index % 97}`, id));
});

let gone = new Set();
let contents = new Map();
const buffered = {
  ...SEARCH,
  onDifference: (_db, table, removed, added) => {
    if (table !== "search_chunks") return;
    for (const { id } of removed) {
      gone.add(id);
      contents.set(id, undefined);
    }
    for (const { id, content } of added) contents.set(id, content);
  },
};
function flush() {
  const remove = db.prepare("DELETE FROM search_fts WHERE rowid = ?");
  const insert = db.prepare("INSERT INTO search_fts (rowid, tokens) VALUES (?, ?)");
  for (const id of [...contents.keys()].sort((a, b) => a - b)) {
    if (gone.has(id)) sqliteFts.runFtsWrite(remove, id);
    if (contents.get(id) !== undefined) sqliteFts.runFtsWrite(insert, id, tokenize(contents.get(id)).join(" "));
  }
  sqliteFts.resetLastInsertRowid(db);
  gone = new Set();
  contents = new Map();
}
const projection = strategy === "sorted" ? buffered : SEARCH;
const guarded = (operation) =>
  strategy === "sorted"
    ? transaction.runImmediateTransaction(db, () => {
        const result = operation();
        flush();
        return result;
      })
    : operation();

const options = { maxEntities: sweep.SWEEP_MAX_UNITS, ...(driver === "slice500" ? {} : { budgetMs: sweep.SWEEP_SLICE_MS }) };
const slices = [];
let lock;
listeners.push((event) => (lock = event));
const before = segments(db);
let previous = before;
while (!projector.isProjectionCurrent(db, projection)) {
  const started = performance.now();
  const result =
    driver === "reader"
      ? guarded(() => readGate.catchUpForRead(db, [projection], { readOnly: false }))
      : guarded(() => projector.runProjectionSlice(db, projection, "changes", options));
  const ms = performance.now() - started;
  const now = segments(db);
  slices.push({ ms, hold: lock.ms, checkpoint: lock.checkpointMs, units: result?.units ?? null, delta: now - previous, segments: now });
  previous = now;
}
if (strategy === "sorted" && driver === "reader") throw new Error("catchUpForRead does nothing in a transaction");
db.exec("INSERT INTO search_fts (search_fts, rank) VALUES ('integrity-check', 0)");
const searches = Array.from({ length: 40 }, (_, index) => {
  const started = performance.now();
  store.search(index % 2 ? "quarterly renderer" : "billing sync template");
  return performance.now() - started;
});
const describe = (key) => {
  const times = slices.map((slice) => slice[key]);
  const over100 = times.filter((ms) => ms > 100).length;
  return { median: round(median(times)), p95: round(quantile(times, 0.95)), max: round(Math.max(...times)), over100 };
};
console.log(
  JSON.stringify({
    cores: CORES, tier, strategy, order, driver, changed: written.length, slices: slices.length, holdMs: describe("hold"), waitMs: describe("ms"),
    totalMs: round(slices.reduce((sum, { ms }) => sum + ms, 0), 0), searchMs: { median: round(median(searches)), max: round(Math.max(...searches)) },
    segmentsBefore: before, segmentsMax: Math.max(...slices.map((s) => s.segments)),
    segmentsAfter: previous, maxSegmentRise: Math.max(...slices.map((s) => s.delta)),
    ...(process.env.EACH ? { each: slices.map((s) => [round(s.hold), round(s.checkpoint), s.units, s.segments]) } : {}),
  }),
);
store.close();
