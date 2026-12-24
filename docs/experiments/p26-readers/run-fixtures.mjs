/*
 * node run-fixtures.mjs [--sequences N] [--seed N] : the cases, truth and sequences of claude/p26-file-history on this
 * prototype. Needs that branch's folder beside this one (README).
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import process from "node:process";
import { parseArgs } from "node:util";
import { URL } from "node:url";
import { runCases } from "../p26-file-history/run-cases.mjs";
import { firstDifference, generate } from "../p26-file-history/sequences.mjs";
import { createSessionPaths, TABLES_SQL } from "./projection.mjs";
import { createReaders } from "./readers.mjs";

const { values } = parseArgs({ options: { sequences: { type: "string", default: "6" }, seed: { type: "string", default: "1" }, fault: { type: "string" } } });
// The branch's product driver keeps its store in private fields: a copy with plain ones, for its writes and facts.
const copy = new URL(`./.driver-${process.pid}.mjs`, import.meta.url);
writeFileSync(copy, readFileSync(new URL("../p26-file-history/product-driver.mjs", import.meta.url), "utf8").replace(/#(?=[a-zA-Z])/g, "_"));
let ProductDriver;
try {
  ({ ProductDriver } = await import(copy.href));
} finally {
  rmSync(copy);
}

class PrototypeDriver extends ProductDriver {
  name = "prototype of p26-readers";
  constructor(K, fault = values.fault) {
    super();
    this.db = this._store.db;
    this.db.exec(TABLES_SQL);
    this.projection = createSessionPaths({ K });
    this.readers = createReaders(this.db, { projection: this.projection, fault, catchUp: { budgetMs: 10_000 } });
  }
  read({ project, paths, mode, cursor, pageSize }) {
    const { id, root } = this._projects.get(project);
    const row = this.db.prepare("SELECT status FROM projects WHERE id = ?").get(id);
    if (row.status !== "tracked") return { outcome: "skipped" };
    const ask = { project: { id, name: project, rootPath: root }, paths, match: mode, cursor, limit: pageSize };
    let result = this.readers.fileHistory(ask);
    // The first read of a database finds nothing built: the build is the sweep's, here run at once.
    if (result.completeness?.reason === "rebuilding") {
      this.build();
      result = this.readers.fileHistory(ask);
    }
    if (result.outcome === "invalid_cursor") return result;
    const files = result.outcome === "file_history_page" ? [{ ...result, recent: result }] : result.files;
    return {
      outcome: "ok",
      unsupported: [],
      files: files.map((file) => ({
        path: file.path,
        items: file.recent.items.map((item) => ({
          id: this._keyOf(item.id), completedAt: item.completedAt, status: item.status, pending: item.pending,
          ...(item.hint ? { hint: item.hint.omitted ? item.hint : { ...item.hint, until: { session: this._keyOf(item.id), completedAt: item.completedAt } } } : {}),
        })),
        nextCursor: file.recent.completeness.nextCursor,
        complete: file.recent.completeness.reason !== "skipped",
        ...(file.totals ? { totals: { sessions: file.totals.sessions, verification: file.totals.verification, pending: file.totals.pendingItems } } : {}),
        ...(file.attention ? { attention: { ids: file.attention.map((item) => this._keyOf(item.id)), omitted: file.omitted.attention } } : {}),
        ...(file.spellings && !file.moreSpellings ? { spellings: file.spellings.map(({ path }) => path).sort() } : {}),
      })),
    };
  }
  build() {
    while (runProjectionSlice(this.db, this.projection, "walk", { maxEntities: 500 }).units > 0);
  }
}
const { runProjectionSlice } = await import("../../../packages/storage/dist/projector/projector.js");

const results = runCases(() => new PrototypeDriver(800));
const bad = results.filter((result) => result.problems.length > 0 || result.unsupported);
console.log(`hand-written cases: ${results.length} reads, ${bad.length} differ or are unsupported`);
for (const { fixture, entry, problems, unsupported } of bad) console.log(`  ${fixture}: ${JSON.stringify(entry).slice(0, 160)}: ${unsupported ?? JSON.stringify(problems[0]).slice(0, 400)}`);
const stats = { lists: 0, steps: 0 };
for (let seed = Number(values.seed); seed < Number(values.seed) + Number(values.sequences); seed += 1) {
  const found = firstDifference(() => new PrototypeDriver(40, "literal-only"), generate({ seed, steps: 60 }), { maxRows: 40, stats });
  if (!found) continue;
  process.exitCode = 1;
  console.log(`sequence ${seed}, step ${found.index}: ${JSON.stringify(found.problem).slice(0, 600)}`);
}
console.log(`sequences: ${stats.steps} steps, ${stats.lists} lists`);
if (bad.length > 0) process.exitCode = 1;
