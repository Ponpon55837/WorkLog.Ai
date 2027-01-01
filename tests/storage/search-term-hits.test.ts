import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { readTermHits } from "../../packages/storage/src/search-term-hits.js";
import { ftsTermExpression } from "../../packages/storage/src/search-text.js";
import { indexSearch } from "../helpers/build-projections.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** 40 Sessions: every one holds "alpha", one in four "bravo", one "charlie". */
function corpus() {
  const directory = makeTemporaryDirectory("wi-term-hits-");
  directories.push(directory);
  const store = new WorkIntelligenceStore(join(directory, "work-intelligence.sqlite"));
  stores.push(store);
  const root = join(directory, "orchard");
  mkdirSync(root);
  store.updateProject(store.addProject("orchard", root).id, { status: "tracked" });
  for (let index = 0; index < 40; index += 1) {
    const words = ["alpha", index % 4 === 0 ? "bravo" : "", index === 9 ? "charlie" : ""].filter(Boolean).join(" ");
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `s${index}`,
      title: `${words} record`,
      summary: index % 3 === 0 ? `Synthetic ${words}.` : "Synthetic summary.",
    } as never);
    expect(result.outcome).toBe("finalized");
  }
  indexSearch(store.databaseHandle);
  return { store, db: store.databaseHandle };
}

/** What each term's hits are, one row read per hit. */
function truth(db: DatabaseSync, terms: string[]) {
  const chunks = db.prepare("SELECT id FROM search_fts_docsize ORDER BY id").all().length;
  const match = db.prepare("SELECT rowid AS id FROM search_fts WHERE search_fts MATCH ?");
  const sets = terms.map((term) => new Set(match.all(ftsTermExpression(term)).map(({ id }) => id as number)));
  return {
    sets,
    idf: sets.map(({ size }) => Math.log(1 + (chunks - size + 0.5) / (size + 0.5))),
  };
}

/** The statements on the full-text index that one recall of `q` runs, without the ranked match itself. */
function termReads(store: WorkIntelligenceStore, input: Parameters<WorkIntelligenceStore["recall"]>[0]) {
  const { value, totals } = withReadProbe(store.databaseHandle, () => store.recall(input));
  const reads = [...totals.bySql]
    .filter(([sql]) => /\bsearch_fts/u.test(sql) && !sql.includes("bm25"))
    .map(([sql, { executions, rows, aggregatedRows }]) => [sql.split(" FROM ")[0], executions, rows, aggregatedRows]);
  return { hits: value.outcome === "recall" ? value.hits.length : -1, reads };
}

describe("the hits of a query's terms", () => {
  it("weighs each term by all its hits and tells which chunks hold it", () => {
    const { db } = corpus();
    const terms = ["alpha", "charlie", "zzyzx", "bravo", "record"];
    const { sets, idf } = truth(db, terms);
    expect(sets.map(({ size }) => size > 0)).toEqual([true, true, false, true, true]);
    const found = readTermHits(db, terms, true);
    expect(found.idf).toEqual(idf);
    // Asked for part of the chunks only, as a query with a scope does, each as often as terms are.
    const asked = [...new Set(sets.flatMap((set) => [...set]))].sort((a, b) => a - b).filter((_, at) => at % 3 !== 1);
    for (const id of asked) expect(found.holds.map((holds) => holds(id))).toEqual(sets.map((set) => set.has(id)));
    expect(readTermHits(db, terms, false).idf).toEqual(idf);
  });

  it("gives a single term the weight 1, a factor of every coverage", () => {
    const { store, db } = corpus();
    const { value, totals } = withReadProbe(db, () => readTermHits(db, ["alpha"], true));
    expect([value.idf, value.holds[0]!(1), totals.executions]).toEqual([[1], true, 0]);
    expect(termReads(store, { q: "alpha", limit: 5 })).toEqual({ hits: 5, reads: [] });
  });

  it("counts every chunk once and every hit of each term once", () => {
    const { store, db } = corpus();
    const chunks = db.prepare("SELECT id FROM search_fts_docsize").all().length;
    const once = (hits: number, sql: string, terms: string[]) => ({
      hits,
      reads: [
        [sql, terms.length, terms.length, truth(db, terms).sets.reduce((sum, { size }) => sum + size, 0)],
        ["SELECT COUNT(*) AS chunks", 1, 1, chunks],
      ],
    });
    const count = "SELECT COUNT(*) AS count";
    const list = `${count}, json_group_array(id) AS ids`;
    expect(termReads(store, { q: "alpha bravo charlie", limit: 5 })).toEqual(
      once(5, list, ["alpha", "bravo", "charlie"]),
    );
    expect(termReads(store, { q: "bravo zzyzx", limit: 5 })).toEqual(once(5, list, ["bravo", "zzyzx"]));
    expect(termReads(store, { q: "alpha bravo", limit: 5, from: "2001-01-01", to: "2001-01-02" })).toEqual(
      once(0, count, ["alpha", "bravo"]),
    );
  });
});
