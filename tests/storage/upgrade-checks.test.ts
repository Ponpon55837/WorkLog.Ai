// What the upgrade bench compares and when it is red (packages/storage/bench/lib/upgrade-checks.mjs), on a small database:
// it passes the index an upgrade should leave, and fails each error planted here.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  compareHits,
  compareWithRebuild,
  digestProblems,
  firstSearchProblems,
  hashHolderProblems,
} from "../../packages/storage/bench/lib/upgrade-checks.mjs";
import { PROJECTIONS } from "../../packages/storage/src/index.js";
import { rebuildProjectionOn } from "../../packages/storage/src/projector/maintenance.js";
import { closeStore, openStore, settle, type Opened } from "../helpers/session-paths-world.js";

const WORKS = ["orchard", "meadow", "garden"];

/** Every table that is compared has a row: Sessions with files, a Knowledge that waits for one of them, and a page. */
function seed({ store, directory }: Opened): void {
  const project = store.addProject("Apiary", directory);
  store.updateProject(project.id, { status: "tracked" });
  const rule = store.recordKnowledge(
    {
      projectRoot: directory,
      idempotencyKey: "rule",
      kind: "pattern",
      title: "Hives face east",
      body: "Fictional rule of the apiary.",
      appliesTo: ["src/**"],
    },
    "agent",
  );
  if (rule.outcome !== "knowledge_recorded") throw new Error(rule.outcome);
  const sourceSessionIds = WORKS.map((name) => {
    const saved = store.finalizeSession({
      projectRoot: directory,
      idempotencyKey: name,
      title: `Inspect the ${name}`,
      summary: `Fictional work in the ${name}.`,
      changedFiles: [`src/${name}.ts`],
      verification: { status: "passed" },
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    return saved.session.id;
  });
  const page = { projectRoot: directory, slug: "architecture" } as const;
  store.requestKnowledgePageUpdate(page);
  const read = store.getKnowledgePageContext(page);
  if (read.outcome !== "knowledge_page_context") throw new Error(read.outcome);
  const saved = store.saveKnowledgePage({
    ...page,
    idempotencyKey: "page",
    reviewToken: read.reviewToken,
    sections: [{ heading: "Hives", content: "Three rows.", sourceSessionIds }],
  });
  if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
}

let world: Opened;
beforeEach(() => {
  world = openStore();
});
afterEach(() => closeStore(world));

const problemsOf = (db: DatabaseSync, mismatchesAfterUpgrade = [0, 0]) =>
  digestProblems({ mismatchesAfterUpgrade, projections: compareWithRebuild(db, PROJECTIONS, rebuildProjectionOn) });

/** What the FTS table holds in a row, put together from its terms: the text itself is not stored. */
function indexedText(db: DatabaseSync, row: number, isTrigram: boolean): string {
  const places = db.prepare("SELECT term FROM temp.planted WHERE doc = ? ORDER BY offset").all(row);
  const terms = places.map(({ term }) => String(term));
  return isTrigram ? terms.map((term, n) => (n === 0 ? term : term.slice(-1))).join("") : terms.join(" ");
}

function swapTwoRows(db: DatabaseSync, table: string, column: string, isTrigram: boolean): void {
  db.exec(`CREATE VIRTUAL TABLE temp.planted USING fts5vocab(main, '${table}', 'instance')`);
  const rows = db.prepare("SELECT DISTINCT doc FROM temp.planted ORDER BY doc").all();
  const texts = new Map(rows.map(({ doc }) => [Number(doc), indexedText(db, Number(doc), isTrigram)]));
  db.exec("DROP TABLE temp.planted");
  const [one, ...others] = [...texts];
  const other = others.find(([, text]) => text !== one![1])!;
  const put = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`);
  put.run(other[1], one![0]);
  put.run(one![1], other[0]);
}

describe("the index an upgrade leaves, compared with a full rebuild", () => {
  const seeded = (): DatabaseSync => {
    seed(world);
    for (const projection of PROJECTIONS) settle(world.db, projection);
    return world.db;
  };

  it("passes the index the product keeps", () => {
    expect(problemsOf(seeded())).toEqual([]);
  });

  it.each([
    ["session_text", "session_text_fts", "text", true],
    ["search", "search_fts", "tokens", false],
  ] as const)("fails %s when two rows of %s trade texts", (name, table, column, isTrigram) => {
    const db = seeded();
    swapTwoRows(db, table, column, isTrigram);
    expect(problemsOf(db)).toEqual([`projection ${name} differs from a full rebuild`]);
  });

  it("fails one changed weight", () => {
    const db = seeded();
    db.exec(
      "UPDATE search_documents SET file_weight = file_weight + 1 WHERE walk_seq = (SELECT MIN(walk_seq) FROM search_documents)",
    );
    expect(problemsOf(db)).toEqual(["projection search differs from a full rebuild"]);
  });

  it("fails a database with nothing to compare, where both sides are equal", () => {
    const compared = compareWithRebuild(world.db, PROJECTIONS, rebuildProjectionOn);
    expect(compared.every(({ equal }) => equal)).toBe(true);
    const problems = digestProblems({ mismatchesAfterUpgrade: [0, 0], projections: compared });
    expect(problems).toHaveLength(PROJECTIONS.length);
    for (const [n, { name }] of PROJECTIONS.entries())
      expect(problems[n]).toContain(`projection ${name} has no rows to compare in `);
  });

  it("stops on a connection without the functions of the product", () => {
    seeded();
    const plain = new DatabaseSync(join(world.directory, "w.sqlite"));
    try {
      expect(() => problemsOf(plain)).toThrow("no such function: wi_fold_for_search");
    } finally {
      plain.close();
    }
  });

  it("fails a copy that differs from its source", () => {
    expect(problemsOf(seeded(), [0, 1])).toEqual(["a copy differs from its source after the upgrade"]);
  });
});

describe("the first search after an upgrade", () => {
  const hit = { id: "a", score: 1 };

  it("passes the hits of a full rebuild", () => {
    expect(firstSearchProblems(compareHits([hit], [{ ...hit }]))).toEqual([]);
  });

  it("fails no hit on either side", () => {
    expect(firstSearchProblems(compareHits([], []))).toEqual([
      "the first search found nothing, so it compares nothing",
    ]);
  });

  it("fails one changed score", () => {
    expect(firstSearchProblems(compareHits([hit], [{ ...hit, score: 2 }]))).toEqual([
      "the first search after the upgrade differs from a full rebuild",
    ]);
  });
});

describe("the hashes an upgrade carries", () => {
  it("passes as many as the old file says", () => {
    expect(
      hashHolderProblems(
        [3, 2],
        [
          [3, 2],
          [3, 2],
        ],
      ),
    ).toEqual([]);
  });

  it("fails a kind with none, and one hash short in any run", () => {
    expect(hashHolderProblems([3, 0], [[3, 0]])).toEqual([
      "a kind of hash holder has none to carry, so nothing is compared of it",
    ]);
    expect(
      hashHolderProblems(
        [3, 2],
        [
          [3, 2],
          [3, 1],
        ],
      ),
    ).toEqual(["the hashes current after the upgrade are not the ones it carries"]);
  });
});
